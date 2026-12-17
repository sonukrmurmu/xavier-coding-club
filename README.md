# Local C Terminal IDE

A lightweight, zero-dependency C web IDE and interactive PTY terminal attached directly to your laptop's local `gcc` compiler and CPU.

## Run Locally

```bash
python3 server.py
```

Then open **http://127.0.0.1:3000** in your browser.

To use a custom port:

```bash
PORT=8080 python3 server.py
```

## Features
- Compiles `main.c` locally via `gcc -Wall -Wextra -O2 -lm`
- Executes the compiled binary directly on your laptop CPU inside a Linux PTY
- Real interactive `stdin` / `stdout` (`scanf`, `fgets`, `Ctrl+C`, `Ctrl+D`, `Backspace`)
- Instant **Stop** button to kill infinite loops
- Displays attached local processor, core count, RAM, and GCC version
