# Changes

Numbered log of updates to this project. The newest change goes at the top.

See also [README.md](README.md) (how to use and run) and [ARCHITECTURE.md](ARCHITECTURE.md) (how the code is put together).

---

## Change 4: Two setup problems on Windows

| | |
| :--- | :--- |
| **Date** | 2026-12-27 |
| **Files** | `windows/setup.bat`, `lesson_service.py`, `ARCHITECTURE.md` |

**Problems:**
- `setup.bat` accepts Python 3.8 or newer, but `lesson_service.py` needed 3.10. With 3.8 or 3.9 it would stop at startup, so lessons could not load.
- The Java version check in `setup.bat` had an odd number of quotes, so CMD passed `>nul 2>nul` to PowerShell as text instead of hiding the output.

**Fix:** `lesson_service.py` now has `from __future__ import annotations`, and the Java check writes the quote character as `[char]34`.

**Tested:** the old and new line were compared in Wine's CMD, with `echo` in place of PowerShell. `--lessons`, `--problems` and `--check` give the same output as before on Python 3.14. Not run on real Windows, or on Python 3.8 or 3.9.

---

## Change 3: Native Windows support and one-command OS setup scripts

| | |
| :--- | :--- |
| **Date** | 2026-12-27 |
| **Files** | `c_runner.c`, `Server.java`, `lesson_service.py`, `windows/setup.bat`, `linux/setup.sh`, `README.md`, `ARCHITECTURE.md` (updated afterwards) |

**Added:**
- Native Win32 process, pipe, unbuffered stdout (`_win_unbuf.h`), line-editing echo, and Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) support in `c_runner.c` so Windows runs without WSL.
- Cross-platform Python command detection (`python`, `py -3`, `python3`), `.exe` runner/binary paths, and file-lock retry cleanup in `Server.java`.
- Windows CPU name (`winreg`) and RAM (`GlobalMemoryStatusEx`) detection in `lesson_service.py`.
- `windows/setup.bat` (`winget` + PATH refresh + clone + build `c_runner.exe`) and `linux/setup.sh` (`apt`/`pacman`/`dnf` + clone + build `c_runner`).

---

## Change 2: Problem titles starting with a bracket

| | |
| :--- | :--- |
| **Date** | 2026-12-27 |
| **File** | `public/pages.js` |

**Problem:** a `.txt`, `.md` or pasted problem whose first line started with `[` or `{`, such as `[Easy] Sum of two`, was read as JSON and rejected.

**Fix:** the new `looksLikeJson()` check treats text as JSON only when it starts like JSON (`{"`, `[{`, or a bracket alone on the first line). `.json` files are always read as JSON, as before.

**Tested:** 14 cases run directly against the parser, covering bracketed titles, plain titles, JSON objects and lists, and broken JSON. Not re-clicked in the browser.

---

## Change 1: UI redesign from mockups and problem statement input

| | |
| :--- | :--- |
| **Date** | 2026-12-27 |
| **Commit** | `13cfa2d`, "redesign UI from mockups and add problem statement input" |
| **Branch** | Made on `redesign-ui`, fast-forwarded into `main`, pushed to `origin` |
| **Size** | 9 files, 1654 lines added, 605 removed |

### What was asked

- Redesign the website based on five mockup screens.
- Where something in the mockups is missing from the project, add a button and do not link it to anything.
- Where details are not given, leave them out.
- Add different methods for inputting problem statements.

### Summary

The single-screen dark IDE became a small multi-page site: a home page, a Learn C chapter list, a practice problem page, and a workspace with the lesson or problem on the left and collapsible tool panels on the right. The compiler, terminal and grader work the same way underneath.

### New screens

**Home (`#/`)**
- Account and profile circle in the top right (not connected).
- Four buttons: **Practice problem**, **Learn C**, and two **Features not discussed yet** (not connected).

**Learn C (`#/learn`)**
- "LEARNING C" heading and five chapter bars, each "Chapter N : Topic" with a **Subchapter** dropdown.
- Chapter 1 opens to five parts. Chapters 2 to 5 open to "Subtopics not added yet."

**Workspace (`#/learn/<chapter>/<part>` and `#/practice/<id>`)**
- Left column: the lesson or problem text.
- Right side: three black bars for **IDE code editor**, **Terminal** and **TestCases**, each with an open (`>`) and a full-screen button.
- With one panel open, a single **See next** bar cycles IDE → Terminal → TestCases → IDE.
- Each column scrolls separately, and the divider between text and panel can be dragged.
- `Esc` leaves full screen. Running a program opens the Terminal panel by itself.
- Lesson pages have **Previous part** and **Next part** links.
- The top bar shows the back link, where you are, and the local CPU and GCC details.

**Practice problem (`#/practice`)**
- List of problems: the built-in Practice Challenge, files from `problems/`, and problems saved in the browser.
- Panel for adding a problem statement (below).

**Narrow screens (900px and below):** everything stacks, and the black bars lie horizontally.

### Where the old content went

| Old content | Now |
| :--- | :--- |
| Text about variables (from the mockup) | Chapter 1, part 1: Variable declaration |
| (none) | Chapter 1, part 2: Variable changes (empty) |
| Lesson steps 1 to 3: `+ -`, `* /`, `%` | Chapter 1, part 3: Arithmetic operation |
| Lesson step 4: precedence and shorthand | Chapter 1, part 4: Complex arithmetic |
| (none) | Chapter 1, part 5: Constants (empty) |
| Lesson step 5: Practice Challenge | First item on the Practice problem page |
| Load sample, Run, Save .c | IDE code editor panel |
| Stop, Clear, Ctrl+C, Ctrl+D, input line | Terminal panel |
| Check Output, expected results | TestCases panel and the challenge text |

### Adding problem statements

| Method | How | Who can see it |
| :--- | :--- | :--- |
| Fill a form | Title, statement, any number of test cases | This browser only |
| Paste text | Paste the text or JSON layout | This browser only |
| Upload a file | One or more `.txt`, `.md` or `.json` files, 256 KB each at most | This browser only |
| `problems/` folder | Copy files into the folder, then reload | Everyone using this server |

Text layout. The first line is the title, and each input/output pair is one test case:

```text
Title of the problem
Write the problem statement here.

--- input
(what the program reads)
--- output
(what it should print)
```

JSON layout, as one object or a list of them:

```json
{"title": "", "statement": "", "testCases": [{"input": "", "output": ""}]}
```

A title and a statement are required. Problems saved in the browser have **Download** (as JSON) and **Delete** buttons. To share one, download it and copy the file into `problems/`.

### Behaviour that changed

- The old single screen is gone. The editor is reached through a lesson part or a problem.
- Only one tool panel shows at a time, so the editor and terminal are no longer side by side.
- The lesson sidebar is gone, along with its 1 to 5 tabs, `1 / 5` counter, Prev/Next buttons and green "done" marks.
- Pages use a light theme. The editor, terminal and test case panels stay dark.
- Narrow screens no longer have a draggable divider.
- The browser no longer uses the `local_c_arithmetic_step_v1` and `local_c_lesson_open_v1` storage keys.

### Fixed

- `Ctrl+Enter` inside the editor started the program twice. It now starts it once.

### Code changes

| File | Lines | What changed |
| :--- | :--- | :--- |
| `public/pages.js` | +686 (new) | Page routing, chapter list, workspace panels, problem input and storage |
| `public/index.html` | +135 −66 | Four pages in place of the single IDE screen |
| `public/style.css` | +698 −276 | New theme and layout from the mockups |
| `public/app.js` | +6 −231 | Lesson sidebar code removed; Run opens the Terminal panel; divider now resizes the text column |
| `lesson_service.py` | +59 −9 | `CHAPTERS`, `PRACTICE_CHALLENGE`, variable text, `--problems` |
| `Server.java` | +6 | New `GET /api/problems` route |
| `problems/.gitkeep` | new | Folder for shared problem files |
| `README.md` | +26 −2 | Problem formats and unconnected features |
| `ARCHITECTURE.md` | +38 −21 | Updated for the new pages and route |

`GET /api/lessons` now returns `samples`, `chapters` and `challenge`. It used to return `samples` and `lesson`.

### Not connected yet

These are buttons only:

- Account and profile
- Both **Features not discussed yet** buttons
- **Run test cases** (test cases are shown but not run)

### Judgment calls to confirm

- **Practice problem** is linked, because the problem input methods needed a page.
- Lesson text is left-aligned, not centred as in the mockup, so code and tables read properly.
- Chapter names stay "Topic" until real names are given.

### Known issues

- A `.txt`, `.md` or pasted problem whose first line starts with `[` or `{` (for example `[Easy] Sum of two`) is read as JSON and rejected. **Fixed in Change 2.**

### Testing

Checked in a browser against a running server:

- Home, chapter list, chapter dropdown and subtopic pages
- Opening panels, See next, collapse, full screen, `Esc`, dragging the divider
- Compile and run with typed input
- Practice Challenge with a wrong and a correct answer
- Adding problems by form, paste, upload and folder; error messages for bad files; delete
- HTML typed into a problem statement is shown as plain text
- A 375px-wide layout, with no console errors

Not checked: the **Download**, **Reload folder**, **Save .c**, **Load in Editor**, **Load & Run** and previous/next part buttons, and typing on a real phone.

### Notes

- **Restart the server** after getting this change (`java Server.java`), because `Server.java` has a new route.
- **Do not expose the server to the internet as it is.** It compiles and runs any C code sent to it, with no login and no sandbox. It listens on `127.0.0.1` unless `HOST` is set. Lock this down before hosting it, for example on Oracle Cloud.
- Problems saved in the browser are lost if the browser's site data is cleared.
- Files in `problems/`, including expected outputs, can be read by anyone who can open the server.
- The Chapter 1 part 1 text is sample copy from the mockup, taken from a web search. Rewrite it in your own words before publishing.
