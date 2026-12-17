#!/usr/bin/env python3
"""
Local C Compiler & Interactive PTY Terminal Server.
Serves the web IDE over HTTP and attaches browser terminal sessions
to local GCC compilation + Linux PTY execution over WebSocket.
"""

import asyncio
import base64
import codecs
import errno
import fcntl
import hashlib
import json
import mimetypes
import os
import platform
import pty
import shutil
import signal
import struct
import tempfile
import termios
import time
from pathlib import Path
from typing import Optional

HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "3000"))
PUBLIC_DIR = Path(__file__).resolve().parent / "public"
WS_MAGIC = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
MAX_CODE_BYTES = 256 * 1024
COMPILE_TIMEOUT_SEC = 20
RUN_TIMEOUT_SEC = 300


def get_system_info() -> dict:
    """Collect local CPU, memory, OS, and GCC compiler metadata."""
    cpu_model = ""
    cpuinfo_path = Path("/proc/cpuinfo")
    if cpuinfo_path.exists():
        for line in cpuinfo_path.read_text(errors="replace").splitlines():
            if line.lower().startswith("model name"):
                cpu_model = line.split(":", 1)[1].strip()
                break
            if not cpu_model and line.lower().startswith("hardware"):
                cpu_model = line.split(":", 1)[1].strip()

    if not cpu_model:
        cpu_model = platform.processor() or platform.machine()

    mem_gb = None
    meminfo_path = Path("/proc/meminfo")
    if meminfo_path.exists():
        for line in meminfo_path.read_text(errors="replace").splitlines():
            if line.startswith("MemTotal:"):
                kb = int(line.split()[1])
                mem_gb = round(kb / (1024 * 1024), 1)
                break

    gcc_path = shutil.which("gcc")
    gcc_version = "Not installed"
    if gcc_path:
        try:
            import subprocess

            out = subprocess.check_output(
                [gcc_path, "--version"], text=True, stderr=subprocess.STDOUT, timeout=3
            )
            gcc_version = out.splitlines()[0].strip() if out else "gcc"
        except Exception:
            gcc_version = "gcc (available)"

    return {
        "cpuModel": cpu_model,
        "cores": os.cpu_count() or 1,
        "arch": platform.machine(),
        "os": f"{platform.system()} {platform.release()}",
        "memTotalGb": mem_gb,
        "gccPath": gcc_path,
        "gccVersion": gcc_version,
        "pid": os.getpid(),
    }


def build_ws_frame(opcode: int, payload: bytes) -> bytes:
    """Encode an unmasked RFC 6455 WebSocket frame from server to client."""
    header = bytearray([0x80 | (opcode & 0x0F)])
    length = len(payload)
    if length < 126:
        header.append(length)
    elif length < 65536:
        header.append(126)
        header.extend(struct.pack("!H", length))
    else:
        header.append(127)
        header.extend(struct.pack("!Q", length))
    return bytes(header) + payload


async def read_ws_frame(reader: asyncio.StreamReader) -> Optional[tuple[int, bool, bytes]]:
    """Read and unmask a single RFC 6455 WebSocket frame; return None on EOF."""
    try:
        first_two = await reader.readexactly(2)
    except asyncio.IncompleteReadError:
        return None

    b1, b2 = first_two[0], first_two[1]
    fin = bool(b1 & 0x80)
    opcode = b1 & 0x0F
    masked = bool(b2 & 0x80)
    length = b2 & 0x7F

    if length == 126:
        length = struct.unpack("!H", await reader.readexactly(2))[0]
    elif length == 127:
        length = struct.unpack("!Q", await reader.readexactly(8))[0]

    mask_key = await reader.readexactly(4) if masked else b""
    payload = bytearray(await reader.readexactly(length))

    if masked:
        for i in range(length):
            payload[i] ^= mask_key[i % 4]

    return opcode, fin, bytes(payload)


class TerminalSession:
    """Manages one browser WebSocket client and its active C compile/run process."""

    def __init__(self, writer: asyncio.StreamWriter):
        self.writer = writer
        self.send_lock = asyncio.Lock()
        self.master_fd: Optional[int] = None
        self.proc: Optional[asyncio.subprocess.Process] = None
        self.temp_dir: Optional[tempfile.TemporaryDirectory] = None
        self.waiter_task: Optional[asyncio.Task] = None
        self.closed = False

    async def send_json(self, payload: dict) -> None:
        if self.closed:
            return
        raw = json.dumps(payload).encode("utf-8")
        frame = build_ws_frame(0x1, raw)
        async with self.send_lock:
            if self.closed:
                return
            try:
                self.writer.write(frame)
                await self.writer.drain()
            except (ConnectionError, OSError):
                self.closed = True

    async def send_pong(self, payload: bytes) -> None:
        if self.closed:
            return
        frame = build_ws_frame(0xA, payload)
        async with self.send_lock:
            if self.closed:
                return
            try:
                self.writer.write(frame)
                await self.writer.drain()
            except (ConnectionError, OSError):
                self.closed = True

    def _set_pty_size(self, cols: int, rows: int) -> None:
        if self.master_fd is None:
            return
        cols = max(20, min(300, int(cols)))
        rows = max(5, min(120, int(rows)))
        winsize = struct.pack("HHHH", rows, cols, 0, 0)
        try:
            fcntl.ioctl(self.master_fd, termios.TIOCSWINSZ, winsize)
        except OSError:
            pass

    def _kill_process_group(self, sig: int) -> None:
        if self.proc and self.proc.returncode is None:
            try:
                os.killpg(self.proc.pid, sig)
            except ProcessLookupError:
                pass
            except OSError:
                pass

    def _drain_master_fd(self) -> tuple[bytes, bool]:
        if self.master_fd is None:
            return b"", True
        chunks = []
        hit_eof = False
        while True:
            try:
                data = os.read(self.master_fd, 4096)
                if not data:
                    hit_eof = True
                    break
                chunks.append(data)
            except OSError as exc:
                if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                    break
                if exc.errno == errno.EIO:
                    hit_eof = True
                    break
                hit_eof = True
                break
        return b"".join(chunks), hit_eof

    def _cleanup_pty_and_temp(self) -> None:
        loop = asyncio.get_running_loop()
        if self.master_fd is not None:
            try:
                loop.remove_reader(self.master_fd)
            except Exception:
                pass
            try:
                os.close(self.master_fd)
            except OSError:
                pass
            self.master_fd = None

        if self.temp_dir is not None:
            try:
                self.temp_dir.cleanup()
            except Exception:
                pass
            self.temp_dir = None

    async def stop_active(self, reason: str = "Stopped by user") -> None:
        """Terminate any currently running C process and clean up resources."""
        if self.waiter_task and not self.waiter_task.done():
            self._kill_process_group(signal.SIGKILL)
            try:
                await asyncio.wait_for(self.waiter_task, timeout=2.0)
            except (asyncio.TimeoutError, asyncio.CancelledError):
                self.waiter_task.cancel()
            await self.send_json({"type": "status", "state": "stopped", "message": reason})
        else:
            self._cleanup_pty_and_temp()

    def write_stdin(self, text: str) -> None:
        if self.master_fd is None:
            return
        try:
            os.write(self.master_fd, text.encode("utf-8"))
        except OSError:
            pass

    async def compile_and_run(self, code: str, cols: int = 80, rows: int = 24) -> None:
        await self.stop_active("Restarted for new run")

        if len(code.encode("utf-8")) > MAX_CODE_BYTES:
            await self.send_json(
                {
                    "type": "error",
                    "message": f"Source file exceeds {MAX_CODE_BYTES // 1024} KB limit.",
                }
            )
            return

        gcc_path = shutil.which("gcc")
        if not gcc_path:
            await self.send_json(
                {
                    "type": "error",
                    "message": "GCC compiler was not found in PATH on this PC.",
                }
            )
            return

        self.temp_dir = tempfile.TemporaryDirectory(prefix="c_ide_")
        work_dir = Path(self.temp_dir.name)
        src_path = work_dir / "main.c"
        bin_path = work_dir / "main"
        src_path.write_text(code, encoding="utf-8")

        await self.send_json(
            {
                "type": "status",
                "state": "compiling",
                "message": "Compiling main.c with local gcc...",
            }
        )
        await self.send_json(
            {
                "type": "output",
                "data": "\x1b[90m$ gcc -Wall -Wextra -O2 main.c -o main -lm\x1b[0m\r\n",
            }
        )

        compile_start = time.monotonic()
        try:
            compile_proc = await asyncio.create_subprocess_exec(
                gcc_path,
                "-Wall",
                "-Wextra",
                "-O2",
                "-fdiagnostics-color=always",
                str(src_path),
                "-o",
                str(bin_path),
                "-lm",
                cwd=str(work_dir),
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
            stdout_b, stderr_b = await asyncio.wait_for(
                compile_proc.communicate(), timeout=COMPILE_TIMEOUT_SEC
            )
        except asyncio.TimeoutError:
            try:
                compile_proc.kill()
            except Exception:
                pass
            await self.send_json(
                {
                    "type": "output",
                    "data": "\r\n\x1b[31mCompilation timed out.\x1b[0m\r\n",
                }
            )
            await self.send_json({"type": "exit", "code": -1, "phase": "compile"})
            self._cleanup_pty_and_temp()
            return

        compile_ms = round((time.monotonic() - compile_start) * 1000)
        compile_out = (stdout_b + stderr_b).decode("utf-8", errors="replace")
        if compile_out:
            normalized = compile_out.replace("\r\n", "\n").replace("\n", "\r\n")
            await self.send_json({"type": "output", "data": normalized})

        if compile_proc.returncode != 0:
            await self.send_json(
                {
                    "type": "output",
                    "data": f"\r\n\x1b[31mCompilation failed (exit {compile_proc.returncode}) in {compile_ms} ms\x1b[0m\r\n",
                }
            )
            await self.send_json(
                {
                    "type": "exit",
                    "code": compile_proc.returncode,
                    "phase": "compile",
                    "elapsedMs": compile_ms,
                }
            )
            self._cleanup_pty_and_temp()
            return

        await self.send_json(
            {
                "type": "output",
                "data": f"\x1b[32mCompiled in {compile_ms} ms\x1b[0m \x1b[90m| running ./main on local CPU\x1b[0m\r\n",
            }
        )
        await self.send_json(
            {
                "type": "status",
                "state": "running",
                "message": "Running on local processor",
                "compileMs": compile_ms,
            }
        )

        master_fd, slave_fd = pty.openpty()
        self.master_fd = master_fd
        self._set_pty_size(cols, rows)

        def setup_child_tty() -> None:
            os.setsid()
            fcntl.ioctl(0, termios.TIOCSCTTY, 0)

        run_env = {
            "TERM": "xterm-256color",
            "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
            "LANG": os.environ.get("LANG", "C.UTF-8"),
        }

        try:
            self.proc = await asyncio.create_subprocess_exec(
                str(bin_path),
                cwd=str(work_dir),
                stdin=slave_fd,
                stdout=slave_fd,
                stderr=slave_fd,
                env=run_env,
                preexec_fn=setup_child_tty,
            )
        except Exception as exc:
            os.close(slave_fd)
            self._cleanup_pty_and_temp()
            await self.send_json(
                {
                    "type": "output",
                    "data": f"\r\n\x1b[31mFailed to launch process: {exc}\x1b[0m\r\n",
                }
            )
            await self.send_json({"type": "exit", "code": -1, "phase": "run"})
            return
        os.close(slave_fd)

        os.set_blocking(master_fd, False)
        loop = asyncio.get_running_loop()
        decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
        output_queue: asyncio.Queue[Optional[str]] = asyncio.Queue()

        async def pump_output() -> None:
            while True:
                text = await output_queue.get()
                if text is None:
                    break
                await self.send_json({"type": "output", "data": text})

        pump_task = asyncio.create_task(pump_output())

        def on_pty_readable() -> None:
            chunk, hit_eof = self._drain_master_fd()
            if chunk:
                text = decoder.decode(chunk, final=False)
                if text:
                    output_queue.put_nowait(text)
            if hit_eof and self.master_fd is not None:
                try:
                    loop.remove_reader(self.master_fd)
                except Exception:
                    pass

        loop.add_reader(master_fd, on_pty_readable)
        self.waiter_task = asyncio.create_task(
            self._wait_for_run_exit(decoder, output_queue, pump_task)
        )

    async def _wait_for_run_exit(
        self,
        decoder: codecs.IncrementalDecoder,
        output_queue: asyncio.Queue,
        pump_task: asyncio.Task,
    ) -> None:
        run_start = time.monotonic()
        timed_out = False
        try:
            try:
                returncode = await asyncio.wait_for(self.proc.wait(), timeout=RUN_TIMEOUT_SEC)
            except asyncio.TimeoutError:
                timed_out = True
                self._kill_process_group(signal.SIGKILL)
                returncode = await self.proc.wait()

            # Drain any trailing bytes written right before exit and flush decoder.
            await asyncio.sleep(0.02)
            remaining, _ = self._drain_master_fd()
            tail = decoder.decode(remaining, final=True)
            if tail:
                output_queue.put_nowait(tail)
            output_queue.put_nowait(None)
            await pump_task

            elapsed_ms = round((time.monotonic() - run_start) * 1000)
            if timed_out:
                await self.send_json(
                    {
                        "type": "output",
                        "data": f"\r\n\x1b[31mExecution timed out after {RUN_TIMEOUT_SEC}s.\x1b[0m\r\n",
                    }
                )
            else:
                color = "32" if returncode == 0 else "33"
                await self.send_json(
                    {
                        "type": "output",
                        "data": f"\r\n\x1b[{color}mProcess exited with code {returncode} ({elapsed_ms} ms)\x1b[0m\r\n",
                    }
                )

            await self.send_json(
                {
                    "type": "exit",
                    "code": returncode,
                    "phase": "run",
                    "elapsedMs": elapsed_ms,
                    "timedOut": timed_out,
                }
            )
        finally:
            if not pump_task.done():
                pump_task.cancel()
            self.proc = None
            self._cleanup_pty_and_temp()

    async def close(self) -> None:
        self.closed = True
        await self.stop_active("Connection closed")


async def handle_websocket(
    reader: asyncio.StreamReader, writer: asyncio.StreamWriter, headers: dict[str, str]
) -> None:
    key = headers.get("sec-websocket-key")
    if not key:
        writer.write(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
        await writer.drain()
        writer.close()
        return

    accept_bytes = hashlib.sha1((key + WS_MAGIC).encode("ascii")).digest()
    accept_token = base64.b64encode(accept_bytes).decode("ascii")
    response = (
        "HTTP/1.1 101 Switching Protocols\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        f"Sec-WebSocket-Accept: {accept_token}\r\n\r\n"
    )
    writer.write(response.encode("ascii"))
    await writer.drain()

    session = TerminalSession(writer)
    await session.send_json({"type": "system", "info": get_system_info()})

    fragment_buffer = bytearray()
    try:
        while True:
            frame = await read_ws_frame(reader)
            if frame is None:
                break
            opcode, fin, payload = frame

            if opcode == 0x8:  # Close
                async with session.send_lock:
                    try:
                        writer.write(build_ws_frame(0x8, b""))
                        await writer.drain()
                    except OSError:
                        pass
                break
            if opcode == 0x9:  # Ping
                await session.send_pong(payload)
                continue
            if opcode == 0xA:  # Pong
                continue

            if opcode in (0x1, 0x0):
                fragment_buffer.extend(payload)
                if not fin:
                    continue
                message_text = bytes(fragment_buffer).decode("utf-8", errors="replace")
                fragment_buffer.clear()
            else:
                continue

            try:
                msg = json.loads(message_text)
            except json.JSONDecodeError:
                continue

            msg_type = msg.get("type")
            if msg_type == "run":
                code = msg.get("code", "")
                cols = msg.get("cols", 80)
                rows = msg.get("rows", 24)
                await session.compile_and_run(code, cols=cols, rows=rows)
            elif msg_type == "stdin":
                session.write_stdin(msg.get("data", ""))
            elif msg_type == "resize":
                session._set_pty_size(msg.get("cols", 80), msg.get("rows", 24))
            elif msg_type == "stop":
                await session.stop_active("Stopped by user")
            elif msg_type == "signal":
                sig_name = msg.get("signal", "SIGINT")
                sig = signal.SIGINT if sig_name == "SIGINT" else signal.SIGTERM
                session._kill_process_group(sig)
    except (ConnectionError, OSError, asyncio.IncompleteReadError):
        pass
    finally:
        await session.close()
        try:
            writer.close()
        except Exception:
            pass


def build_http_response(status: str, content_type: str, body: bytes) -> bytes:
    headers = (
        f"HTTP/1.1 {status}\r\n"
        f"Content-Type: {content_type}\r\n"
        f"Content-Length: {len(body)}\r\n"
        "Cache-Control: no-store\r\n"
        "Connection: close\r\n\r\n"
    )
    return headers.encode("ascii") + body


async def handle_client(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    try:
        raw_head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=10.0)
    except Exception:
        writer.close()
        return

    lines = raw_head.decode("iso-8859-1", errors="replace").split("\r\n")
    request_line = lines[0].split(" ")
    if len(request_line) < 2:
        writer.close()
        return

    method, raw_path = request_line[0].upper(), request_line[1]
    path_only = raw_path.split("?", 1)[0]

    headers = {}
    for line in lines[1:]:
        if ":" in line:
            k, v = line.split(":", 1)
            headers[k.strip().lower()] = v.strip()

    if path_only == "/ws" and headers.get("upgrade", "").lower() == "websocket":
        await handle_websocket(reader, writer, headers)
        return

    if method != "GET":
        writer.write(build_http_response("405 Method Not Allowed", "text/plain", b"Method Not Allowed"))
        await writer.drain()
        writer.close()
        return

    if path_only == "/api/system":
        payload = json.dumps(get_system_info()).encode("utf-8")
        writer.write(build_http_response("200 OK", "application/json; charset=utf-8", payload))
        await writer.drain()
        writer.close()
        return

    rel_path = "index.html" if path_only == "/" else path_only.lstrip("/")
    target = (PUBLIC_DIR / rel_path).resolve()

    if not str(target).startswith(str(PUBLIC_DIR.resolve())) or not target.is_file():
        writer.write(build_http_response("404 Not Found", "text/plain", b"Not Found"))
        await writer.drain()
        writer.close()
        return

    mime_type, _ = mimetypes.guess_type(str(target))
    if not mime_type:
        mime_type = "application/octet-stream"
    if mime_type.startswith("text/") or mime_type in ("application/javascript", "application/json"):
        mime_type += "; charset=utf-8"

    body = target.read_bytes()
    writer.write(build_http_response("200 OK", mime_type, body))
    await writer.drain()
    writer.close()


async def main() -> None:
    server = await asyncio.start_server(handle_client, HOST, PORT)
    info = get_system_info()
    print(f"C Local Terminal IDE running at http://{HOST}:{PORT}")
    print(f"Attached CPU : {info['cpuModel']} ({info['cores']} cores, {info['arch']})")
    print(f"Local GCC    : {info['gccVersion']}")
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("\nServer stopped.")
