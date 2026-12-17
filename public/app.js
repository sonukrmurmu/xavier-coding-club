const DEFAULT_SAMPLES = {
  interactive: `#include <stdio.h>

int main(void) {
    char name[64];
    int a, b;

    printf("Enter your name: ");
    if (scanf("%63s", name) != 1) return 1;

    printf("Enter two integers: ");
    if (scanf("%d %d", &a, &b) != 2) return 1;

    printf("\\nHello, %s!\\n", name);
    printf("%d + %d = %d\\n", a, b, a + b);
    printf("%d * %d = %d\\n", a, b, a * b);
    return 0;
}
`,
  hello: `#include <stdio.h>

int main(void) {
    printf("Compiled and running on your local laptop processor!\\n");
    printf("sizeof(void*) = %zu bytes (%zu-bit)\\n", sizeof(void *), sizeof(void *) * 8);
    return 0;
}
`,
  benchmark: `#include <stdio.h>
#include <time.h>

int main(void) {
    const long long limit = 50000000LL;
    volatile long long sum = 0;

    clock_t start = clock();
    for (long long i = 1; i <= limit; i++) {
        sum += i;
    }
    clock_t end = clock();

    double elapsed_ms = ((double)(end - start) / CLOCKS_PER_SEC) * 1000.0;
    printf("Sum 1..%lld = %lld\\n", limit, sum);
    printf("Computed locally in %.2f ms\\n", elapsed_ms);
    return 0;
}
`
};

const STORAGE_KEY = "local_c_terminal_code_v1";

const ANSI_FG = {
  30: "#484f58",
  31: "#ff7b72",
  32: "#3fb950",
  33: "#d29922",
  34: "#58a6ff",
  35: "#bc8cff",
  36: "#39c5cf",
  37: "#d0d7de",
  90: "#8b949e",
  91: "#ffa198",
  92: "#56d364",
  93: "#e3b341",
  94: "#79c0ff",
  95: "#d2a8ff",
  96: "#56d4dd",
  97: "#f0f6fc"
};

const ANSI_BG = {
  40: "#0d1117",
  41: "#5c1a1a",
  42: "#163b22",
  43: "#4d3800",
  44: "#132f52",
  45: "#3b1f54",
  46: "#113b40",
  47: "#30363d"
};

class AnsiTerminal {
  constructor(element) {
    this.el = element;
    this.maxLines = 2000;
    this.reset();
  }

  reset() {
    this.lines = [[]];
    this.row = 0;
    this.col = 0;
    this.style = { fg: null, bg: null, bold: false, dim: false };
    this.pendingEsc = "";
    this.showCursor = false;
    this.renderQueued = false;
    this.scheduleRender();
  }

  setShowCursor(visible) {
    if (this.showCursor !== visible) {
      this.showCursor = visible;
      this.scheduleRender();
    }
  }

  write(text) {
    const input = this.pendingEsc + text;
    this.pendingEsc = "";
    let i = 0;

    while (i < input.length) {
      const ch = input[i];

      if (ch === "\x1b") {
        const rest = input.slice(i);
        const csiMatch = rest.match(/^\x1b\[([0-9;?]*[A-Za-z])/);
        if (csiMatch) {
          this.handleCsi(csiMatch[1]);
          i += csiMatch[0].length;
          continue;
        }
        // Incomplete escape sequence split across WebSocket chunks.
        if (/^\x1b(\[[0-9;?]*)?$/.test(rest)) {
          this.pendingEsc = rest;
          break;
        }
        i += 1;
        continue;
      }

      if (ch === "\r") {
        this.col = 0;
        i += 1;
        continue;
      }

      if (ch === "\n") {
        this.newLine();
        i += 1;
        continue;
      }

      if (ch === "\x08") {
        if (this.col > 0) this.col -= 1;
        i += 1;
        continue;
      }

      if (ch === "\x07") {
        i += 1;
        continue;
      }

      if (ch === "\t") {
        const spaces = 4 - (this.col % 4);
        for (let s = 0; s < spaces; s += 1) {
          this.putChar(" ");
        }
        i += 1;
        continue;
      }

      if (ch >= " " || ch.charCodeAt(0) >= 0x80) {
        this.putChar(ch);
      }
      i += 1;
    }

    this.scheduleRender();
  }

  newLine() {
    this.row += 1;
    while (this.lines.length <= this.row) {
      this.lines.push([]);
    }
    if (this.lines.length > this.maxLines) {
      const excess = this.lines.length - this.maxLines;
      this.lines.splice(0, excess);
      this.row = Math.max(0, this.row - excess);
    }
  }

  putChar(ch) {
    const line = this.lines[this.row];
    while (line.length < this.col) {
      line.push({ ch: " ", style: {} });
    }
    line[this.col] = {
      ch,
      style: { ...this.style }
    };
    this.col += 1;
  }

  handleCsi(seq) {
    const cmd = seq[seq.length - 1];
    const body = seq.slice(0, -1);

    if (cmd === "m") {
      const codes = body === "" ? [0] : body.split(";").map((n) => parseInt(n || "0", 10));
      for (let idx = 0; idx < codes.length; idx += 1) {
        const c = codes[idx];
        if (c === 0) {
          this.style = { fg: null, bg: null, bold: false, dim: false };
        } else if (c === 1) {
          this.style.bold = true;
        } else if (c === 2) {
          this.style.dim = true;
        } else if (c === 22) {
          this.style.bold = false;
          this.style.dim = false;
        } else if (c === 39) {
          this.style.fg = null;
        } else if (c === 49) {
          this.style.bg = null;
        } else if (ANSI_FG[c]) {
          this.style.fg = ANSI_FG[c];
        } else if (ANSI_BG[c]) {
          this.style.bg = ANSI_BG[c];
        } else if (c === 38 && codes[idx + 1] === 5 && idx + 2 < codes.length) {
          idx += 2;
        } else if (c === 38 && codes[idx + 1] === 2 && idx + 4 < codes.length) {
          this.style.fg = `rgb(${codes[idx + 2]}, ${codes[idx + 3]}, ${codes[idx + 4]})`;
          idx += 4;
        }
      }
      return;
    }

    if (cmd === "K") {
      const mode = parseInt(body || "0", 10);
      const line = this.lines[this.row];
      if (mode === 0) {
        line.length = Math.min(line.length, this.col);
      } else if (mode === 2) {
        this.lines[this.row] = [];
        this.col = 0;
      }
      return;
    }

    if (cmd === "J" && body === "2") {
      this.lines = [[]];
      this.row = 0;
      this.col = 0;
      return;
    }

    if (cmd === "H" && body === "") {
      this.row = 0;
      this.col = 0;
    }
  }

  scheduleRender() {
    if (this.renderQueued) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      this.render();
    });
  }

  render() {
    const frag = document.createDocumentFragment();

    for (let r = 0; r < this.lines.length; r += 1) {
      const lineDiv = document.createElement("div");
      lineDiv.className = "term-line";
      const line = this.lines[r];

      // Trim trailing erased spaces when cursor is before them on active line.
      let renderLen = line.length;
      if (r === this.row) {
        while (renderLen > this.col && line[renderLen - 1]?.ch === " ") {
          renderLen -= 1;
        }
      }

      let currentSpan = null;
      let currentKey = "";

      const appendStyledChar = (cell) => {
        const st = cell.style || {};
        const key = `${st.fg || ""}|${st.bg || ""}|${st.bold ? 1 : 0}|${st.dim ? 1 : 0}`;
        if (!currentSpan || key !== currentKey) {
          currentSpan = document.createElement("span");
          if (st.fg) currentSpan.style.color = st.fg;
          if (st.bg) currentSpan.style.backgroundColor = st.bg;
          if (st.bold) currentSpan.style.fontWeight = "700";
          if (st.dim) currentSpan.style.opacity = "0.72";
          currentKey = key;
          lineDiv.appendChild(currentSpan);
        }
        currentSpan.textContent += cell.ch;
      };

      for (let c = 0; c < renderLen; c += 1) {
        if (this.showCursor && r === this.row && c === this.col) {
          currentSpan = null;
          const cursor = document.createElement("span");
          cursor.className = "term-cursor";
          cursor.textContent = line[c].ch;
          lineDiv.appendChild(cursor);
        } else {
          appendStyledChar(line[c]);
        }
      }

      if (this.showCursor && r === this.row && this.col >= renderLen) {
        for (let pad = renderLen; pad < this.col; pad += 1) {
          appendStyledChar({ ch: " ", style: {} });
        }
        const cursor = document.createElement("span");
        cursor.className = "term-cursor";
        cursor.innerHTML = "&nbsp;";
        lineDiv.appendChild(cursor);
      }

      frag.appendChild(lineDiv);
    }

    this.el.replaceChildren(frag);
    this.el.scrollTop = this.el.scrollHeight;
  }

  estimateSize() {
    const rect = this.el.getBoundingClientRect();
    const cols = Math.max(40, Math.floor((rect.width - 28) / 8.1));
    const rows = Math.max(12, Math.floor((rect.height - 28) / 20));
    return { cols, rows };
  }
}

const editorEl = document.getElementById("editor");
const gutterEl = document.getElementById("gutter");
const cursorPosEl = document.getElementById("cursor-pos");
const terminalEl = document.getElementById("terminal");
const runBtn = document.getElementById("run-btn");
const stopBtn = document.getElementById("stop-btn");
const clearBtn = document.getElementById("clear-btn");
const downloadBtn = document.getElementById("download-btn");
const sampleSelect = document.getElementById("sample-select");
const sigintBtn = document.getElementById("sigint-btn");
const eofBtn = document.getElementById("eof-btn");
const stdinForm = document.getElementById("stdin-form");
const stdinInput = document.getElementById("stdin-input");
const stdinSend = document.getElementById("stdin-send");
const runStateEl = document.getElementById("run-state");
const wsDot = document.getElementById("ws-dot");
const systemLabel = document.getElementById("system-label");
const resizer = document.getElementById("resizer");
const editorPane = document.getElementById("editor-pane");
const workspace = document.getElementById("workspace");

const terminal = new AnsiTerminal(terminalEl);
let ws = null;
let runState = "idle";
let reconnectTimer = null;

function updateGutterAndCursor() {
  const linesCount = editorEl.value.split("\n").length;
  let numbers = "";
  for (let i = 1; i <= linesCount; i += 1) {
    numbers += i + "\n";
  }
  gutterEl.textContent = numbers;
  gutterEl.scrollTop = editorEl.scrollTop;

  const pos = editorEl.selectionStart || 0;
  const before = editorEl.value.slice(0, pos);
  const linesBefore = before.split("\n");
  const ln = linesBefore.length;
  const col = linesBefore[linesBefore.length - 1].length + 1;
  cursorPosEl.textContent = `Ln ${ln}, Col ${col}`;
}

function setRunState(nextState, label) {
  runState = nextState;
  runStateEl.className = `state-pill ${nextState}`;
  runStateEl.textContent = label || nextState[0].toUpperCase() + nextState.slice(1);

  const isBusy = nextState === "compiling" || nextState === "running";
  const isRunning = nextState === "running";

  stopBtn.disabled = !isBusy;
  sigintBtn.disabled = !isRunning;
  eofBtn.disabled = !isRunning;
  stdinInput.disabled = !isRunning;
  stdinSend.disabled = !isRunning;
  terminal.setShowCursor(isRunning);
}

function sendWs(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
    return true;
  }
  return false;
}

function renderSystemInfo(info) {
  if (!info) return;
  const memPart = info.memTotalGb ? ` · ${info.memTotalGb} GB RAM` : "";
  const gccShort = info.gccVersion ? info.gccVersion.split(" ").slice(0, 3).join(" ") : "GCC missing";
  systemLabel.textContent = `Local CPU: ${info.cpuModel} (${info.cores} cores, ${info.arch}${memPart}) · ${gccShort}`;
}

function connectWebSocket() {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  ws = new WebSocket(`${proto}//${window.location.host}/ws`);

  ws.addEventListener("open", () => {
    wsDot.className = "status-dot online";
    runBtn.disabled = false;
    if (terminal.lines.length === 1 && terminal.lines[0].length === 0) {
      terminal.write("\x1b[90mAttached to local processor & GCC. Click Run or press Ctrl+Enter.\x1b[0m\r\n");
    }
  });

  ws.addEventListener("message", (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (msg.type === "system") {
      renderSystemInfo(msg.info);
    } else if (msg.type === "status") {
      const stateText =
        msg.state === "compiling"
          ? "Compiling"
          : msg.state === "running"
            ? "Running"
            : msg.state === "stopped"
              ? "Stopped"
              : "Idle";
      setRunState(msg.state || "idle", stateText);
    } else if (msg.type === "output") {
      terminal.write(msg.data || "");
    } else if (msg.type === "error") {
      terminal.write(`\r\n\x1b[31m${msg.message || "Error"}\x1b[0m\r\n`);
      setRunState("idle", "Idle");
    } else if (msg.type === "exit") {
      setRunState("idle", "Idle");
    }
  });

  ws.addEventListener("close", () => {
    wsDot.className = "status-dot offline";
    systemLabel.textContent = "Disconnected from local server — retrying...";
    runBtn.disabled = true;
    setRunState("idle", "Offline");
    if (!reconnectTimer) {
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connectWebSocket();
      }, 1500);
    }
  });
}

function runCode() {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    terminal.write("\r\n\x1b[31mNot connected to local server.\x1b[0m\r\n");
    return;
  }
  terminal.reset();
  const { cols, rows } = terminal.estimateSize();
  sendWs({
    type: "run",
    code: editorEl.value,
    cols,
    rows
  });
  terminalEl.focus();
}

editorEl.value = localStorage.getItem(STORAGE_KEY) || DEFAULT_SAMPLES.interactive;
updateGutterAndCursor();

editorEl.addEventListener("input", () => {
  localStorage.setItem(STORAGE_KEY, editorEl.value);
  updateGutterAndCursor();
});

editorEl.addEventListener("scroll", () => {
  gutterEl.scrollTop = editorEl.scrollTop;
});

editorEl.addEventListener("click", updateGutterAndCursor);
editorEl.addEventListener("keyup", updateGutterAndCursor);

editorEl.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    runCode();
    return;
  }

  if (e.key === "Tab") {
    e.preventDefault();
    const start = editorEl.selectionStart;
    const end = editorEl.selectionEnd;
    editorEl.value = editorEl.value.slice(0, start) + "    " + editorEl.value.slice(end);
    editorEl.selectionStart = editorEl.selectionEnd = start + 4;
    localStorage.setItem(STORAGE_KEY, editorEl.value);
    updateGutterAndCursor();
    return;
  }

  if (e.key === "Enter") {
    const start = editorEl.selectionStart;
    const end = editorEl.selectionEnd;
    const lineStart = editorEl.value.lastIndexOf("\n", start - 1) + 1;
    const currentLine = editorEl.value.slice(lineStart, start);
    const indentMatch = currentLine.match(/^\s*/);
    const baseIndent = indentMatch ? indentMatch[0] : "";
    const extraIndent = currentLine.trimEnd().endsWith("{") ? "    " : "";
    if (baseIndent || extraIndent) {
      e.preventDefault();
      const insert = "\n" + baseIndent + extraIndent;
      editorEl.value = editorEl.value.slice(0, start) + insert + editorEl.value.slice(end);
      editorEl.selectionStart = editorEl.selectionEnd = start + insert.length;
      localStorage.setItem(STORAGE_KEY, editorEl.value);
      updateGutterAndCursor();
    }
  }
});

document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    runCode();
  }
});

terminalEl.addEventListener("keydown", (e) => {
  if (runState !== "running") return;

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
    const selected = window.getSelection()?.toString();
    if (selected) return;
    e.preventDefault();
    sendWs({ type: "stdin", data: "\x03" });
    return;
  }

  if (e.ctrlKey && e.key.toLowerCase() === "d") {
    e.preventDefault();
    sendWs({ type: "stdin", data: "\x04" });
    return;
  }

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") {
    return;
  }

  if (e.key === "Enter") {
    e.preventDefault();
    sendWs({ type: "stdin", data: "\r" });
  } else if (e.key === "Backspace") {
    e.preventDefault();
    sendWs({ type: "stdin", data: "\x7f" });
  } else if (e.key === "Tab") {
    e.preventDefault();
    sendWs({ type: "stdin", data: "\t" });
  } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    sendWs({ type: "stdin", data: e.key });
  }
});

terminalEl.addEventListener("paste", (e) => {
  if (runState !== "running") return;
  e.preventDefault();
  const pasted = (e.clipboardData?.getData("text") || "").replace(/\r?\n/g, "\r");
  if (pasted) {
    sendWs({ type: "stdin", data: pasted });
  }
});

stdinForm.addEventListener("submit", (e) => {
  e.preventDefault();
  if (runState !== "running") return;
  sendWs({ type: "stdin", data: stdinInput.value + "\r" });
  stdinInput.value = "";
});

runBtn.addEventListener("click", runCode);
stopBtn.addEventListener("click", () => sendWs({ type: "stop" }));
sigintBtn.addEventListener("click", () => sendWs({ type: "stdin", data: "\x03" }));
eofBtn.addEventListener("click", () => sendWs({ type: "stdin", data: "\x04" }));
clearBtn.addEventListener("click", () => terminal.reset());

downloadBtn.addEventListener("click", () => {
  const blob = new Blob([editorEl.value], { type: "text/x-csrc;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "main.c";
  a.click();
  URL.revokeObjectURL(url);
});

sampleSelect.addEventListener("change", () => {
  const key = sampleSelect.value;
  if (key && DEFAULT_SAMPLES[key]) {
    editorEl.value = DEFAULT_SAMPLES[key];
    localStorage.setItem(STORAGE_KEY, editorEl.value);
    updateGutterAndCursor();
  }
  sampleSelect.value = "";
});

// Resizable split pane divider.
let isResizing = false;
resizer.addEventListener("mousedown", () => {
  isResizing = true;
  resizer.classList.add("dragging");
  document.body.style.userSelect = "none";
});

window.addEventListener("mousemove", (e) => {
  if (!isResizing) return;
  const rect = workspace.getBoundingClientRect();
  if (window.innerWidth <= 900) {
    const pct = Math.max(20, Math.min(80, ((e.clientY - rect.top) / rect.height) * 100));
    editorPane.style.height = `${pct}%`;
  } else {
    const pct = Math.max(22, Math.min(78, ((e.clientX - rect.left) / rect.width) * 100));
    editorPane.style.width = `${pct}%`;
  }
});

window.addEventListener("mouseup", () => {
  if (!isResizing) return;
  isResizing = false;
  resizer.classList.remove("dragging");
  document.body.style.userSelect = "";
  if (runState === "running") {
    const { cols, rows } = terminal.estimateSize();
    sendWs({ type: "resize", cols, rows });
  }
});

window.addEventListener("resize", () => {
  if (runState === "running") {
    const { cols, rows } = terminal.estimateSize();
    sendWs({ type: "resize", cols, rows });
  }
});

connectWebSocket();
