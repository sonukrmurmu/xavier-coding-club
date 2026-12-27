# Local C Terminal IDE (Java + C + Python)

A lightweight, zero-dependency C web IDE and interactive PTY terminal attached directly to your laptop's local processor, written across **Java**, **C**, and **Python** so each layer is clean and readable.

## What is in the site
- **Home:** Practice problem, Learn C, and placeholders for features not built yet.
- **Learn C:** chapters and parts, each opening a lesson beside the code editor, terminal and test cases.
- **Practice problem:** the built-in challenge plus your own problem statements.

Updates are logged in [changes.md](changes.md). Code details are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Architecture
- **[Server.java](Server.java)** *(Java)*: Main HTTP + WebSocket server using virtual threads, serving `public/` and coordinating the C runner and Python lesson engine across Linux and Windows.
- **[c_runner.c](c_runner.c)** *(C)*: Compiles `main.c` with `gcc -Wall -Wextra -O2 -lm`, runs the compiled binary via a Linux PTY on Linux or Win32 pipes + Job Object on Windows, and handles interactive `stdin`, `stdout`, `Ctrl+C`, and process cleanup.
- **[lesson_service.py](lesson_service.py)** *(Python)*: Holds the chapter list, lesson content, Practice Challenge + sample programs, gathers local CPU/RAM/compiler info (Linux + Windows), and checks Practice Challenge output.
- **[windows/setup.bat](windows/setup.bat)** & **[linux/setup.sh](linux/setup.sh)**: One-step installers for Windows CMD (no WSL needed) and Linux.
- **[public/](public/)**: Browser UI: home, Learn C chapters, practice problems (`pages.js`) and the editor + interactive terminal (`app.js`).

## Adding practice problems

On the **Practice problem** page you can fill a form, paste text, or upload `.txt` / `.md` / `.json` files (these are saved in your browser only). To share a problem with everyone using the server, put the file in the `problems/` folder.

Text layout (each input/output pair is one test case):

```text
Title of the problem
Problem statement.

--- input
(what the program reads)
--- output
(what it should print)
```

JSON layout (one object, or a list of them):

```json
{"title": "", "statement": "", "testCases": [{"input": "", "output": ""}]}
```

A title and a statement are required.

Not built yet: account/profile, the two "Features not discussed yet" buttons, and **Run test cases**.

## One-Command Setup

### Windows (CMD, no WSL required)
```cmd
curl -fsSL https://raw.githubusercontent.com/sonukrmurmu/xavier-coding-club/main/windows/setup.bat -o setup.bat && call setup.bat
```
*(Or double-click [windows/setup.bat](windows/setup.bat) after cloning.)*

### Linux (Ubuntu/Debian, Arch, Fedora)
```bash
curl -fsSL https://raw.githubusercontent.com/sonukrmurmu/xavier-coding-club/main/linux/setup.sh | bash
```

## Run Locally

```bash
java Server.java
```

Then open **http://127.0.0.1:3000** in your browser.

To use a custom port:

```bash
PORT=8080 java Server.java
```

> **Keep it local.** The server runs any C code sent to it, with no login or sandbox. Do not expose it to the internet as it is.
