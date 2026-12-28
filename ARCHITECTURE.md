# Local C Terminal IDE — Architecture & Function Reference

This project implements a browser-based C IDE and interactive terminal with chapter-based C lessons and practice problems, written in **Java**, **C**, **Python**, and a thin **HTML/CSS/JS** browser frontend. It runs on Linux and on Windows (no WSL). The two differ mostly inside `c_runner.c`: see [Linux and Windows differences](#linux-and-windows-differences).

The history of updates is in [changes.md](changes.md).

---

## 1. System Architecture Diagram

```mermaid
flowchart LR
    subgraph Browser["Browser Client (public/)"]
        HTML["index.html (Pages & Controls)"]
        CSS["style.css (Theme & Mobile Responsive)"]
        JS["app.js (AnsiTerminal, Editor, Mobile IME, WS Client)"]
        PAGES["pages.js (Routing, Chapters, Panels, Problems)"]
        HTML --> PAGES
        HTML --> JS
        PAGES -->|"editor, terminal, runCode()"| JS
        CSS --> HTML
    end

    subgraph JavaServer["Server.java (HTTP + WebSocket Server)"]
        HTTP["handleConnection() / sendHttp()"]
        WS["handleWebSocket() / TerminalSession"]
        JSON["MiniJson"]
        WS --> JSON
    end

    subgraph PythonSvc["lesson_service.py (Python 3)"]
        SYS["get_system_info()"]
        LES["CHAPTERS, PRACTICE_CHALLENGE & SAMPLES"]
        PROB["get_folder_problems()"]
        CHK["evaluate_challenge()"]
    end

    subgraph CRunner["c_runner.c -> c_runner (Linux) or c_runner.exe (Windows)"]
        COMP["compile_c_source() / compile_c_source_win()"]
        RUN["run_binary_in_pty() / run_binary_win()"]
        SIG["Stop: handle_stop_signal() / Job Object"]
    end

    subgraph LocalOS["Laptop OS & Processor"]
        GCC["gcc -Wall -Wextra -O2 -lm"]
        HW["CPU & RAM: /proc (Linux), registry + Win32 (Windows)"]
        BIN["Compiled main (Linux) or main.exe (Windows)"]
    end

    HTML -->|"HTTP GET /, /style.css, /app.js, /pages.js"| HTTP
    PAGES -->|"HTTP GET /api/lessons, /api/problems"| HTTP
    PAGES -->|"HTTP POST /api/check"| HTTP
    JS <-->|"WebSocket /ws (run, stdin, stop / system, status, output, exit)"| WS

    HTTP -->|"lesson_service.py --system / --lessons / --problems / --check"| PythonSvc
    WS -->|"lesson_service.py --system"| SYS
    SYS --> HW

    WS -->|"ProcessBuilder: runner, main.c, output, cols, rows"| CRunner
    WS -->|"stdin pipe -> child stdin"| RUN
    RUN -->|"stdout pipe -> WS output"| WS
    CRunner -->|"stderr STATUS / EXIT lines"| WS

    COMP -->|"Linux: fork + execlp. Windows: CreateProcessA"| GCC
    RUN -->|"Linux: PTY. Windows: pipes + Job Object"| BIN
    SIG -->|"kills the running program"| BIN
```

---

## 2. Compile, Interactive PTY & Challenge Sequence

```mermaid
sequenceDiagram
    participant U as Browser UI
    participant J as Server.java
    participant P as lesson_service.py
    participant C as c_runner Binary
    participant G as gcc and main

    Note over J,G: Linux shown. On Windows the binaries end in .exe and pipes replace the PTY (see 3.2)

    U->>J: GET /api/lessons
    J->>P: python3 lesson_service.py --lessons
    P-->>J: JSON (samples + chapters + challenge)
    J-->>U: 200 OK JSON

    U->>J: GET /api/problems
    J->>P: python3 lesson_service.py --problems
    P-->>J: JSON (raw files from problems/)
    J-->>U: 200 OK JSON

    U->>J: WebSocket Upgrade /ws
    J->>P: python3 lesson_service.py --system
    P-->>J: CPU / RAM / GCC / Java / Python JSON
    J-->>U: {"type":"system","info":...}

    U->>J: {"type":"run","code":...,"cols":80,"rows":24}
    J->>C: Start ./c_runner main.c main cols rows
    C-->>J: stderr: STATUS:COMPILING
    J-->>U: {"type":"status","state":"compiling"}
    C->>G: fork + execlp("gcc", ..., "-lm")
    G-->>C: Compiler diagnostics -> stdout
    C-->>J: stdout stream -> {"type":"output"} -> U

    alt Compilation succeeded
        C->>G: posix_openpt() + fork() + execl("./main")
        C-->>J: stderr: STATUS:RUNNING:compileMs
        J-->>U: {"type":"status","state":"running"}
        U->>J: {"type":"stdin","data":"Xavier\r"}
        J->>C: write to c_runner stdin pipe
        C->>G: poll() -> write to PTY master_fd
        G-->>C: printf output -> PTY -> stdout
        C-->>J: stdout stream -> {"type":"output"} -> U
        G-->>C: process exits
        C-->>J: stderr: EXIT:run:code:elapsedMs
        J-->>U: {"type":"exit","code":...,"phase":"run"}
    else Compilation failed
        C-->>J: stderr: EXIT:compile:rc:compileMs
        J-->>U: {"type":"exit","code":rc,"phase":"compile"}
    end

    U->>J: POST /api/check {"output":..., "exitCode":0}
    J->>P: python3 lesson_service.py --check
    P-->>J: {"ok":true/false, "message":...}
    J-->>U: 200 OK JSON
```

---

## 3. File-by-File Function & Symbol Reference

### 3.1 [Server.java](Server.java) (Java HTTP & WebSocket Server)

Top-level constants: `WS_MAGIC`, `MAX_CODE_BYTES` (`262144`), `RUN_TIMEOUT_SEC` (`300`), `IS_WINDOWS`, `ROOT_DIR`, `PUBLIC_DIR`, `RUNNER_SRC`, `RUNNER_BIN` (`c_runner`, or `c_runner.exe` on Windows), `LESSON_PY`, `PYTHON_CMD`.

#### `Server` methods
| Symbol | Signature / Role |
| :--- | :--- |
| `main` | `main(String[] args)` — Ensures `c_runner` is compiled, queries `--system`, opens `ServerSocket` on `HOST:PORT`, and spawns a virtual thread per accepted socket. |
| `envOr` | `envOr(String name, String fallback)` — Reads an environment variable with a default fallback. |
| `detectPythonCommand` | `detectPythonCommand()` — Picks a working Python at startup: tries `python`, `py -3`, `python3` on Windows, and `python3`, `python` elsewhere. |
| `ensureRunnerCompiled` | `ensureRunnerCompiled()` — Compiles `c_runner.c` into `c_runner` (`c_runner.exe` on Windows) with `gcc -Wall -Wextra -O2` if missing or older than the source. |
| `runPythonService` | `runPythonService(String flag, String stdinJson)` — Runs `lesson_service.py <flag>` with `PYTHON_CMD`, optionally pipes JSON to stdin, and returns stdout. |
| `handleConnection` | `handleConnection(Socket socket)` — Parses HTTP request line/headers and routes `/ws` upgrades, `POST /api/check`, `GET /api/system`, `GET /api/lessons`, `GET /api/problems`, and static files under `public/`. |
| `readHttpHead` | `readHttpHead(InputStream in)` — Reads raw HTTP header bytes up to `\r\n\r\n` without buffering ahead into WebSocket or POST body bytes. |
| `sendHttp` | `sendHttp(OutputStream out, String status, String contentType, byte[] body)` — Writes an HTTP/1.1 response with `Cache-Control: no-store`. |
| `guessMimeType` | `guessMimeType(Path file)` — Maps `.html`, `.css`, `.js`, `.json` extensions to UTF-8 MIME types. |
| `handleWebSocket` | `handleWebSocket(Socket socket, InputStream in, OutputStream out, Map<String, String> headers)` — Completes RFC 6455 SHA-1 handshake, pushes initial `system` payload, and dispatches `run`, `stdin`, and `stop` messages. |
| `readWsFrame` | `readWsFrame(DataInputStream in)` — Reads and unmasks an RFC 6455 client frame (`<126`, `126`, `127` payload lengths). |
| `asString` | `asString(Object v, String def)` — Safe object-to-string helper with default fallback. |
| `asInt` | `asInt(Object v, int def)` — Safe object-to-int parser with default fallback. |
| `WsFrame` | `record WsFrame(int opcode, boolean fin, byte[] payload)` — Holds one decoded WebSocket frame. |

#### `Server.TerminalSession` methods
| Symbol | Role |
| :--- | :--- |
| `TerminalSession(OutputStream wsOut)` | Associates a session with a client socket output stream and write lock. |
| `sendFrame(int opcode, byte[] payload)` | Thread-safe RFC 6455 frame encoder/writer synchronized via `writeLock`. |
| `sendRawJson(String json)` | Sends a UTF-8 JSON text frame (`opcode 0x1`). |
| `compileAndRun(String code, int cols, int rows)` | Stops any active run, writes `main.c` into a temp directory, launches `c_runner` with `main` (`main.exe` on Windows) as the output, starts `stdoutPump`, `stderrPump`, and `waiterThread` (with 300s timeout and temp cleanup). |
| `handleRunnerStatus(String line, ...)` | Parses `STATUS:COMPILING`, `STATUS:RUNNING:<ms>`, and `EXIT:<phase>:<code>:<ms>` lines from `c_runner` stderr. |
| `writeStdin(String data)` | Writes user terminal input bytes into `c_runner`'s stdin pipe. |
| `stopActive(String reason)` | Calls `destroy()` (`SIGTERM` on Linux, immediate termination on Windows), escalates to `destroyForcibly()` if needed, waits for cleanup, and emits `{"type":"status","state":"stopped"}`. |
| `close()` | Marks session closed and stops any active process when the WebSocket disconnects. |
| `deleteTree(Path dir)` | Recursively deletes temporary compile/run directories, retrying once after 50 ms for files still locked (Windows). |
| `parseIntOr` / `parseLongOr` | Safe numeric parsers for `EXIT` metadata fields. |

#### `Server.MiniJson` methods
| Symbol | Role |
| :--- | :--- |
| `MiniJson(String src)` | Initializes parser cursor over a JSON string. |
| `quote(String s)` | Escapes quotes, backslashes, and control characters (`\u00XX`) into a JSON string literal. |
| `parseObject(String json)` | Parses a flat JSON object string into `Map<String, Object>`. |
| `skipWs()` / `peek()` | Advances past whitespace and peeks the current character. |
| `readValue()` / `readString()` | Parses JSON strings (including `\uXXXX` escapes), booleans, `null`, and numbers. |

---

### 3.2 [c_runner.c](c_runner.c) (C Compiler & Program Runner)

One source file with two implementations: `#ifdef _WIN32` for Windows, `#else` for Linux. Both take the same arguments and report progress the same way, so `Server.java` reads them identically.

- **Build:** `gcc -Wall -Wextra -O2 c_runner.c -o c_runner` (on Windows, `-o c_runner.exe`).
- **Usage:** `c_runner <source.c> <output_bin> [cols] [rows]`.
- **Output:** compiler and program text on stdout; `STATUS:COMPILING`, `STATUS:RUNNING:<ms>` and `EXIT:<compile|run>:<code>:<ms>` lines on stderr.

#### Linux functions
| Function | Role |
| :--- | :--- |
| `handle_stop_signal(int sig)` | `SIGTERM` / `SIGINT` handler; sets `g_stop_requested = 1` and sends `kill(-g_child_pid, SIGKILL)` to terminate the active compiler or program process group. |
| `elapsed_ms_since(const struct timespec *start)` | Computes elapsed milliseconds using `CLOCK_MONOTONIC`. |
| `write_all(int fd, const char *buf, ssize_t len)` | Reliably writes a full buffer to a file descriptor, retrying on `EINTR`. |
| `drain_pty_to_stdout(int master_fd)` | Drains any remaining buffered PTY output after the child exits before closing `master_fd`. |
| `compile_c_source(const char *src_path, const char *bin_path, long *out_ms)` | Emits `STATUS:COMPILING`, forks `gcc -Wall -Wextra -O2 -fdiagnostics-color=always ... -lm` with GCC stderr merged into stdout, waits for completion, and returns exit status + elapsed ms. |
| `run_binary_in_pty(const char *bin_path, int cols, int rows, long compile_ms)` | Allocates a PTY (`posix_openpt`, `grantpt`, `unlockpt`, `ptsname`), sets `TIOCSWINSZ`, emits `STATUS:RUNNING`, forks the compiled binary with `setsid()` + `TIOCSCTTY`, bridges `STDIN_FILENO` <-> `master_fd` <-> `STDOUT_FILENO` via `poll()`, drains trailing output, and emits `EXIT:run:<code>:<ms>` on stderr. |
| `main(int argc, char *argv[])` | Installs `sigaction` handlers, runs `compile_c_source`, reports `EXIT:compile:...` on failure, and hands off to `run_binary_in_pty` on success. |

#### Windows functions
| Function | Role |
| :--- | :--- |
| `main(int argc, char *argv[])` | Sets stdin/stdout to binary mode, installs the console control handler, compiles, then runs. `cols` and `rows` are not used. |
| `compile_c_source_win(src_path, bin_path, out_ms)` | Writes a temporary `_win_unbuf.h` beside the source, runs `gcc` with `-include` on that header through `CreateProcessA`, forwards its messages, then deletes the header. |
| `run_binary_win(bin_path, compile_ms)` | Starts the program suspended, adds it to a Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`), resumes it, starts the input thread, forwards output, and reports the exit code. |
| `stdin_relay_thread(param)` | Reads typed input, echoes it, handles Backspace, sends a line on Enter, and handles `Ctrl+C` and `Ctrl+D`. |
| `console_ctrl_handler(ctrl_type)` | Ends the job on a Windows console control event. |
| `write_raw_stdout` / `write_normalized_stdout` | Locked write to stdout. The second also turns a lone `\n` into `\r\n` for the browser terminal. |
| `write_all_handle(h, buf, len)` | Writes a full buffer to the program's input pipe. |
| `elapsed_ms_since_qpc(start, freq)` | Elapsed milliseconds using `QueryPerformanceCounter`. |

### Linux and Windows differences

| | Linux | Windows |
| :--- | :--- | :--- |
| Program input and output | Virtual terminal (PTY) | Plain pipes |
| Typed text and Backspace | Shown and handled by the PTY | Shown and handled by `c_runner` |
| When input reaches the program | By line, or key by key if the program asks | By line, on Enter |
| `Ctrl+C` | Interrupts the program (`SIGINT`) | Ends the program (exit code 130) |
| `Ctrl+D` | Ends input when the line is empty | Closes the input pipe. A half-typed line is lost |
| Stop button | The runner gets `SIGTERM` and kills the program's process group | The runner is terminated and the Job Object kills the program. A `gcc` still compiling is not in the job |
| Terminal size | Set from `cols` and `rows` | Not used |
| Prompts without a newline | Appear because output goes to a terminal | Appear because `_win_unbuf.h` turns buffering off |
| Code missing `#include <stdio.h>` | Gets the usual `gcc` diagnostics | Compiles, because `_win_unbuf.h` already includes it |

---

### 3.3 [lesson_service.py](lesson_service.py) (Python Lessons, System Info & Grader)

CLI flags: `--system`, `--lessons`, `--problems`, `--check`. Meant to run on Python 3.8 or newer: `from __future__ import annotations` keeps the newer type hint syntax working on older versions.

| Symbol | Role |
| :--- | :--- |
| `SAMPLES` | Dictionary of starter C programs: `arithmetic`, `interactive`, `hello`, `benchmark`. |
| `ARITHMETIC_LESSON` | Arithmetic sections (`+`/`-`, `*`/`/` + `(double)` casting, `%`, precedence/`+=`/`++`) and the Practice Challenge. |
| `VARIABLE_DECLARATION` / `CHAPTERS` | Chapter -> part -> section structure shown on the Learn C page. An empty list means the content is not written yet. |
| `PRACTICE_CHALLENGE` | The built-in problem, taken from `ARITHMETIC_LESSON`. |
| `get_folder_problems()` | Returns the raw `.txt` / `.md` / `.json` files (max 256 KB each) from `problems/`. |
| `get_command_first_line(cmd)` | Runs a version command (`gcc --version`, `java -version`) and returns its first line. |
| `get_system_info()` | Collects CPU name and RAM (`/proc/cpuinfo` and `/proc/meminfo` on Linux; registry and `GlobalMemoryStatusEx` on Windows), core count, architecture, OS, and `gcc`, `java` and Python versions into a JSON-serializable dict. |
| `strip_ansi(text)` | Removes ANSI CSI escape codes from terminal output before grading. |
| `evaluate_challenge(output_text, exit_code)` | Validates the 6 Practice Challenge outputs (`Sum: 19`, `Difference: 11`, `Product: 60`, `Quotient: 3`, `Remainder: 3`, `Decimal: 3.75`) and returns targeted hints on mismatches. |
| `main()` | Parses `--system`, `--lessons`, `--problems`, or `--check` (reading JSON from stdin) and prints JSON to stdout. |

---

### 3.4 [public/app.js](public/app.js) (Browser Terminal, Editor & UI Client)

#### `AnsiTerminal` class
| Method | Role |
| :--- | :--- |
| `constructor(element)` | Stores container element, sets `maxLines = 2000`, and calls `reset()`. |
| `reset()` | Clears screen cell buffer, cursor (`row`, `col`), active SGR style, `pendingEsc`, and `composingText`. |
| `setComposingText(text)` | Stores uncommitted mobile IME composition preview text and schedules a redraw. |
| `setShowCursor(visible)` | Toggles cursor visibility when program runs or stops. |
| `write(text)` | Parses PTY text, `\r`, `\n`, `\x08` backspace, `\x07` bell, `\t`, and buffers split `\x1b[...` CSI sequences across chunks. |
| `newLine()` / `putChar(ch)` | Advances rows (trimming above `maxLines`) and writes styled character cells. |
| `handleCsi(seq)` | Applies ANSI SGR colors (`m`), erase line (`K`), clear screen (`2J`), and cursor home (`H`). |
| `scheduleRender()` / `render()` | Batches DOM updates with `requestAnimationFrame`, renders colored spans, IME composition underline, and cursor block, and scrolls to bottom. |
| `estimateSize()` | Estimates terminal `cols` and `rows` from container dimensions. |

#### Global UI & Input Functions
| Function | Role |
| :--- | :--- |
| `loadCodeIntoEditor(code)` | Sets `#editor` text, saves to `localStorage`, and refreshes gutter/cursor position. |
| `updateGutterAndCursor()` | Syncs line numbers in `#gutter` and updates `Ln X, Col Y` indicator. |
| `setRunState(nextState, label)` | Updates state pill, enables/disables `Stop`, `Ctrl+C`, `Ctrl+D`, and `#stdin-input`, and resets IME state when idle. |
| `sendWs(payload)` | JSON-encodes and sends a message if WebSocket is `OPEN`. |
| `renderSystemInfo(info)` | Displays CPU model, cores, architecture, RAM, GCC version, and stack label in `#system-label`. |
| `connectWebSocket()` | Connects to `/ws`, dispatches `system`/`status`/`output`/`error`/`exit` frames, and auto-reconnects after 1.5s. |
| `runCode()` | Opens the Terminal panel, clears terminal output, resets capture buffer, sends `{"type":"run", ...}`, and focuses `#term-input` on desktop pointers. |
| `resetTermInput()` | Resets hidden `#term-input` to sentinel space `" "` at index `1` so mobile IME backspace works even on an empty prompt. |
| `focusTerminalInput()` | Focuses `#term-input` on terminal click/tap (opening the soft keyboard on mobile) and scrolls terminal to bottom. |
| `flushPendingTermChars()` | Extracts typed text (or sentinel deletion -> `\x7f`) from `#term-input`, sends over WebSocket, and resets sentinel. |

---

### 3.5 [public/pages.js](public/pages.js) (Pages, Panels & Problem Input)

| Function | Role |
| :--- | :--- |
| `route()` | Hash routing: `#/`, `#/learn`, `#/learn/<chapter>/<part>`, `#/practice`, `#/practice/<id>`. |
| `loadContent()` | Fetches `/api/lessons` and `/api/problems`, then renders the current page. |
| `showPage(name)` / `enterWorkspace()` | Switch between the four pages and set the workspace back link and breadcrumb. |
| `renderChapters()` | Chapter bars with expandable part buttons. |
| `openSubtopic()` / `openProblem()` / `renderSection()` | Fill the left content column of the workspace. |
| `showPanel(key, maximize)` / `renderRail()` | Open, collapse and full-screen the IDE, Terminal and TestCases panels. |
| `renderTests(testCases, isChallenge)` | Test case list, or `Check Output` (`POST /api/check`) for the Practice Challenge. `Run test cases` is not connected yet. |
| `parseProblemSource()` / `parseProblemText()` / `normalizeProblem()` | Parse the text and JSON problem layouts. |
| `looksLikeJson(text)` | Decides whether pasted or `.txt` / `.md` content is JSON, so bracketed titles stay plain text. |
| `addUserProblems()` / `renderProblemList()` | Save browser-added problems to `localStorage` and list them with built-in and folder problems. |
| `loadFolderProblems()` | Parses the files returned by `/api/problems` and collects errors for unreadable ones. |
| `addFormCase()` / `downloadProblem()` | Add a test case row to the form; download a browser problem as JSON. |

---

### 3.6 [public/index.html](public/index.html), [public/style.css](public/style.css), & [README.md](README.md)

- **[index.html](public/index.html)**: Four pages (`#page-home`, `#page-learn`, `#page-practice`, `#page-workspace`). The workspace has `#content-pane`, `#resizer`, three `.side-panel`s (editor, terminal, test cases) and `#rail` (collapsed black bars).
- **[style.css](public/style.css)**: Light site theme (home, chapter and practice lists), dark tool panels, and a `@media (max-width: 900px)` stacked mobile layout.
- **[README.md](README.md)**: Quick overview, problem formats, one-command setup and `java Server.java` run instructions.
- **[changes.md](changes.md)**: Numbered log of updates.

---

### 3.7 Setup scripts

| Script | Installs missing tools with | Then |
| :--- | :--- | :--- |
| [windows/setup.bat](windows/setup.bat) | `winget`: Git, Temurin JDK 21, Python 3.12, WinLibs GCC | Refreshes `PATH`, finds or clones the repository, builds `c_runner.exe` |
| [linux/setup.sh](linux/setup.sh) | `apt`, `pacman` or `dnf`, using `sudo` | Finds or clones the repository, builds `c_runner` |

Neither script starts the server. A repository folder that already exists is used as it is, without `git pull`.

---

## 4. Interfaces Summary

### HTTP Routes (Java -> Python / Static)
| Endpoint | Handler | Purpose |
| :--- | :--- | :--- |
| `GET /`, `/style.css`, `/app.js`, `/pages.js` | `Server.handleConnection` | Serves static files from `public/` (normalized path guard). |
| `GET /api/system` | `lesson_service.py --system` | Returns CPU, cores, arch, RAM, GCC, Java, and Python metadata. |
| `GET /api/lessons` | `lesson_service.py --lessons` | Returns sample C programs, chapters and the Practice Challenge. |
| `GET /api/problems` | `lesson_service.py --problems` | Returns the problem files in `problems/`. |
| `POST /api/check` | `lesson_service.py --check` | Grades Practice Challenge output and returns feedback/hints. |
| `GET /ws` (`Upgrade: websocket`) | `Server.handleWebSocket` | Upgrades connection to RFC 6455 WebSocket. |

### WebSocket Messages (`/ws`)
- **Client -> Server**:
  - `{"type":"run","code":"...","cols":80,"rows":24}`
  - `{"type":"stdin","data":"..."}` (characters, `\r`, `\x7f`, `\x03` Ctrl+C, `\x04` Ctrl+D)
  - `{"type":"stop"}`
- **Server -> Client**:
  - `{"type":"system","info":{...}}`
  - `{"type":"status","state":"compiling"|"running"|"stopped", ...}`
  - `{"type":"output","data":"..."}`
  - `{"type":"error","message":"..."}`
  - `{"type":"exit","code":0,"phase":"compile"|"run","elapsedMs":...,"timedOut":false}`

---

## 5. Pages & Navigation

```mermaid
flowchart LR
    HOME["Home #/"] --> LEARN["Learn C #/learn"]
    HOME --> PRACTICE["Practice #/practice"]
    LEARN -->|"chapter -> part"| WS["Workspace #/learn/1/1"]
    PRACTICE -->|"pick a problem"| PWS["Workspace #/practice/id"]
```

The workspace has a text column and one of three panels (IDE code editor, Terminal, TestCases). With no panel open the rail shows one bar per panel. With a panel open it shows a single **See next** bar that cycles through them. `runCode()` opens the Terminal panel.

**Not connected yet:** account/profile, the two "Features not discussed yet" buttons, and **Run test cases**.

---

## 6. Content & Data

### Lesson content
`CHAPTERS` in [lesson_service.py](lesson_service.py) is a list of chapters:

```text
chapter = { title, parts: [ part ] }
part    = { title, sections: [ section ] }
section = { title?, paragraphs?, callout?, table?, code? }
```

To add content, fill a part's `sections` or a chapter's `parts`. No browser code needs to change. Paragraphs support `` `code` `` and `**bold**`.

### Problem statements
| Source | Stored in | Visible to |
| :--- | :--- | :--- |
| Built-in Practice Challenge | `lesson_service.py` | Everyone |
| Files in `problems/` (`.txt`, `.md`, `.json`) | Project folder | Everyone |
| Form, paste, upload | Browser `localStorage` | That browser only |

All text and file problems are parsed in the browser by `parseProblemSource()`. The layouts are described in [README.md](README.md#adding-practice-problems). Statements are rendered as text, never as HTML.

### Browser storage keys
| Key | Holds |
| :--- | :--- |
| `local_c_terminal_code_v1` | The code in the editor (one buffer shared by all pages). |
| `local_c_problems_v1` | Problems added by form, paste or upload. |

---

## 7. Security

The server compiles and runs any C code sent over `/ws`, as the user who started it, with no login and no sandbox. It listens on `127.0.0.1` by default. The Windows Job Object only cleans up processes; it is not a sandbox. Do not set `HOST` to a public address until authentication and sandboxing exist.
