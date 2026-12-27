import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;

/**
 * Local C Terminal IDE Server (Java).
 * - Serves the static browser UI from ./public
 * - Delegates lesson content, system info, and challenge checks to Python (lesson_service.py)
 * - Delegates C compilation and native PTY/pipe execution to C (c_runner / c_runner.exe)
 */
public class Server {
    private static final String WS_MAGIC = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    private static final int MAX_CODE_BYTES = 256 * 1024;
    private static final int RUN_TIMEOUT_SEC = 300;
    private static final boolean IS_WINDOWS = System.getProperty("os.name", "")
            .toLowerCase().contains("win");

    private static final Path ROOT_DIR = Path.of("").toAbsolutePath().normalize();
    private static final Path PUBLIC_DIR = ROOT_DIR.resolve("public").normalize();
    private static final Path RUNNER_SRC = ROOT_DIR.resolve("c_runner.c");
    private static final Path RUNNER_BIN = ROOT_DIR.resolve(IS_WINDOWS ? "c_runner.exe" : "c_runner");
    private static final Path LESSON_PY = ROOT_DIR.resolve("lesson_service.py");
    private static final String[] PYTHON_CMD = detectPythonCommand();

    public static void main(String[] args) throws Exception {
        ensureRunnerCompiled();

        String host = envOr("HOST", "127.0.0.1");
        int port = Integer.parseInt(envOr("PORT", "3000"));

        String sysJson = runPythonService("--system", null);
        Map<String, Object> info = MiniJson.parseObject(sysJson);

        try (ServerSocket server = new ServerSocket(port, 64, InetAddress.getByName(host))) {
            System.out.println("C Local Terminal IDE running at http://" + host + ":" + port);
            System.out.println("Server       : Java " + Runtime.version());
            System.out.println("PTY Runner   : " + RUNNER_BIN.getFileName() + " (compiled C)");
            System.out.println("Lesson/Grader: " + LESSON_PY.getFileName() + " (" + info.getOrDefault("pythonVersion", "Python") + ")");
            System.out.println("Attached CPU : " + info.getOrDefault("cpuModel", "Unknown")
                    + " (" + info.getOrDefault("cores", "?") + " cores, " + info.getOrDefault("arch", "?") + ")");
            System.out.println("Local GCC    : " + info.getOrDefault("gccVersion", "Unknown"));

            while (true) {
                Socket client = server.accept();
                Thread.startVirtualThread(() -> handleConnection(client));
            }
        }
    }

    private static String envOr(String name, String fallback) {
        String val = System.getenv(name);
        return (val == null || val.isBlank()) ? fallback : val.trim();
    }

    private static String[] detectPythonCommand() {
        String[][] candidates = IS_WINDOWS
                ? new String[][]{{"python"}, {"py", "-3"}, {"python3"}}
                : new String[][]{{"python3"}, {"python"}};
        for (String[] cand : candidates) {
            try {
                List<String> cmd = new ArrayList<>(List.of(cand));
                cmd.add("--version");
                Process p = new ProcessBuilder(cmd).redirectErrorStream(true).start();
                String out = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8).trim();
                if (p.waitFor(3, TimeUnit.SECONDS) && p.exitValue() == 0 && out.startsWith("Python ")) {
                    return cand;
                }
            } catch (Exception ignored) {
            }
        }
        return new String[]{IS_WINDOWS ? "python" : "python3"};
    }

    private static void ensureRunnerCompiled() throws IOException, InterruptedException {
        boolean needsBuild = IS_WINDOWS
                ? !Files.isRegularFile(RUNNER_BIN)
                : !Files.isExecutable(RUNNER_BIN);
        if (!needsBuild && Files.exists(RUNNER_SRC)) {
            needsBuild = Files.getLastModifiedTime(RUNNER_SRC).toMillis()
                    > Files.getLastModifiedTime(RUNNER_BIN).toMillis();
        }
        if (!needsBuild) return;

        Process proc = new ProcessBuilder(
                "gcc", "-Wall", "-Wextra", "-O2", RUNNER_SRC.toString(), "-o", RUNNER_BIN.toString())
                .inheritIO()
                .start();
        int code = proc.waitFor();
        if (code != 0) {
            throw new IllegalStateException("Failed to compile c_runner.c (exit " + code + ")");
        }
    }

    private static String runPythonService(String flag, String stdinJson) {
        try {
            List<String> cmd = new ArrayList<>(List.of(PYTHON_CMD));
            cmd.add(LESSON_PY.toString());
            cmd.add(flag);
            ProcessBuilder pb = new ProcessBuilder(cmd);
            pb.directory(ROOT_DIR.toFile());
            Process proc = pb.start();

            if (stdinJson != null) {
                try (OutputStream os = proc.getOutputStream()) {
                    os.write(stdinJson.getBytes(StandardCharsets.UTF_8));
                }
            } else {
                proc.getOutputStream().close();
            }

            byte[] out = proc.getInputStream().readAllBytes();
            proc.waitFor(10, TimeUnit.SECONDS);
            return new String(out, StandardCharsets.UTF_8).trim();
        } catch (Exception e) {
            return "{\"error\":" + MiniJson.quote(e.getMessage() == null ? "Python error" : e.getMessage()) + "}";
        }
    }

    private static void handleConnection(Socket socket) {
        try (socket) {
            InputStream in = socket.getInputStream();
            OutputStream out = socket.getOutputStream();

            String head = readHttpHead(in);
            if (head == null || head.isEmpty()) return;

            String[] lines = head.split("\r\n");
            String[] reqParts = lines[0].split(" ");
            if (reqParts.length < 2) return;

            String method = reqParts[0].toUpperCase();
            String pathOnly = reqParts[1].split("\\?", 2)[0];

            Map<String, String> headers = new HashMap<>();
            for (int i = 1; i < lines.length; i++) {
                int colon = lines[i].indexOf(':');
                if (colon > 0) {
                    String k = lines[i].substring(0, colon).trim().toLowerCase();
                    String v = lines[i].substring(colon + 1).trim();
                    headers.put(k, v);
                }
            }

            if ("/ws".equals(pathOnly) && "websocket".equalsIgnoreCase(headers.get("upgrade"))) {
                handleWebSocket(socket, in, out, headers);
                return;
            }

            if ("POST".equals(method) && "/api/check".equals(pathOnly)) {
                int contentLen = Integer.parseInt(headers.getOrDefault("content-length", "0"));
                if (contentLen < 0 || contentLen > MAX_CODE_BYTES) {
                    sendHttp(out, "400 Bad Request", "application/json; charset=utf-8",
                            "{\"ok\":false,\"message\":\"Invalid payload size\"}".getBytes(StandardCharsets.UTF_8));
                    return;
                }
                byte[] body = new DataInputStream(in).readNBytes(contentLen);
                String resultJson = runPythonService("--check", new String(body, StandardCharsets.UTF_8));
                sendHttp(out, "200 OK", "application/json; charset=utf-8", resultJson.getBytes(StandardCharsets.UTF_8));
                return;
            }

            if (!"GET".equals(method)) {
                sendHttp(out, "405 Method Not Allowed", "text/plain; charset=utf-8",
                        "Method Not Allowed".getBytes(StandardCharsets.UTF_8));
                return;
            }

            if ("/api/system".equals(pathOnly)) {
                String json = runPythonService("--system", null);
                sendHttp(out, "200 OK", "application/json; charset=utf-8", json.getBytes(StandardCharsets.UTF_8));
                return;
            }

            if ("/api/lessons".equals(pathOnly)) {
                String json = runPythonService("--lessons", null);
                sendHttp(out, "200 OK", "application/json; charset=utf-8", json.getBytes(StandardCharsets.UTF_8));
                return;
            }

            if ("/api/problems".equals(pathOnly)) {
                String json = runPythonService("--problems", null);
                sendHttp(out, "200 OK", "application/json; charset=utf-8", json.getBytes(StandardCharsets.UTF_8));
                return;
            }

            String relPath = "/".equals(pathOnly) ? "index.html" : pathOnly.replaceFirst("^/+", "");
            Path target = PUBLIC_DIR.resolve(relPath).normalize();
            if (!target.startsWith(PUBLIC_DIR) || !Files.isRegularFile(target)) {
                sendHttp(out, "404 Not Found", "text/plain; charset=utf-8",
                        "Not Found".getBytes(StandardCharsets.UTF_8));
                return;
            }

            byte[] fileBytes = Files.readAllBytes(target);
            sendHttp(out, "200 OK", guessMimeType(target), fileBytes);
        } catch (IOException ignored) {
        }
    }

    private static String readHttpHead(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int prev3 = 0, prev2 = 0, prev1 = 0;
        while (buf.size() < 16384) {
            int b = in.read();
            if (b == -1) return null;
            buf.write(b);
            if (prev3 == '\r' && prev2 == '\n' && prev1 == '\r' && b == '\n') {
                byte[] all = buf.toByteArray();
                return new String(all, 0, all.length - 4, StandardCharsets.ISO_8859_1);
            }
            prev3 = prev2;
            prev2 = prev1;
            prev1 = b;
        }
        return null;
    }

    private static void sendHttp(OutputStream out, String status, String contentType, byte[] body) throws IOException {
        String header = "HTTP/1.1 " + status + "\r\n"
                + "Content-Type: " + contentType + "\r\n"
                + "Content-Length: " + body.length + "\r\n"
                + "Cache-Control: no-store\r\n"
                + "Connection: close\r\n\r\n";
        out.write(header.getBytes(StandardCharsets.US_ASCII));
        out.write(body);
        out.flush();
    }

    private static String guessMimeType(Path file) {
        String name = file.getFileName().toString().toLowerCase();
        if (name.endsWith(".html")) return "text/html; charset=utf-8";
        if (name.endsWith(".css")) return "text/css; charset=utf-8";
        if (name.endsWith(".js")) return "application/javascript; charset=utf-8";
        if (name.endsWith(".json")) return "application/json; charset=utf-8";
        return "application/octet-stream";
    }

    private static void handleWebSocket(Socket socket, InputStream in, OutputStream out, Map<String, String> headers) {
        String key = headers.get("sec-websocket-key");
        if (key == null || key.isEmpty()) return;

        try {
            byte[] sha1 = MessageDigest.getInstance("SHA-1")
                    .digest((key + WS_MAGIC).getBytes(StandardCharsets.US_ASCII));
            String accept = Base64.getEncoder().encodeToString(sha1);
            String handshake = "HTTP/1.1 101 Switching Protocols\r\n"
                    + "Upgrade: websocket\r\n"
                    + "Connection: Upgrade\r\n"
                    + "Sec-WebSocket-Accept: " + accept + "\r\n\r\n";
            out.write(handshake.getBytes(StandardCharsets.US_ASCII));
            out.flush();
        } catch (Exception e) {
            return;
        }

        TerminalSession session = new TerminalSession(out);
        session.sendRawJson("{\"type\":\"system\",\"info\":" + runPythonService("--system", null) + "}");

        DataInputStream dataIn = new DataInputStream(in);
        ByteArrayOutputStream fragmentBuf = new ByteArrayOutputStream();

        try {
            while (!socket.isClosed()) {
                WsFrame frame = readWsFrame(dataIn);
                if (frame == null) break;

                if (frame.opcode == 0x8) {
                    session.sendFrame(0x8, new byte[0]);
                    break;
                }
                if (frame.opcode == 0x9) {
                    session.sendFrame(0xA, frame.payload);
                    continue;
                }
                if (frame.opcode == 0xA) {
                    continue;
                }

                if (frame.opcode == 0x1 || frame.opcode == 0x0) {
                    fragmentBuf.write(frame.payload);
                    if (!frame.fin) continue;
                    String text = fragmentBuf.toString(StandardCharsets.UTF_8);
                    fragmentBuf.reset();

                    Map<String, Object> msg = MiniJson.parseObject(text);
                    String type = asString(msg.get("type"), "");
                    switch (type) {
                        case "run" -> session.compileAndRun(
                                asString(msg.get("code"), ""),
                                asInt(msg.get("cols"), 80),
                                asInt(msg.get("rows"), 24));
                        case "stdin" -> session.writeStdin(asString(msg.get("data"), ""));
                        case "stop" -> session.stopActive("Stopped by user");
                        default -> {
                        }
                    }
                }
            }
        } catch (IOException ignored) {
        } finally {
            session.close();
        }
    }

    private static WsFrame readWsFrame(DataInputStream in) throws IOException {
        int b1, b2;
        try {
            b1 = in.readUnsignedByte();
            b2 = in.readUnsignedByte();
        } catch (EOFException e) {
            return null;
        }

        boolean fin = (b1 & 0x80) != 0;
        int opcode = b1 & 0x0F;
        boolean masked = (b2 & 0x80) != 0;
        long len = b2 & 0x7F;

        if (len == 126) {
            len = in.readUnsignedShort();
        } else if (len == 127) {
            len = in.readLong();
        }
        if (len < 0 || len > 4 * 1024 * 1024) {
            throw new IOException("Invalid frame length");
        }

        byte[] mask = masked ? in.readNBytes(4) : new byte[0];
        byte[] payload = in.readNBytes((int) len);
        if (payload.length != len) return null;

        if (masked) {
            for (int i = 0; i < payload.length; i++) {
                payload[i] = (byte) (payload[i] ^ mask[i % 4]);
            }
        }
        return new WsFrame(opcode, fin, payload);
    }

    private static String asString(Object v, String def) {
        return v == null ? def : String.valueOf(v);
    }

    private static int asInt(Object v, int def) {
        if (v instanceof Number n) return n.intValue();
        try {
            return v == null ? def : Integer.parseInt(String.valueOf(v));
        } catch (NumberFormatException e) {
            return def;
        }
    }

    private record WsFrame(int opcode, boolean fin, byte[] payload) {}

    /** Manages one WebSocket client's active ./c_runner process. */
    private static final class TerminalSession {
        private final OutputStream wsOut;
        private final Object writeLock = new Object();
        private volatile boolean closed = false;

        private Process activeProc;
        private OutputStream procStdin;
        private Path tempDir;
        private Thread waiterThread;

        TerminalSession(OutputStream wsOut) {
            this.wsOut = wsOut;
        }

        void sendFrame(int opcode, byte[] payload) {
            if (closed && opcode != 0x8) return;
            synchronized (writeLock) {
                try {
                    ByteArrayOutputStream frame = new ByteArrayOutputStream();
                    frame.write(0x80 | (opcode & 0x0F));
                    int len = payload.length;
                    if (len < 126) {
                        frame.write(len);
                    } else if (len < 65536) {
                        frame.write(126);
                        frame.write((len >> 8) & 0xFF);
                        frame.write(len & 0xFF);
                    } else {
                        frame.write(127);
                        for (int shift = 56; shift >= 0; shift -= 8) {
                            frame.write((int) (((long) len >>> shift) & 0xFF));
                        }
                    }
                    frame.write(payload);
                    wsOut.write(frame.toByteArray());
                    wsOut.flush();
                } catch (IOException e) {
                    closed = true;
                }
            }
        }

        void sendRawJson(String json) {
            sendFrame(0x1, json.getBytes(StandardCharsets.UTF_8));
        }

        synchronized void compileAndRun(String code, int cols, int rows) {
            stopActive("Restarted for new run");

            if (code.getBytes(StandardCharsets.UTF_8).length > MAX_CODE_BYTES) {
                sendRawJson("{\"type\":\"error\",\"message\":\"Source file exceeds 256 KB limit.\"}");
                return;
            }

            try {
                tempDir = Files.createTempDirectory("c_ide_");
                Path srcPath = tempDir.resolve("main.c");
                Path binPath = tempDir.resolve(IS_WINDOWS ? "main.exe" : "main");
                Files.writeString(srcPath, code, StandardCharsets.UTF_8);

                Process proc = new ProcessBuilder(
                        RUNNER_BIN.toString(),
                        srcPath.toString(),
                        binPath.toString(),
                        String.valueOf(cols),
                        String.valueOf(rows))
                        .directory(tempDir.toFile())
                        .start();

                activeProc = proc;
                procStdin = proc.getOutputStream();

                final String[] exitPhase = {"run"};
                final int[] exitCode = {0};
                final long[] elapsedMs = {0};

                Thread stdoutPump = Thread.startVirtualThread(() -> {
                    try (InputStreamReader reader = new InputStreamReader(
                            proc.getInputStream(), StandardCharsets.UTF_8)) {
                        char[] buf = new char[4096];
                        int n;
                        while ((n = reader.read(buf)) != -1) {
                            String chunk = new String(buf, 0, n);
                            sendRawJson("{\"type\":\"output\",\"data\":" + MiniJson.quote(chunk) + "}");
                        }
                    } catch (IOException ignored) {
                    }
                });

                Thread stderrPump = Thread.startVirtualThread(() -> {
                    try (InputStreamReader reader = new InputStreamReader(
                            proc.getErrorStream(), StandardCharsets.UTF_8)) {
                        StringBuilder line = new StringBuilder();
                        int ch;
                        while ((ch = reader.read()) != -1) {
                            if (ch == '\n') {
                                String statusLine = line.toString().trim();
                                line.setLength(0);
                                handleRunnerStatus(statusLine, exitPhase, exitCode, elapsedMs);
                            } else if (ch != '\r') {
                                line.append((char) ch);
                            }
                        }
                        if (!line.isEmpty()) {
                            handleRunnerStatus(line.toString().trim(), exitPhase, exitCode, elapsedMs);
                        }
                    } catch (IOException ignored) {
                    }
                });

                Path workDir = tempDir;
                waiterThread = Thread.startVirtualThread(() -> {
                    boolean timedOut = false;
                    try {
                        boolean finished = proc.waitFor(RUN_TIMEOUT_SEC, TimeUnit.SECONDS);
                        if (!finished) {
                            timedOut = true;
                            proc.destroy();
                            if (!proc.waitFor(1, TimeUnit.SECONDS)) {
                                proc.destroyForcibly();
                                proc.waitFor();
                            }
                        }
                        stdoutPump.join(2000);
                        stderrPump.join(2000);
                    } catch (InterruptedException ignored) {
                        Thread.currentThread().interrupt();
                    } finally {
                        if (timedOut) {
                            sendRawJson("{\"type\":\"output\",\"data\":"
                                    + MiniJson.quote("\r\n\u001b[31mExecution timed out.\u001b[0m\r\n") + "}");
                        }
                        sendRawJson("{\"type\":\"exit\",\"code\":" + exitCode[0]
                                + ",\"phase\":" + MiniJson.quote(exitPhase[0])
                                + ",\"elapsedMs\":" + elapsedMs[0]
                                + ",\"timedOut\":" + timedOut + "}");
                        deleteTree(workDir);
                    }
                });
            } catch (IOException e) {
                sendRawJson("{\"type\":\"error\",\"message\":"
                        + MiniJson.quote("Failed to start c_runner: " + e.getMessage()) + "}");
                deleteTree(tempDir);
                tempDir = null;
            }
        }

        private void handleRunnerStatus(String line, String[] exitPhase, int[] exitCode, long[] elapsedMs) {
            if ("STATUS:COMPILING".equals(line)) {
                sendRawJson("{\"type\":\"status\",\"state\":\"compiling\",\"message\":\"Compiling main.c with local gcc...\"}");
            } else if (line.startsWith("STATUS:RUNNING:")) {
                String ms = line.substring("STATUS:RUNNING:".length());
                sendRawJson("{\"type\":\"status\",\"state\":\"running\",\"message\":\"Running on local processor\",\"compileMs\":" + ms + "}");
            } else if (line.startsWith("EXIT:")) {
                String[] parts = line.split(":", 4);
                if (parts.length == 4) {
                    exitPhase[0] = parts[1];
                    exitCode[0] = parseIntOr(parts[2], -1);
                    elapsedMs[0] = parseLongOr(parts[3], 0L);
                }
            }
        }

        synchronized void writeStdin(String data) {
            if (procStdin == null || activeProc == null || !activeProc.isAlive()) return;
            try {
                procStdin.write(data.getBytes(StandardCharsets.UTF_8));
                procStdin.flush();
            } catch (IOException ignored) {
            }
        }

        synchronized void stopActive(String reason) {
            if (activeProc != null && activeProc.isAlive()) {
                activeProc.destroy();
                try {
                    if (!activeProc.waitFor(1, TimeUnit.SECONDS)) {
                        activeProc.destroyForcibly();
                        activeProc.waitFor(1, TimeUnit.SECONDS);
                    }
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
                if (waiterThread != null) {
                    try {
                        waiterThread.join(2000);
                    } catch (InterruptedException ignored) {
                        Thread.currentThread().interrupt();
                    }
                }
                sendRawJson("{\"type\":\"status\",\"state\":\"stopped\",\"message\":"
                        + MiniJson.quote(reason) + "}");
            }
            activeProc = null;
            procStdin = null;
            waiterThread = null;
            deleteTree(tempDir);
            tempDir = null;
        }

        void close() {
            closed = true;
            stopActive("Connection closed");
        }

        private static void deleteTree(Path dir) {
            if (dir == null || !Files.exists(dir)) return;
            for (int attempt = 0; attempt < 2; attempt++) {
                try (var walk = Files.walk(dir)) {
                    walk.sorted(Comparator.reverseOrder()).forEach(p -> {
                        try {
                            Files.deleteIfExists(p);
                        } catch (IOException ignored) {
                        }
                    });
                } catch (IOException ignored) {
                }
                if (!Files.exists(dir)) return;
                try {
                    Thread.sleep(50);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                    return;
                }
            }
        }

        private static int parseIntOr(String s, int def) {
            try {
                return Integer.parseInt(s);
            } catch (NumberFormatException e) {
                return def;
            }
        }

        private static long parseLongOr(String s, long def) {
            try {
                return Long.parseLong(s);
            } catch (NumberFormatException e) {
                return def;
            }
        }
    }

    /** Small zero-dependency JSON parser/encoder for flat control messages. */
    private static final class MiniJson {
        private final String src;
        private int pos;

        private MiniJson(String src) {
            this.src = src;
        }

        static String quote(String s) {
            if (s == null) return "null";
            StringBuilder sb = new StringBuilder(s.length() + 8);
            sb.append('"');
            for (int i = 0; i < s.length(); i++) {
                char c = s.charAt(i);
                switch (c) {
                    case '"' -> sb.append("\\\"");
                    case '\\' -> sb.append("\\\\");
                    case '\b' -> sb.append("\\b");
                    case '\f' -> sb.append("\\f");
                    case '\n' -> sb.append("\\n");
                    case '\r' -> sb.append("\\r");
                    case '\t' -> sb.append("\\t");
                    default -> {
                        if (c < 0x20) {
                            sb.append(String.format("\\u%04x", (int) c));
                        } else {
                            sb.append(c);
                        }
                    }
                }
            }
            sb.append('"');
            return sb.toString();
        }

        static Map<String, Object> parseObject(String json) {
            Map<String, Object> map = new HashMap<>();
            if (json == null || json.isBlank()) return map;
            MiniJson p = new MiniJson(json);
            p.skipWs();
            if (p.peek() != '{') return map;
            p.pos++;
            p.skipWs();
            if (p.peek() == '}') return map;

            while (p.pos < p.src.length()) {
                p.skipWs();
                String key = p.readString();
                p.skipWs();
                if (p.peek() == ':') p.pos++;
                p.skipWs();
                Object val = p.readValue();
                map.put(key, val);
                p.skipWs();
                char next = p.peek();
                if (next == ',') {
                    p.pos++;
                } else {
                    break;
                }
            }
            return map;
        }

        private void skipWs() {
            while (pos < src.length() && Character.isWhitespace(src.charAt(pos))) pos++;
        }

        private char peek() {
            return pos < src.length() ? src.charAt(pos) : '\0';
        }

        private Object readValue() {
            char c = peek();
            if (c == '"') return readString();
            if (c == 't') {
                pos += 4;
                return Boolean.TRUE;
            }
            if (c == 'f') {
                pos += 5;
                return Boolean.FALSE;
            }
            if (c == 'n') {
                pos += 4;
                return null;
            }
            int start = pos;
            while (pos < src.length()) {
                char ch = src.charAt(pos);
                if (ch == ',' || ch == '}' || ch == ']' || Character.isWhitespace(ch)) break;
                pos++;
            }
            String raw = src.substring(start, pos);
            if (raw.contains(".")) return Double.parseDouble(raw);
            try {
                return Long.parseLong(raw);
            } catch (NumberFormatException e) {
                return raw;
            }
        }

        private String readString() {
            if (peek() != '"') return "";
            pos++;
            StringBuilder sb = new StringBuilder();
            while (pos < src.length()) {
                char c = src.charAt(pos++);
                if (c == '"') break;
                if (c == '\\' && pos < src.length()) {
                    char esc = src.charAt(pos++);
                    switch (esc) {
                        case '"', '\\', '/' -> sb.append(esc);
                        case 'b' -> sb.append('\b');
                        case 'f' -> sb.append('\f');
                        case 'n' -> sb.append('\n');
                        case 'r' -> sb.append('\r');
                        case 't' -> sb.append('\t');
                        case 'u' -> {
                            if (pos + 4 <= src.length()) {
                                sb.append((char) Integer.parseInt(src.substring(pos, pos + 4), 16));
                                pos += 4;
                            }
                        }
                        default -> sb.append(esc);
                    }
                } else {
                    sb.append(c);
                }
            }
            return sb.toString();
        }
    }
}
