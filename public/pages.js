/*
 * Page routing, chapter list, subtopic / problem workspace and the problem input methods.
 * Uses the editor and terminal globals defined in app.js.
 */

const USER_PROBLEMS_KEY = "local_c_problems_v1";
const CHALLENGE_ID = "practice-challenge";
const MAX_PROBLEM_FILE_BYTES = 256 * 1024;

const PANELS = [
  { key: "ide", label: "IDE code editor" },
  { key: "terminal", label: "Terminal" },
  { key: "tests", label: "TestCases" }
];

const PASTE_PLACEHOLDER = `Title of the problem
Write the problem statement here.

--- input
(what the program reads)
--- output
(what it should print)`;

const pageEls = {
  home: document.getElementById("page-home"),
  learn: document.getElementById("page-learn"),
  practice: document.getElementById("page-practice"),
  workspace: document.getElementById("page-workspace")
};
const chapterListEl = document.getElementById("chapter-list");
const problemListEl = document.getElementById("problem-list");
const contentPaneEl = document.getElementById("content-pane");
const testsBodyEl = document.getElementById("tests-body");
const railEl = document.getElementById("rail");
const backEl = document.getElementById("workspace-back");
const crumbEl = document.getElementById("workspace-crumb");
const addFeedbackEl = document.getElementById("add-feedback");
const methodForm = document.getElementById("method-form");
const formTitleEl = document.getElementById("form-title");
const formStatementEl = document.getElementById("form-statement");
const formCasesEl = document.getElementById("form-cases");
const methodPasteForm = document.getElementById("method-paste");
const pasteTextEl = document.getElementById("paste-text");
const fileInputEl = document.getElementById("file-input");

let chapters = [];
let challenge = null;
let contentState = "loading";
let folderProblems = [];
let folderErrors = [];
let userProblems = readUserProblems();
let activePanel = null;
const openChapters = new Set();

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Renders `code` and **bold** spans as DOM nodes (never as raw HTML). */
function appendInlineFormattedText(container, text) {
  for (const part of String(text).split(/(`[^`]+`|\*\*[^*]+\*\*)/g)) {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      container.appendChild(el("code", null, part.slice(1, -1)));
    } else if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      container.appendChild(el("strong", null, part.slice(2, -2)));
    } else {
      container.appendChild(document.createTextNode(part));
    }
  }
}

function actionButton(label, onClick) {
  const button = el("button", "light-btn", label);
  button.type = "button";
  button.addEventListener("click", onClick);
  return button;
}

/* ---------- Side panels ---------- */

function setMaximized(panel, maximized) {
  panel.classList.toggle("maximized", maximized);
  const button = panel.querySelector(".panel-full");
  const label = maximized ? "Exit full screen" : "Full screen";
  button.title = label;
  button.setAttribute("aria-label", label);
}

function showPanel(key, maximize) {
  const wasMaximized = Boolean(document.querySelector(".side-panel.maximized"));
  activePanel = key;
  for (const panel of document.querySelectorAll(".side-panel")) {
    const isActive = panel.dataset.panel === key;
    panel.hidden = !isActive;
    setMaximized(panel, isActive && (maximize ?? wasMaximized));
  }
  pageEls.workspace.classList.toggle("panel-open", Boolean(key));
  if (!key) contentPaneEl.style.flexBasis = "";
  renderRail();
  if (key === "terminal") terminal.scheduleRender();
  if (key === "ide") updateGutterAndCursor();
}

/** No panel open: one bar per panel. A panel open: a single "See next" bar. */
function renderRail() {
  let bars = PANELS.map((panel) => ({ ...panel, target: panel.label }));
  if (activePanel) {
    const index = PANELS.findIndex((panel) => panel.key === activePanel);
    const next = PANELS[(index + 1) % PANELS.length];
    bars = [{ key: next.key, label: "See next", target: next.label }];
  }

  railEl.replaceChildren(
    ...bars.map((bar) => {
      const wrap = el("div", "rail-bar");

      const open = el("button", "rail-open");
      open.type = "button";
      open.title = `Open ${bar.target}`;
      open.append(el("span", "rail-label", bar.label), el("span", "rail-chevron", ">"));
      open.addEventListener("click", () => showPanel(bar.key, false));

      const full = el("button", "rail-full", "\u26F6");
      full.type = "button";
      full.title = `Open ${bar.target} full screen`;
      full.setAttribute("aria-label", full.title);
      full.addEventListener("click", () => showPanel(bar.key, true));

      wrap.append(open, full);
      return wrap;
    })
  );
}

/* ---------- Chapter list ---------- */

function renderChapters() {
  if (contentState !== "ready") {
    const text = contentState === "loading" ? "Loading..." : "Could not load lessons from server.";
    chapterListEl.replaceChildren(el("p", "empty-note", text));
    return;
  }

  chapterListEl.replaceChildren(
    ...chapters.map((chapter, chapterIndex) => {
      const isOpen = openChapters.has(chapterIndex);
      const block = el("section", "chapter");

      const head = el("button", "chapter-head");
      head.type = "button";
      head.setAttribute("aria-expanded", String(isOpen));
      head.append(
        el("span", "chapter-name", `Chapter ${chapterIndex + 1} : ${chapter.title}`),
        el("span", "chapter-toggle", isOpen ? "\u2227" : "Subchapter  \u2228")
      );
      head.addEventListener("click", () => {
        if (isOpen) openChapters.delete(chapterIndex);
        else openChapters.add(chapterIndex);
        renderChapters();
        chapterListEl.querySelectorAll(".chapter-head")[chapterIndex].focus();
      });
      block.appendChild(head);

      if (isOpen) {
        const list = el("div", "part-list");
        chapter.parts.forEach((part, partIndex) => {
          const link = el("a", "pill-btn", `part ${partIndex + 1} : ${part.title}`);
          link.href = `#/learn/${chapterIndex + 1}/${partIndex + 1}`;
          list.appendChild(link);
        });
        if (!chapter.parts.length) list.appendChild(el("p", "empty-note", "Subtopics not added yet."));
        block.appendChild(list);
      }
      return block;
    })
  );
}

/* ---------- Subtopic and problem workspace ---------- */

function renderSection(section, container) {
  if (section.title) container.appendChild(el("h2", null, section.title));

  for (const paragraph of section.paragraphs || []) {
    const p = el("p");
    appendInlineFormattedText(p, paragraph);
    container.appendChild(p);
  }

  if (section.callout) {
    const box = el("div", "lesson-callout");
    box.appendChild(el("strong", null, `${section.callout.label}: `));
    appendInlineFormattedText(box, section.callout.text);
    container.appendChild(box);
  }

  if (section.table) {
    const table = el("table", "lesson-table");
    const headRow = table.createTHead().insertRow();
    for (const header of section.table.headers) headRow.appendChild(el("th", null, header));
    const body = table.createTBody();
    for (const cells of section.table.rows) {
      const row = body.insertRow();
      cells.forEach((cell, index) => {
        const td = row.insertCell();
        if (index === 0) td.appendChild(el("code", null, cell));
        else td.textContent = cell;
      });
    }
    container.appendChild(table);
  }

  if (section.code) {
    container.appendChild(el("pre", "code-preview", section.code.trimEnd()));
    const actions = el("div", "content-actions");
    const load = (code) => {
      loadCodeIntoEditor(code);
      showPanel("ide");
    };
    if (section.isChallenge) {
      actions.append(
        actionButton("Load Starter", () => load(section.code)),
        actionButton("Show Solution", () => load(section.solutionCode))
      );
    } else {
      actions.append(
        actionButton("Load in Editor", () => load(section.code)),
        actionButton("Load & Run", () => {
          loadCodeIntoEditor(section.code);
          runCode();
        })
      );
    }
    container.appendChild(actions);
  }
}

function renderTests(testCases, isChallenge) {
  const frag = document.createDocumentFragment();

  if (isChallenge) {
    const feedback = el("div", "lesson-feedback");
    feedback.setAttribute("role", "status");
    const check = el("button", "btn btn-primary", "Check Output");
    check.type = "button";
    check.addEventListener("click", async () => {
      let result;
      try {
        const response = await fetch("/api/check", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ output: capturedProgramOutput, exitCode: lastRunExitCode })
        });
        result = await response.json();
      } catch {
        result = { ok: false, message: "Could not reach the server." };
      }
      feedback.textContent = result.message || "";
      feedback.className = `lesson-feedback ${result.ok ? "pass" : "fail"}`;
    });
    frag.append(el("p", null, "Run your program, then check what it printed."), check, feedback);
  } else {
    testCases.forEach((testCase, index) => {
      const block = el("div", "test-case");
      block.append(
        el("h3", null, `Case ${index + 1}`),
        el("div", "test-label", "Input"),
        el("pre", null, testCase.input),
        el("div", "test-label", "Expected output"),
        el("pre", null, testCase.output)
      );
      frag.appendChild(block);
    });
    if (!testCases.length) frag.appendChild(el("p", null, "No test cases added yet."));

    // Running test cases is not built yet, so this button is intentionally not wired up.
    const run = el("button", "btn", "Run test cases");
    run.type = "button";
    run.title = "Not connected yet";
    frag.appendChild(run);
  }

  testsBodyEl.replaceChildren(frag);
}

function enterWorkspace(backHref, backLabel, crumb) {
  const wasHidden = pageEls.workspace.hidden;
  showPage("workspace");
  if (wasHidden) showPanel(null);
  backEl.href = backHref;
  backEl.textContent = `\u2039 ${backLabel}`;
  crumbEl.textContent = crumb;
  contentPaneEl.scrollTop = 0;
}

function showWorkspaceMessage(message) {
  contentPaneEl.replaceChildren(el("p", null, message));
  testsBodyEl.replaceChildren();
}

function openSubtopic(chapterIndex, partIndex) {
  enterWorkspace("#/learn", "Chapters", `Chapter ${chapterIndex + 1} \u00B7 part ${partIndex + 1}`);
  if (contentState !== "ready") {
    showWorkspaceMessage(contentState === "loading" ? "Loading..." : "Could not load lessons from server.");
    return;
  }

  const part = chapters[chapterIndex]?.parts[partIndex];
  if (!part) {
    location.replace("#/learn");
    return;
  }
  openChapters.add(chapterIndex);

  const frag = document.createDocumentFragment();
  frag.appendChild(el("h1", null, part.title));
  for (const section of part.sections) renderSection(section, frag);
  if (!part.sections.length) frag.appendChild(el("p", null, "Content for this subtopic has not been added yet."));

  const nav = el("nav", "part-nav");
  const addNavLink = (index, label) => {
    if (!chapters[chapterIndex].parts[index]) return;
    const link = el("a", "light-btn", label);
    link.href = `#/learn/${chapterIndex + 1}/${index + 1}`;
    nav.appendChild(link);
  };
  addNavLink(partIndex - 1, "\u2039 Previous part");
  addNavLink(partIndex + 1, "Next part \u203A");
  frag.appendChild(nav);

  contentPaneEl.replaceChildren(frag);
  renderTests([], false);
}

function openProblem(id) {
  enterWorkspace("#/practice", "Problems", "Practice problem");
  const isChallenge = id === CHALLENGE_ID;
  const problem = isChallenge
    ? challenge
    : [...userProblems, ...folderProblems].find((item) => item.id === id);

  if (!problem) {
    if (contentState === "loading") showWorkspaceMessage("Loading...");
    else location.replace("#/practice");
    return;
  }

  const frag = document.createDocumentFragment();
  frag.appendChild(el("h1", null, problem.title));
  if (isChallenge) {
    renderSection({ ...problem, title: "" }, frag);
  } else {
    frag.appendChild(el("p", "statement", problem.statement));
    problem.testCases.forEach((testCase, index) => {
      frag.append(
        el("h2", null, `Example ${index + 1}`),
        el("pre", "code-preview", `Input:\n${testCase.input}\n\nOutput:\n${testCase.output}`)
      );
    });
  }

  contentPaneEl.replaceChildren(frag);
  renderTests(problem.testCases || [], isChallenge);
}

/* ---------- Problem storage and parsing ---------- */

function newProblemId() {
  return `u-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function normalizeProblem(raw, fallbackTitle) {
  if (!raw || typeof raw !== "object") throw new Error("Each problem must be an object.");
  const title = String(raw.title || fallbackTitle || "").trim();
  const statement = String(raw.statement || "").trim();
  if (!title || !statement) throw new Error("A problem needs a title and a statement.");
  const testCases = (Array.isArray(raw.testCases) ? raw.testCases : []).map((testCase) => ({
    input: String(testCase?.input ?? ""),
    output: String(testCase?.output ?? "")
  }));
  return { title, statement, testCases };
}

/** Plain-text layout: title line, statement, then "--- input" / "--- output" blocks. */
function parseProblemText(text, fallbackTitle) {
  let title = "";
  const statement = [];
  const cases = [];
  let current = null;
  let target = statement;

  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const marker = line.trim().match(/^---\s*(input|output)$/i);
    if (marker) {
      const kind = marker[1].toLowerCase();
      if (kind === "input" || !current || current.output) {
        current = { input: null, output: null };
        cases.push(current);
      }
      current[kind] = [];
      target = current[kind];
    } else if (!title && target === statement && line.trim()) {
      title = line.replace(/^#+\s*/, "").trim();
    } else {
      target.push(line);
    }
  }

  const joined = (lines) => (lines || []).join("\n").replace(/\n+$/, "");
  return normalizeProblem(
    {
      title,
      statement: statement.join("\n"),
      testCases: cases.map((c) => ({ input: joined(c.input), output: joined(c.output) }))
    },
    fallbackTitle
  );
}

/**
 * True for `{"`, `[{` and a bracket alone on the first line.
 * A bracketed title such as "[Easy] Sum of two" is plain text.
 */
function looksLikeJson(text) {
  return /^(\{\s*["}]|\[\s*[[{\]]|[[{][ \t\r]*\n)/.test(text);
}

/** Returns a list of problems from a .json, .txt or .md source. */
function parseProblemSource(text, name) {
  const clean = text.replace(/^\uFEFF/, "").trim();
  const fallbackTitle = name.replace(/\.(txt|md|json)$/i, "");
  if (/\.json$/i.test(name) || looksLikeJson(clean)) {
    const data = JSON.parse(clean);
    return (Array.isArray(data) ? data : [data]).map((item) => normalizeProblem(item, fallbackTitle));
  }
  return [parseProblemText(clean, fallbackTitle)];
}

function readUserProblems() {
  try {
    const stored = JSON.parse(localStorage.getItem(USER_PROBLEMS_KEY) || "[]");
    return Array.isArray(stored) ? stored : [];
  } catch {
    return [];
  }
}

function showAddFeedback(message, failed) {
  addFeedbackEl.textContent = message;
  addFeedbackEl.classList.toggle("fail", Boolean(failed));
}

function saveUserProblems(next) {
  try {
    localStorage.setItem(USER_PROBLEMS_KEY, JSON.stringify(next));
  } catch {
    showAddFeedback("Browser storage is full, so nothing was saved.", true);
    return false;
  }
  userProblems = next;
  renderProblemList();
  return true;
}

function addUserProblems(problems) {
  const added = problems.map((problem) => ({ ...problem, id: newProblemId() }));
  if (!saveUserProblems([...userProblems, ...added])) return false;
  const names = added.map((problem) => `"${problem.title}"`).join(", ");
  showAddFeedback(`Saved ${names} in this browser.`);
  return true;
}

function downloadProblem(problem) {
  const { title, statement, testCases } = problem;
  const blob = new Blob([JSON.stringify({ title, statement, testCases }, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = el("a");
  link.href = url;
  link.download = `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "problem"}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

async function loadFolderProblems() {
  folderProblems = [];
  folderErrors = [];
  try {
    const response = await fetch("/api/problems");
    const data = await response.json();
    for (const file of data.files || []) {
      try {
        parseProblemSource(file.content, file.name).forEach((problem, index) => {
          folderProblems.push({ ...problem, id: `f-${file.name}-${index}` });
        });
      } catch (error) {
        folderErrors.push(`Could not read problems/${file.name}: ${error.message}`);
      }
    }
  } catch {
    folderErrors.push("Could not load the problems/ folder from the server.");
  }
}

function renderProblemList() {
  const row = (problem, source) => {
    const wrap = el("div", "problem-row");
    const link = el("a", "block-btn");
    link.href = `#/practice/${encodeURIComponent(problem.id)}`;
    link.append(el("span", null, problem.title), el("span", "problem-source", source));
    wrap.appendChild(link);
    return wrap;
  };

  const rows = [];
  if (challenge) rows.push(row({ ...challenge, id: CHALLENGE_ID }, "Built in"));
  rows.push(...folderProblems.map((problem) => row(problem, "problems/ folder")));
  for (const problem of userProblems) {
    const wrap = row(problem, "This browser");
    wrap.append(
      actionButton("Download", () => downloadProblem(problem)),
      actionButton("Delete", () => {
        if (!window.confirm(`Delete "${problem.title}" from this browser?`)) return;
        saveUserProblems(userProblems.filter((item) => item.id !== problem.id));
      })
    );
    rows.push(wrap);
  }
  rows.push(...folderErrors.map((message) => el("p", "add-feedback fail", message)));
  if (!rows.length) rows.push(el("p", "empty-note", contentState === "loading" ? "Loading..." : "No problems yet."));
  problemListEl.replaceChildren(...rows);
}

/* ---------- Problem input methods ---------- */

function addFormCase() {
  const wrap = el("div", "form-case");
  for (const [name, label] of [["input", "Test input"], ["output", "Expected output"]]) {
    const field = el("label", null, label);
    const area = el("textarea");
    area.rows = 2;
    area.dataset.field = name;
    field.appendChild(area);
    wrap.appendChild(field);
  }
  wrap.appendChild(actionButton("Remove", () => wrap.remove()));
  formCasesEl.appendChild(wrap);
}

methodForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const testCases = [...formCasesEl.querySelectorAll(".form-case")]
    .map((wrap) => ({
      input: wrap.querySelector('[data-field="input"]').value,
      output: wrap.querySelector('[data-field="output"]').value
    }))
    .filter((testCase) => testCase.input || testCase.output);
  try {
    const problem = normalizeProblem({
      title: formTitleEl.value,
      statement: formStatementEl.value,
      testCases
    });
    if (!addUserProblems([problem])) return;
  } catch (error) {
    showAddFeedback(error.message, true);
    return;
  }
  methodForm.reset();
  formCasesEl.replaceChildren();
  addFormCase();
});

methodPasteForm.addEventListener("submit", (event) => {
  event.preventDefault();
  try {
    if (!addUserProblems(parseProblemSource(pasteTextEl.value, ""))) return;
    methodPasteForm.reset();
  } catch (error) {
    showAddFeedback(error.message, true);
  }
});

fileInputEl.addEventListener("change", async () => {
  const problems = [];
  const errors = [];
  for (const file of fileInputEl.files) {
    try {
      if (file.size > MAX_PROBLEM_FILE_BYTES) throw new Error("File is larger than 256 KB.");
      problems.push(...parseProblemSource(await file.text(), file.name));
    } catch (error) {
      errors.push(`${file.name}: ${error.message}`);
    }
  }
  fileInputEl.value = "";
  if (problems.length && !addUserProblems(problems)) return;
  if (errors.length) {
    const saved = problems.length ? `${addFeedbackEl.textContent}\n` : "";
    showAddFeedback(saved + errors.join("\n"), true);
  }
});

document.getElementById("add-case-btn").addEventListener("click", addFormCase);

document.getElementById("reload-folder-btn").addEventListener("click", async () => {
  await loadFolderProblems();
  renderProblemList();
  showAddFeedback(`Found ${folderProblems.length} problem(s) in the problems/ folder.`);
});

for (const tab of document.querySelectorAll(".method-tab")) {
  tab.addEventListener("click", () => {
    for (const other of document.querySelectorAll(".method-tab")) {
      other.classList.toggle("active", other === tab);
      other.setAttribute("aria-selected", String(other === tab));
    }
    for (const panel of document.querySelectorAll(".method-panel")) {
      panel.hidden = panel.dataset.method !== tab.dataset.method;
    }
    showAddFeedback("");
  });
}

/* ---------- Routing and startup ---------- */

function showPage(name) {
  for (const [key, node] of Object.entries(pageEls)) node.hidden = key !== name;
}

function route() {
  const [section, first, second] = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);

  if (section === "learn" && first && second) {
    openSubtopic(Number(first) - 1, Number(second) - 1);
  } else if (section === "learn") {
    showPage("learn");
    renderChapters();
  } else if (section === "practice" && first) {
    let id = first;
    try {
      id = decodeURIComponent(first);
    } catch {
      // Keep the raw value; an unknown id falls back to the problem list.
    }
    openProblem(id);
  } else if (section === "practice") {
    showPage("practice");
    showAddFeedback("");
    renderProblemList();
  } else {
    showPage("home");
  }
}

async function loadContent() {
  try {
    const response = await fetch("/api/lessons");
    const data = await response.json();
    samplesMap = data.samples || {};
    chapters = data.chapters || [];
    challenge = data.challenge || null;
    if (!localStorage.getItem(STORAGE_KEY) && samplesMap.interactive) {
      loadCodeIntoEditor(samplesMap.interactive);
    }
    await loadFolderProblems();
    contentState = "ready";
  } catch {
    contentState = "failed";
  }
  route();
}

for (const panel of document.querySelectorAll(".side-panel")) {
  panel.querySelector(".panel-full").addEventListener("click", () => {
    setMaximized(panel, !panel.classList.contains("maximized"));
    terminal.scheduleRender();
  });
  panel.querySelector(".panel-close").addEventListener("click", () => showPanel(null));
}

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  const panel = document.querySelector(".side-panel.maximized");
  if (panel) setMaximized(panel, false);
});

pasteTextEl.placeholder = PASTE_PLACEHOLDER;
addFormCase();
renderRail();
window.addEventListener("hashchange", route);
route();
loadContent();
