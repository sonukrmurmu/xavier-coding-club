# Local C Terminal IDE (Java + C + Python)

A lightweight, zero-dependency C web IDE and interactive PTY terminal attached directly to your laptop's local processor, written across **Java**, **C**, and **Python** so each layer is clean and readable.

## Architecture
- **[Server.java](Server.java)** *(Java)*: Main HTTP + WebSocket server using virtual threads, serving `public/` and coordinating the C runner and Python lesson engine.
- **[c_runner.c](c_runner.c)** *(C)*: Compiles `main.c` with `gcc -Wall -Wextra -O2 -lm`, allocates a Linux PTY (`posix_openpt` / `fork` / `poll`), runs the compiled binary on your CPU, and handles interactive `stdin`, `stdout`, `Ctrl+C`, and `SIGTERM` process-group cleanup.
- **[lesson_service.py](lesson_service.py)** *(Python)*: Holds the 5-step C arithmetic lesson + sample programs, gathers local CPU/RAM/compiler info, and checks Practice Challenge output.
- **[public/](public/)**: Minimal browser UI (`index.html`, `style.css`, `app.js`) for editing and displaying the interactive terminal.

## Run Locally

```bash
java Server.java
```

Then open **http://127.0.0.1:3000** in your browser.

To use a custom port:

```bash
PORT=8080 java Server.java
```
