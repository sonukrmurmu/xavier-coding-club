const STORAGE_KEY = "local_c_terminal_code_v1";
const LESSON_STEP_KEY = "local_c_arithmetic_step_v1";
const LESSON_OPEN_KEY = "local_c_lesson_open_v1";

const FALLBACK_STARTER_CODE = `#include <stdio.h>

int main(void) {
    printf("Hello from local GCC!\\n");
    return 0;
}
`;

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

/** Minimal ANSI / PTY terminal buffer used by the browser UI. */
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
    this.composingText = "";
    this.showCursor = false;
    this.renderQueued = false;
    this.scheduleRender();
  }

  setComposingText(text) {
    const clean = String(text || "");
    if (this.composingText !== clean) {
      this.composingText = clean;
      this.scheduleRender();
    }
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
        for (let s = 0; s < spaces; s += 1) this.putChar(" ");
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
    while (this.lines.length <= this.row) this.lines.push([]);
    if (this.lines.length > this.maxLines) {
      const excess = this.lines.length - this.maxLines;
      this.lines.splice(0, excess);
      this.row = Math.max(0, this.row - excess);
    }
  }

  putChar(ch) {
    const line = this.lines[this.row];
    while (line.length < this.col) line.push({ ch: " ", style: {} });
    line[this.col] = { ch, style: { ...this.style } };
    this.col += 1;
  }

  handleCsi(seq) {
    const cmd = seq[seq.length - 1];
    const body = seq.slice(0, -1);

    if (cmd === "m") {
      const codes = body === "" ? [0] : body.split(";").map((n) => parseInt(n || "0", 10));
      for (let idx = 0; idx < codes.length; idx += 1) {
        const c = codes[idx];
        if (c === 0) this.style = { fg: null, bg: null, bold: false, dim: false };
        else if (c === 1) this.style.bold = true;
        else if (c === 2) this.style.dim = true;
        else if (c === 22) {
          this.style.bold = false;
          this.style.dim = false;
        } else if (c === 39) this.style.fg = null;
        else if (c === 49) this.style.bg = null;
        else if (ANSI_FG[c]) this.style.fg = ANSI_FG[c];
        else if (ANSI_BG[c]) this.style.bg = ANSI_BG[c];
        else if (c === 38 && codes[idx + 1] === 5 && idx + 2 < codes.length) idx += 2;
        else if (c === 38 && codes[idx + 1] === 2 && idx + 4 < codes.length) {
          this.style.fg = `rgb(${codes[idx + 2]}, ${codes[idx + 3]}, ${codes[idx + 4]})`;
          idx += 4;
        }
      }
    } else if (cmd === "K") {
      const mode = parseInt(body || "0", 10);
      if (mode === 0) this.lines[this.row].length = Math.min(this.lines[this.row].length, this.col);
      else if (mode === 2) {
        this.lines[this.row] = [];
        this.col = 0;
      }
    } else if (cmd === "J" && body === "2") {
      this.lines = [[]];
      this.row = 0;
      this.col = 0;
    } else if (cmd === "H" && body === "") {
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

      let renderLen = line.length;
      if (r === this.row) {
        while (renderLen > this.col && line[renderLen - 1]?.ch === " ") renderLen -= 1;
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
        if (this.composingText) {
          const comp = document.createElement("span");
          comp.className = "term-composing";
          comp.textContent = this.composingText;
          lineDiv.appendChild(comp);
        }
        const cursor = document.createElement("span");
        cursor.className = "term-cursor";
        cursor.innerHTML = "&nbsp;";
        lineDiv.appendChild(cursor);
      } else if (this.composingText && r === this.row) {
        const comp = document.createElement("span");
        comp.className = "term-composing";
        comp.textContent = this.composingText;
        lineDiv.appendChild(comp);
      }

      frag.appendChild(lineDiv);
    }

    this.el.replaceChildren(frag);
    this.el.scrollTop = this.el.scrollHeight;
  }

  estimateSize() {
    const rect = this.el.getBoundingClientRect();
    return {
      cols: Math.max(40, Math.floor((rect.width - 28) / 8.1)),
      rows: Math.max(12, Math.floor((rect.height - 28) / 20))
    };
  }
}

const editorEl = document.getElementById("editor");
const gutterEl = document.getElementById("gutter");
const cursorPosEl = document.getElementById("cursor-pos");
const terminalEl = document.getElementById("terminal");
const termInputEl = document.getElementById("term-input");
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
const lessonPane = document.getElementById("lesson-pane");
const lessonToggleBtn = document.getElementById("lesson-toggle-btn");
const lessonCloseBtn = document.getElementById("lesson-close-btn");
const lessonProgressEl = document.getElementById("lesson-progress");
const lessonStepsEl = document.getElementById("lesson-steps");
const lessonBodyEl = document.getElementById("lesson-body");
const lessonPrevBtn = document.getElementById("lesson-prev-btn");
const lessonNextBtn = document.getElementById("lesson-next-btn");

const terminal = new AnsiTerminal(terminalEl);
let ws = null;
let runState = "idle";
let isComposing = false;
let reconnectTimer = null;
let capturedProgramOutput = "";
let lastRunExitCode = null;
let samplesMap = {};
let lessonSteps = [];
let currentLessonStep = Math.max(0, parseInt(localStorage.getItem(LESSON_STEP_KEY) || "0", 10) || 0);
const completedSteps = new Set();

function loadCodeIntoEditor(code) {
  editorEl.value = code;
  localStorage.setItem(STORAGE_KEY, code);
  updateGutterAndCursor();
}

function appendInlineFormattedText(container, text) {
  const parts = String(text).split(/(`[^`]+`)/g);
  for (const part of parts) {
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      const codeEl = document.createElement("code");
      codeEl.textContent = part.slice(1, -1);
      container.appendChild(codeEl);
    } else {
      container.appendChild(document.createTextNode(part));
    }
  }
}

function updateGutterAndCursor() {
  const linesCount = editorEl.value.split("\n").length;
  let numbers = "";
  for (let i = 1; i <= linesCount; i += 1) numbers += i + "\n";
  gutterEl.textContent = numbers;
  gutterEl.scrollTop = editorEl.scrollTop;

  const pos = editorEl.selectionStart || 0;
  const linesBefore = editorEl.value.slice(0, pos).split("\n");
  cursorPosEl.textContent = `Ln ${linesBefore.length}, Col ${linesBefore[linesBefore.length - 1].length + 1}`;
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
  if (!isRunning) {
    isComposing = false;
    terminal.setComposingText("");
    resetTermInput();
  }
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
  const gccShort = info.gccVersion ? info.gccVersion.split(" ").slice(0, 3).join(" ") : "GCC";
  systemLabel.textContent = `Local CPU: ${info.cpuModel} (${info.cores} cores, ${info.arch}${memPart}) · ${gccShort} · Java + C + Python`;
}

function setLessonVisible(visible) {
  lessonPane.classList.toggle("hidden", !visible);
  lessonToggleBtn.classList.toggle("active", visible);
  editorPane.style.width = "";
  localStorage.setItem(LESSON_OPEN_KEY, visible ? "1" : "0");
}

function renderLesson() {
  if (!lessonSteps.length) return;
  if (currentLessonStep >= lessonSteps.length) currentLessonStep = lessonSteps.length - 1;

  const step = lessonSteps[currentLessonStep];
  lessonProgressEl.textContent = `${currentLessonStep + 1} / ${lessonSteps.length}`;

  lessonStepsEl.replaceChildren();
  lessonSteps.forEach((item, idx) => {
    const tab = document.createElement("button");
    tab.type = "button";
    tab.className = "lesson-step-tab";
    if (idx === currentLessonStep) tab.classList.add("active");
    if (completedSteps.has(idx)) tab.classList.add("done");
    tab.textContent = String(idx + 1);
    tab.title = item.title;
    tab.addEventListener("click", () => {
      currentLessonStep = idx;
      localStorage.setItem(LESSON_STEP_KEY, String(idx));
      renderLesson();
    });
    lessonStepsEl.appendChild(tab);
  });

  const frag = document.createDocumentFragment();
  const h2 = document.createElement("h2");
  h2.textContent = step.title;
  frag.appendChild(h2);

  for (const para of step.paragraphs || []) {
    const p = document.createElement("p");
    appendInlineFormattedText(p, para);
    frag.appendChild(p);
  }

  if (step.callout) {
    const box = document.createElement("div");
    box.className = "lesson-callout";
    const strong = document.createElement("strong");
    strong.textContent = `${step.callout.label}: `;
    box.appendChild(strong);
    appendInlineFormattedText(box, step.callout.text);
    frag.appendChild(box);
  }

  if (step.table) {
    const table = document.createElement("table");
    table.className = "lesson-table";
    const thead = document.createElement("thead");
    const headTr = document.createElement("tr");
    for (const h of step.table.headers) {
      const th = document.createElement("th");
      th.textContent = h;
      headTr.appendChild(th);
    }
    thead.appendChild(headTr);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    for (const row of step.table.rows) {
      const tr = document.createElement("tr");
      row.forEach((cell, idx) => {
        const td = document.createElement("td");
        if (idx === 0) {
          const codeEl = document.createElement("code");
          codeEl.textContent = cell;
          td.appendChild(codeEl);
        } else {
          td.textContent = cell;
        }
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    frag.appendChild(table);
  }

  const preview = document.createElement("pre");
  preview.className = "lesson-code-preview";
  preview.textContent = step.code.trimEnd();
  frag.appendChild(preview);

  const actions = document.createElement("div");
  actions.className = "lesson-actions";

  const feedback = document.createElement("div");
  feedback.className = "lesson-feedback";
  feedback.setAttribute("role", "status");

  const loadBtn = document.createElement("button");
  loadBtn.type = "button";
  loadBtn.className = "btn btn-secondary";
  loadBtn.textContent = step.isChallenge ? "Load Starter" : "Load in Editor";
  loadBtn.addEventListener("click", () => {
    loadCodeIntoEditor(step.code);
    completedSteps.add(currentLessonStep);
    renderLesson();
  });
  actions.appendChild(loadBtn);

  if (!step.isChallenge) {
    const loadRunBtn = document.createElement("button");
    loadRunBtn.type = "button";
    loadRunBtn.className = "btn btn-primary";
    loadRunBtn.textContent = "Load & Run";
    loadRunBtn.addEventListener("click", () => {
      loadCodeIntoEditor(step.code);
      completedSteps.add(currentLessonStep);
      renderLesson();
      runCode();
    });
    actions.appendChild(loadRunBtn);
  } else {
    const checkBtn = document.createElement("button");
    checkBtn.type = "button";
    checkBtn.className = "btn btn-primary";
    checkBtn.textContent = "Check Output";
    checkBtn.addEventListener("click", async () => {
      const resp = await fetch("/api/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ output: capturedProgramOutput, exitCode: lastRunExitCode })
      });
      const result = await resp.json();
      feedback.textContent = result.message || "";
      feedback.className = `lesson-feedback ${result.ok ? "pass" : "fail"}`;
      if (result.ok) {
        completedSteps.add(currentLessonStep);
        const tabs = lessonStepsEl.querySelectorAll(".lesson-step-tab");
        if (tabs[currentLessonStep]) tabs[currentLessonStep].classList.add("done");
      }
    });
    actions.appendChild(checkBtn);

    const solutionBtn = document.createElement("button");
    solutionBtn.type = "button";
    solutionBtn.className = "btn btn-secondary";
    solutionBtn.textContent = "Show Solution";
    solutionBtn.addEventListener("click", () => {
      loadCodeIntoEditor(step.solutionCode);
      feedback.textContent = "Solution loaded into main.c — click Run, then Check Output.";
      feedback.className = "lesson-feedback pass";
    });
    actions.appendChild(solutionBtn);
  }

  frag.appendChild(actions);
  frag.appendChild(feedback);
  lessonBodyEl.replaceChildren(frag);

  lessonPrevBtn.disabled = currentLessonStep === 0;
  lessonNextBtn.disabled = currentLessonStep === lessonSteps.length - 1;
}

async function initLessonsAndSamples() {
  try {
    const resp = await fetch("/api/lessons");
    const data = await resp.json();
    samplesMap = data.samples || {};
    lessonSteps = data.lesson || [];
    if (!localStorage.getItem(STORAGE_KEY) && samplesMap.interactive) {
      loadCodeIntoEditor(samplesMap.interactive);
    }
    renderLesson();
  } catch {
    lessonBodyEl.textContent = "Could not load lessons from server.";
  }
}

function connectWebSocket() {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  ws = new WebSocket(`${proto}//${window.location.host}/ws`);

  ws.addEventListener("open", () => {
    wsDot.className = "status-dot online";
    runBtn.disabled = false;
    if (terminal.lines.length === 1 && terminal.lines[0].length === 0) {
      terminal.write("\x1b[90mAttached to Java server + C PTY runner + Python lessons. Press Run (Ctrl+Enter).\x1b[0m\r\n");
    }
  });

  ws.addEventListener("message", (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (msg.type === "system") renderSystemInfo(msg.info);
    else if (msg.type === "status") {
      const labels = { compiling: "Compiling", running: "Running", stopped: "Stopped", idle: "Idle" };
      setRunState(msg.state || "idle", labels[msg.state] || "Idle");
    } else if (msg.type === "output") {
      if (runState === "running") capturedProgramOutput += msg.data || "";
      terminal.write(msg.data || "");
    } else if (msg.type === "error") {
      terminal.write(`\r\n\x1b[31m${msg.message || "Error"}\x1b[0m\r\n`);
      setRunState("idle", "Idle");
    } else if (msg.type === "exit") {
      if (msg.phase === "run") lastRunExitCode = typeof msg.code === "number" ? msg.code : -1;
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
  capturedProgramOutput = "";
  lastRunExitCode = null;
  terminal.reset();
  const { cols, rows } = terminal.estimateSize();
  sendWs({ type: "run", code: editorEl.value, cols, rows });
  if (window.matchMedia("(pointer: fine)").matches) {
    focusTerminalInput();
  }
}

editorEl.value = localStorage.getItem(STORAGE_KEY) || FALLBACK_STARTER_CODE;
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
  } else if (e.key === "Tab") {
    e.preventDefault();
    const s = editorEl.selectionStart;
    const end = editorEl.selectionEnd;
    editorEl.value = editorEl.value.slice(0, s) + "    " + editorEl.value.slice(end);
    editorEl.selectionStart = editorEl.selectionEnd = s + 4;
    localStorage.setItem(STORAGE_KEY, editorEl.value);
    updateGutterAndCursor();
  } else if (e.key === "Enter") {
    const s = editorEl.selectionStart;
    const end = editorEl.selectionEnd;
    const lineStart = editorEl.value.lastIndexOf("\n", s - 1) + 1;
    const currentLine = editorEl.value.slice(lineStart, s);
    const indent = (currentLine.match(/^\s*/) || [""])[0];
    const extra = currentLine.trimEnd().endsWith("{") ? "    " : "";
    if (indent || extra) {
      e.preventDefault();
      const insert = "\n" + indent + extra;
      editorEl.value = editorEl.value.slice(0, s) + insert + editorEl.value.slice(end);
      editorEl.selectionStart = editorEl.selectionEnd = s + insert.length;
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

function resetTermInput() {
  termInputEl.value = " ";
  try {
    termInputEl.setSelectionRange(1, 1);
  } catch {
    // Ignore on browsers that disallow setSelectionRange while unfocused.
  }
}

function focusTerminalInput() {
  resetTermInput();
  termInputEl.focus({ preventScroll: false });
  resetTermInput();
  terminalEl.scrollTop = terminalEl.scrollHeight;
}

function flushPendingTermChars() {
  const val = termInputEl.value;
  terminal.setComposingText("");
  if (val === "") {
    sendWs({ type: "stdin", data: "\x7f" });
    resetTermInput();
    return;
  }
  if (val !== " ") {
    const raw = val.startsWith(" ") ? val.slice(1) : val;
    const normalized = raw.replace(/\r?\n/g, "\r");
    if (normalized) {
      sendWs({ type: "stdin", data: normalized });
    }
    resetTermInput();
  }
}

resetTermInput();

terminalEl.addEventListener("click", () => {
  if (window.getSelection()?.toString()) return;
  if (runState === "running" || runState === "compiling") {
    focusTerminalInput();
  }
});

termInputEl.addEventListener("compositionstart", () => {
  isComposing = true;
});

termInputEl.addEventListener("compositionend", () => {
  isComposing = false;
  if (runState === "running") {
    flushPendingTermChars();
  } else {
    terminal.setComposingText("");
    resetTermInput();
  }
});

termInputEl.addEventListener("beforeinput", (e) => {
  if (runState !== "running") {
    e.preventDefault();
    resetTermInput();
    return;
  }

  if (e.inputType === "insertLineBreak" || e.inputType === "insertParagraph") {
    e.preventDefault();
    isComposing = false;
    flushPendingTermChars();
    sendWs({ type: "stdin", data: "\r" });
    return;
  }

  if (e.inputType === "deleteContentBackward" && !isComposing && termInputEl.value.length <= 1) {
    e.preventDefault();
    sendWs({ type: "stdin", data: "\x7f" });
    resetTermInput();
  }
});

termInputEl.addEventListener("input", () => {
  if (runState !== "running") {
    terminal.setComposingText("");
    resetTermInput();
    return;
  }

  if (isComposing) {
    const val = termInputEl.value;
    const preview = val.startsWith(" ") ? val.slice(1) : val;
    terminal.setComposingText(preview);
    return;
  }

  flushPendingTermChars();
});

termInputEl.addEventListener("keydown", (e) => {
  if (runState !== "running") return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
    if (window.getSelection()?.toString()) return;
    e.preventDefault();
    sendWs({ type: "stdin", data: "\x03" });
  } else if (e.ctrlKey && e.key.toLowerCase() === "d") {
    e.preventDefault();
    sendWs({ type: "stdin", data: "\x04" });
  } else if (e.key === "Enter" || e.keyCode === 13) {
    e.preventDefault();
    isComposing = false;
    flushPendingTermChars();
    sendWs({ type: "stdin", data: "\r" });
  } else if (e.key === "Backspace" && !isComposing && termInputEl.value.length <= 1) {
    e.preventDefault();
    sendWs({ type: "stdin", data: "\x7f" });
    resetTermInput();
  } else if (e.key === "Tab") {
    e.preventDefault();
    flushPendingTermChars();
    sendWs({ type: "stdin", data: "\t" });
  }
});

termInputEl.addEventListener("paste", (e) => {
  if (runState !== "running") return;
  e.preventDefault();
  isComposing = false;
  flushPendingTermChars();
  const pasted = (e.clipboardData?.getData("text") || "").replace(/\r?\n/g, "\r");
  if (pasted) sendWs({ type: "stdin", data: pasted });
  resetTermInput();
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
  if (key && samplesMap[key]) loadCodeIntoEditor(samplesMap[key]);
  sampleSelect.value = "";
});

lessonToggleBtn.addEventListener("click", () => setLessonVisible(lessonPane.classList.contains("hidden")));
lessonCloseBtn.addEventListener("click", () => setLessonVisible(false));
lessonPrevBtn.addEventListener("click", () => {
  if (currentLessonStep > 0) {
    currentLessonStep -= 1;
    localStorage.setItem(LESSON_STEP_KEY, String(currentLessonStep));
    renderLesson();
  }
});
lessonNextBtn.addEventListener("click", () => {
  if (currentLessonStep < lessonSteps.length - 1) {
    currentLessonStep += 1;
    localStorage.setItem(LESSON_STEP_KEY, String(currentLessonStep));
    renderLesson();
  }
});

let isResizing = false;
resizer.addEventListener("mousedown", () => {
  isResizing = true;
  resizer.classList.add("dragging");
  document.body.style.userSelect = "none";
});
window.addEventListener("mousemove", (e) => {
  if (!isResizing) return;
  const rect = workspace.getBoundingClientRect();
  const editorRect = editorPane.getBoundingClientRect();
  if (window.innerWidth <= 900) {
    const availH = Math.max(200, rect.bottom - editorRect.top);
    editorPane.style.height = `${Math.max(120, Math.min(availH - 120, e.clientY - editorRect.top))}px`;
  } else {
    const availW = Math.max(460, rect.right - editorRect.left);
    editorPane.style.width = `${Math.max(220, Math.min(availW - 220, e.clientX - editorRect.left))}px`;
  }
});
window.addEventListener("mouseup", () => {
  if (!isResizing) return;
  isResizing = false;
  resizer.classList.remove("dragging");
  document.body.style.userSelect = "";
});

setLessonVisible(localStorage.getItem(LESSON_OPEN_KEY) !== "0");
initLessonsAndSamples();
connectWebSocket();
