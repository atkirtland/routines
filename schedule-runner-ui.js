/* Schedule Runner Obsidian/Dataview UI adapter. */
(async function ({ dv, app, moment, Notice, config }) {
const DIR = dv.current().file.folder;
const container = dv.container;
const configKey = JSON.stringify(config);
const mounted = container.scheduleRunnerMount;
if (mounted?.configKey === configKey) {
  const reattached = mounted.root.parentNode !== container;
  if (reattached) container.appendChild(mounted.root);
  await window.__scheduleRunnerRoutineCoordinator?.actionTail.catch(() => {});
  if (mounted.current()) {
    if (reattached) mounted.restoreNowAfterAttach?.();
    return;
  }
}
const dependencies = new Map();
const stamp = path => app.vault.getAbstractFileByPath(path)?.stat?.mtime ?? null;
const watch = path => dependencies.set(path, stamp(path));
const CORE_PATH = `${DIR}/schedule-runner.js`;
const UNDO_KEY = "__scheduledBlocksUndo";

try {
  // The core is a UMD module. Evaluating it only installs one namespaced object.
  (0, eval)(await app.vault.adapter.read(CORE_PATH));
  const SB = globalThis.ScheduleRunner;
  (0, eval)(await app.vault.adapter.read(`${DIR}/routine-runner.js`));
  (0, eval)(await app.vault.adapter.read(`${DIR}/routine-runner-embed.js`));
  const RR = globalThis.RoutineRunner;
  const RRE = globalThis.RoutineRunnerEmbed;
  const STATE_PATH = RRE.cachePath(config.cacheDir, DIR, "schedule-runner-state.yaml");
  RRE.installStyles(document);
  const modePath = config.modesPath ?? "config/time/modes.json";
  const modeFile = await app.vault.adapter.exists?.(modePath);
  const modes = SB.compileModes(modeFile ? JSON.parse(await app.vault.adapter.read(modePath)) : {
    groups: {
      intentional: { members: ["w", "p", "f", "z", "x", "?"], exclusive: true, analysisRow: true, colorPriority: 1 },
    },
    modes: {
      w: { pattern: "^w", label: "Work", color: "#3296ff" },
      p: { pattern: "^p", label: "Personal", color: "#ff3296" },
      f: { pattern: "^f", label: "Fun", color: "#ffa500" },
      z: { pattern: "^z", label: "Sleep", color: "#9632ff" },
      x: { pattern: "^x", label: "Waste", color: "#8b4513" },
      "?": { pattern: "^[?]$", label: "Untracked time", color: "#000000" },
    },
  });
  const exclusiveGroups = modes.groups.filter(group => group.exclusive);
  const isSleep = entry => SB.matchingModes(modes, SB.entryTags(entry)).some(mode => mode.name === "z");
  function categoryOf(entry) {
    return SB.groupCategories(modes, SB.entryTags(entry), entry.category, exclusiveGroups);
  }
  const categoryLabel = entry => Object.values(categoryOf(entry)).join(", ");
  const rawRegistry = config.registry;
  const registry = SB.validateRegistry(rawRegistry);
  if (!registry.ok) throw new Error(`Invalid Schedule Runner registry:\n${registry.errors.join("\n")}`);

  const daily = app.internalPlugins.plugins["daily-notes"]?.instance;
  const cfg = daily?.options || {};
  const format = cfg.format || "YYYY-MM-DD";
  const folder = (cfg.folder || "").replace(/\/$/, "");
  let selectedDate = moment().format("YYYY-MM-DD");
  const pathForDate = date => `${folder ? folder + "/" : ""}${moment(date, "YYYY-MM-DD", true).format(format)}.md`;
  let dailyPath, file;
  const selectDailyNote = () => {
    dailyPath = pathForDate(selectedDate);
    file = app.vault.getAbstractFileByPath(dailyPath);
  };

  mounted?.disposeTimeline?.();
  container.empty();
  const root = container.createEl("div");
  for (const path of [CORE_PATH, `${DIR}/schedule-runner-ui.js`, `${DIR}/routine-runner.js`, `${DIR}/routine-runner-embed.js`, modePath]) watch(path);
  const taskViews = new Map(), updateRoutineControls = [];
  const onTaskRefresh = (path, update) => {
    if (!taskViews.has(path)) taskViews.set(path, []);
    taskViews.get(path).push(update);
  };
  let syncDailyText, refreshAnalysis;
  async function refreshTasks(path) {
    const target = app.vault.getAbstractFileByPath(path);
    if (!target) return;
    const content = await app.vault.read(target);
    if (path === dailyPath && !syncDailyText(content)) { await render(); return; }
    watch(path);
    for (const update of taskViews.get(path) || []) update(content);
    if (analysisDependencies.has(path)) { selectedRecord = null; await refreshAnalysis?.(); }
    updateRoutineControls.forEach(update => update());
  }
  let activeTab = mounted?.activeTab?.() === "Block details" ? "Block details" : "Time";
  let timeView = mounted?.timeView?.() || "Calendar";
  const mapSelection = mounted?.mapSelection?.() || { date: selectedDate, level: "Year", camera: { azimuth: 0, tilt: 50 }, dayCamera: { azimuth: 25, tilt: 55 } };
  mapSelection.level ??= "Year";
  mapSelection.dayCamera ??= { azimuth: 25, tilt: 55 };
  mapSelection.dayLayout ??= "Helix";
  mapSelection.clockCamera ??= { azimuth: 0, tilt: 0 };
  let selectedRecord = null;
  let analysisFilters = mounted?.analysisFilters?.();
  const analysisStorageKey = `schedule-runner-analysis:${app.vault.getName?.() || "vault"}:${DIR}`;
  if (!analysisFilters) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(analysisStorageKey));
      if (typeof saved?.from === "string" && typeof saved?.to === "string" && typeof saved?.tags === "string") analysisFilters = saved;
    } catch (_) {}
  }
  let analysisRevision = 0;
  let paintCalendarFilter = () => {};
  let paintDateSelector = () => {};
  let paintTimeMap = () => {};
  const analysisDependencies = new Map();
  let switchSource = null, startSince = null, scrollToSelector = false;
  let taskPickerKey = null;
  const closedTaskPickers = new Set();
  root.empty(); root.addClass("sb-root");
  const style = document.createElement("style");
  style.textContent = `.sb-root{display:grid;grid-template-columns:minmax(0,1fr);gap:.7em}.sb-card{border:1px solid var(--background-modifier-border);border-radius:8px;padding:.8em}.sb-active{border-color:var(--interactive-accent)}.sb-row{display:flex;gap:.5em;align-items:center;flex-wrap:wrap}.sb-row button{padding:5px 10px}.sb-task-badge{font-size:.7em;font-weight:700;letter-spacing:.06em;padding:.15em .45em;border:1px solid var(--interactive-accent);border-radius:999px;color:var(--interactive-accent)}.sb-muted{color:var(--text-muted)}.sb-error{color:var(--color-red)}.sb-progress{height:6px;background:var(--background-modifier-border);border-radius:3px;overflow:hidden}.sb-progress i{display:block;height:100%;background:var(--interactive-accent)}.sb-indent{margin-left:calc(var(--depth)*1em)}.rr-embedded{margin-top:.65em}`;
  style.textContent += `
    .sb-time-scroll{height:clamp(260px,50vh,600px);overflow:auto;border:1px solid var(--background-modifier-border);scrollbar-gutter:stable}
    .sb-axis-row{display:grid;grid-template-columns:4em minmax(0,var(--sb-plan-width,1fr)) minmax(0,var(--sb-actual-width,1fr))}
    .sb-time-head{position:sticky;top:0;z-index:4;background:var(--background-primary)}
    .sb-lane-notes{position:absolute;inset:0 1.4em 0 0}
    .sb-create-strip{position:absolute;inset:0 0 0 auto;width:1.4em;cursor:crosshair;border-left:1px dashed var(--background-modifier-border)}
    .sb-day{position:relative;background:repeating-linear-gradient(to bottom,var(--background-modifier-border) 0 1px,transparent 1px 120px)}
    .sb-hour{position:absolute;font-size:.8em;color:var(--text-muted)}
    .sb-lane{position:relative;border-left:1px solid var(--background-modifier-border)}
    .sb-create-strip,.sb-lane[data-region=true]{touch-action:none}
    .sb-day .sb-note{position:absolute;display:block;box-sizing:border-box;min-height:0;padding:0 4px;overflow:hidden;text-align:left;line-height:1.1;background:color-mix(in srgb,var(--sb-mode-color) 15%,var(--background-secondary));border:1px solid color-mix(in srgb,var(--sb-mode-color) 70%,var(--background-secondary));border-radius:3px;user-select:none}
    .sb-day .sb-note[hidden]{display:none}
    .sb-note[data-mismatch=true]{border-inline-start:4px solid var(--color-orange)}
    .sb-note[aria-pressed=true],.sb-range-preview{outline:2px solid var(--interactive-accent);z-index:2}
    .sb-note[aria-pressed=true],.sb-note[aria-pressed=true] .sb-edge{touch-action:none}
    .sb-note:not([aria-pressed=true]) .sb-edge{pointer-events:none}
    .sb-panel:not([hidden]){display:grid;grid-template-columns:minmax(0,1fr);gap:.7em}
    .sb-note[data-filtered=true],.sb-analysis-bar[data-filtered=true]{filter:grayscale(1);opacity:.45}
    .sb-log-row{cursor:pointer}
    .sb-log-actions:not([hidden]){position:sticky;top:0;z-index:3;background:var(--background-primary);padding:.35em 0}
    .sb-log-row[aria-selected=true]{background:var(--background-secondary)}
    .sb-header,.sb-view-header{justify-content:space-between;gap:.4em}
    .sb-segments{display:inline-flex;align-items:stretch;gap:0;padding:2px;border:1px solid var(--background-modifier-border);border-radius:7px;background:var(--background-secondary)}
    .sb-segments button{border:0;box-shadow:none;background:transparent;border-radius:5px;padding:4px 9px;white-space:nowrap}
    .sb-segments button[aria-selected=true]{background:var(--interactive-accent);color:var(--text-on-accent)}
    .sb-segments button:focus-visible{outline:2px solid var(--interactive-accent);outline-offset:2px}
    .sb-utilities{margin-inline-start:auto;gap:.2em}
    .sb-utilities button{font-size:1.15em;min-width:2em;padding:3px 6px}
    .sb-filter-row{gap:.4em}
    .sb-filter-row input[type=search]{flex:1 1 9em;min-width:0}
    .sb-disclosure{flex:1 1 100%;min-width:0;padding:.5em;border:1px solid var(--background-modifier-border);border-radius:6px;background:var(--background-secondary);overflow-wrap:anywhere}
    .sb-disclosure[hidden],.sb-disclosure .sb-row[hidden],.sb-calendar-tools[hidden],.sb-filter-row input[hidden]{display:none}
    .sb-calendar-tools:empty,.sb-calendar-tools>div:empty{display:none}
    .sb-calendar-tools>div:not([hidden]):not(:empty){display:flex;gap:.4em;flex-wrap:wrap}
    .sb-edge{position:absolute;left:0;width:100%;height:min(5px,25%);cursor:ns-resize}.sb-edge-start{top:0}.sb-edge-end{bottom:0}
    .sb-range-preview{position:absolute;inset-inline:0;background:var(--text-selection);pointer-events:none}
    .sb-detail-time{position:relative;min-height:1.25em}
    .sb-detail-actions{display:contents}
    .sb-drag-time{position:absolute;inset-block-start:0;inset-inline-start:0;white-space:nowrap;font-variant-numeric:tabular-nums}
    .sb-now{position:absolute;inset-inline:0;border-top:2px solid var(--color-red);pointer-events:none;z-index:3}
    .sb-since-line{position:absolute;inset-inline:0;border-top:2px solid var(--interactive-accent);pointer-events:none;z-index:3}
    .sb-since-line[hidden]{display:none}
    .sb-day[data-since=true]{cursor:crosshair}
    .sb-day[data-since=true] .sb-note{cursor:pointer}
    .sb-day[data-since=true] .sb-now{pointer-events:auto;cursor:crosshair}
    .sb-now button{position:absolute;right:0;bottom:0;pointer-events:auto;font-size:.75em}
    .sb-now button[hidden]{display:none}
    .sb-timeline>.sb-row{margin-bottom:.4em}
    .sb-timeline>.sb-row[hidden],.sb-timeline>.sb-row:has(.sb-detail-actions:empty):has(.sb-drag-time[hidden]){display:none}
    .sb-analysis-scroll{overflow-x:auto;padding-inline-end:1em}
    .sb-analysis-chart{display:grid;grid-template-columns:7em 6em minmax(0,1fr);gap:4px .5em;align-items:center}
    .sb-analysis-axis,.sb-analysis-track{position:relative}
    .sb-analysis-lane-label{font-size:.8em;color:var(--text-muted)}
    .sb-analysis-axis{height:1.6em;color:var(--text-muted);font-size:.8em}
    .sb-analysis-tick{position:absolute;white-space:nowrap;transform:translateX(-50%)}
    .sb-analysis-tick:first-child{transform:none}
    .sb-analysis-tick:last-child{transform:translateX(-100%)}
    .sb-analysis-track{border:1px solid var(--background-modifier-border);border-radius:3px;background:repeating-linear-gradient(to right,var(--background-modifier-border) 0 1px,transparent 1px var(--sb-analysis-grid))}
    .sb-analysis-track .sb-analysis-bar{position:absolute;box-sizing:border-box;display:block;min-width:2px;min-height:0;height:18px;padding:0;border:0;border-radius:0;background:transparent;box-shadow:none;cursor:pointer}
    .sb-analysis-track .sb-analysis-bar:hover{background:transparent}
    .sb-analysis-bar::before{content:"";position:absolute;inset-inline:0;top:50%;transform:translateY(-50%);border-top:4px solid var(--sb-mode-color)}
    .sb-analysis-bar[data-provisional=true]::before{border-top-style:dashed}
    .sb-analysis-bar:hover::before,.sb-analysis-bar[aria-pressed=true]::before{border-top-width:6px}
    .sb-analysis-bar:focus-visible{outline:2px solid var(--interactive-accent)}
    .sb-analysis-detail{position:sticky;top:0;z-index:3;background:var(--background-primary);padding:.35em 0;overflow-wrap:anywhere}
    .sb-analysis-table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
    .sb-analysis-table th,.sb-analysis-table td{text-align:left;padding:.35em .5em;border-bottom:1px solid var(--background-modifier-border)}
    .sb-analysis-table th:not(:last-child),.sb-analysis-table td:not(:last-child){white-space:nowrap}
    .sb-time-map svg{display:block;width:100%;height:auto;overflow:hidden;background:var(--background-secondary);border:1px solid var(--background-modifier-border);border-radius:8px}
    .sb-time-map svg.sb-map-orbit{touch-action:none;cursor:grab;user-select:none}
    .sb-time-map svg.sb-map-orbit[data-dragging=true]{cursor:grabbing}
    .sb-map-camera label{display:flex;align-items:center;gap:.35em;font-size:.85em}
    .sb-map-camera input{width:7em}
    .sb-time-map svg text{fill:var(--text-muted);font-size:11px;pointer-events:none}
    .sb-time-map svg .sb-map-label{font-size:12px;paint-order:stroke;stroke:var(--background-secondary);stroke-width:3px;stroke-linejoin:round}
    .sb-time-map svg .sb-map-select .sb-map-label{pointer-events:auto;cursor:pointer}
    .sb-time-map svg .sb-map-select:hover .sb-map-label,.sb-time-map svg .sb-map-select:focus-visible .sb-map-label{fill:var(--interactive-accent);stroke:var(--background-secondary)}
    .sb-time-map svg .sb-map-select{cursor:pointer;outline:none}
    .sb-time-map svg .sb-map-select:hover,.sb-time-map svg .sb-map-select:focus-visible{stroke:var(--interactive-accent);stroke-width:3}
    .sb-time-map svg .sb-map-guide{fill:none;stroke:var(--text-muted);opacity:.4}
    .sb-time-map svg .sb-map-hour-guide{opacity:.22}
    .sb-time-map svg .sb-map-arc:hover,.sb-time-map svg .sb-map-arc:focus-visible{stroke-width:9}
    .sb-time-map svg .sb-map-active{stroke:var(--interactive-accent);stroke-width:2}
    .sb-time-map svg .sb-map-arc[aria-pressed=true]{stroke-width:9}
    .sb-time-map svg .sb-map-dim{opacity:.3}
    .sb-time-map svg .sb-map-open{stroke-dasharray:3 2}
    .sb-analysis-swatch{display:inline-block;width:.75em;height:.75em;margin-inline-end:.4em;border-radius:2px}`;
  root.appendChild(style);

  const button = (label, fn, disabled = false) => { const b = document.createElement("button"); b.textContent = label; b.disabled = disabled; b.onclick = fn; return b; };
  const addActiveActions = (row, hintHost, entry, { endOccurrence, switchFrom, running, dismiss }) => {
    const switchButton = row.appendChild(button("Switch", () => { dismiss?.(); return switchFrom(entry); }));
    const endButton = row.appendChild(button("End", () => { dismiss?.(); return endOccurrence(entry); }));
    const hint = hintHost.createDiv({ cls: "sb-muted", text: "Pause the routine timer before switching or ending this scheduled block." });
    const update = () => {
      const blocked = running(entry);
      switchButton.disabled = endButton.disabled = blocked;
      hint.hidden = !blocked;
    };
    update();
    return update;
  };
  const undoRecord = (before, after, extra = null) => {
    const beforeLines = before.split(/\r?\n/), afterLines = after.split(/\r?\n/);
    let start = 0; while (start < beforeLines.length && start < afterLines.length && beforeLines[start] === afterLines[start]) start++;
    let suffix = 0; while (suffix < beforeLines.length - start && suffix < afterLines.length - start && beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]) suffix++;
    if (beforeLines.length > afterLines.length && start + suffix === afterLines.length) {
      // Anchor a pure deletion to a neighboring line so Undo can check its location.
      if (suffix) suffix--;
      else if (start) start--;
    }
    return { path: dailyPath, expires: Date.now() + (rawRegistry.settings?.["undo-seconds"] || 10) * 1000,
      start, beforeLines: beforeLines.slice(start, beforeLines.length - suffix), afterLines: afterLines.slice(start, afterLines.length - suffix), extra };
  };
  const write = async (before, after, timeEdit = false) => {
    if (!file) { file = await app.vault.create(dailyPath, after); }
    else {
      const checked = current => {
        if (current !== before) throw new Error("The Daily Note changed. Refresh and retry.");
        return after;
      };
      if (app.vault.process) await app.vault.process(file, checked);
      else await app.vault.modify(file, checked(await app.vault.read(file)));
    }
    const undo = undoRecord(before, after);
    if (timeEdit) { undo.timeEdit = true; undo.expires = Infinity; }
    window[UNDO_KEY] = undo;
    await render();
  };
  const textPicker = (title, initial = "", type = "text") => new Promise(resolve => {
    let settled = false; const modal = document.createElement("dialog"); modal.createEl("h3", { text: title });
    const input = modal.createEl("input", { type, value: initial }); input.style.width = "100%";
    const row = modal.createDiv({ cls: "sb-row" });
    const finish = value => { if (settled) return; settled = true; resolve(value); modal.close(); modal.remove(); };
    row.appendChild(button("Cancel", () => finish(null))); row.appendChild(button("Save", () => finish(input.value.trim())));
    input.addEventListener("keydown", event => { if (event.key === "Enter") finish(input.value.trim()); });
    modal.addEventListener("cancel", event => { event.preventDefault(); finish(null); });
    document.body.appendChild(modal); modal.showModal(); input.focus(); input.select();
  });
  const clockLabel = value => value.replace(/(\d{2})$/, ":$1");
  const minuteOnDate = (date, now = new Date()) => Math.floor((now - new Date(`${date}T00:00:00Z`)) / 60000);
  // An unfinished block on yesterday's note may still be running after local
  // midnight, until activity starts on today's note.
  const openMinute = (date, nextDay, now = new Date(), today = moment().format("YYYY-MM-DD")) => {
    const minute = minuteOnDate(date, now);
    if (minute < 0 || minute > SB.MAX_CLOCK_MINUTE) return null;
    if (date === today) return minute;
    if (addAnalysisDays(date, 1) !== today) return null;
    const newerActivity = nextDay?.text && SB.actualIntervals(nextDay.text).some(item => item.start <= minute - SB.DAY_MINUTES);
    return newerActivity ? null : minute;
  };
  const currentClock = () => {
    const minute = minuteOnDate(selectedDate);
    const withinNote = minute >= 0 && minute <= SB.MAX_CLOCK_MINUTE;
    return SB.clockMinute(withinNote ? minute : minuteOnDate(moment().format("YYYY-MM-DD")));
  };
  const utcPicker = async (initial, allowEmpty = false) => {
    const input = await textPicker("UTC time (e.g. 09:30 or 25:30 for the next day)" + (allowEmpty ? " · blank for an open end" : ""), initial ? clockLabel(initial) : "");
    const value = input?.replace(":", "");
    if (value == null) return null;
    if (allowEmpty && value === "") return "";
    if (!/^\d{2,3}[0-5]\d$/.test(value)) { new Notice("Use a valid UTC HH:MM time"); return null; }
    return value;
  };
  const displayBody = (body, evidences) => {
    let index = 0;
    return String(body || "").replace(/\[\[[^\]]+\]\]/gu, link => evidences?.[index++]?.displayText || link);
  };
  const addBodyLabel = (row, body, evidences) => {
    if (evidences?.some(evidence => evidence.isTask)) row.createEl("span", { text: "TASK", cls: "sb-task-badge" });
    return row.createEl("strong", { text: displayBody(body, evidences) || "Main boundary" });
  };
  let blockEditorOpen = false;
  const onBlockMenu = (element, open) => {
    element.title = "Right-click or long-press to edit tags and comment";
    element.addEventListener("contextmenu", event => { event.preventDefault(); event.stopPropagation(); open(); });
    let timer;
    const clear = () => { clearTimeout(timer); timer = null; };
    element.addEventListener("pointerdown", event => {
      if (event.pointerType !== "touch") return;
      clear(); timer = setTimeout(() => { timer = null; open(); }, 550);
    });
    for (const type of ["pointerup", "pointercancel", "pointerleave"]) element.addEventListener(type, clear);
  };
  const taskEvidence = async link => {
    // An empty link path is Obsidian's current-note shorthand: [[#^block-id]].
    const target = link.path
      ? app.metadataCache.getFirstLinkpathDest(link.path, dailyPath)
      : file || app.vault.getAbstractFileByPath(dailyPath);
    if (!target) return { source: true, label: "linked task not found" };
    watch(target.path);
    const taskText = await app.vault.read(target), taskLines = taskText.split(/\r?\n/);
    const lineIndex = taskLines.findIndex(x => x.match(new RegExp(`\\^${link.blockId}\\s*$`)));
    const line = lineIndex >= 0 ? taskLines[lineIndex] : "";
    const pageProject = app.metadataCache.getFileCache(target)?.frontmatter?.project || null;
    const nested = lineIndex >= 0 ? RRE.model(taskText, lineIndex) : null;
    const isTask = !!nested;
    const hasIncompleteDescendants = !!nested?.hasIncompleteDescendants;
    // Every label, task or plain list block, goes through the shared
    // Routine Runner display rules (metadata, comments, block IDs).
    return { source: SB.resolveTaskClassification(line, pageProject), label: target.basename, displayText: nested ? nested.root.display : RR.taskDisplay(line), target, taskText, line, lineIndex, blockId: link.blockId, isTask, completed: /^\s*[-*+]\s+\[[xX]\]/.test(line), hasIncompleteDescendants };
  };
  const taskEvidences = body => Promise.all(SB.taskLinks(body).map(taskEvidence));
  // Only write coordination and view cleanup survive a Dataview re-execution.
  // Routine session data is rehydrated from schedule-runner-state.yaml below.
  const embeddedCoordinator = window.__scheduleRunnerRoutineCoordinator ?? (window.__scheduleRunnerRoutineCoordinator = { disposers: [], actionTail: Promise.resolve(), saveTimer: null });
  if (!Array.isArray(embeddedCoordinator.disposers)) embeddedCoordinator.disposers = [];
  if (!embeddedCoordinator.actionTail || typeof embeddedCoordinator.actionTail.then !== "function") embeddedCoordinator.actionTail = Promise.resolve();
  clearTimeout(embeddedCoordinator.saveTimer); embeddedCoordinator.saveTimer = null;
  embeddedCoordinator.disposers.splice(0).forEach(dispose => dispose());
  const embeddedRuns = { states: {}, legacy: {} };
  const enqueueEmbedded = action => {
    const prior = embeddedCoordinator.actionTail && typeof embeddedCoordinator.actionTail.then === "function"
      ? embeddedCoordinator.actionTail
      : Promise.resolve();
    embeddedCoordinator.actionTail = prior.catch(() => {}).then(action);
    return embeddedCoordinator.actionTail;
  };
  const stateFile = app.vault.getAbstractFileByPath(STATE_PATH);
  if (stateFile) {
    try {
      const saved = JSON.parse(await app.vault.read(stateFile));
      if (typeof saved.selectedDate === "string" && moment(saved.selectedDate, "YYYY-MM-DD", true).isValid()) selectedDate = saved.selectedDate;
      if (saved["schedule-runner-state-version"] === 2 && saved.sessions && typeof saved.sessions === "object") {
        embeddedRuns.states = Object.fromEntries(Object.entries(saved.sessions).map(([key, value]) => [key, RRE.deserializeSession(value)]));
        embeddedRuns.legacy = saved.legacy || {};
      } else if (saved["schedule-runner-state-version"] === 1 && saved.routines && typeof saved.routines === "object") {
        // Migration is completed lazily when a canonical link is seen on an
        // active Plan block; unmatched records remain visible and preserved.
        embeddedRuns.legacy = saved.routines;
      }
    } catch (error) {
      new Notice(`Schedule runner state was not loaded: ${error.message}`);
    }
  }
  selectDailyNote();
  const embeddedStateSnapshot = () => `${JSON.stringify({ "schedule-runner-state-version": 2,
    selectedDate,
    sessions: Object.fromEntries(Object.entries(embeddedRuns.states).map(([key, value]) => [key, RRE.serializeSession(value)])),
    ...(Object.keys(embeddedRuns.legacy || {}).length ? { legacy: embeddedRuns.legacy } : {}),
  }, null, 2)}\n`;
  const writeEmbeddedState = snapshot => {
    const write = enqueueEmbedded(async () => {
      const stateFile = app.vault.getAbstractFileByPath(STATE_PATH);
      if (stateFile) {
        if (await app.vault.read(stateFile) !== snapshot) await app.vault.modify(stateFile, snapshot);
      } else {
        await RRE.ensureCacheFolder(app, STATE_PATH);
        await app.vault.create(STATE_PATH, snapshot);
      }
    });
    embeddedCoordinator.actionTail = write.catch(error => new Notice(`Schedule runner state was not saved: ${error.message}`));
    return embeddedCoordinator.actionTail;
  };
  const ensureEmbeddedState = async () => {
    if (app.vault.getAbstractFileByPath(STATE_PATH)) return;
    try { await app.vault.create(STATE_PATH, embeddedStateSnapshot()); }
    catch (error) {
      // Another render may have created it while this one was awaiting Vault I/O.
      if (!app.vault.getAbstractFileByPath(STATE_PATH)) throw error;
    }
  };
  const saveEmbeddedState = () => {
    updateRoutineControls.forEach(update => update());
    clearTimeout(embeddedCoordinator.saveTimer);
    embeddedCoordinator.saveTimer = setTimeout(() => {
      writeEmbeddedState(embeddedStateSnapshot());
    }, 250);
  };
  const addEmbeddedRoutine = async (card, evidences, sessionKey, taskBlockStarted) => {
    evidences = evidences.filter(evidence => evidence?.isTask && evidence.lineIndex >= 0);
    if (!evidences.length) return;
    const groups = new Map();
    for (const item of evidences) {
      if (!groups.has(item.target.path)) groups.set(item.target.path, []);
      groups.get(item.target.path).push(item);
    }
    if (groups.size > 1) {
      for (const [path, items] of groups) {
        card.createEl("h4", { text: path });
        await addEmbeddedRoutine(card, items, `${sessionKey}::${path}`, taskBlockStarted);
      }
      return;
    }
    const evidence = evidences[0];
    await ensureEmbeddedState();
    const canonicalKey = `${evidence.target.path}#^${evidences.map(item => item.blockId).join("+")}`;
    const rootLines = evidences.map(item => item.lineIndex);
    const initial = RRE.multiRootModel(evidence.taskText, rootLines);
    if (!initial) return;
    const host = card.createDiv({ cls: "rr-embedded" });
    if (!embeddedRuns.states[sessionKey] && embeddedRuns.legacy?.[canonicalKey]) {
      embeddedRuns.states[sessionKey] = RRE.deserializeSession(embeddedRuns.legacy[canonicalKey]);
      delete embeddedRuns.legacy[canonicalKey]; saveEmbeddedState();
    }
    const runState = embeddedRuns.states[sessionKey] ?? (embeddedRuns.states[sessionKey] = { ...RRE.createRunState(), screen: "select" });
    const resetRunState = screen => {
      const fresh = RRE.createRunState();
      Object.keys(runState).forEach(key => delete runState[key]);
      Object.assign(runState, fresh, { screen });
    };
    const purgeOptions = {
      onPurge: async () => {
        delete embeddedRuns.states[sessionKey];
        await writeEmbeddedState(embeddedStateSnapshot());
        new Notice("Scheduled routine cache purged");
        await enqueueEmbedded(render);
      },
    };
    if (runState.screen !== "select" && runState.screen !== "ready") {
      const cacheTools = host.createDiv({ cls: "rr-cache-tools" });
      RRE.renderPurgeCacheButton(cacheTools, purgeOptions);
    }
    const sessionHost = host.createDiv({ cls: "rr-session" });
    if (runState.screen === "ready") {
      // Migrate the former launcher screen directly to the shared task
      // selection view so scheduled and standalone routines start alike.
      runState.screen = "select";
      saveEmbeddedState();
    }
    // renderSession owns selection, execution (via its shared renderRunner), and summary.
    const refreshSession = () => enqueueEmbedded(() => refreshTasks(evidence.target.path)).catch(error => new Notice(error.message));
    const editTask = action => enqueueEmbedded(async () => {
      const updated = await action();
      watch(evidence.target.path);
      if (evidence.target.path === dailyPath && !syncDailyText(await app.vault.read(file))) {
        refreshSession();
      } else if (updated?.checked != null) {
        refreshSession();
      }
      return updated;
    });
    const options = {
      app, content: evidence.taskText, rootLine: evidence.lineIndex, rootLines, state: runState,
      sourcePath: evidence.target.path, rootBlockId: evidences.map(item => item.blockId).join("+"),
      onStateChange: saveEmbeddedState,
      onComment: (task, comment) => editTask(async () => {
        Object.assign(task, await RRE.saveTaskComment(app, evidence.target, task, comment));
      }),
      onMove: (task, delta) => editTask(() => RRE.moveTask(app, evidence.target, task, delta)),
      onAdd: (task, description) => editTask(async () => {
        const result = await RRE.addTaskAfter(app, evidence.target, task, description, task.parentId === null);
        const added = { ...result.task, id: `live-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, children: [], selected: true };
        const parentKey = task._runKey || runState.focusKey || "";
        added._runKey = task.parentId === null ? `${parentKey}\u0000${added.display}` : `${parentKey.slice(0, parentKey.lastIndexOf("\u0000"))}${parentKey.includes("\u0000") ? "\u0000" : ""}${added.display}`;
        saveEmbeddedState();
        return added;
      }),
      onEstimate: (task, value) => editTask(() => RRE.updateTaskEstimate(app, evidence.target, task, value)),
      onCheck: (task, status) => editTask(() => RRE.checkTask(app, evidence.target, task, status)),
      onDelete: task => editTask(() => RRE.deleteTask(app, evidence.target, task)),
      onEditError: error => new Notice(`Task tree was not changed: ${error.message}`, 8000),
      onRefresh: refreshSession,
      selectionCollapsible: true,
      canStart: taskBlockStarted,
      startBlockedReason: "Start this time block before starting its tasks.",
      renderSelectionActions: header => RRE.renderPurgeCacheButton(header, purgeOptions),
      summaryActionLabel: "Back to task selection",
      onSummaryAction: () => {
        resetRunState("select");
        saveEmbeddedState();
        refreshSession();
      },
      onComplete: async (line, result, status, taskKey) => {
        let undoToken = null;
        const completion = enqueueEmbedded(async () => {
          const current = await app.vault.read(evidence.target);
          const lines = current.split(/\r?\n/);
          const currentRootLines = evidences.map(item => lines.findIndex(value => value.match(new RegExp(`\\^${item.blockId}\\s*$`))));
          if (currentRootLines.some(index => index < 0)) throw new Error("A linked root task no longer exists");
          const currentLine = RRE.lineForKeys(current, currentRootLines, taskKey || runState.focusKey) ?? line;
          const transaction = await RRE.completeTaskTransaction(app, evidence.target, current, currentLine, status, result);
          undoToken = transaction.undo;
          watch(evidence.target.path);
        });
        embeddedCoordinator.actionTail = completion.catch(error => { new Notice(`Task completion failed: ${error.message}`); });
        await completion;
        return undoToken;
      },
      onRewind: async actions => {
        const tokens = actions.filter(action => action.kind === "done" && action.undo).map(action => action.undo);
        if (!tokens.length) return;
        const rewind = enqueueEmbedded(async () => {
          const current = await app.vault.read(evidence.target);
          await RRE.undoCompletionTransactions(app, evidence.target, current, tokens);
          watch(evidence.target.path);
        });
        embeddedCoordinator.actionTail = rewind.catch(() => {});
        try { await rewind; } catch (error) { new Notice(error.message); throw error; }
      },
    };
    let view = RRE.renderSession(sessionHost, options);
    onTaskRefresh(evidence.target.path, content => {
      const lines = content.split(/\r?\n/);
      options.content = content;
      options.rootLines = evidences.map(item => lines.findIndex(line => line.trimEnd().endsWith("^" + item.blockId)));
      options.rootLine = options.rootLines[0];
      view.dispose();
      view = RRE.renderSession(sessionHost, options);
    });
    embeddedCoordinator.disposers.push(() => view.dispose());
  };
  // Both editors resolve their own target again when the user saves.
  const addTaskPicker = async (card, entry, planned, routineKey, running, forPlan = false, showButton = true) => {
    let current = forPlan ? [] : (await taskEvidences(entry.body)).filter(item => item.isTask);
    const row = showButton ? card.createDiv({ cls: "sb-row" }) : null;
    const panel = card.createDiv({ cls: "sb-task-picker" });
    panel.hidden = forPlan || (taskPickerKey !== entry.id && (current.length > 0 || closedTaskPickers.has(entry.id)));
    let loaded = false;
    const open = async (remember = true) => {
      panel.hidden = false;
      if (!forPlan && remember) taskPickerKey = entry.id;
      if (!forPlan) closedTaskPickers.delete(entry.id);
      if (loaded) return;
      loaded = true;
      if (forPlan) current = (await taskEvidences(entry.body)).filter(item => item.isTask);
      panel.createEl("h4", { text: "Choose tasks for this block" });
      const selected = new Map();
      const keyFor = item => `${item.target.path}#${item.blockId || `line:${item.lineIndex}`}`;
      current.forEach(item => selected.set(keyFor(item), item));
      const suggestions = (await taskEvidences(planned?.body || "")).filter(item => item.isTask);
      let refreshTreeSelection = () => {};
      const chosen = panel.createDiv();
      const redrawChosen = () => {
        chosen.empty();
        for (const [key, item] of selected) {
          const line = chosen.createDiv({ cls: "sb-row" });
          line.createSpan({ text: `${item.displayText} · ${item.target.path}` });
          line.appendChild(button("Remove", () => {
            selected.delete(key); refreshTreeSelection(); redrawChosen();
          }, running && current.some(value => keyFor(value) === key)));
        }
        if (!selected.size) chosen.createDiv({ cls: "sb-muted", text: "No tasks selected. You can use this block without a routine." });
      };
      if (suggestions.length) {
        panel.createEl("h5", { text: "Suggested from the plan" });
        for (const item of suggestions) {
          const line = panel.createDiv({ cls: "sb-row" });
          line.createSpan({ text: item.displayText });
          line.appendChild(button("View task tree", () => notePicker.select(item.target)));
        }
      }
      panel.createEl("h5", { text: "Selected tasks" });
      if (!forPlan) panel.createDiv({ cls: "sb-muted", text: "Add tasks while you work; your current task and timer continue. Pause the routine before removing existing tasks." });
      panel.appendChild(chosen); redrawChosen();
      panel.createEl("h5", { text: "1. Select a note" });
      const noteHost = panel.createDiv();
      const noteLabel = panel.createEl("h5", { text: "2. Select tasks" });
      const results = panel.createDiv({ cls: "sb-task-results" });
      results.createDiv({ cls: "sb-muted", text: "Select a note to see its incomplete tasks." });
      let generation = 0;
      const selectNote = async target => {
        const request = ++generation;
        refreshTreeSelection = () => {};
        noteLabel.textContent = "2. Select tasks · " + target.path;
        results.empty(); results.createDiv({ cls: "sb-muted", text: "Loading tasks…" });
        try {
          const content = await (app.vault.cachedRead ? app.vault.cachedRead(target) : app.vault.read(target));
          if (request !== generation) return;
          const parsed = RR.parseRoutineText(content.replace(/\r\n/g, "\n"));
          const trees = RR.taskBearingTree(parsed.tasks.filter(node => !node.parentId))
            .map(RRE.openSelectionTree).filter(Boolean);
          const nodes = RR.flatten(trees), byLine = new Map(nodes.map(node => [node.line, node]));
          const lineFor = item => item.blockId
            ? parsed.tasks.find(node => node.sourceLine.trimEnd().endsWith(`^${item.blockId}`))?.line
            : item.lineIndex;
          const coveredLines = items => {
            const covered = new Set();
            for (const item of items) {
              if (item.target.path !== target.path) continue;
              const root = parsed.tasks.find(node => node.line === lineFor(item));
              if (root) RR.flatten([root]).forEach(node => covered.add(node.line));
            }
            return covered;
          };
          const protectedLines = coveredLines(current);
          const protectedRoots = new Set(current.filter(item => item.target.path === target.path).map(lineFor));
          const state = { taskQuery: "", collapsedIds: [] };
          const toItem = node => ({ target, line: node.sourceLine, lineIndex: node.line,
            blockId: node.sourceLine.match(/\^([\p{L}\p{N}_-]+)\s*$/u)?.[1], displayText: node.display, isTask: true });
          const syncSelection = () => {
            // A fully enabled branch is one linked task tree. For a partial
            // branch, link only its enabled subtrees; never link a child twice.
            for (const [key, item] of selected) {
              if (item.target.path === target.path && byLine.has(lineFor(item))) selected.delete(key);
            }
            const full = node => node.selected !== false && node.children.every(full);
            const visit = node => {
              const containsProtectedRoot = running && RR.flatten(node.children).some(part => protectedRoots.has(part.line));
              if (full(node) && !containsProtectedRoot) { const item = toItem(node); selected.set(keyFor(item), item); }
              else node.children.forEach(visit);
            };
            trees.forEach(visit);
            redrawChosen();
          };
          const renderTree = () => {
            results.empty();
            RRE.renderSelection(results, {
              app, state, tasks: trees, render: renderTree, onChange: syncSelection,
              allowReorder: false, independentSelection: true,
              locked: node => running && RR.flatten([node]).some(part => protectedLines.has(part.line)),
              onReset: () => {
                nodes.forEach(node => { node.selected = initialFlags.get(node.line); });
              },
            });
          };
          refreshTreeSelection = () => {
            const covered = coveredLines(selected.values());
            nodes.forEach(node => { node.selected = covered.has(node.line); });
            renderTree();
          };
          refreshTreeSelection();
          const initialFlags = new Map(nodes.map(node => [node.line, node.selected]));
        } catch (error) {
          if (request !== generation) return;
          results.empty(); results.createDiv({ cls: "sb-error", text: error.message });
        }
      };
      const notePicker = RRE.renderNotePicker(noteHost, {
        app, moment, onSelect: selectNote, onNotice: message => new Notice(message, 6000),
      });
      const controls = panel.createDiv({ cls: "sb-row" });
      const pickerPath = dailyPath;
      controls.appendChild(button("Use selected tasks", () => enqueueEmbedded(async () => {
        try {
          if (dailyPath !== pickerPath) throw new Error("The selected daily note changed");
          let before = await app.vault.read(file);
          const nextDay = await readNextDay(selectedDate);
          const lookup = text => forPlan
            ? SB.parseSection(text, "Plan").entries.find(item => !item.superseded && item.id === entry.id)
            : SB.activeOccurrences(text, nextDay).find(item => item.id === entry.id);
          const checkEntry = text => {
            const fresh = lookup(text);
            if (!fresh || fresh.body !== entry.body) throw new Error("This block changed. Reopen the task picker.");
            return fresh;
          };
          const previousEvidence = (await taskEvidences(checkEntry(before).body)).filter(item => item.isTask);
          const additive = previousEvidence.every(item => selected.has(keyFor(item)));
          if (!forPlan && !additive && Object.entries(embeddedRuns.states).some(([key, value]) =>
            (key === routineKey || key.startsWith(`${routineKey}::`)) && RRE.runningSession(value)))
            throw new Error("Pause the routine timer before removing existing tasks.");
          const links = [], linkKeys = [];
          // Recheck every source before writing; unlinked tasks get stable block IDs.
          const sources = new Map();
          for (const item of selected.values()) {
            const path = item.target.path;
            if (!sources.has(path)) sources.set(path, { target: item.target, before: await app.vault.read(item.target) });
            const source = sources.get(path);
            source.lines ??= source.before.split(/\r?\n/);
            const index = item.blockId ? source.lines.findIndex(line => line.trimEnd().endsWith(`^${item.blockId}`)) : item.lineIndex;
            if (index < 0 || !RRE.model(source.lines.join("\n"), index) || (!item.blockId && source.lines[index] !== item.line))
              throw new Error("A selected task changed. Remove it and search again.");
            const id = item.blockId || SB.randomBlockId("task", source.lines.join("\n"));
            if (!item.blockId) source.lines[index] += ` ^${id}`;
            // Same-note links use Obsidian's [[#^id]] shorthand; other notes get
            // a ^id alias so every task link reads the same in the note.
            links.push(path === file.path ? `[[#^${id}]]` : `[[${path}#^${id}|^${id}]]`);
            linkKeys.push(`${path}#${id}`);
          }
          for (const source of sources.values()) {
            const after = source.lines.join(source.before.includes("\r\n") ? "\r\n" : "\n");
            if (after === source.before) continue;
            const checkSource = current => {
              if (current !== source.before) throw new Error("A task note changed. Reopen the picker.");
              return after;
            };
            if (app.vault.process) await app.vault.process(source.target, checkSource);
            else await app.vault.modify(source.target, checkSource(await app.vault.read(source.target)));
            watch(source.target.path);
          }
          before = await app.vault.read(file);
          const fresh = checkEntry(before);
          // Keep plain block links and the description; replace checkbox links only.
          const evidence = await taskEvidences(fresh.body);
          let i = 0;
          let body = fresh.body.replace(/\[\[[^\]]+\]\]/gu, link => {
            if (!SB.taskLinks(link).length) return link;
            const remove = evidence[i++]?.isTask;
            return remove ? "" : link;
          }).trim().replace(/ {2,}/g, " ");
          body = [body, ...links].filter(Boolean).join(" ") || '"Block"';
          const lines = before.split(/\r?\n/);
          lines[fresh.line] = SB.replaceEntryBody(lines[fresh.line], fresh, body);
          const previousKeys = evidence.filter(item => item.isTask).map(keyFor).sort();
          const nextKeys = [...linkKeys].sort();
          if (!forPlan && JSON.stringify(previousKeys) !== JSON.stringify(nextKeys)) {
            if (additive) {
              const grouped = new Map();
              for (const item of links.flatMap(link => SB.taskLinks(link))) {
                const target = item.path ? app.metadataCache.getFirstLinkpathDest(item.path, dailyPath) : file;
                if (!target || !sources.has(target.path)) continue;
                if (!grouped.has(target.path)) grouped.set(target.path, []);
                grouped.get(target.path).push(item.blockId);
              }
              const updated = {};
              for (const [path, ids] of grouped) {
                const oldItems = previousEvidence.filter(item => item.target.path === path);
                const oldKey = new Set(previousEvidence.map(item => item.target.path)).size > 1 ? `${routineKey}::${path}` : routineKey;
                const session = embeddedRuns.states[oldKey];
                if (!oldItems.length || !session) continue;
                const content = sources.get(path).lines.join("\n"), sourceLines = content.split(/\r?\n/);
                const lineFor = id => sourceLines.findIndex(line => line.trimEnd().endsWith(`^${id}`));
                const newKey = grouped.size > 1 ? `${routineKey}::${path}` : routineKey;
                updated[newKey] = RRE.appendSessionTasks(session, content, oldItems.map(item => lineFor(item.blockId)), ids.map(lineFor));
              }
              for (const key of Object.keys(embeddedRuns.states)) {
                if (key === routineKey || key.startsWith(`${routineKey}::`)) delete embeddedRuns.states[key];
              }
              Object.assign(embeddedRuns.states, updated);
            } else {
              for (const key of Object.keys(embeddedRuns.states)) {
                if (key === routineKey || key.startsWith(`${routineKey}::`)) delete embeddedRuns.states[key];
              }
            }
          }
          if (!forPlan) {
            taskPickerKey = null;
            closedTaskPickers.add(entry.id);
            saveEmbeddedState();
          }
          const after = lines.join(before.includes("\r\n") ? "\r\n" : "\n");
          if (after !== before) await write(before, after);
          else panel.hidden = true;
        } catch (error) { new Notice(error.message); }
      })));
      controls.appendChild(button("Cancel", () => {
        if (!forPlan) { taskPickerKey = null; closedTaskPickers.add(entry.id); }
        panel.hidden = true;
      }));
    };
    row?.appendChild(button("Choose tasks", open));
    if (!panel.hidden) await open(false);
    return open;
  };
  const completeTask = (evidence, control) => enqueueEmbedded(async () => {
    control.disabled = true;
    try {
      const current = await app.vault.read(evidence.target);
      const line = current.split(/\r?\n/).findIndex(value => value.trimEnd().endsWith("^" + evidence.blockId));
      if (line < 0) throw new Error("The linked task no longer exists");
      await RRE.completeTask(app, evidence.target, current, line);
      await refreshTasks(evidence.target.path);
    } catch (error) { control.disabled = false; new Notice(`Task completion failed: ${error.message}`); }
  });

  let timelinePosition = null, requestedTimelineEnd = 0, restoreNowAfterAttach, disposeTimeline;
  function renderTimeline({ panel, toolbar, text, nextDay, openPicker, save, recordActual, saveActualRanges, plannedFor, addBlockActions }) {
    const plans = SB.planIntervals(text, nextDay), actuals = SB.actualIntervals(text, nextDay);
    let today = selectedDate === moment().format("YYYY-MM-DD");
    const minuteNow = () => minuteOnDate(selectedDate);
    const hasOpenBlocks = actuals.some(item => item.end == null);
    const liveMinute = () => today || hasOpenBlocks ? openMinute(selectedDate, nextDay) : null;
    let live = today || liveMinute() != null;
    const scale = 2, day = SB.DAY_MINUTES;
    const clock = m => clockLabel(SB.clockMinute(m));
    const endMinute = item => item.end == null ? null : SB.overnightEnd(item.start, item.end);
    const host = panel.createDiv({ cls: "sb-timeline" });
    let clickedId = null, choosingSince = false, sinceMinute = null;
    let region = false, selected = new Set(), selectedLane;
    const regionButton = button("Select region", () => {
      cancelSince();
      region = !region; clearSelection();
      for (const lane of [planLane, actualLane]) lane.setAttribute("data-region", String(region));
      regionButton.setAttribute("aria-pressed", String(region));
      regionButton.textContent = region ? "Finish selecting" : "Select region";
    });
    toolbar.appendChild(regionButton);
    const sinceRow = host.createDiv({ cls: "sb-row" });
    sinceRow.hidden = true;
    const sinceHint = sinceRow.createSpan({ text: "Select a start time on the timeline" });
    const sinceTime = sinceRow.appendChild(button("", async () => {
      const value = await utcPicker(SB.clockMinute(sinceMinute));
      if (value != null && choosingSince) chooseSince(SB.timeMinutes(value));
    }));
    const sinceContinue = sinceRow.appendChild(button("Choose block →", () => {
      const minute = sinceMinute;
      cancelSince();
      return openPicker(minute);
    }));
    sinceRow.appendChild(button("Cancel", () => cancelSince()));
    const detail = host.createDiv({ cls: "sb-row" });
    const detailTime = detail.createEl("strong", { cls: "sb-detail-time" });
    const inspectedTime = detailTime.createSpan();
    const dragTime = detailTime.createSpan({ cls: "sb-drag-time" });
    dragTime.hidden = true;
    const detailActions = detail.createDiv({ cls: "sb-detail-actions" });
    const showDragTime = (start, end, actual) => {
      inspectedTime.style.visibility = "hidden";
      dragTime.textContent = clock(start) + "–" + (end != null ? clock(end) : actual ? "active" : "?");
      dragTime.hidden = false;
    };
    const clearDragTime = () => {
      dragTime.hidden = true;
      inspectedTime.style.visibility = "";
    };
    let updateDetailActions, updateMenuActions, closeMenu;
    updateRoutineControls.push(() => {
      updateDetailActions?.();
      updateMenuActions?.();
    });
    const view = host.createDiv({ cls: "sb-time-scroll" });
    const headings = view.createDiv({ cls: "sb-axis-row sb-time-head" });
    for (const label of ["UTC", "Plan", "Actual"]) headings.createEl("strong", { text: label });
    const grid = view.createDiv({ cls: "sb-axis-row sb-day" });
    const sinceLine = grid.createDiv({ cls: "sb-since-line" });
    sinceLine.hidden = true;
    let sinceButton;
    function cancelSince() {
      choosingSince = false;
      sinceMinute = null;
      sinceRow.hidden = sinceLine.hidden = true;
      grid.setAttribute("data-since", "false");
      if (sinceButton) sinceButton.textContent = "Add since…";
    }
    function chooseSince(minute) {
      if (!today || selectedDate !== moment().format("YYYY-MM-DD") || !Number.isInteger(minute) || minute < 0 || minute > Math.min(minuteNow(), SB.MAX_CLOCK_MINUTE)) {
        new Notice("Choose a start time at or before now");
        return;
      }
      sinceMinute = minute;
      sinceHint.textContent = "Start time";
      sinceTime.hidden = sinceContinue.hidden = false;
      sinceTime.textContent = clock(minute);
      sinceLine.hidden = false;
      sinceLine.style.top = minute * scale + "px";
      if (minute >= viewEnd) extendTimeline(minute + 60);
    }
    function beginSince() {
      choosingSince = true;
      sinceRow.hidden = false;
      sinceHint.textContent = "Select a start time on the timeline";
      sinceTime.hidden = sinceContinue.hidden = true;
      grid.setAttribute("data-since", "true");
      sinceButton.textContent = "Now";
      if (region) {
        region = false; regionButton.textContent = "Select region";
        regionButton.setAttribute("aria-pressed", "false");
        for (const lane of [planLane, actualLane]) lane.setAttribute("data-region", "false");
      }
      clearSelection();
    }
    const axis = grid.createDiv(), planLane = grid.createDiv({ cls: "sb-lane" }), actualLane = grid.createDiv({ cls: "sb-lane" });
    const planNotes = planLane.createDiv({ cls: "sb-lane-notes" });
    const actualNotes = actualLane.createDiv({ cls: "sb-lane-notes" });
    const planStrip = planLane.createDiv({ cls: "sb-create-strip" });
    planStrip.title = "Drag to add a planned block at any time";
    const actualStrip = actualLane.createDiv({ cls: "sb-create-strip" });
    actualStrip.title = "Drag to log a completed block";
    let viewEnd = 0, nextTick = 0;
    function extendTimeline(end) {
      viewEnd = Math.min(SB.MAX_CLOCK_MINUTE, Math.max(viewEnd, end));
      grid.style.height = viewEnd * scale + "px";
      while (nextTick <= viewEnd) {
        const tick = axis.createDiv({ cls: "sb-hour", text: clock(nextTick) });
        tick.style.top = nextTick * scale + "px";
        nextTick += 60;
      }
    }
    const latest = [...plans, ...actuals].reduce((end, item) => Math.max(end, endMinute(item) ?? item.start), live ? minuteNow() : 0);
    extendTimeline(Math.max(requestedTimelineEnd, day + 360, Math.ceil((latest + 60) / 60) * 60));
    const place = (el, start, end) => {
      el.style.top = start * scale + "px";
      el.style.height = Math.max(3, (end - start) * scale) + "px";
    };
    const label = (item, actual) => {
      const { start, end, entry } = item;
      let timing = clock(start) + "–" + (end == null ? actual ? "active" : "?" : clock(end));
      const until = endMinute(item) ?? (actual ? liveMinute() : null);
      if (until != null) {
        const minutes = until - start;
        if (minutes >= 0) {
          const hours = Math.floor(minutes / 60), rest = minutes % 60;
          const duration = hours ? hours + "h" + (rest ? rest + "m" : "") : rest + "m";
          timing += " (" + duration + ")";
        }
      }
      const category = categoryLabel(entry);
      return timing + " " + entry.body + (category ? " · " + category : "");
    };
    const setBlockLabel = (box, title) => {
      if (box.title === title) return;
      box.title = title;
      box.setAttribute("aria-label", title);
    };
    const linked = new Map();
    for (const a of actuals) {
      const id = plannedFor(a.entry)?.id;
      if (!id) continue;
      if (!linked.has(id)) linked.set(id, []);
      linked.get(id).push(a);
    }
    function timingStatus(item) {
      const matches = linked.get(item.entry.id) || [];
      const current = Math.max(0, minuteNow());
      if (!matches.length) return item.start < current ? "Missed start" : "";
      const notes = [];
      for (const a of matches) {
        if (a.start < item.start) notes.push("Started " + (item.start - a.start) + " min early");
        if (a.start > item.start) notes.push("Started " + (a.start - item.start) + " min late");
        const end = endMinute(a) ?? current;
        if (a.end != null && item.end != null && end < item.end) notes.push("Ended " + (item.end - end) + " min early");
        if (item.end != null && end > item.end) notes.push((end - item.end) + " min over");
      }
      return notes.join(" · ");
    }
    function markTiming(item, box) {
      const status = timingStatus(item);
      const caption = item.entry.body + (status ? " · " + status : "");
      if (box.firstChild?.nodeType === 3) box.firstChild.nodeValue = caption;
      else box.textContent = caption;
      setBlockLabel(box, label(item, false) + (status ? " · " + status : ""));
      box.setAttribute("data-mismatch", String(!!status));
    }
    function layout(items, lane, actual) {
      const columns = [], boxes = new Map(), mirrors = new Map(), activeBoxes = [];
      let cluster = [], clusterEnd = -1, maxColumns = 1;
      const finishCluster = () => {
        maxColumns = Math.max(maxColumns, columns.length);
        for (const [box, col] of cluster) {
          box.style.left = (100 * col / columns.length) + "%";
          box.style.width = (100 / columns.length) + "%";
        }
        columns.length = 0; cluster = [];
      };
      const segments = items.flatMap(item => {
        const end = endMinute(item) ?? (actual ? Math.max(item.start, liveMinute() ?? day) : item.start + 1);
        const segments = [{ item, start: item.start, end }];
        // Older wrapped ranges still appear alongside their early-morning neighbors.
        if (actual && item.end > 0 && item.end < item.start && item.start < day)
          segments.push({ item, start: 0, end: item.end, mirror: true });
        return segments;
      });
      for (const { item, start, end, mirror } of segments.sort((a, b) => a.start - b.start)) {
        if (start >= clusterEnd) { finishCluster(); clusterEnd = -1; }
        let col = columns.findIndex(min => min <= start);
        if (col < 0) col = columns.length;
        clusterEnd = Math.max(clusterEnd, end, start + 1);
        columns[col] = Math.max(end, start + 1);
        const box = lane.createEl("button", { cls: "sb-note" });
        box.style.setProperty("--sb-mode-color", SB.modeColor(modes, SB.entryTags(item.entry), item.entry.category));
        box.textContent = item.entry.body;
        if (actual) setBlockLabel(box, label(item, true));
        box.setAttribute("data-id", item.entry.id);
        box.setAttribute("data-tags", SB.entryTags(item.entry));
        box.setAttribute("data-filtered", String(!SB.filterAnalysisRecords([{ tags: SB.entryTags(item.entry) }], analysisFilters?.tags || "").length));
        if (actual && item.end == null) activeBoxes.push({ box, item, start });
        box.onclick = event => {
          if (choosingSince) {
            event?.stopPropagation();
            const boundary = item.end != null ? end : actual ? Math.max(item.start, minuteNow()) : item.start;
            chooseSince(boundary);
            return;
          }
          selectBlock(item, actual ? actualLane : planLane);
        };
        box.oncontextmenu = event => {
          event.preventDefault(); event.stopPropagation();
          if (choosingSince) return;
          showBlockActions(item, actual);
        };
        if (!actual) markTiming(item, box);
        const edges = mirror ? ["end"] : actual && item.end == null ? ["start"] : ["start", "end"];
        for (const edge of edges) {
          const handle = box.createEl("span", { cls: "sb-edge sb-edge-" + edge });
          handle.setAttribute("data-edge", edge);
        }
        (mirror ? mirrors : boxes).set(item.entry.id, box);
        cluster.push([box, col]); place(box, start, end);
      }
      finishCluster();
      return { boxes, mirrors, maxColumns, activeBoxes };
    }
    const { boxes: planBoxes, maxColumns: planColumns } = layout(plans, planNotes, false);
    view.style.setProperty("--sb-plan-width", planColumns + "fr");
    const renderActuals = () => {
      actualNotes.empty();
      const layoutResult = layout(actuals, actualNotes, true);
      const { maxColumns: actualColumns } = layoutResult;
      view.style.setProperty("--sb-actual-width", actualColumns + "fr");
      // Let dense days scroll horizontally so concurrent blocks keep readable labels.
      const width = planColumns > 1 || actualColumns > 1 ? (4 + 8 * (planColumns + actualColumns)) + "em" : "";
      grid.style.minWidth = headings.style.minWidth = width;
      return layoutResult;
    };
    let actualLayout = renderActuals();
    paintCalendarFilter = () => {
      for (const box of [...planBoxes.values(), ...actualLayout.boxes.values(), ...actualLayout.mirrors.values()])
        box.setAttribute("data-filtered", String(!SB.filterAnalysisRecords([{ tags: box.getAttribute("data-tags") }], analysisFilters?.tags || "").length));
    };
    function paintSelection() {
      for (const [id, box] of planBoxes) box.setAttribute("aria-pressed", String(selectedLane === planLane && selected.has(id)));
      for (const [id, box] of [...actualLayout.boxes, ...actualLayout.mirrors])
        box.setAttribute("aria-pressed", String(selectedLane === actualLane && selected.has(id)));
    }
    function clearSelection() {
      clickedId = null; selected.clear(); paintSelection();
      detailActions.empty(); inspectedTime.textContent = ""; updateDetailActions = null;
    }
    function selectBlock(item, lane) {
      clickedId = item.entry.id;
      if (selectedLane !== lane || !selected.has(item.entry.id)) selected = new Set([item.entry.id]);
      selectedLane = lane;
      paintSelection();
      inspect(item, lane === actualLane);
    }
    const setEnd = async item => {
      const value = await utcPicker(SB.clockMinute(item.start));
      return value == null ? null : SB.overnightEnd(item.start, SB.timeMinutes(value));
    };
    function showBlockActions(item, actual) {
      closeMenu?.();
      const modal = document.createElement("dialog");
      modal.createEl("h3", { text: label(item, actual) });
      const actions = modal.createDiv({ cls: "sb-row" });
      const close = () => {
        closeMenu = updateMenuActions = null;
        modal.close(); modal.remove();
      };
      closeMenu = close;
      updateMenuActions = addTimelineActions(actions, modal, item, actual, close);
      actions.appendChild(button("Cancel", close));
      modal.addEventListener("cancel", event => { event.preventDefault(); close(); });
      document.body.appendChild(modal);
      modal.showModal();
    }
    function addTimelineActions(row, panel, item, actual, dismiss) {
      if (actual) return addBlockActions(row, panel, item, true, { dismiss });
      let tasks;
      const update = addBlockActions(row, panel, item, false, { dismiss, chooseTasks: async () => (await tasks)() });
      tasks = addTaskPicker(panel.createDiv(), item.entry, null, null, false, true, false);
      return update;
    }
    function inspect(item, actual) {
      detailActions.empty();
      inspectedTime.textContent = label(item, actual);
      const status = actual ? "" : timingStatus(item);
      if (status) detailActions.createSpan({ text: status });
      updateDetailActions = addTimelineActions(detailActions, detailActions, item, actual);
      detailActions.appendChild(button("Close", clearSelection));
    }
    let gesture = null;
    const minuteAt = event => Math.max(0, Math.min(viewEnd, Math.round((event.clientY - grid.getBoundingClientRect().top) / scale)));
    const edgesOf = items => items.flatMap(p => [p.start, p.end, endMinute(p)]).filter(Number.isFinite).sort((a, b) => a - b);
    const withNow = edges => liveMinute() != null && live ? [...edges, minuteNow()] : edges;
    function nearbyEdge(minute, edges, min, max) {
      let match, closest = 3;
      for (const edge of edges) {
        const distance = Math.abs(edge - minute);
        if (edge >= min && edge <= max && distance < closest) { match = edge; closest = distance; }
      }
      return match;
    }
    function snap(minute, edges, min = 0, max = viewEnd) {
      const bounded = Math.max(min, Math.min(max, minute));
      const edge = nearbyEdge(bounded, edges, min, max);
      if (edge != null) return edge;
      const firstMark = Math.ceil(min / 5) * 5, lastMark = Math.floor(max / 5) * 5;
      if (firstMark > lastMark) return bounded;
      return Math.max(firstMark, Math.min(lastMark, Math.round(bounded / 5) * 5));
    }
    grid.onclick = event => {
      if (!choosingSince || event.target.closest("[data-id]")) return;
      const minute = minuteAt(event);
      if (minute > minuteNow()) { chooseSince(minute); return; }
      chooseSince(snap(minute, withNow([...edgesOf(plans), ...edgesOf(actuals)]), 0, Math.min(minuteNow(), viewEnd)));
    };
    function moveDelta(g, group, delta, edges) {
      if (!delta) return 0;
      const min = -Math.min(...group.map(p => p.start));
      const max = viewEnd - Math.max(...group.map(p => endMinute(p) ?? p.start + 1));
      const bounded = Math.max(min, Math.min(max, delta));
      let correction, closest = 3;
      for (const item of [g.item, ...group.filter(p => p !== g.item)]) {
        for (const endpoint of [item.start, endMinute(item)]) {
          if (endpoint == null) continue;
          const edge = nearbyEdge(endpoint + bounded, edges, endpoint + min, endpoint + max);
          if (edge != null && Math.abs(edge - endpoint - bounded) < closest) {
            correction = edge - endpoint - bounded;
            closest = Math.abs(correction);
          }
        }
      }
      const anchor = g.item.start;
      return correction == null ? snap(anchor + bounded, [], anchor + min, anchor + max) - anchor : bounded + correction;
    }
    function previewBlock(item, start, end, actual) {
      const boxes = actual ? actualLayout.boxes : planBoxes;
      const displayedEnd = end ?? (actual ? Math.max(start, liveMinute() ?? day) : start + 1);
      place(boxes.get(item.entry.id), start, displayedEnd);
      const mirror = actual && actualLayout.mirrors.get(item.entry.id);
      if (mirror) {
        const mirrorEnd = displayedEnd - day;
        mirror.hidden = start >= day || mirrorEnd <= 0 || mirrorEnd >= start;
        if (!mirror.hidden) place(mirror, 0, mirrorEnd);
      }
    }
    function preview(event) {
      const g = gesture;
      if (!g || g.pointer !== event.pointerId) return;
      const edges = withNow(g.edges);
      const at = g.mode === "create" ? snap(minuteAt(event), edges) : minuteAt(event);
      g.moved ||= Math.abs(event.clientY - g.y) >= 3;
      if (!g.moved) return;
      const low = Math.min(at, g.origin), high = Math.max(at, g.origin);
      if (g.mode === "region" || g.mode === "create") {
        g.overlay ??= g.lane.createDiv({ cls: "sb-range-preview" });
        g.range = { start: low, end: high };
        place(g.overlay, low, high);
        if (g.mode === "create") showDragTime(low, high, g.actual);
        else {
          selectedLane = g.lane;
          selected = new Set(g.items.filter(p => p.end != null && p.start >= low && endMinute(p) <= high).map(p => p.entry.id));
          paintSelection();
        }
      } else {
        const group = g.items.filter(p => selected.has(p.entry.id));
        let delta = at - g.origin;
        if (g.mode === "move") delta = moveDelta(g, group, delta, edges);
        g.changes = group.flatMap(p => {
          const originalEnd = endMinute(p);
          let start = p.start, end = originalEnd;
          if (g.mode === "move") { start += delta; if (end != null) end += delta; }
          else if (g.mode === "start" && delta) {
            const latestStart = end != null ? end - 1 : g.actual && live ? Math.max(start, minuteNow()) : viewEnd - 1;
            start = snap(start + delta, edges, 0, latestStart);
          } else if (g.mode === "end" && delta) end = snap(originalEnd == null ? at : originalEnd + delta, edges, start + 1);
          previewBlock(p, start, end, g.actual);
          if (p === g.item) showDragTime(start, end, g.actual);
          return start === p.start && end === originalEnd ? [] : [{ id: p.entry.id, start, end }];
        });
      }
    }
    for (const [lane, items] of [[planLane, plans], [actualLane, actuals]]) {
      const actual = lane === actualLane;
      const resetPreview = () => { for (const p of items) previewBlock(p, p.start, endMinute(p), actual); };
      lane.onpointerdown = event => {
        if (choosingSince || gesture || event.button !== 0) return;
        const box = event.target.closest("[data-id]");
        const id = box?.getAttribute("data-id");
        const item = items.find(p => p.entry.id === id);
        const edge = event.target.getAttribute("data-edge");
        if (actual && !edge && item?.end === null && (!region || selectedLane === lane && selected.has(id))) return;
        if (!region && !item && event.pointerType === "touch" && event.target !== actualStrip && event.target !== planStrip) return;
        const isSelected = selectedLane === lane && selected.has(id);
        if (item && (!isSelected || clickedId !== id)) return;
        if (!item) {
          clickedId = null; detailActions.empty(); inspectedTime.textContent = "";
          updateDetailActions = null;
        }
        const mode = edge || (region && !isSelected ? "region" : item ? "move" : "create");
        if (mode !== "region") {
          if (!isSelected || edge) selected.clear();
          if (item) selected.add(id);
          selectedLane = lane;
          paintSelection();
        }
        const minute = minuteAt(event);
        // Prefer the current column when two endpoints are equally close.
        const edges = [...edgesOf(items.filter(p => !item || !selected.has(p.entry.id))), ...edgesOf(actual ? plans : actuals)];
        gesture = { lane, actual, items, pointer: event.pointerId, origin: mode === "create" ? snap(minute, withNow(edges)) : minute,
          y: event.clientY, mode, item, edges, moved: false, changes: [] };
        lane.setPointerCapture(event.pointerId);
        event.preventDefault();
      };
      lane.onpointermove = preview;
      lane.onlostpointercapture = () => {
        if (gesture?.lane !== lane) return;
        gesture.overlay?.remove(); gesture = null;
        clearDragTime();
        resetPreview();
      };
      lane.onpointerup = async event => {
        if (gesture?.lane !== lane || gesture.pointer !== event.pointerId) return;
        preview(event);
        const g = gesture;
        gesture = null; g.overlay?.remove(); lane.releasePointerCapture(event.pointerId);
        clearDragTime();
        resetPreview();
        if (!g.moved) { if (g.item) selectBlock(g.item, lane); return; }
        if (g.mode === "create" && g.range.start < g.range.end) {
          const body = await textPicker(lane === actualLane ? "Log completed block" : "New planned block");
          if (!body) return;
          if (actual) await recordActual({ body, ...g.range });
          else await save([], { body, ...g.range });
        } else if (g.changes.length) {
          if (actual) { await saveActualRanges(g.changes); return; }
          for (const change of g.changes.filter(c => c.end == null)) {
            if (isSleep(g.items.find(item => item.entry.id === change.id).entry)) continue;
            change.end = await setEnd(change);
            if (change.end == null) return;
          }
          await save(g.changes);
        }
      };
    }
    const position = (minute) => { view.scrollTop = minute * scale - view.clientHeight / 2; };
    if (live) {
      const line = grid.createDiv({ cls: "sb-now" });
      sinceButton = button("Add since…", event => {
        event?.stopPropagation();
        if (choosingSince) chooseSince(minuteNow());
        else beginSince();
      });
      line.onclick = event => {
        if (choosingSince) { event.stopPropagation(); chooseSince(minuteNow()); }
      };
      line.appendChild(sinceButton);
      sinceButton.hidden = !today;
      const goToNow = button("Go to now", () => position(minuteNow()));
      toolbar.appendChild(goToNow);
      let previousMinute, timer, observer;
      const stopClock = () => {
        if (timer == null) return;
        window.clearInterval(timer);
        timer = null;
      };
      const tick = () => {
        if (!host.isConnected) { stopClock(); return; }
        if (today && selectedDate !== moment().format("YYYY-MM-DD")) {
          today = false;
          cancelSince();
          sinceButton.hidden = true;
        }
        if (liveMinute() == null) {
          live = false;
          line.remove();
          goToNow.remove();
          actualLayout = renderActuals();
          paintSelection();
          for (const p of plans) markTiming(p, planBoxes.get(p.entry.id));
          stopClock();
          return;
        }
        const now = minuteNow();
        if (now === previousMinute) return;
        if (now + 60 > viewEnd) extendTimeline(now + 360);
        if (previousMinute != null) {
          const previousCenter = Math.max(0, previousMinute * scale - view.clientHeight / 2);
          if (view.clientHeight && Math.abs(view.scrollTop - previousCenter) < 4) position(now);
        }
        previousMinute = now;
        line.style.top = now * scale + "px";
        for (const p of plans) markTiming(p, planBoxes.get(p.entry.id));
        for (const { box, item, start } of actualLayout.activeBoxes) {
          if (gesture?.mode !== "start" || gesture.item !== item) place(box, start, Math.max(start, now));
          setBlockLabel(box, label(item, true));
        }
      };
      const resumeClock = () => {
        if (!live || !host.isConnected) return;
        tick();
        if (live && timer == null && typeof window.setInterval === "function") timer = window.setInterval(tick, 15000);
      };
      const restoreNowIfReset = () => {
        if (live && view.clientHeight && view.scrollTop === 0) position(minuteNow());
      };
      let wasVisible = view.clientHeight > 0;
      if (wasVisible) position(minuteNow());
      resumeClock();
      // Obsidian can hide an inactive tab without detaching or rerendering it.
      if (typeof window.ResizeObserver === "function") {
        observer = new window.ResizeObserver(([entry]) => {
          if (!view.isConnected) { observer.disconnect(); stopClock(); return; }
          const visible = entry.contentRect.height > 0;
          if (visible && !wasVisible) { resumeClock(); restoreNowIfReset(); }
          wasVisible = visible;
        });
        observer.observe(view);
      }
      restoreNowAfterAttach = () => {
        observer?.observe(view);
        resumeClock();
        restoreNowIfReset();
      };
      disposeTimeline = () => { closeMenu?.(); observer?.disconnect(); stopClock(); };
    } else {
      disposeTimeline = () => closeMenu?.();
      if (timelinePosition?.path === dailyPath) view.scrollTop = timelinePosition.top;
      else position(plans[0]?.start ?? actuals[0]?.start ?? 720);
    }
    view.onscroll = () => {
      if (!live) timelinePosition = { path: dailyPath, top: view.scrollTop };
      if (view.clientHeight && viewEnd < SB.MAX_CLOCK_MINUTE && view.scrollHeight - view.scrollTop - view.clientHeight <= 60 * scale) {
        extendTimeline(viewEnd + day);
        requestedTimelineEnd = viewEnd;
      }
    };
  }

  async function openSource(path, line) {
    const target = app.vault.getAbstractFileByPath(path);
    if (!target) return new Notice(`Daily Note not found: ${path}`);
    try {
      await app.workspace.getLeaf("tab").openFile(target, line == null ? undefined : { eState: { line } });
    } catch (error) { new Notice(`Could not open Daily Note: ${error.message}`); }
  }
  const analysisClock = minute => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
  const analysisDuration = minute => `${Math.floor(minute / 60)}h ${minute % 60}m`;
  const addAnalysisDays = (date, days) => {
    const value = new Date(`${date}T00:00:00Z`);
    value.setUTCDate(value.getUTCDate() + days);
    return value.toISOString().slice(0, 10);
  };
  async function readNextDay(date) {
    const path = pathForDate(addAnalysisDays(date, 1));
    const target = app.vault.getAbstractFileByPath(path);
    return { text: target ? await app.vault.read(target) : null, isSleep };
  }
  const validAnalysisDate = date => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(`${date}T00:00:00Z`)) && addAnalysisDays(date, 0) === date;
  function analysisTable(host, headings) {
    const wrapper = host.createDiv({ cls: "sb-analysis-scroll" });
    const table = wrapper.createEl("table", { cls: "sb-analysis-table" });
    const head = table.createEl("thead").createEl("tr");
    for (const heading of headings) head.createEl("th", { text: heading, attr: { scope: "col" } });
    return table.createEl("tbody");
  }
  // Absolute day numbers keep the weekly phase continuous through year boundaries.
  const mapDayNumber = date => Date.parse(`${date}T00:00:00Z`) / 86400000;
  const mapTurn = Math.PI * 2;
  const mapYearPitch = 85;
  function mapFrame(date, offset = 0) {
    const year = Number(date.slice(0, 4));
    const start = mapDayNumber(`${year}-01-01`);
    const length = mapDayNumber(`${year + 1}-01-01`) - start;
    const day = mapDayNumber(date) + offset;
    const fraction = (day - start) / length;
    const angle = mapTurn * fraction - Math.PI / 2;
    const phase = mapTurn * (day % 7) / 7;
    const radius = 225 + 15 * Math.cos(phase);
    const point = [radius * Math.cos(angle), radius * Math.sin(angle), mapYearPitch * fraction + 15 * Math.sin(phase)];
    const normal = [Math.cos(phase) * Math.cos(angle), Math.cos(phase) * Math.sin(angle), Math.sin(phase)];
    // A stable moving frame: the radial normal and the tangent of the weekly coil.
    const annualRate = mapTurn / 365.2425, weeklyRate = mapTurn / 7;
    const tangent = [
      -radius * Math.sin(angle) * annualRate - 15 * Math.sin(phase) * Math.cos(angle) * weeklyRate,
      radius * Math.cos(angle) * annualRate - 15 * Math.sin(phase) * Math.sin(angle) * weeklyRate,
      mapYearPitch / 365.2425 + 15 * Math.cos(phase) * weeklyRate
    ];
    const parallel = tangent.reduce((sum, value, axis) => sum + value * normal[axis], 0);
    const direction = tangent.map((value, axis) => value - parallel * normal[axis]);
    const lengthwise = direction.map(value => value / Math.hypot(...direction));
    const binormal = [lengthwise[1] * normal[2] - lengthwise[2] * normal[1], lengthwise[2] * normal[0] - lengthwise[0] * normal[2], lengthwise[0] * normal[1] - lengthwise[1] * normal[0]];
    return { point, lengthwise, normal, binormal };
  }
  const mapHourRadius = 4.5;
  function mapHourPoint(date, offset, radius = mapHourRadius, phase = mapTurn * ((offset * 2) % 1)) {
    const { point, normal, binormal } = mapFrame(date, offset);
    return point.map((value, axis) => value + radius * (Math.cos(phase) * normal[axis] + Math.sin(phase) * binormal[axis]));
  }
  // Orthographic camera: all geometry is defined in world coordinates before projection.
  function mapCamera(camera, center, width, height, scale) {
    const azimuth = camera.azimuth * Math.PI / 180, tilt = camera.tilt * Math.PI / 180;
    const cosA = Math.cos(azimuth), sinA = Math.sin(azimuth), cosT = Math.cos(tilt), sinT = Math.sin(tilt);
    return point => {
      const [x, y, z] = point.map((value, axis) => value - center[axis]);
      const side = x * cosA - y * sinA, forward = x * sinA + y * cosA;
      return [width / 2 + scale * side, height / 2 + scale * (forward * cosT - z * sinT), forward * sinT + z * cosT];
    };
  }
  function mapOrbit(svg, camera, update) {
    svg.setAttribute("class", "sb-map-orbit");
    let drag = null, moved = false;
    svg.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      moved = false;
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, azimuth: camera.azimuth, tilt: camera.tilt };
    });
    svg.addEventListener("pointermove", event => {
      if (!drag || event.pointerId !== drag.id) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      if (!moved) svg.setPointerCapture(event.pointerId);
      moved = true;
      svg.setAttribute("data-dragging", "true");
      camera.azimuth = ((drag.azimuth + dx * .6) % 360 + 360) % 360;
      camera.tilt = Math.max(0, Math.min(180, drag.tilt - dy * .6));
      update();
    });
    const finish = event => {
      if (!drag || drag.id !== event.pointerId) return;
      if (moved) svg.releasePointerCapture(event.pointerId);
      drag = null;
      svg.setAttribute("data-dragging", "false");
    };
    svg.addEventListener("pointerup", finish);
    svg.addEventListener("pointercancel", finish);
    svg.addEventListener("pointerleave", () => { if (!moved) drag = null; });
    svg.addEventListener("click", event => {
      if (moved) { event.stopPropagation(); event.preventDefault(); moved = false; }
    }, true);
  }
  function mapSvg(host, width, height, label) {
    const svg = mapElement(host, "svg", { viewBox: `0 0 ${width} ${height}`, role: "group", "aria-label": label });
    return svg;
  }
  function mapElement(host, tag, attributes, label) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
    if (label != null) node.textContent = label;
    host.appendChild(node);
    return node;
  }
  const mapPath = points => points.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
  function mapAction(node, label, action, selected = false) {
    node.setAttribute("role", "button");
    node.setAttribute("aria-label", label);
    node.setAttribute("aria-pressed", String(selected));
    node.setAttribute("tabindex", "0");
    mapElement(node, "title", {}, label);
    node.onclick = action;
    node.onkeydown = event => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); action(); }
    };
  }
  function renderTimeMap(host, dates, records, filtered, selection, setRange, selectRecord) {
    host.empty();
    const date = selection.date, level = selection.level;
    const year = Number(date.slice(0, 4)), decade = Math.floor(year / 10) * 10;
    const first = `${year}-01-01`, following = `${year + 1}-01-01`;
    const monthStart = date.slice(0, 7) + "-01";
    const nextMonth = day => {
      const value = new Date(`${day.slice(0, 7)}-01T00:00:00Z`);
      value.setUTCMonth(value.getUTCMonth() + 1);
      return value.toISOString().slice(0, 10);
    };
    const monthEnd = addAnalysisDays(nextMonth(monthStart), -1);
    const yearEnd = addAnalysisDays(following, -1);
    const monthName = day => new Date(`${day}T00:00:00Z`).toLocaleString("en", { month: "long", timeZone: "UTC" });
    const matching = new Set(filtered), loadedDays = new Set(dates);
    const dayRecords = new Map();
    for (const record of records) {
      for (let offset = Math.floor(record.start / SB.DAY_MINUTES); offset * SB.DAY_MINUTES < record.end; offset++) {
        const day = addAnalysisDays(record.date, offset);
        const portions = dayRecords.get(day) || [];
        portions.push({ record, start: Math.max(0, record.start - offset * SB.DAY_MINUTES), end: Math.min(SB.DAY_MINUTES, record.end - offset * SB.DAY_MINUTES) });
        dayRecords.set(day, portions);
      }
    }
    const redraw = () => renderTimeMap(host, dates, records, filtered, selection, setRange, selectRecord);
    const chooseDay = day => {
      selection.date = day; selection.level = "Day";
      if (!loadedDays.has(day)) return setRange(day, day);
      redraw();
    };
    const chooseYear = value => {
      if (value !== year) selection.date = `${value}-01-01`;
      selection.level = "Year";
      const start = `${value}-01-01`, end = `${value}-12-31`;
      if (!dates.some(day => day >= start && day <= end)) return setRange(start, end);
      redraw();
    };
    const chooseMonth = start => {
      const end = addAnalysisDays(nextMonth(start), -1);
      selection.level = "Month";
      if (selection.date < start || selection.date > end) selection.date = dates.find(day => day >= start && day <= end) || start;
      if (!dates.some(day => day >= start && day <= end)) return setRange(start, end);
      redraw();
    };
    const shift = direction => {
      if (level === "Years") {
        selection.date = `${year + direction * 10}-01-01`;
        return redraw();
      }
      if (level === "Year") return chooseYear(year + direction);
      if (level === "Month") return chooseMonth(direction > 0 ? nextMonth(monthStart) : addAnalysisDays(monthStart, -1).slice(0, 7) + "-01");
      return chooseDay(addAnalysisDays(date, direction));
    };
    const toolbar = host.createDiv({ cls: "sb-row sb-view-header" });
    const levels = toolbar.createDiv({ cls: "sb-segments" });
    for (const name of ["Years", "Year", "Month", "Day"]) {
      const control = levels.appendChild(button(name, () => {
        if (name === "Day") return chooseDay(selection.date);
        selection.level = name; redraw();
      }));
      control.setAttribute("aria-selected", String(level === name));
      control.setAttribute("aria-pressed", String(level === name));
    }
    const navigation = toolbar.createDiv({ cls: "sb-row" });
    const previous = navigation.appendChild(button("‹", () => shift(-1)));
    previous.setAttribute("aria-label", `Previous ${level.toLowerCase()}`);
    const heading = level === "Years" ? `${decade}–${decade + 9}` : level === "Year" ? String(year) : level === "Month" ? `${monthName(date)} ${year}` : `${date} · ${new Date(`${date}T00:00:00Z`).toLocaleString("en", { weekday: "long", timeZone: "UTC" })} · UTC`;
    navigation.createEl("strong", { text: heading });
    const next = navigation.appendChild(button("›", () => shift(1)));
    next.setAttribute("aria-label", `Next ${level.toLowerCase()}`);
    if (level === "Year" || level === "Month") {
      const start = level === "Year" ? first : monthStart, end = level === "Year" ? yearEnd : monthEnd;
      if (!loadedDays.has(start) || !loadedDays.has(end)) toolbar.appendChild(button(`Load ${level.toLowerCase()}`, () => setRange(start, end)));
    }
    const clockLayout = level === "Day" && selection.dayLayout === "Clock";
    if (level === "Day") {
      const layouts = toolbar.createDiv({ cls: "sb-segments", attr: { role: "group", "aria-label": "Day layout" } });
      for (const name of ["Clock", "Helix"]) {
        const control = layouts.appendChild(button(name, () => { selection.dayLayout = name; redraw(); }));
        control.setAttribute("aria-pressed", String(selection.dayLayout === name));
      }
    }
    const camera = level === "Day" ? (clockLayout ? selection.clockCamera : selection.dayCamera) : selection.camera;
    const initialCamera = level === "Day" ? (clockLayout ? { azimuth: 0, tilt: 0 } : { azimuth: 25, tilt: 55 }) : { azimuth: 0, tilt: 50 };
    const cameraControls = host.createDiv({ cls: "sb-row sb-map-camera" });
    const azimuthInput = cameraControls.createEl("label", { text: "Rotate " }).createEl("input", { type: "range", value: String(camera.azimuth), attr: { min: "0", max: "360", "aria-label": "Map rotation" } });
    const tiltInput = cameraControls.createEl("label", { text: "Tilt " }).createEl("input", { type: "range", value: String(camera.tilt), attr: { min: "0", max: "180", "aria-label": "Map tilt" } });
    cameraControls.appendChild(button("Reset view", () => { Object.assign(camera, initialCamera); updateCamera(); }));
    const width = 600, height = level === "Day" ? 330 : 540;
    const svg = mapSvg(host, width, height, `Time map ${level.toLowerCase()}`);
    const shapes = [], labels = [], bounds = [];
    function path(points, attributes, action, description, selected = false) {
      const node = mapElement(svg, "path", attributes);
      if (action) mapAction(node, description, action, selected);
      shapes.push({ node, points, selected });
      bounds.push(...points.flat());
      return node;
    }
    function label(point, text, action, description = text, offset = 0, attributes = {}) {
      const node = mapElement(svg, "g", { class: action ? "sb-map-select" : "" });
      const leader = action ? mapElement(node, "line", { stroke: "var(--text-muted)", "stroke-width": .7, "pointer-events": "none", opacity: .5 }) : null;
      const textNode = mapElement(node, "text", { "text-anchor": "middle", class: "sb-map-label", ...attributes }, text);
      if (action) mapAction(node, description, action);
      labels.push({ node, textNode, leader, point, offset, text, action });
      bounds.push(point);
    }
    function dayHelix(day, showLabel) {
      const frame = mapFrame(day, .5);
      const portions = dayRecords.get(day) || [];
      const mode = portions.filter(item => matching.has(item.record)).sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
      const color = mode ? SB.modeColor(modes, mode.record.tags, mode.record.category) : "var(--text-muted)";
      const points = Array.from({ length: 49 }, (_, index) => mapHourPoint(day, index / 48));
      const node = path([points], { fill: "none", stroke: color, "stroke-width": day === date ? 2 : 1.2, class: `sb-map-select${day === date ? " sb-map-active" : ""}${!loadedDays.has(day) || portions.length && !mode ? " sb-map-dim" : ""}` }, () => chooseDay(day), day, day === date);
      node.setAttribute("tabindex", day === date ? "0" : "-1");
      if (showLabel) label(frame.point, String(Number(day.slice(-2))), () => chooseDay(day), `Day ${day}`, -11);
    }
    function coil(start, count) {
      for (let index = 0; index < count; index++) {
        const points = Array.from({ length: 7 }, (_, sample) => mapFrame(start, index + sample / 6).point);
        path([points], { class: "sb-map-guide", "stroke-width": 1.2 });
      }
    }
    // Constant clock phases run lengthwise along the weekly coil, intersecting each 12-hour turn.
    function hourGuides(start, count, transform = point => point) {
      for (let hour = 0; hour < 12; hour += 3) {
        const phase = mapTurn * hour / 12;
        const points = Array.from({ length: count * 12 + 1 }, (_, index) => transform(mapHourPoint(start, index / 12, mapHourRadius, phase)));
        path([points], { class: "sb-map-guide sb-map-hour-guide", "stroke-width": .8, "stroke-dasharray": "2 3", "pointer-events": "none" });
      }
    }
    if (level === "Years") {
      const yearPoint = t => [225 * Math.cos(mapTurn * t - Math.PI / 2), 225 * Math.sin(mapTurn * t - Math.PI / 2), mapYearPitch * t];
      for (let index = 0; index < 10; index++) {
        const value = decade + index, start = `${value}-01-01`;
        const count = mapDayNumber(`${value + 1}-01-01`) - mapDayNumber(start);
        // Keep the same continuous weekly geometry, sampled as one path per year at this scale.
        const points = Array.from({ length: count * 2 + 1 }, (_, sample) => {
          const point = mapFrame(start, sample / 2).point;
          point[2] += index * mapYearPitch;
          return point;
        });
        path([points], { class: "sb-map-guide", "stroke-width": .7 });
        path([Array.from({ length: 49 }, (_, sample) => yearPoint(index + sample / 48))], { class: "sb-map-guide", "stroke-width": 1.4 });
        label(yearPoint(index), String(value), () => chooseYear(value), String(value), -9);
      }
    } else if (level === "Year" || level === "Month") {
      const start = level === "Year" ? first : monthStart;
      const end = level === "Year" ? following : nextMonth(monthStart);
      const count = mapDayNumber(end) - mapDayNumber(start);
      coil(start, count);
      if (level === "Month") hourGuides(start, count);
      for (let index = 0; index < count; index++) dayHelix(addAnalysisDays(start, index), level === "Month");
      if (level === "Year") {
        const length = mapDayNumber(following) - mapDayNumber(first);
        for (let month = first; month < following; month = nextMonth(month)) {
          const fraction = (mapDayNumber(month) - mapDayNumber(first)) / length;
          const angle = mapTurn * fraction - Math.PI / 2;
          const point = [260 * Math.cos(angle), 260 * Math.sin(angle), mapYearPitch * fraction];
          label(point, monthName(month).slice(0, 3), () => chooseMonth(month), `${monthName(month)} ${year}`);
        }
      }
    } else {
      // Rotate the selected daily section into a local coordinate frame so both turns are visible.
      const frame = mapFrame(date, .5);
      const local = point => {
        const delta = point.map((value, axis) => value - frame.point[axis]);
        return [frame.lengthwise, frame.normal, frame.binormal].map(direction => delta.reduce((sum, value, axis) => sum + value * direction[axis], 0));
      };
      const clockRadius = clockLayout ? 2.5 : mapHourRadius;
      const clockPoint = clockLayout ? (half, minute, radius) => {
        const angle = mapTurn * minute / 720 - Math.PI / 2;
        return [(half ? 2.5 : -2.5) + radius * Math.cos(angle), radius * Math.sin(angle), 0];
      } : (half, minute, radius) => local(mapHourPoint(date, (half * 720 + minute) / 1440, radius));
      if (!clockLayout) {
        path([Array.from({ length: 49 }, (_, index) => local(mapFrame(date, index / 48).point))], { class: "sb-map-guide", "stroke-width": 1 });
        hourGuides(date, 1, local);
      }
      for (let half = 0; half < 2; half++) {
        path([Array.from({ length: 97 }, (_, index) => clockPoint(half, index * 720 / 96, clockRadius))], { class: "sb-map-guide", "stroke-width": 1.5 });
        const center = clockLayout ? [half ? 2.5 : -2.5, 0, 0] : local(mapFrame(date, (half + .5) / 2).point);
        label(center, half ? "PM" : "AM", null, undefined, 5, { style: clockLayout ? "font-size:22px" : "font-size:18px" });
        const labelRadius = clockLayout ? 2.14 : clockRadius + 1.4;
        for (let hour = 0; hour < 12; hour++) label(clockPoint(half, hour * 60, labelRadius), String(hour || 12), null, undefined, 4, { style: "font-size:12px" });
      }
      const detail = host.createDiv({ cls: "sb-analysis-detail", text: "Select an activity arc to inspect it." });
      const actions = host.createDiv({ cls: "sb-row" });
      const portions = (dayRecords.get(date) || []).sort((a, b) => a.start - b.start || b.end - a.end);
      const laneEnds = [];
      let selectedArc;
      for (const { record, start, end } of portions) {
        let lane = laneEnds.findIndex(value => value <= start);
        if (lane < 0) lane = laneEnds.length;
        laneEnds[lane] = end;
        const radius = clockLayout ? Math.max(.6, clockRadius - lane * .17) : Math.max(1, clockRadius - lane * .45);
        for (let half = 0; half < 2; half++) {
          const a = Math.max(0, start - half * 720), b = Math.min(720, end - half * 720);
          if (b <= a) continue;
          const segments = Math.ceil((b - a) / 8);
          const description = `${record.date} · ${analysisClock(record.start)}–${analysisClock(record.end)} · ${analysisDuration(record.duration)}${record.provisional ? " (open)" : ""} · ${[record.tags, record.notes].filter(Boolean).join(" ")}`;
          const arc = path([Array.from({ length: segments + 1 }, (_, index) => clockPoint(half, a + (b - a) * index / segments, radius))], { fill: "none", stroke: SB.modeColor(modes, record.tags, record.category), "stroke-width": 6, "stroke-linecap": "round", class: `sb-map-select sb-map-arc${record.provisional ? " sb-map-open" : ""}${matching.has(record) ? "" : " sb-map-dim"}` }, () => {
            selectedArc?.setAttribute("aria-pressed", "false");
            selectedArc = arc;
            arc.setAttribute("aria-pressed", "true");
            detail.textContent = description;
            actions.empty();
            actions.appendChild(button("Edit block", () => selectRecord(record)));
            actions.appendChild(button("Close", () => {
              selectedArc?.setAttribute("aria-pressed", "false");
              selectedArc = null;
              actions.empty();
              detail.textContent = "Select an activity arc to inspect it.";
            }));
          }, description);
        }
      }
      if (!portions.length) host.createDiv({ cls: "sb-muted", text: "No activity records for this day in the selected range." });
    }
    function updateCamera() {
      azimuthInput.value = String(Math.round(camera.azimuth));
      tiltInput.value = String(Math.round(camera.tilt));
      const project = mapCamera(camera, [0, 0, 0], 0, 0, 1);
      // Fit the active section of the same spatial path to the shared viewport.
      const projectedBounds = bounds.map(project);
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const [x, y] of projectedBounds) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
      const padding = level === "Month" ? 42 : 34;
      const scale = Math.min((width - 2 * padding) / Math.max(1, maxX - minX), (height - 2 * padding) / Math.max(1, maxY - minY));
      const toScreen = point => {
        const [x, y, z] = project(point);
        return [width / 2 + scale * (x - (minX + maxX) / 2), height / 2 + scale * (y - (minY + maxY) / 2), z];
      };
      const layers = shapes.map(({ node, points, selected }) => {
        const projected = points.map(line => line.map(toScreen));
        node.setAttribute("d", projected.map(mapPath).join(" "));
        const all = projected.flat();
        const depth = all.reduce((sum, point) => sum + point[2], 0) / all.length;
        return { node, depth: selected ? Infinity : depth };
      });
      // Paint spatial paths back-to-front, then keep labels legible above the geometry.
      layers.sort((a, b) => a.depth - b.depth).forEach(({ node }) => svg.appendChild(node));
      const occupied = [];
      for (const { node, textNode, leader, point, offset, text, action } of labels) {
        const [x, y] = toScreen(point);
        let left = x, top = y + offset;
        if (action) {
          const halfWidth = Math.max(9, text.length * 3.5);
          const candidates = [[0, 0], [0, -16], [0, 16], [18, 0], [-18, 0], [18, -16], [-18, -16], [18, 16], [-18, 16], [0, -32], [0, 32]];
          for (const [dx, dy] of candidates) {
            const cx = x + dx, cy = y + offset + dy;
            if (cx - halfWidth < 2 || cx + halfWidth > width - 2 || cy < 12 || cy > height - 2) continue;
            if (occupied.some(box => Math.abs(box.x - cx) < box.halfWidth + halfWidth + 3 && Math.abs(box.y - cy) < 14)) continue;
            left = cx; top = cy; break;
          }
          occupied.push({ x: left, y: top, halfWidth });
          leader.setAttribute("x1", x); leader.setAttribute("y1", y);
          leader.setAttribute("x2", left); leader.setAttribute("y2", top - (top > y ? 9 : 0));
          leader.setAttribute("visibility", Math.hypot(left - x, top - y) > 5 ? "visible" : "hidden");
        }
        textNode.setAttribute("x", left); textNode.setAttribute("y", top);
        svg.appendChild(node);
      }
    }
    azimuthInput.oninput = () => { camera.azimuth = Number(azimuthInput.value); updateCamera(); };
    tiltInput.oninput = () => { camera.tilt = Number(tiltInput.value); updateCamera(); };
    mapOrbit(svg, camera, updateCamera);
    updateCamera();
  }
  function renderTimeViews({ controls, calendar, calendarTools, log, map, report, changeDate, selectRecord, renderRecordActions }) {
    analysisFilters ??= { from: selectedDate, to: selectedDate, tags: "" };
    const rangeButton = controls.appendChild(button("", () => setRangeOpen(rangeOptions.hidden)));
    rangeButton.setAttribute("aria-label", "Date range");
    const tags = controls.createEl("input", { type: "search", value: analysisFilters.tags, placeholder: "Filter tags…", attr: { "aria-label": "Filter activity tags" } });
    tags.title = "Match tag text, ignoring case. Use commas for alternatives.";
    const rangeOptions = controls.createDiv({ cls: "sb-row sb-disclosure" });
    const setRangeOpen = open => {
      rangeOptions.hidden = !open;
      rangeButton.setAttribute("aria-expanded", String(open));
    };
    setRangeOpen(false);
    const presets = rangeOptions.createDiv({ cls: "sb-row" });
    const singleDateRow = rangeOptions.createDiv({ cls: "sb-row" });
    const dateInput = singleDateRow.createEl("label", { text: "Date " }).createEl("input", { type: "date", value: selectedDate, attr: { "aria-label": "Daily note date" } });
    const rangeFields = rangeOptions.createDiv({ cls: "sb-row" });
    const from = rangeFields.createEl("label", { text: "From " }).createEl("input", { type: "date", value: analysisFilters.from, attr: { "aria-label": "Analysis start date" } });
    const to = rangeFields.createEl("label", { text: "To " }).createEl("input", { type: "date", value: analysisFilters.to, attr: { "aria-label": "Analysis end date" } });
    const today = () => moment().format("YYYY-MM-DD");
    const weekStart = date => addAnalysisDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
    const updateRangeLabel = () => {
      const date = today();
      const first = from.value < to.value ? from.value : to.value;
      const last = from.value < to.value ? to.value : from.value;
      const label = activeTab === "Block details" ? selectedDate === date ? "Today" : selectedDate : first === date && last === date ? "Today" : last === date && first === addAnalysisDays(date, -6) ? "Last 7 days" : last === date && first === weekStart(date) ? "This week" : first === last ? first : `${first} – ${last}`;
      rangeButton.textContent = label + " ▾";
      rangeButton.title = activeTab === "Block details" ? selectedDate : `${first} – ${last}`;
    };
    paintDateSelector = () => {
      const details = activeTab === "Block details";
      tags.hidden = presets.hidden = rangeFields.hidden = details;
      updateRangeLabel();
    };
    paintDateSelector();
    rangeOptions.appendChild(button("Close", () => setRangeOpen(false)));
    const content = report;
    const overview = calendar.createDiv();
    const logContent = log.createDiv();
    const mapContent = map.createDiv({ cls: "sb-time-map" });
    let dates = [], records = [], loaded = false, updateLogActions;
    updateRoutineControls.push(() => updateLogActions?.());
    const setFilters = () => {
      Object.assign(analysisFilters, { from: from.value, to: to.value, tags: tags.value });
      updateRangeLabel();
      try { sessionStorage.setItem(analysisStorageKey, JSON.stringify(analysisFilters)); } catch (_) {}
    };
    function draw() {
      if (!loaded) return;
      content.empty(); overview.empty(); logContent.empty(); updateLogActions = null;
      const filtered = SB.filterAnalysisRecords(records, tags.value);
      paintTimeMap = () => {
        if (!loaded) return;
        const rangeKey = `${dates[0]}:${dates.at(-1)}`;
        if (mapSelection.rangeKey !== rangeKey && !dates.includes(mapSelection.date)) mapSelection.date = dates[0];
        mapSelection.rangeKey = rangeKey;
        renderTimeMap(mapContent, dates, records, filtered, mapSelection, setRange, record => selectRecord(record, draw));
      };
      if (timeView === "Map") paintTimeMap();
      const reportRecords = config.analysisIncludeOpenBlocks ? filtered : filtered.filter(record => !record.provisional);
      const displayGroups = modes.groups.filter(group => group.analysisRow);
      const tracks = displayGroups.map(group => ({ group, label: group.label, records: [] }));
      const other = { label: "Other", records: [] };
      for (const record of records) {
        const categories = SB.groupCategories(modes, record.tags, record.category, displayGroups);
        const assigned = tracks.filter(track => Object.hasOwn(categories, track.group.name));
        for (const track of assigned.length ? assigned : [other]) track.records.push(record);
      }
      tracks.push(other);
      for (const track of tracks) track.rows = SB.analysisRows(track.records, dates);
      const last = records.reduce((end, record) => Math.max(end, record.end), SB.DAY_MINUTES);
      const extent = Math.ceil(last / 180) * 180;
      const singleDay = dates.length === 1 && dates[0] === selectedDate;
      overview.hidden = singleDay;
      calendarTools.hidden = !singleDay;
      for (const child of calendar.children) if (child !== overview) child.hidden = !singleDay;
      paintCalendarFilter();
      overview.createEl("h3", { text: "Daily timeline" });
      const details = overview.createDiv({ cls: "sb-analysis-detail", text: "UTC clocks on each Daily Note. Select a line to see activity details.", attr: { role: "status" } });
      let selectedBar;
      const overviewActions = overview.createDiv({ cls: "sb-row" });
      const scroll = overview.createDiv({ cls: "sb-analysis-scroll" });
      const chart = scroll.createDiv({ cls: "sb-analysis-chart" });
      chart.style.minWidth = `${13 + 36 * extent / SB.DAY_MINUTES}em`;
      chart.style.setProperty("--sb-analysis-grid", `${180 / extent * 100}%`);
      chart.createEl("strong", { text: "Date" });
      chart.createDiv();
      const axis = chart.createDiv({ cls: "sb-analysis-axis" });
      for (let minute = 0; minute <= extent; minute += 180) {
        const tick = axis.createSpan({ cls: "sb-analysis-tick", text: analysisClock(minute) });
        tick.style.left = `${minute / extent * 100}%`;
      }
      function drawTrack(row, label) {
        chart.createDiv({ cls: "sb-analysis-lane-label", text: label });
        const track = chart.createDiv({ cls: "sb-analysis-track" });
        track.style.height = `${row.lanes * 20 + 4}px`;
        track.setAttribute("aria-label", `${row.date}: ${label}, ${row.blocks.length} recorded activities`);
        for (const record of row.blocks) {
          const description = `${record.date} · ${analysisClock(record.start)}–${analysisClock(record.end)} · ${analysisDuration(record.duration)}${record.provisional ? " (open)" : ""} · ${[record.tags, record.notes].filter(Boolean).join(" ")}`;
          const bar = track.appendChild(button("", () => {
            selectedBar?.setAttribute("aria-pressed", "false");
            selectedBar = bar;
            bar.setAttribute("aria-pressed", "true");
            details.textContent = description;
            overviewActions.empty();
            overviewActions.appendChild(button("Edit block", () => selectRecord(record, draw)));
            overviewActions.appendChild(button("Close", () => {
              selectedBar?.setAttribute("aria-pressed", "false");
              selectedBar = null;
              details.textContent = "UTC clocks on each Daily Note. Select a line to see activity details.";
              overviewActions.empty();
            }));
          }));
          bar.addClass("sb-analysis-bar");
          bar.title = description;
          bar.setAttribute("aria-label", description);
          bar.setAttribute("aria-pressed", "false");
          bar.setAttribute("data-provisional", String(record.provisional));
          bar.setAttribute("data-filtered", String(!SB.filterAnalysisRecords([record], tags.value).length));
          bar.style.setProperty("--sb-mode-color", SB.modeColor(modes, record.tags, record.category));
          bar.style.left = `${record.start / extent * 100}%`;
          bar.style.width = `${record.duration / extent * 100}%`;
          bar.style.top = `${record.lane * 20 + 2}px`;
        }
      }
      for (let index = 0; index < dates.length; index++) {
        const dateLabel = chart.createDiv({ text: dates[index] });
        dateLabel.style.gridRow = `span ${tracks.length}`;
        for (const track of tracks) drawTrack(track.rows[index], track.label);
      }
      if (!filtered.length) overview.createDiv({ cls: "sb-muted", text: "No matching records in the selected date range." });
      if (records.some(record => record.provisional)) overview.createDiv({ cls: "sb-muted", text: "Dashed lines mark open blocks, with elapsed time through the last refresh." });
      const actionHost = logContent.createDiv({ cls: "sb-log-actions" });
      const actions = actionHost.createDiv({ cls: "sb-row" });
      const body = analysisTable(logContent, ["Date", "Start", "End", "Duration", "Tags", "Notes"]);
      const chosen = records.find(record => selectedRecord?.date === record.date && selectedRecord?.line === record.line);
      actionHost.hidden = !chosen;
      if (chosen) {
        actions.createSpan({ text: chosen.date, cls: "sb-muted" });
        actions.createSpan({ text: [chosen.tags, chosen.notes].filter(Boolean).join(" ") });
        updateLogActions = renderRecordActions(actions, chosen);
        if (!updateLogActions) actions.createSpan({ cls: "sb-error", text: "Block editing is unavailable for this record." });
        actions.appendChild(button("Open source", () => openSource(chosen.path, chosen.line)));
        actions.appendChild(button("Close", () => { selectedRecord = null; draw(); }));
      }
      const ordered = [...filtered].sort((a, b) => b.date.localeCompare(a.date) || b.start - a.start);
      for (const record of ordered) {
        const row = body.createEl("tr", { cls: "sb-log-row" });
        const selected = selectedRecord?.date === record.date && selectedRecord?.line === record.line;
        row.setAttribute("aria-selected", String(selected));
        row.onclick = () => selectRecord(record, draw);
        const dateButton = row.createEl("td").appendChild(button(record.date, event => {
          event?.stopPropagation(); return selectRecord(record, draw);
        }));
        dateButton.setAttribute("aria-label", "Select activity " + record.date + " " + analysisClock(record.start));
        dateButton.setAttribute("aria-pressed", String(selected));
        for (const value of [analysisClock(record.start), analysisClock(record.end) + (record.provisional ? " (open)" : ""), analysisDuration(record.duration), record.tags, record.notes])
          row.createEl("td", { text: value });
      }
      if (!ordered.length) logContent.createDiv({ cls: "sb-muted", text: "No matching activities." });
      content.createEl("h3", { text: "Summary" });
      const summary = analysisTable(content, ["Mode", "Count", "Total time"]);
      for (const total of SB.summarizeModes(modes, reportRecords)) {
        const row = summary.createEl("tr"), label = row.createEl("td");
        const swatch = label.createSpan({ cls: "sb-analysis-swatch" });
        swatch.style.backgroundColor = total.mode.color;
        label.createSpan({ text: total.mode.label });
        row.createEl("td", { text: String(total.count) });
        row.createEl("td", { text: analysisDuration(total.duration) });
      }
      content.createDiv({ cls: "sb-muted", text: "Overlapping activities and activities matching multiple modes can contribute to more than one total." });
    }
    async function load() {
      const revision = ++analysisRevision;
      setFilters();
      loaded = false;
      content.empty(); overview.empty(); logContent.empty();
      analysisDependencies.clear();
      if (!validAnalysisDate(from.value) || !validAnalysisDate(to.value)) {
        content.createDiv({ cls: "sb-muted", text: "Choose valid start and end dates." });
        return;
      }
      const first = from.value < to.value ? from.value : to.value;
      const last = from.value < to.value ? to.value : from.value;
      content.createDiv({ cls: "sb-muted", text: "Loading activity records…" });
      const range = [], data = [], paths = new Map(), notes = new Map();
      const readDay = async date => {
        if (!notes.has(date)) {
          const path = pathForDate(date), target = app.vault.getAbstractFileByPath(path);
          paths.set(path, stamp(path));
          notes.set(date, target ? await app.vault.read(target) : null);
        }
        return notes.get(date);
      };
      const today = moment().format("YYYY-MM-DD"), now = new Date();
      try {
        for (let date = first; ; date = addAnalysisDays(date, 1)) {
          if (revision !== analysisRevision) return;
          range.push(date);
          const path = pathForDate(date), text = await readDay(date);
          if (text != null) {
            const nextDay = { text: await readDay(addAnalysisDays(date, 1)), isSleep };
            const openEnd = openMinute(date, nextDay, now, today);
            for (const record of SB.analysisRecords(text, date, openEnd, nextDay)) data.push({ ...record, path, sourceStamp: paths.get(path) });
          }
          if (date === last) break;
        }
        if (revision !== analysisRevision) return;
        for (const [path, value] of paths) analysisDependencies.set(path, value);
        dates = range; records = data; loaded = true; draw();
      } catch (error) {
        if (revision !== analysisRevision) return;
        content.empty();
        content.createDiv({ cls: "sb-error", text: `Could not load activity records: ${error.message}` });
      }
    }
    const updateRange = () => {
      setFilters(); selectedRecord = null;
      if (validAnalysisDate(from.value) && from.value === to.value) return changeDate(from.value);
      return load();
    };
    const setRange = (start, end) => { from.value = start; to.value = end; setRangeOpen(false); return updateRange(); };
    dateInput.onchange = () => {
      const value = dateInput.value;
      if (!validAnalysisDate(value)) { dateInput.value = selectedDate; return; }
      dateInput.disabled = true;
      return setRange(value, value);
    };
    presets.appendChild(button("Today", () => setRange(today(), today())));
    presets.appendChild(button("Last 7 days", () => setRange(addAnalysisDays(today(), -6), today())));
    presets.appendChild(button("This week", () => setRange(weekStart(today()), today())));
    from.onchange = to.onchange = updateRange;
    tags.oninput = () => { setFilters(); selectedRecord = null; draw(); };
    refreshAnalysis = load;
    return load();
  }

  async function render() {
    analysisRevision++;
    selectDailyNote();
    disposeTimeline?.();
    disposeTimeline = restoreNowAfterAttach = null;
    paintCalendarFilter = paintDateSelector = paintTimeMap = () => {};
    refreshAnalysis = null;
    taskViews.clear();
    updateRoutineControls.length = 0;
    watch(dailyPath);
    embeddedCoordinator.disposers.splice(0).forEach(dispose => dispose());
    [...root.children].filter(x => x !== style).forEach(x => x.remove());
    const title = root.createEl("div", { cls: "sb-row sb-header" });
    const tabs = title.createDiv({ cls: "sb-segments" });
    const utilities = title.createDiv({ cls: "sb-row sb-utilities" });
    const summary = root.createDiv({ cls: "sb-row sb-disclosure" });
    summary.hidden = true;
    const more = button("⋯", () => {
      summary.hidden = !summary.hidden;
      more.setAttribute("aria-expanded", String(!summary.hidden));
    });
    more.setAttribute("aria-label", "Daily note settings");
    more.setAttribute("aria-expanded", "false");
    more.title = "Daily note settings";
    const changeDate = async value => {
      if (!moment(value, "YYYY-MM-DD", true).isValid()) return;
      clearTimeout(embeddedCoordinator.saveTimer);
      selectedDate = value; switchSource = startSince = null; timelinePosition = null; requestedTimelineEnd = 0;
      taskPickerKey = null;
      await writeEmbeddedState(embeddedStateSnapshot());
      await enqueueEmbedded(async () => { selectDailyNote(); await render(); });
    };
    summary.createEl("strong", { text: `Local Daily Note · UTC block clocks · ${dailyPath}` });
    summary.appendChild(button("Open daily note", () => openSource(dailyPath), !file));
    const filters = root.createDiv({ cls: "sb-row sb-filter-row" });
    const refresh = utilities.appendChild(button("↻", () => { selectedRecord = null; return render(); }));
    refresh.setAttribute("aria-label", "Refresh"); refresh.title = "Refresh";
    const undo = window[UNDO_KEY];
    const undoLabel = undo?.timeEdit && undo.path === dailyPath ? "Undo time change" : "Undo";
    const undoButton = utilities.appendChild(button("↶", async () => {
      if (!undo || window[UNDO_KEY] !== undo || undo.path !== dailyPath || Date.now() > undo.expires) return;
      const current = await app.vault.read(file), result = SB.replaceIfUnchanged(current, undo);
      if (!result.ok) return new Notice("Undo skipped: the generated line was edited");
      if (undo.extra) {
        const extraFile = app.vault.getAbstractFileByPath(undo.extra.path), extraCurrent = extraFile && await app.vault.read(extraFile);
        if (extraCurrent !== undo.extra.after) return new Notice("Undo skipped: the completed task was edited");
        try {
          await app.vault.modify(extraFile, undo.extra.before); await app.vault.modify(file, result.text);
        } catch (error) {
          try { await app.vault.modify(extraFile, undo.extra.after); } catch (_) {}
          return new Notice(`Undo failed and task rollback was attempted: ${error.message}`);
        }
      } else if (app.vault.process) {
        try {
          await app.vault.process(file, latest => {
            const checked = SB.replaceIfUnchanged(latest, undo);
            if (!checked.ok) throw new Error("Undo skipped: the generated line was edited");
            return checked.text;
          });
        } catch (error) { return new Notice(error.message); }
      } else {
        await app.vault.modify(file, result.text);
      }
      window[UNDO_KEY] = null; selectedRecord = null; await render();
    }, !undo || undo.path !== dailyPath || Date.now() > undo.expires));
    undoButton.setAttribute("aria-label", undoLabel); undoButton.title = undoLabel;
    utilities.appendChild(more);
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", "Schedule view");
    const names = ["Time", "Block details"], panels = new Map();
    const showTab = name => {
      activeTab = name;
      paintDateSelector();
      for (const [label, { control, panel }] of panels) {
        panel.hidden = label !== name;
        control.setAttribute("aria-selected", String(label === name));
        control.tabIndex = label === name ? 0 : -1;
      }
      if (calendarPanel) calendarPanel.hidden = name !== "Time" || timeView !== "Calendar";
      if (needsScheduleIds && (name === "Block details" || timeView === "Calendar" && analysisFilters?.from === analysisFilters?.to)) return render();
    };
    let calendarPanel, needsScheduleIds = false;
    for (const [index, name] of names.entries()) {
      const control = tabs.appendChild(button(name, () => showTab(name)));
      const panel = root.createDiv({ cls: "sb-panel" });
      control.setAttribute("role", "tab");
      panel.setAttribute("role", "tabpanel");
      panel.setAttribute("aria-label", name);
      control.onkeydown = event => {
        const next = { ArrowRight: names[(index + 1) % names.length], ArrowLeft: names[(index + names.length - 1) % names.length], Home: names[0], End: names.at(-1) }[event.key];
        if (!next) return;
        event.preventDefault();
        showTab(next);
        panels.get(next).control.focus();
      };
      panels.set(name, { control, panel });
    }
    const timePanel = panels.get("Time").panel;
    const viewHeader = timePanel.createDiv({ cls: "sb-row sb-view-header" });
    const viewTabs = viewHeader.createDiv({ cls: "sb-segments" });
    const calendarToolsHost = viewHeader.createDiv({ cls: "sb-calendar-tools" });
    const calendarTools = calendarToolsHost.createDiv();
    viewTabs.setAttribute("role", "tablist");
    viewTabs.setAttribute("aria-label", "Time view");
    calendarPanel = timePanel.createDiv({ cls: "sb-panel" });
    const logPanel = timePanel.createDiv({ cls: "sb-panel" });
    const mapPanel = timePanel.createDiv({ cls: "sb-panel" });
    mapPanel.setAttribute("role", "tabpanel");
    mapPanel.setAttribute("aria-label", "Map");
    calendarPanel.setAttribute("role", "tabpanel");
    calendarPanel.setAttribute("aria-label", "Calendar");
    logPanel.setAttribute("role", "tabpanel");
    logPanel.setAttribute("aria-label", "Log");
    const report = timePanel.createDiv();
    const viewControls = new Map();
    const showTimeView = name => {
      timeView = name;
      const result = showTab("Time");
      logPanel.hidden = name !== "Log";
      mapPanel.hidden = name !== "Map";
      if (name === "Map") paintTimeMap();
      calendarToolsHost.hidden = name !== "Calendar";
      for (const [label, control] of viewControls) {
        control.setAttribute("aria-selected", String(label === name));
        control.tabIndex = label === name ? 0 : -1;
      }
      return result;
    };
    const timeViewNames = ["Calendar", "Log", "Map"];
    for (const [index, name] of timeViewNames.entries()) {
      const control = viewTabs.appendChild(button(name, () => showTimeView(name)));
      control.setAttribute("role", "tab");
      control.onkeydown = event => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const next = event.key === "Home" ? timeViewNames[0] : event.key === "End" ? timeViewNames.at(-1) : timeViewNames[(index + (event.key === "ArrowLeft" ? -1 : 1) + timeViewNames.length) % timeViewNames.length];
        showTimeView(next); viewControls.get(next).focus();
      };
      viewControls.set(name, control);
      control.setAttribute("aria-selected", String(name === timeView));
      control.tabIndex = name === timeView ? 0 : -1;
    }
    logPanel.hidden = timeView !== "Log";
    mapPanel.hidden = timeView !== "Map";
    calendarToolsHost.hidden = timeView !== "Calendar";
    await showTab(activeTab);
    let renderRecordActions = () => {};
    const selectRecord = async (record, redraw) => {
      if (stamp(record.path) !== record.sourceStamp) { selectedRecord = null; new Notice("The Daily Note changed. Refresh and select the activity again."); return render(); }
      selectedRecord = { date: record.date, line: record.line };
      timeView = "Log"; activeTab = "Time";
      if (selectedDate !== record.date) return changeDate(record.date);
      if (needsScheduleIds) return render();
      showTimeView("Log");
      redraw();
    };
    const loadTime = () => renderTimeViews({ controls: filters, calendar: calendarPanel, calendarTools, log: logPanel, map: mapPanel, report, changeDate, selectRecord,
      renderRecordActions: (row, record) => renderRecordActions(row, record) });
    const scheduleMessage = (message, cls) => {
      for (const panel of [calendarPanel, panels.get("Block details").panel]) panel.createDiv({ text: message, cls });
    };
    if (!file) { scheduleMessage("The selected Daily Note does not exist. Create it to add a Plan.", "sb-muted"); return loadTime(); }
    let text = await app.vault.read(file);
    const repairedActual = SB.ensureActualIds(text);
    if (repairedActual.errors.length) { repairedActual.errors.forEach(message => scheduleMessage(message, "sb-error")); return loadTime(); }
    if (repairedActual.changed) {
      if (activeTab === "Time" && !selectedRecord && (timeView !== "Calendar" || analysisFilters?.from !== analysisFilters?.to)) { needsScheduleIds = true; return loadTime(); }
      await write(text, repairedActual.text); new Notice(`Assigned ${repairedActual.assigned.length} Actual Block ID${repairedActual.assigned.length === 1 ? "" : "s"}`); return;
    }
    const repaired = SB.ensurePlanIds(text);
    if (repaired.errors.length) { repaired.errors.forEach(message => scheduleMessage(message, "sb-error")); return loadTime(); }
    if (repaired.changed) {
      if (activeTab === "Time" && !selectedRecord && (timeView !== "Calendar" || analysisFilters?.from !== analysisFilters?.to)) { needsScheduleIds = true; return loadTime(); }
      await write(text, repaired.text); new Notice(`Assigned ${repaired.assigned.length} Scheduled Block ID${repaired.assigned.length === 1 ? "" : "s"}`); return;
    }
    const nextPath = pathForDate(addAnalysisDays(selectedDate, 1));
    watch(nextPath);
    const nextStamp = stamp(nextPath);
    const nextDay = await readNextDay(selectedDate);
    const plan = SB.parseSection(text, "Plan"), state = SB.actualState(text, nextDay);
    const planEnds = new Map(SB.planIntervals(text, nextDay).filter(item => item.inferredEnd)
      .map(item => [item.entry.id, SB.clockMinute(item.end)]));
    for (const entry of plan.entries) {
      if (!entry.superseded && planEnds.has(entry.id)) entry.end = planEnds.get(entry.id);
    }
    // Task edits can insert lines in the daily note, including recurring tasks.
    // Compare the schedule entries and revision headings independently of their line numbers.
    const scheduleRows = section => [
      section.lines[section.start],
      ...(section.revisions || []).map(revision => revision.heading),
      ...section.entries.map(entry => [entry.revision, section.lines[entry.line]]),
    ];
    const signature = (plan, actual) => JSON.stringify([scheduleRows(plan), scheduleRows(actual)]);
    const originalSchedule = signature(plan, state.section);
    syncDailyText = current => {
      if (current !== text && signature(SB.parseSection(current, "Plan"), SB.parseSection(current, "Actual")) !== originalSchedule)
        return false;
      text = current;
      return true;
    };
    const active = [...state.mainChain, ...state.contexts];
    const plannedFor = actual => SB.planForOccurrence(plan, actual);
    const isActive = e => active.some(a => plannedFor(a)?.id === e.id);
    const hasOccurred = e => state.section.entries.some(a => plannedFor(a)?.id === e.id);
    const routineKeyFor = e => plannedFor(e)?.id || SB.occurrenceRoot(e.id);
    const canContinue = e => !active.some(a => routineKeyFor(a) === routineKeyFor(e));
    const runningForRoutineKey = key => Object.entries(embeddedRuns.states)
      .some(([sessionKey, session]) => (sessionKey === key || sessionKey.startsWith(`${key}::`)) && RRE.runningSession(session));
    const running = e => runningForRoutineKey(routineKeyFor(e));
    const renderedPath = dailyPath;
    const mutate = (fn, timeEdit = false) => enqueueEmbedded(async () => {
      try {
        if (dailyPath !== renderedPath || file?.path !== renderedPath) throw new Error("The selected daily note changed");
        const current = await app.vault.read(file);
        if (current !== text || stamp(nextPath) !== nextStamp)
          throw new Error("The Daily Note changed. Refresh and retry.");
        const after = fn(current);
        if (after !== current) { selectedRecord = null; await write(current, after, timeEdit); }
      } catch (error) { new Notice(error.message); }
    });
    const save = (changes, addition) => mutate(current => SB.editPlan(current, changes, addition, isSleep), !addition);
    const saveActualRanges = changes => mutate(current => SB.editActualRanges(current, changes, categoryOf, nextDay), true);
    const editBlockTime = async (item, actual, edge) => {
      let { start, end } = item;
      if (end != null) end = SB.overnightEnd(start, end);
      const openSleep = !actual && isSleep(item.entry);
      const initial = edge === "start" ? start : end ?? start;
      const value = await utcPicker(SB.clockMinute(initial), edge === "end" && openSleep);
      if (value == null) return;
      if (edge === "end") {
        const finish = value ? SB.overnightEnd(start, SB.timeMinutes(value)) : null;
        if (finish === end) return;
        end = finish;
      } else {
        start = SB.timeMinutes(value);
        if (start === item.start) return;
        if (item.inferredEnd && actual) {
          return mutate(current => {
            const fresh = SB.actualIntervals(current, nextDay).find(interval => interval.entry.id === item.entry.id);
            if (!fresh) throw new Error("This block no longer exists");
            return SB.editActualTime(current, fresh.entry.line, "start", value, null, categoryOf, nextDay);
          }, true);
        }
        if (item.inferredEnd && openSleep) end = null;
        if (!actual && end == null && !openSleep) {
          const finish = await utcPicker(value);
          if (finish == null) return;
          end = SB.overnightEnd(start, SB.timeMinutes(finish));
        }
      }
      if (end != null && (end < start || !actual && end === start)) return new Notice("Choose an end later than the start");
      const changes = [{ id: item.entry.id, start, end }];
      return actual ? saveActualRanges(changes) : save(changes);
    };
    const editBlock = async (entry, actual) => {
      const parts = SB.blockBodyParts(entry.body);
      const initial = [parts.tags, parts.comment].filter(Boolean).join(" ");
      if (blockEditorOpen) return;
      blockEditorOpen = true;
      let value;
      try { value = await textPicker("Edit tags and comment", initial); }
      finally { blockEditorOpen = false; }
      if (value == null || value === initial) return;
      const match = value.match(/^(\S+)(?:\s+(.*))?$/);
      const changes = { tags: match?.[1] || "", comment: match?.[2] || "" };
      return mutate(current => {
        if (!actual) return SB.editPlan(current, [{ id: entry.id, body: changes }], null, isSleep);
        const fresh = SB.actualState(current).section.entries.find(item => item.id === entry.id);
        if (!fresh) throw new Error("This block no longer exists");
        return SB.editActualBody(current, fresh.line, changes, categoryOf, nextDay);
      });
    };
    const recordActual = addition => mutate(current => SB.recordOccurrence(current, addition, categoryOf, nextDay));
    const deleteBlocked = (entry, actual) => active.some(e => (actual ? e.id === entry.id : plannedFor(e)?.id === entry.id) && running(e));
    const deleteBlock = (entry, actual) => {
      if (!window.confirm(`Delete this ${actual ? "Actual" : "Plan"} block?\n\n${entry.body}`)) return;
      return mutate(current => {
        if (deleteBlocked(entry, actual)) throw new Error("Pause this block's routine timer first");
        return SB.deleteBlock(current, entry.id, actual);
      });
    };
    const endOccurrence = e => mutate(current => {
      if (running(e)) throw new Error("Pause this block's routine timer first");
      return SB.finishOccurrence(current, e.id, currentClock(), nextDay);
    });
    const activate = (target, source = null, occurrence = target.id ? { planId: target.id } : target, since = null) => {
      const category = categoryOf(target);
      const conflicts = active.filter(e => e.id !== source?.id && SB.categoryConflict(category, categoryOf(e)));
      if (conflicts.length) {
        if (source || conflicts.length > 1) { new Notice("End the conflicting active categories before starting this block."); return; }
        const prior = conflicts[0];
        const conflict = SB.categoryConflict(categoryOf(prior), category);
        if (!window.confirm(`End ${conflict.first} and start ${conflict.second}${since == null ? "" : " at " + clockLabel(SB.clockMinute(since))}?`)) return;
        source = prior;
      }
      return mutate(current => {
        if (source && running(source)) throw new Error("Pause this block's routine timer first");
        if (since != null && (selectedDate !== moment().format("YYYY-MM-DD") || since > minuteOnDate(selectedDate)))
          throw new Error("Choose a start time at or before now on today's calendar");
        const next = SB.beginOccurrence(current, occurrence, source?.id, since == null ? currentClock() : SB.clockMinute(since), categoryOf, nextDay, since != null);
        switchSource = startSince = null;
        taskPickerKey = SB.activeOccurrences(next, nextDay).at(-1)?.id;
        return next;
      });
    };
    const details = panels.get("Block details").panel;
    let selector;
    const openSelector = (source, since = null) => {
      showTab("Block details");
      if (switchSource !== (source?.id ?? null) || startSince !== since) {
        switchSource = source?.id ?? null; startSince = since; scrollToSelector = true; return render();
      }
      selector.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    };
    const activeActions = { endOccurrence, switchFrom: openSelector, running };
    const actualTaskPickers = new Map();
    const addBlockActions = (row, panel, item, actual, { dismiss, chooseTasks } = {}) => {
      const { entry } = item;
      const add = (label, action, disabled, close = true) => row.appendChild(button(label, () => {
        if (close) dismiss?.();
        return action();
      }, disabled));
      const startTime = add(SB.clockMinute(item.start), () => editBlockTime(item, actual, "start"));
      startTime.setAttribute("aria-label", "Edit start time " + clockLabel(SB.clockMinute(item.start)));
      if (item.end != null || !actual) {
        const end = item.end == null ? null : SB.overnightEnd(item.start, item.end);
        const endTime = add(end == null ? "Set end" : SB.clockMinute(end), () => editBlockTime(item, actual, "end"));
        endTime.setAttribute("aria-label", end == null ? "Set end time" : "Edit end time " + clockLabel(SB.clockMinute(end)));
      }
      add("Edit tags and comment", () => editBlock(entry, actual));
      let updateActive;
      if (actual) {
        if (item.end == null) {
          add("Choose tasks", chooseTasks || (() => actualTaskPickers.get(entry.id)?.()));
          updateActive = addActiveActions(row, panel, entry, { ...activeActions, dismiss });
        } else add("Continue now", () => activate(entry, null, { actualId: entry.id }), !canContinue(entry));
      } else {
        add("Choose tasks", chooseTasks, false, false);
        add(hasOccurred(entry) ? "Continue now" : "Start", () => activate(entry), isActive(entry));
        add("Move plan to now", async () => {
          const start = SB.timeMinutes(currentClock());
          if (isSleep(entry) && (item.inferredEnd || item.end == null)) return save([{ id: entry.id, start, end: null }]);
          let end = item.end;
          if (end == null) {
            const value = await utcPicker(SB.clockMinute(item.start));
            if (value == null) return;
            end = SB.overnightEnd(item.start, SB.timeMinutes(value));
          }
          if (end <= item.start) return new Notice("Choose an end later than the start");
          return save([{ id: entry.id, start, end: start + end - item.start }]);
        }, selectedDate !== moment().format("YYYY-MM-DD"));
      }
      const deleteButton = add("Delete", () => deleteBlock(entry, actual));
      const update = () => {
        deleteButton.disabled = deleteBlocked(entry, actual);
        deleteButton.title = deleteButton.disabled ? "Pause the routine timer before deleting this block." : "";
        updateActive?.();
      };
      update();
      return update;
    };
    renderTimeline({ panel: calendarPanel, toolbar: calendarTools, text, nextDay, openPicker: minute => openSelector(null, Number.isInteger(minute) ? minute : null), save, recordActual, saveActualRanges, plannedFor, addBlockActions });
    const actualItems = SB.actualIntervals(text, nextDay);
    const attachedRoutineKeys = new Set();
    if (state.mainChain.length || state.contexts.length) {
      details.createEl("h3", { text: "Active" });
      for (const e of [...state.mainChain, ...state.contexts]) {
        const card = details.createEl("div", { cls: "sb-card sb-active" });
        const evidences = await taskEvidences(e.body);
        const row = card.createEl("div", { cls: "sb-row" });
        onBlockMenu(addBodyLabel(row, e.body, evidences), () => editBlock(e, true));
        const actions = card.createDiv({ cls: "sb-row" });
        const planned = plannedFor(e);
        const routineKey = routineKeyFor(e);
        attachedRoutineKeys.add(routineKey);
        Object.keys(embeddedRuns.states).filter(key => key.startsWith(`${routineKey}::`)).forEach(key => attachedRoutineKeys.add(key));
        const routineRunning = runningForRoutineKey(routineKey);
        if (categoryLabel(e)) row.createSpan({ text: categoryLabel(e) });
        updateRoutineControls.push(addBlockActions(actions, card, actualItems.find(item => item.entry.id === e.id), true));
        const progress = planned && SB.progressFor(planned, e, currentClock());
        if (progress) { const bar = card.createDiv({ cls: "sb-progress" }); const fill = bar.createEl("i"); fill.style.width = `${progress.percent}%`; if (progress.overrun) card.createDiv({ text: `Overrun ${progress.overrun}m`, cls: "sb-error" }); }
        const openTasks = await addTaskPicker(card, e, planned, routineKey, routineRunning, false, false);
        actualTaskPickers.set(e.id, async () => {
          showTab("Block details");
          await openTasks();
          card.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
        });
        await addEmbeddedRoutine(card, evidences, routineKey, true);
      }
    }
    for (const [key, routine] of Object.entries(embeddedRuns.states)) {
      if (!attachedRoutineKeys.has(key) && RRE.runningSession(routine)) {
        const warning = details.createDiv({ cls: "sb-card sb-error" });
        warning.createSpan({ text: `Routine ${key} is still running without an active schedule card. ` });
        warning.appendChild(button("Pause routine", () => {
          const now = Date.now();
          Object.values(routine.sessions || {}).forEach(session => {
            if (session.startedAt != null) { session.elapsedBeforeStartMs = (Number(session.elapsedBeforeStartMs) || 0) + Math.max(0, now - Number(session.startedAt)); session.startedAt = null; }
          });
          saveEmbeddedState(); render();
        }));
      }
    }
    renderRecordActions = (row, record) => {
      const item = SB.actualIntervals(text, nextDay).find(item => item.entry.line === record.line);
      if (record.date !== selectedDate || !item) return;
      return addBlockActions(row, row, item, true);
    };
    const source = active.find(e => e.id === switchSource);
    selector = details.createDiv({ cls: "sb-block-selector" });
    selector.createEl("h3", { text: source ? "Switch from " + source.body : "Start a block" });
    const chosenStart = startSince;
    if (chosenStart != null) selector.createDiv({ cls: "sb-row", text: "Start at " + clockLabel(SB.clockMinute(chosenStart)) });
    if (source || chosenStart != null) selector.appendChild(button("Cancel", () => openSelector(null)));
    const activateChoice = target => activate(target, source, undefined, chosenStart);
    selector.createEl("h4", { text: "Upcoming / active blocks" });
    if (plan.start < 0) selector.createEl("div", { text: "Add a ## Plan section to the selected note.", cls: "sb-muted" });
    if (plan.revision) selector.createEl("div", { text: `Using plan revision: ${plan.revision.heading}`, cls: "sb-muted" });
    const nowMinute = SB.timeMinutes(currentClock());
    const modeAllows = x => x.role !== "boundary";
    const selectable = plan.entries.filter(x => modeAllows(x) && !x.superseded && (!hasOccurred(x) || isActive(x)));
    const isPast = e => !isActive(e) && (selectedDate < moment().format("YYYY-MM-DD") || selectedDate === moment().format("YYYY-MM-DD") && SB.timeMinutes(e.start) < nowMinute);
    const renderChoice = async e => {
      const card = selector.createEl("div", { cls: "sb-card sb-indent" }); card.style.setProperty("--depth", e.indent / 2);
      const row = card.createEl("div", { cls: "sb-row" });
      const requirement = SB.inheritedRequirement(e, registry), evidences = await taskEvidences(e.body);
      addBodyLabel(row, e.body, evidences); row.createEl("span", { text: e.role === "context" ? `${e.start}-${e.end || "…"}` : e.duration ? `${e.start} +${e.duration}m` : e.start, cls: "sb-muted" });
      for (const evidence of evidences) {
        const result = SB.classify(evidence.source, requirement, registry);
        if (SB.shouldShowClassification(result.state, rawRegistry.settings?.["warning-level"]))
          row.createEl("span", { text: `${result.state}: ${evidence.label}`, cls: result.state === "conflict" ? "sb-error" : "sb-muted" });
        if (evidence.blockId) {
          const done = button("Done", () => completeTask(evidence, done), evidence.completed || !evidence.isTask || evidence.hasIncompleteDescendants);
          row.appendChild(done);
          if (evidence.target) onTaskRefresh(evidence.target.path, content => {
            const at = content.split(/\r?\n/).findIndex(line => line.trimEnd().endsWith("^" + evidence.blockId));
            const model = at >= 0 && RRE.model(content, at);
            done.disabled = !model || model.root.checked || model.hasIncompleteDescendants;
          });
        }
      }
      row.appendChild(button(source ? "Switch here" : "Start", () => activateChoice(e), isActive(e) || !!source && running(source)));
      await addTaskPicker(card, e, null, null, false, true);
      const scheduledProgress = e.role === "context" && e.end ? SB.progressFor(e, null, currentClock()) : null;
      if (scheduledProgress) { const bar = card.createDiv({ cls: "sb-progress" }); const fill = bar.createEl("i"); fill.style.width = `${scheduledProgress.percent}%`; }
    };
    for (const e of selectable.filter(e => !isPast(e))) await renderChoice(e);
    const pastChoices = selectable.filter(isPast);
    if (pastChoices.length) {
      selector.createEl("h4", { text: "Earlier blocks" });
      for (const e of pastChoices) await renderChoice(e);
    }
    const endedBlocks = plan.entries.filter(e => modeAllows(e) && !e.superseded && hasOccurred(e) && !isActive(e));
    if (endedBlocks.length) {
      selector.createEl("h4", { text: "Ended blocks" });
      for (const e of endedBlocks) {
        const row = selector.createDiv({ cls: "sb-row" });
        addBodyLabel(row, e.body, await taskEvidences(e.body));
        row.appendChild(button("Restart", () => activateChoice(e), !!source && running(source)));
      }
    }
    selector.createEl("h4", { text: "Unplanned block" });
    const description = selector.createEl("input", { type: "text", placeholder: "Block description", value: "" });
    description.setAttribute("aria-label", "Unplanned block description");
    const tools = selector.createDiv({ cls: "sb-row" });
    const startNew = tools.appendChild(button("Start", () => activateChoice({ body: description.value }), !!source && running(source)));
    startNew.setAttribute("aria-label", "Start new block");
    if (scrollToSelector) { scrollToSelector = false; selector.scrollIntoView?.({ block: "nearest", behavior: "smooth" }); }
    await loadTime();
  }
  await writeEmbeddedState(embeddedStateSnapshot());
  await render();
  container.scheduleRunnerMount = {
    root, configKey,
    current: () => [...dependencies, ...analysisDependencies].every(([path, value]) => stamp(path) === value),
    activeTab: () => activeTab,
    timeView: () => timeView,
    mapSelection: () => mapSelection,
    analysisFilters: () => analysisFilters,
    restoreNowAfterAttach: () => restoreNowAfterAttach?.(),
    disposeTimeline: () => { analysisRevision++; disposeTimeline?.(); },
  };
} catch (error) {
  dv.el("div", error.stack || error.message, { cls: "sb-error" });
}
})(globalThis.__scheduleRunnerEntry);
