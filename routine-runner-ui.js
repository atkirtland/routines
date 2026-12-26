/* Routine Runner Obsidian/Dataview UI adapter. */
(async function ({ dv, app, moment, Notice, config }) {
const DIR = dv.current().file.folder;
const readDependency = path => app.vault.adapter.read(`${DIR}/${path}`);
const loader = (0, eval)(await readDependency("shared/loader.js"))(readDependency);
(0, eval)(await readDependency("routine-runner.js"));
const RR = globalThis.RoutineRunner;
const loadEmbed = await loader.load("routine-runner-embed.js");
const RRE = await loadEmbed(loader);
const createCache = await loader.load("routine/standalone-cache.js");
RRE.installStyles(document);
const DEFAULT_ESTIMATE_MS = config.defaultEstimateMs ?? RR.DEFAULT_ESTIMATE_MS;
const REDRAW_INTERVAL_MS = config.redrawIntervalMs ?? 1000;
const { formatDuration } = RR;

const container = dv.container;
container.empty();
container.addClass("rr-root");

let style = document.getElementById("routine-runner-style");
if (!style) {
  style = document.createElement("style");
  style.id = "routine-runner-style";
  document.head.appendChild(style);
}
style.textContent = await loader.read("routine/styles.css");

// Dataview tears down and re-runs this whole block on a debounced timer whenever
// any file in the vault changes (e.g. when we ourselves edit the routine note on
// Done) — it has no way to know this block doesn't care. A fresh `state` object
// on every run would silently dump the user back to the picker mid-routine, so
// state lives on `window` and survives across those re-executions.
const RR_STATE_KEY = "__routineRunnerState";
const STATE_VERSION = 5;
const CACHE_VERSION = 1;
// Keep live state out of Markdown: Dataview reindexes every changed Markdown
// file, so saving a .md cache causes a delayed full rerender after each action.
const CACHE_NAME = "routine-runner-state.yaml";
const runnerPath = dv.current().file.path;
const runnerDir = runnerPath.includes("/") ? runnerPath.slice(0, runnerPath.lastIndexOf("/")) : "";
const CACHE_PATH = RRE.cachePath(config.cacheDir, runnerDir, CACHE_NAME);

const defaultState = {
  version: STATE_VERSION,
  screen: "setup",
  noteQuery: "",
  file: null,
  tasks: [],
  runTasks: [],
  index: 0,
  intervalId: null,
  completedCount: 0,
  leaveUnchecked: false,
  headings: [],
  totalLines: 0,
  allTasks: [],
  sectionIdx: "",
  focusId: null,
  activeLeafId: null,
  sessions: {},
  retiredIds: [],
  totalLeafCount: 0,
  processedLeafCount: 0,
  actionHistory: [],
  initialTreeOrder: [],
  taskQuery: "",
  collapsedIds: [],
  setupCursorId: null,
  sessionLedger: [],
  cacheError: null,
  cacheWritable: true,
};

const priorState = window[RR_STATE_KEY];
// A Dataview re-run creates a new execution context. Retire the interval owned
// by the previous context up front; the new context starts its own below.
if (priorState?.intervalId) {
  clearInterval(priorState.intervalId);
  priorState.intervalId = null;
}
const state = priorState?.version === STATE_VERSION ? priorState : { ...defaultState };
window[RR_STATE_KEY] = state;

let refs = {};
const COORDINATOR_KEY = "__routineRunnerCoordinator";
const coordinator = window[COORDINATOR_KEY] ?? {
  actionTail: Promise.resolve(),
  saveTail: Promise.resolve(),
  countSaveTimer: null,
  countSaveGeneration: 0,
  latestWrittenCacheText: null,
  generation: 0,
  initialized: false,
  diagnostics: [],
};
window[COORDINATOR_KEY] = coordinator;
const viewGeneration = ++coordinator.generation;

function isCurrentView() { return coordinator.generation === viewGeneration; }

function enqueueAction(action) {
  const run = coordinator.actionTail.catch(() => {}).then(action);
  coordinator.actionTail = run.catch((error) => {
    const saveFailure = state.cacheError?.startsWith(`Could not save ${CACHE_NAME}:`);
    if (!saveFailure) state.cacheError = `Routine action failed: ${error.message}`;
    if (isCurrentView()) render();
    if (!saveFailure) new Notice(state.cacheError, 8000);
  });
  return run;
}

function reportDiagnostics(messages) {
  const unique = [...new Set(messages.filter(Boolean))];
  coordinator.diagnostics = unique;
}

const {
  queueSave, scheduleCountSave, flushCountSave, removeSessionsForIds, hydrateSessions,
  resetMissingCache, initializeFromCache,
} = createCache({
  CACHE_NAME, CACHE_PATH, CACHE_VERSION, Notice, RR, RRE, app, coordinator, state, viewGeneration,
  enqueueAction, isCurrentView, reportDiagnostics, currentSectionLabel, flatten, nodeMap, taskPath,
  enabledLeaves, loadFileData, recomputeTasksForSection, sectionLineRange, render,
});
async function loadFileData(file) {
  const content = await app.vault.read(file);
  return RR.parseRoutineText(content, DEFAULT_ESTIMATE_MS);
}

// A section runs from just after its heading to the next heading of the
// same or higher level (fewer #'s), or end of file.
function sectionLineRange(headings, totalLines, idx) {
  return RR.sectionLineRange(headings, totalLines, idx);
}

function currentSectionLabel() {
  if (state.sectionIdx === "") return null;
  const h = state.headings[parseInt(state.sectionIdx, 10)];
  return h ? h.text : null;
}

function recomputeTasksForSection() {
  const range = state.sectionIdx === ""
    ? { start: 0, end: state.totalLines }
    : sectionLineRange(state.headings, state.totalLines, parseInt(state.sectionIdx, 10));
  const included = new Map();
  const sourceById = new Map(state.allTasks.map((node) => [node.id, node]));
  for (const source of state.allTasks) {
    if (source.line < range.start || source.line >= range.end) continue;
    let blocked = source.checkable !== false && source.checked;
    for (let parentId = source.parentId; parentId && !blocked;) {
      const parent = sourceById.get(parentId);
      blocked = parent.checkable !== false && parent.checked;
      parentId = parent.parentId;
    }
    if (blocked) continue;
    included.set(source.id, { ...source, children: [], parentId: null, selected: true });
  }
  for (const node of included.values()) {
    const source = sourceById.get(node.id);
    if (source.parentId && included.has(source.parentId)) {
      node.parentId = source.parentId;
      included.get(source.parentId).children.push(node);
    }
  }
  state.tasks = RR.taskBearingTree([...included.values()].filter((n) => !n.parentId));
}

function applySection(idx) {
  state.sectionIdx = idx;
  state.collapsedIds = [];
  state.treeCollapseInitialized = false;
  recomputeTasksForSection();
  render();
}

function fuzzyScore(query, text) {
  return RR.fuzzyScore(query, text);
}

const VIEW_LIFECYCLE_KEY = "__routineRunnerViewCleanup";

// A Dataview rerun replaces this execution. Tear down the previous view's
// observer/listeners before installing this one's lifecycle hooks.
if (typeof window[VIEW_LIFECYCLE_KEY] === "function") {
  window[VIEW_LIFECYCLE_KEY]();
}

function stopTimer() {
  refs.sharedDispose?.();
}

function flatten(nodes) {
  return RR.flatten(nodes);
}

function nodeMap(nodes = state.runTasks) {
  return RR.nodeMap(nodes);
}

function effective(node, map) {
  return RR.effective(node, map);
}

function enabledLeaves(nodes) {
  return RR.enabledLeaves(nodes);
}

function readyParents(nodes = state.runTasks, retired = new Set(state.retiredIds)) {
  const runMap = nodeMap(nodes);
  const sourceRoots = state.allTasks.filter(node => !node.parentId);
  // Children count as handled when checked, skipped (retired), or not part
  // of this run, so a parent is offered even if some children were skipped.
  return RR.readyParents(sourceRoots, node => node.checked || retired.has(node.id) || !runMap.has(node.id),
    node => runMap.has(node.id) && !retired.has(node.id)).map(node => runMap.get(node.id));
}

function selectedRoutineTree(nodes) {
  return RR.selectedRoutineTree(nodes);
}

function currentTask() {
  return nodeMap().get(state.focusId) || null;
}

function currentSession() {
  if (!state.focusId) return null;
  return state.sessions[state.focusId] || (state.sessions[state.focusId] = {
    elapsedBeforeStartMs: 0,
    startedAt: null,
    count: 0,
  });
}

function elapsedForSession(session, now = Date.now()) {
  return RR.elapsedForSession(session, now);
}

function settleSession(session, now = Date.now()) {
  if (!session || session.startedAt === null) return;
  session.elapsedBeforeStartMs = (Number(session.elapsedBeforeStartMs) || 0) + Math.max(0, now - Number(session.startedAt));
  session.startedAt = null;
}

function activateCurrentSession(now = Date.now()) {
  const session = currentSession();
  if (session && session.startedAt === null) session.startedAt = now;
}

function taskPath(node, map = nodeMap()) {
  return RR.taskPath(node, map);
}

function pathLabel(node, map = nodeMap()) {
  return taskPath(node, map).map((part) => part.display).join(" → ");
}

function render() {
  // Done edits the source note before it advances and saves. That edit can
  // trigger a Dataview rerun while the old action is still on the action queue.
  // Prevent the retiring execution from clearing/rebuilding UI after the new
  // generation has taken ownership of the view.
  if (!isCurrentView()) return;
  refs.sharedDispose?.();
  container.empty();
  refs = {};
  const cacheTools = container.createDiv({ cls: "rr-cache-tools" });
  RRE.renderPurgeCacheButton(cacheTools, {
    onPurge: async () => {
      await enqueueAction(resetMissingCache);
      new Notice("Routine Runner cache purged");
    },
  });
  if (state.cacheError) container.createDiv({ cls: "rr-error", text: state.cacheError });
  if (coordinator.diagnostics.length) container.createDiv({
    cls: "rr-diagnostic",
    text: `Cache note: ${coordinator.diagnostics.join(" · ")}`,
  });
  if (state.screen === "run") renderRun();
  else if (state.screen === "done") renderDone();
  else renderSetup();
}

function renderNoteCombo() {
  const picker = RRE.renderNotePicker(container, {
    app, file: state.file, query: state.noteQuery, excludePath: CACHE_PATH,
    onQueryChange: value => { state.noteQuery = value; },
    onSelect: selectFile, moment,
    onNotice: message => new Notice(message, 6000),
  });
  if (!state.file) picker.input.focus();
}

function renderSectionCombo() {
  const input = container.createEl("input", {
    cls: "rr-input",
    attr: { type: "text", placeholder: "Filter sections… (leave blank for whole note)" },
  });
  input.value = currentSectionLabel() ?? "Whole note";
  const list = container.createDiv({ cls: "rr-pick-list rr-section-list" });
  list.style.display = "none";

  function options() {
    return [{ idx: "", text: "Whole note" }].concat(
      state.headings.map((h, idx) => ({ idx: String(idx), text: h.text, level: h.level }))
    );
  }

  function renderList(query) {
    list.empty();
    const opts = options();
    let matches;
    if (!query || query.trim() === "") {
      matches = opts;
    } else {
      matches = opts
        .map((o) => ({ ...o, score: fuzzyScore(query, o.text) }))
        .filter((o) => o.score >= 0)
        .sort((a, b) => b.score - a.score);
    }
    if (matches.length === 0) {
      list.createDiv({ cls: "rr-empty", text: "No matching sections." });
      return;
    }
    matches.forEach((o) => {
      const item = list.createDiv({ cls: "rr-pick-item" });
      if (o.idx === state.sectionIdx) item.addClass("rr-pick-item-active");
      const label = item.createSpan({ cls: "rr-section-label", text: o.text });
      label.style.setProperty("--rr-section-depth", String(o.level ? o.level - 1 : 0));
      item.addEventListener("mousedown", (e) => {
        e.preventDefault();
        list.style.display = "none";
        applySection(o.idx);
      });
    });
  }

  input.addEventListener("focus", () => {
    list.style.display = "block";
    renderList("");
  });
  input.addEventListener("input", () => {
    renderList(input.value);
  });
  input.addEventListener("blur", () => {
    list.style.display = "none";
    input.value = currentSectionLabel() ?? "Whole note";
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const first = list.querySelector(".rr-pick-item");
      if (first) first.dispatchEvent(new MouseEvent("mousedown"));
    } else if (e.key === "Escape") {
      list.style.display = "none";
      input.blur();
    }
  });
}

function renderSetup() {
  container.createEl("h3", { text: "Run a routine" });

  const toggleRow = container.createDiv({ cls: "rr-toggle-row" });
  const toggleId = "rr-leave-unchecked-" + Math.random().toString(36).slice(2);
  const toggle = toggleRow.createEl("input", {
    attr: { type: "checkbox", id: toggleId },
  });
  toggle.checked = state.leaveUnchecked;
  toggle.addEventListener("change", () => {
    state.leaveUnchecked = toggle.checked;
  });
  toggleRow.createEl("label", {
    text: "Leave tasks unchecked (don't record completion)",
    attr: { for: toggleId },
  });

  renderNoteCombo();

  if (!state.file) return;

  if (state.headings.length > 0) {
    renderSectionCombo();
  }

  if (state.tasks.length === 0) {
    container.createDiv({ cls: "rr-empty", text: "No open tasks (- [ ]) found in this section." });
    return;
  }

  const selectedCount = enabledLeaves(state.tasks).length;
  const startBtn = container.createEl("button", {
    cls: "rr-btn rr-btn-primary",
    text: selectedCount > 0
      ? `Start routine (${selectedCount} leaf task${selectedCount === 1 ? "" : "s"})`
      : "Select at least one leaf task",
  });
  startBtn.disabled = selectedCount === 0;
  startBtn.addEventListener("click", () => {
    RRE.primeDurationSound();
    return enqueueAction(async () => {
      // Persist only enabled leaves and the ancestors needed to retain their paths.
      state.runTasks = selectedRoutineTree(state.tasks);
      state.timing = {};
      const leaves = enabledLeaves(state.runTasks);
      state.index = 0;
      state.activeLeafId = leaves[0].id;
      state.focusId = leaves[0].id;
      state.sessions = {};
      state.retiredIds = [];
      state.totalLeafCount = leaves.length;
      state.processedLeafCount = 0;
      state.completedCount = 0;
      state.actionHistory = [];
      state.initialTreeOrder = flatten(state.runTasks).map(task => task.id);
      state.screen = "run";
      hydrateSessions();
      activateCurrentSession();
      render();
      await queueSave();
    });
  });

  RRE.renderSelection(container, {
    app,
    state,
    tasks: state.tasks,
    render,
    onMove: (node, delta) => enqueueAction(() => RRE.moveTask(app, state.file, node, delta)),
    onAdd: (node, description) => enqueueAction(async () => {
      const result = await RRE.addTaskAfter(app, state.file, node, description, false);
      const added = { ...result.task, id: `live-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, parentId: node.parentId, children: [], selected: true };
      for (const existing of state.allTasks) if (existing.line >= added.line) existing.line++;
      state.allTasks.push({ ...added });
      return added;
    }),
    onEstimate: (node, value) => enqueueAction(async () => {
      const updated = await RRE.updateTaskEstimate(app, state.file, node, value);
      state.allTasks.filter(task => task.id === node.id).forEach(task => Object.assign(task, updated));
      return updated;
    }),
    onCheck: (node, status) => enqueueAction(async () => {
      const updated = await RRE.checkTask(app, state.file, node, status);
      state.allTasks.filter(task => task.id === node.id).forEach(task => Object.assign(task, updated));
      return updated;
    }),
    onDelete: node => enqueueAction(async () => {
      const removed = await RRE.deleteTask(app, state.file, node);
      state.allTasks = state.allTasks.filter(task => task.line < removed.start || task.line >= removed.start + removed.count);
      state.allTasks.forEach(task => { if (task.line >= removed.start + removed.count) task.line -= removed.count; });
    }),
    onEditError: error => new Notice(`Task tree was not changed: ${error.message}`, 8000),
    onReset: recomputeTasksForSection,
  });
}

async function selectFile(file) {
  state.file = file;
  state.noteQuery = "";
  state.taskQuery = "";
  state.collapsedIds = [];
  state.treeCollapseInitialized = false;
  state.setupCursorId = null;
  const data = await loadFileData(file);
  state.headings = data.headings;
  state.totalLines = data.totalLines;
  state.allTasks = data.tasks;
  state.sectionIdx = "";
  recomputeTasksForSection();
  state.index = 0;
  state.completedCount = 0;
  state.screen = "setup";
  render();
}

async function stopRoutine() {
  await flushCountSave();
  settleSession(currentSession());
  stopTimer();
  const keepId = state.focusId;
  removeSessionsForIds(Object.keys(state.sessions).filter((id) => id !== keepId));
  state.screen = "setup";
  await queueSave();
  if (state.file) {
    const data = await loadFileData(state.file);
    state.headings = data.headings;
    state.totalLines = data.totalLines;
    state.allTasks = data.tasks;
    recomputeTasksForSection();
  }
  state.runTasks = [];
  render();
}

function renderRun() {
  const map = nodeMap();
  const task = currentTask();
  const session = currentSession();
  const leaves = enabledLeaves(state.runTasks);
  const runLabel = currentSectionLabel();
  const path = taskPath(map.get(state.activeLeafId), map);
  const view = RRE.renderRunCard(container, {
    app, task, taskKey: task.id, session, path, redrawIntervalMs: REDRAW_INTERVAL_MS,
    timing: state.timing || (state.timing = {}),
    onRefresh: () => enqueueAction(async () => { render(); await queueSave(); }),
    progressLabel: task.children.length
      ? `All child tasks have a status — mark a status for this parent — ${state.file.basename}${runLabel ? " › " + runLabel : ""}`
      : `Leaf ${state.processedLeafCount + 1} of ${state.totalLeafCount} — ${state.file.basename}${runLabel ? " › " + runLabel : ""}`,
    onStop: () => enqueueAction(async () => { RRE.setRunnerMode(state.timing, "stopped"); await stopRoutine(); }),
    onFocus: part => enqueueAction(() => focusTask(part.id)),
    onStateChange: scheduleCountSave,
    onPause: () => { if (session.startedAt === null) session.startedAt = Date.now(); else settleSession(session); enqueueAction(queueSave); },
    onSkip: () => enqueueAction(() => advance(false)),
    onDone: status => enqueueAction(() => completeCurrentTask(status)),
    onComment: (task, comment) => enqueueAction(async () => {
      const original = task.sourceLine;
      const updated = await RRE.saveTaskComment(app, state.file, task, comment);
      for (const node of [...state.allTasks, ...flatten(state.tasks), ...flatten(state.runTasks)]) {
        if (node.id === task.id && node.sourceLine === original) Object.assign(node, updated);
      }
      Object.assign(task, updated);
      await queueSave();
    }),
  });
  refs.sharedDispose = view.dispose;
  const treeHost = container.createDiv({ cls: "rr-run-tree" });
  const activePathIds = new Set(path.map(node => node.id));
  RRE.renderSelection(treeHost, {
    app, state, tasks: state.runTasks, currentKey: state.activeLeafId,
    processed: [...state.retiredIds, ...flatten(state.runTasks).filter(node => node.checked).map(node => node.id)],
    locked: node => activePathIds.has(node.id), render,
    onChange: () => {
      state.totalLeafCount = state.processedLeafCount + enabledLeaves(state.runTasks).filter(leaf => !state.retiredIds.includes(leaf.id)).length;
      scheduleCountSave();
    },
    onMove: (node, delta) => enqueueAction(async () => {
      await RRE.moveTask(app, state.file, node, delta);
      await queueSave();
    }),
    onAdd: (node, description) => enqueueAction(async () => {
      const result = await RRE.addTaskAfter(app, state.file, node, description, false);
      const added = { ...result.task, id: `live-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, children: [], selected: true };
      for (const existing of [...state.allTasks, ...flatten(state.runTasks)]) if (existing.line >= added.line) existing.line++;
      state.allTasks.push({ ...added, parentId: node.parentId });
      state.totalLeafCount++;
      await queueSave();
      return added;
    }),
    onEstimate: (node, value) => enqueueAction(async () => {
      const updated = await RRE.updateTaskEstimate(app, state.file, node, value);
      for (const copy of [...state.allTasks, ...flatten(state.tasks), ...flatten(state.runTasks)]) {
        if (copy.id === node.id) Object.assign(copy, updated);
      }
      await queueSave();
      return updated;
    }),
    onCheck: (node, status) => enqueueAction(async () => {
      const updated = await RRE.checkTask(app, state.file, node, status);
      for (const copy of [...state.allTasks, ...flatten(state.tasks), ...flatten(state.runTasks)]) {
        if (copy.id === node.id) Object.assign(copy, updated);
      }
      const branch = flatten([node]);
      const retired = new Set(state.retiredIds);
      const affected = branch.filter(task => RR.isRunnableLeaf(task) && !retired.has(task.id)).length;
      branch.forEach(task => retired.add(task.id));
      state.retiredIds = [...retired];
      state.processedLeafCount += affected;
      state.completedCount++;
      state.actionHistory.push({ key: node.id, kind: "done", retiredKeys: branch.map(task => task.id), affected, undo: updated.undo });
      await queueSave();
      return updated;
    }),
    onDelete: node => enqueueAction(async () => {
      const removed = await RRE.deleteTask(app, state.file, node);
      const deletedIds = new Set(flatten([node]).map(task => task.id));
      state.allTasks = state.allTasks.filter(task => task.line < removed.start || task.line >= removed.start + removed.count);
      for (const task of [...state.allTasks, ...flatten(state.tasks), ...flatten(state.runTasks)]) {
        if (!deletedIds.has(task.id) && task.line >= removed.start + removed.count) task.line -= removed.count;
      }
      deletedIds.forEach(id => { delete state.sessions[id]; });
      state.retiredIds = state.retiredIds.filter(id => !deletedIds.has(id));
    }),
    onEditError: error => new Notice(`Task tree was not changed: ${error.message}`, 8000),
    onReset: () => {
      const positions = new Map(state.initialTreeOrder.map((id, index) => [id, index]));
      const reset = nodes => { nodes.sort((a, b) => (positions.get(a.id) ?? 1e9) - (positions.get(b.id) ?? 1e9)); nodes.forEach(node => { if (!state.retiredIds.includes(node.id)) node.selected = true; reset(node.children); }); };
      reset(state.runTasks);
    },
    rewindTitle: (_node, id) => RRE.rewindTitle(state.actionHistory, id),
    onRewind: (_node, id) => { if (RRE.confirmRewind(state.actionHistory, id)) enqueueAction(() => rewindTo(id)); },
  });
}

function renderDone() {
  stopTimer();
  if (state.timing) RRE.setRunnerMode(state.timing, "stopped");
  RRE.renderSummary(container, { ...(state.timing ? RRE.runnerTotals(state.timing) : {}), processedCount: state.processedLeafCount, totalLeafCount: state.totalLeafCount, completedCount: state.completedCount }, {
    actionLabel: "Run another note",
    onAction: () => {
    state.file = null;
    state.noteQuery = "";
    state.headings = [];
    state.totalLines = 0;
    state.allTasks = [];
    state.tasks = [];
    state.runTasks = [];
    state.sectionIdx = "";
    state.screen = "setup";
    render();
    },
  });
}

async function focusTask(id) {
  await flushCountSave();
  const departingId = state.focusId;
  settleSession(currentSession());
  removeSessionsForIds([departingId]);
  state.focusId = id;
  activateCurrentSession();
  render();
  await queueSave();
}

async function advance(wasDone, undo = null) {
  await flushCountSave();
  settleSession(currentSession());
  if (wasDone) state.completedCount++;
  const focused = currentTask();
  const retired = new Set(state.retiredIds);
  const branchIds = new Set(flatten([focused]).map((node) => node.id));
  branchIds.forEach((id) => retired.add(id));
  const leaves = enabledLeaves(state.runTasks);
  const affectedLeaves = leaves.filter((leaf) => branchIds.has(leaf.id) && !state.retiredIds.includes(leaf.id));
  state.actionHistory.push({ key: focused.id, kind: wasDone ? "done" : "skip", retiredKeys: [...branchIds], affected: affectedLeaves.length, undo });
  state.processedLeafCount += affectedLeaves.length;
  state.retiredIds = [...retired];
  const next = readyParents(state.runTasks, retired)[0] || leaves.find((leaf) => !retired.has(leaf.id));
  if (next) {
    state.index++;
    state.activeLeafId = next.id;
    state.focusId = next.id;
    state.screen = "run";
    activateCurrentSession();
  } else {
    state.screen = "done";
  }
  render();
  await queueSave();
}

// Terminal status choices first use Tasks' completion transformation so recurrence
// and on-completion behavior are preserved. The completed occurrence is then
// converted to the chosen symbol and its date marker is normalized for that type.
async function completeCurrentTask(selectedStatus = null) {
  if (state.leaveUnchecked) {
    await advance(true);
    return;
  }

  const task = currentTask();
  const session = currentSession();
  const content = await app.vault.read(state.file);
  const lines = content.split("\n");
  let rawLine = lines[task.line];

  if (rawLine !== task.sourceLine) {
    const matches = [];
    lines.forEach((line, idx) => {
      if (line === task.sourceLine) matches.push(idx);
    });

    if (matches.length === 1) {
      task.line = matches[0];
      rawLine = lines[task.line];
    } else {
      const reason = matches.length === 0
        ? "it could not be found in the note"
        : "more than one identical task was found in the note";
      new Notice(
        `Could not complete “${task.display}”: ${reason}. Stop and restart the routine to reload the tasks.`,
        8000,
      );
      return;
    }
  }

  // Both hosts use the same Tasks-plugin transformation and 🏁/🥅 result metadata.
  const elapsedMs = task.children.length
    ? RRE.subtreeElapsedTotal(state, task, node => node.id)
    : elapsedForSession(session);
  const transaction = await RRE.completeTaskTransaction(app, state.file, content, task.line, selectedStatus, {
    elapsedMs, count: session.count, goalCount: task.goalCount,
  });
  const completedLine = transaction.undo.afterLines[0];
  const completedStatus = completedLine.match(RR.TASK_LINE_RE)?.[2] ?? " ";
  for (const copy of [task, ...state.allTasks.filter(node => node.id === task.id)]) {
    copy.checked = completedStatus !== " ";
    copy.sourceLine = completedLine;
  }
  const nextContent = transaction.content;
  const shift = nextContent.split(/\r?\n/).length - lines.length;
  if (shift !== 0) {
    flatten(state.runTasks).forEach((t) => { if (t.line > task.line) t.line += shift; });
  }

  await advance(true, transaction.undo);
}

async function rewindTo(id) {
  await flushCountSave();
  const index = state.actionHistory.findIndex(action => action.key === id);
  if (index < 0) return;
  settleSession(currentSession());
  const undone = state.actionHistory.slice(index);
  const tokens = undone.filter(action => action.kind === "done" && action.undo).map(action => action.undo);
  if (tokens.length) {
    const content = await app.vault.read(state.file);
    await RRE.undoCompletionTransactions(app, state.file, content, tokens);
  }
  const map = nodeMap();
  undone.filter(action => action.kind === "done" && action.undo?.beforeLines?.length).forEach(action => {
    const node = map.get(action.key), restored = RR.parseRoutineText(action.undo.beforeLines[0], DEFAULT_ESTIMATE_MS).tasks[0];
    if (node && restored) Object.assign(node, { sourceLine: action.undo.beforeLines[0], display: restored.display, comment: restored.comment, checked: false });
  });
  const retired = new Set(state.retiredIds);
  undone.forEach(action => (action.retiredKeys || []).forEach(key => retired.delete(key)));
  state.retiredIds = [...retired];
  state.processedLeafCount = Math.max(0, state.processedLeafCount - undone.reduce((sum, action) => sum + (action.affected || 0), 0));
  state.completedCount = Math.max(0, state.completedCount - undone.filter(action => action.kind === "done").length);
  state.actionHistory = state.actionHistory.slice(0, index);
  const target = map.get(id);
  const leaf = target && (RR.isRunnableLeaf(target) ? target : flatten([target]).find(RR.isRunnableLeaf));
  state.activeLeafId = leaf?.id || id; state.focusId = id; state.screen = "run";
  const session = currentSession();
  if (state.timing?.mode !== "break") session.startedAt = Date.now();
  render(); await queueSave();
}

await initializeFromCache();

let containerAttached = document.body.contains(container);

function syncViewAttachment() {
  const isAttached = document.body.contains(container);
  if (isAttached === containerAttached) return;
  containerAttached = isAttached;
  if (!isAttached) {
    // Keep timestamp-based session time running, but suspend work that only
    // serves this view while Obsidian has its DOM detached.
    stopTimer();
    return;
  }
  if (state.screen === "run") render();
}

const watchdog = new MutationObserver(syncViewAttachment);
watchdog.observe(document.body, { childList: true, subtree: true });

const cleanupView = () => {
  watchdog.disconnect();
  stopTimer();
  if (window[VIEW_LIFECYCLE_KEY] === cleanupView) delete window[VIEW_LIFECYCLE_KEY];
};
window[VIEW_LIFECYCLE_KEY] = cleanupView;
})(globalThis.__routineRunnerEntry);
