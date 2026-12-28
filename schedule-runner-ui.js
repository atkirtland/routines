/* Schedule Runner Obsidian/Dataview UI adapter. */
import SB from "./schedule-runner.js";
import RR from "./routine-runner.js";
import createRoutineRunnerEmbed from "./routine-runner-embed.js";
import createEmbeddedRoutine from "./schedule/embedded-routine.js";
import createTimeline from "./schedule/timeline.js";
import createTimeMap from "./schedule/time-map.js";
import createAnalysis from "./schedule/analysis.js";

const MODULE_PATHS = [
  "schedule-runner.js",
  "routine-runner.js",
  "routine-runner-embed.js",
  "routine/run-view.js",
  "routine/selection.js",
  "routine/session.js",
  "routine/style.js",
  "routine/task-editing.js",
  "schedule/analysis-model.js",
  "schedule/analysis.js",
  "schedule/block-editing.js",
  "schedule/blocks.js",
  "schedule/commands.js",
  "schedule/embedded-routine.js",
  "schedule/modes.js",
  "schedule/registry.js",
  "schedule/time-map.js",
  "schedule/timeline.js",
  "shared/cache.js",
  "shared/notifications.js",
];

export default async function run({ dv, app, moment, Notice, config }) {
const DIR = dv.current().file.folder;
const container = dv.container;
const configKey = JSON.stringify(config);
const mounted = container.scheduleRunnerMount;
if (mounted?.configKey === configKey) {
  const reattached = mounted.root.parentNode !== container;
  if (reattached) container.appendChild(mounted.root);
  await window.__scheduleRunnerRoutineCoordinator?.actionTail.catch(() => {});
  if (await mounted.current()) {
    if (reattached) mounted.restoreNowAfterAttach?.();
    return;
  }
}
const dependencies = new Map();
const sourceDependencies = new Map();
const stamp = path => app.vault.getAbstractFileByPath(path)?.stat?.mtime ?? null;
const watch = path => dependencies.set(path, stamp(path));
// Some vault configurations do not index JavaScript and CSS files.
const sourceStamp = async path => stamp(path) ?? (await app.vault.adapter.stat?.(path))?.mtime ?? null;
const watchSource = async path => sourceDependencies.set(path, await sourceStamp(path));
const readDependency = async name => {
  const path = `${DIR}/${name}`;
  await watchSource(path);
  return app.vault.adapter.read(path);
};
const UNDO_KEY = "__scheduledBlocksUndo";

try {
  // Native modules are cached by Obsidian until the application reloads.
  // Track their vault timestamps so a changed dependency invalidates the mount.
  await Promise.all(MODULE_PATHS.map(name => watchSource(`${DIR}/${name}`)));
  const RRE = createRoutineRunnerEmbed(await readDependency("routine/shared.css"));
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
  const viewState = { selectedDate: moment().format("YYYY-MM-DD") };
  const pathForDate = date => `${folder ? folder + "/" : ""}${moment(date, "YYYY-MM-DD", true).format(format)}.md`;

  const selectDailyNote = () => {
    viewState.dailyPath = pathForDate(viewState.selectedDate);
    viewState.file = app.vault.getAbstractFileByPath(viewState.dailyPath);
  };

  mounted?.disposeTimeline?.();
  container.empty();
  const root = container.createEl("div");
  await Promise.all([`${DIR}/schedule-runner-ui.js`, modePath].map(watchSource));
  const taskViews = new Map(), updateRoutineControls = [];
  const onTaskRefresh = (path, update) => {
    if (!taskViews.has(path)) taskViews.set(path, []);
    taskViews.get(path).push(update);
  };

  async function refreshTasks(path) {
    const target = app.vault.getAbstractFileByPath(path);
    if (!target) return;
    const content = await app.vault.read(target);
    if (path === viewState.dailyPath && !viewState.syncDailyText(content)) { await render(); return; }
    watch(path);
    for (const update of taskViews.get(path) || []) update(content);
    if (viewState.analysisDependencies.has(path)) { viewState.selectedRecord = null; await viewState.refreshAnalysis?.(); }
    updateRoutineControls.forEach(update => update());
  }
  viewState.activeTab = mounted?.activeTab?.() === "Block details" ? "Block details" : "Time";
  viewState.timeView = mounted?.timeView?.() || "Calendar";
  viewState.mapSelection = mounted?.mapSelection?.() || { date: viewState.selectedDate, level: "Year", camera: { azimuth: 0, tilt: 50 }, dayCamera: { azimuth: 25, tilt: 55 } };
  viewState.mapSelection.level ??= "Year";
  viewState.mapSelection.dayCamera ??= { azimuth: 25, tilt: 55 };
  viewState.mapSelection.dayLayout ??= "Helix";
  viewState.mapSelection.clockCamera ??= { azimuth: 0, tilt: 0 };
  viewState.selectedRecord = null;
  viewState.analysisFilters = mounted?.analysisFilters?.();
  const analysisStorageKey = `schedule-runner-analysis:${app.vault.getName?.() || "vault"}:${DIR}`;
  if (!viewState.analysisFilters) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(analysisStorageKey));
      if (typeof saved?.from === "string" && typeof saved?.to === "string" && typeof saved?.tags === "string") viewState.analysisFilters = saved;
    } catch (_) {}
  }
  viewState.analysisRevision = 0;
  viewState.paintCalendarFilter = () => {};
  viewState.paintDateSelector = () => {};
  viewState.paintTimeMap = () => {};
  viewState.analysisDependencies = new Map();
  let switchSource = null, startSince = null, scrollToSelector = false;
  viewState.taskPickerKey = null;
  viewState.closedTaskPickers = new Set();
  root.empty(); root.addClass("sb-root");
  const style = document.createElement("style");
  style.textContent = await readDependency("schedule/styles.css");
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
    return { path: viewState.dailyPath, expires: Date.now() + (rawRegistry.settings?.["undo-seconds"] || 10) * 1000,
      start, beforeLines: beforeLines.slice(start, beforeLines.length - suffix), afterLines: afterLines.slice(start, afterLines.length - suffix), extra };
  };
  const write = async (before, after, timeEdit = false) => {
    if (!viewState.file) { viewState.file = await app.vault.create(viewState.dailyPath, after); }
    else {
      const checked = current => {
        if (current !== before) throw new Error("The Daily Note changed. Refresh and retry.");
        return after;
      };
      if (app.vault.process) await app.vault.process(viewState.file, checked);
      else await app.vault.modify(viewState.file, checked(await app.vault.read(viewState.file)));
    }
    const undo = undoRecord(before, after);
    if (timeEdit) { undo.timeEdit = true; undo.expires = Infinity; }
    window[UNDO_KEY] = undo;
    await render();
  };
  const undoAvailable = () => {
    const undo = window[UNDO_KEY];
    return !!undo && undo.path === viewState.dailyPath && Date.now() <= undo.expires;
  };
  // Reverts the last write from this runner (buttons or quick commands).
  const undoLast = async () => {
    const undo = window[UNDO_KEY];
    if (!undoAvailable()) throw new Error("Nothing to undo");
    const current = await app.vault.read(viewState.file), result = SB.replaceIfUnchanged(current, undo);
    if (!result.ok) throw new Error("Undo skipped: the generated line was edited");
    if (undo.extra) {
      const extraFile = app.vault.getAbstractFileByPath(undo.extra.path), extraCurrent = extraFile && await app.vault.read(extraFile);
      if (extraCurrent !== undo.extra.after) throw new Error("Undo skipped: the completed task was edited");
      try {
        await app.vault.modify(extraFile, undo.extra.before); await app.vault.modify(viewState.file, result.text);
      } catch (error) {
        try { await app.vault.modify(extraFile, undo.extra.after); } catch (_) {}
        throw new Error(`Undo failed and task rollback was attempted: ${error.message}`);
      }
    } else if (app.vault.process) {
      await app.vault.process(viewState.file, latest => {
        const checked = SB.replaceIfUnchanged(latest, undo);
        if (!checked.ok) throw new Error("Undo skipped: the generated line was edited");
        return checked.text;
      });
    } else {
      await app.vault.modify(viewState.file, result.text);
    }
    window[UNDO_KEY] = null; viewState.selectedRecord = null; await render();
  };
  const textPicker = (title, initial = "", type = "text") => new Promise(resolve => {
    let settled = false; const modal = document.createElement("dialog"); modal.createEl("h3", { text: title });
    const input = modal.createEl("input", { type, value: initial }); input.style.width = "100%";
    const row = modal.createDiv({ cls: "sb-row" });
    const finish = value => { if (settled) return; settled = true; resolve(value); modal.close(); modal.remove(); };
    row.appendChild(button("Cancel", () => finish(null))); row.appendChild(button("Save", () => finish(input.value.trim())));
    input.addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); finish(input.value.trim()); } });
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
    const minute = minuteOnDate(viewState.selectedDate);
    const withinNote = minute >= 0 && minute <= SB.MAX_CLOCK_MINUTE;
    return SB.clockMinute(withinNote ? minute : minuteOnDate(moment().format("YYYY-MM-DD")));
  };
  const utcPicker = async (initial, allowEmpty = false, allowContinue = false) => {
    const input = await textPicker("UTC time (e.g. 09:30 or 25:30 for the next day)" + (allowEmpty ? " · blank for an open end" : "") + (allowContinue ? " · - to continue to now" : ""), initial ? clockLabel(initial) : "");
    const value = input?.trim().replace(":", "");
    if (value == null) return null;
    if (allowEmpty && value === "") return "";
    if (allowContinue && value === "-") return "-";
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
  const {
    taskEvidences, embeddedCoordinator, embeddedRuns, enqueueEmbedded, embeddedStateSnapshot,
    writeEmbeddedState, saveEmbeddedState, addEmbeddedRoutine, addTaskPicker, completeTask,
  } = await createEmbeddedRoutine({
    SB, RR, RRE, viewState, STATE_PATH, app, moment, Notice, button, watch,
    onTaskRefresh, refreshTasks, render, selectDailyNote, readNextDay, updateRoutineControls, write,
  });

  viewState.timelinePosition = null;
  viewState.requestedTimelineEnd = 0;
  const renderTimeline = await createTimeline({
    SB, app, viewState, moment, Notice, minuteOnDate, openMinute, clockLabel, button, utcPicker,
    updateRoutineControls, modes, categoryLabel, addTaskPicker, textPicker, isSleep,
  });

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
  const renderTimeMap = await createTimeMap({ SB, addAnalysisDays, analysisClock, analysisDuration, button, modes });
  const renderTimeViews = await createAnalysis({
    SB, modes, isSleep, viewState, analysisStorageKey, app, config, moment, button, addAnalysisDays,
    analysisClock, analysisDuration, validAnalysisDate, analysisTable, openSource, openMinute,
    pathForDate, stamp, updateRoutineControls, renderTimeMap,
  });

  // Quick command line: a hotkey opens a single input with autocomplete.
  const isMac = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");
  const commandHotkeySpec = String(config.commandHotkey ?? "Mod+K");
  const commandHotkeyLabel = commandHotkeySpec.replace(/\bMod\b/i, isMac ? "Cmd" : "Ctrl");
  const commandHotkey = (() => {
    const parts = commandHotkeySpec.split("+").map(part => part.trim().toLowerCase()), key = parts.pop();
    const has = name => parts.includes(name);
    const want = { ctrl: has("ctrl") || !isMac && has("mod"), meta: has("meta") || has("cmd") || isMac && has("mod"), shift: has("shift"), alt: has("alt") };
    return event => event.key?.toLowerCase() === key && event.ctrlKey === want.ctrl && event.metaKey === want.meta && event.shiftKey === want.shift && event.altKey === want.alt;
  })();
  const loadRecentActivities = async () => {
    const today = moment().format("YYYY-MM-DD");
    const notes = await Promise.all(Array.from({ length: 21 }, async (_, index) => {
      const date = addAnalysisDays(today, -index), target = app.vault.getAbstractFileByPath(pathForDate(date));
      return { date, text: target ? await (app.vault.cachedRead ?? app.vault.read).call(app.vault, target) : null };
    }));
    return SB.recentActivities(notes, today);
  };
  const describeCommand = (command, result) => {
    const at = result.at == null ? "" : clockLabel(SB.clockMinute(result.at));
    const ended = result.ended.map(entry => SB.commandEntryLabel(entry)).join(", ");
    if (command.op === "open") return `Open ${SB.commandEntryLabel(result.item.entry)} ${rangeLabel(result.item.start, result.item.end)}`;
    const thenOpen = command.open ? " · then open it" : "";
    if (command.op === "log") return `Log ${command.body} ${clockLabel(SB.clockMinute(result.start))}–${clockLabel(SB.clockMinute(result.end))}${thenOpen}`;
    if (command.op === "start") return `Start ${command.body} at ${at}${ended ? ` · ends ${ended}` : ""}${thenOpen}`;
    if (command.op === "delete") return `Delete ${SB.commandEntryLabel(result.item.entry)} ${rangeLabel(result.item.start, result.item.end)}`;
    if (command.op === "edit") return `Save ${result.body ?? SB.commandEntryLabel(result.item.entry)} ${rangeLabel(result.start, result.end)}${ended ? " · ends it" : ""}`;
    return `End ${ended} at ${at}`;
  };
  const rangeLabel = (start, end) => `${clockLabel(SB.clockMinute(start))}–${end == null ? "now" : clockLabel(SB.clockMinute(SB.overnightEnd(start, end)))}`;
  const COMMAND_HELP = "c create · co create+open · o open · e edit · d delete · . end · .. end all · u undo";
  let commandDialog = null;
  async function openCommandLine() {
    if (commandDialog) return commandDialog.input.focus();
    if (!viewState.commandContext) return new Notice("Open a Daily Note with a schedule to use quick commands");
    const modal = document.createElement("dialog");
    modal.className = "sb-command";
    const heading = modal.createDiv({ cls: "sb-muted sb-command-hint" });
    const input = modal.createEl("input", { type: "text", attr: { placeholder: "c w email @-3 · . end · o open · e edit · d delete · u undo", "aria-label": "Quick command", spellcheck: "false", autocapitalize: "off", autocomplete: "off", enterkeyhint: "go" } });
    if (app.isMobile) {
      // Phone keyboards bury "." and "@"; chips insert them without dismissing the keyboard.
      const chips = modal.createDiv({ cls: "sb-row sb-command-chips" });
      const chip = (text, apply) => {
        const element = chips.createEl("button", { text });
        element.addEventListener("pointerdown", event => { event.preventDefault(); input.value = apply(input.value); input.focus(); selected = 0; update(); });
      };
      const withTime = (value, time) => `${value.replace(/(?:^|\s)@\S*$/, "").trim()} ${time}`.trimStart();
      const verb = (text, prefix) => chip(text, value => editing ? value : value.startsWith(prefix) ? value : prefix);
      verb("c New", "c "); verb(". End", ". "); verb("o Open", "o "); verb("e Edit", "e "); verb("d Del", "d "); verb("u Undo", "u");
      for (const minutes of [2, 5, 10, 15, 30]) chip(`@-${minutes}`, value => withTime(value, `@-${minutes}`));
      chip("Now", value => value.replace(/(?:^|\s)@\S*$/, "").trim());
      chips.createEl("button", { text: "Cancel" }).addEventListener("click", () => close());
    }
    const preview = modal.createDiv({ cls: "sb-command-preview" });
    const list = modal.createEl("ul", { cls: "sb-command-list", attr: { role: "listbox" } });
    const footer = app.isMobile ? null : modal.createDiv({ cls: "sb-muted sb-command-hint" });
    // editing: the block opened by e, whose text is in the input until Enter saves or Esc goes back.
    let recent = [], suggestions = { rows: [] }, selected = 0, busy = false, editing = null;
    // Phones: dock the dialog just above the on-screen keyboard. Obsidian's Android app reports it as --keyboard-height (see styles.css);
    // elsewhere the keyboard shrinks the visual viewport, measured here.
    const viewport = app.isMobile ? globalThis.visualViewport : null;
    const fitViewport = () => {
      modal.style.setProperty("--sb-kb", `${Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)}px`);
      modal.style.setProperty("--sb-vh", `${viewport.height}px`);
    };
    viewport?.addEventListener("resize", fitViewport); viewport?.addEventListener("scroll", fitViewport);
    const close = () => {
      commandDialog = null; window.removeEventListener("keydown", onNavKey, true);
      viewport?.removeEventListener("resize", fitViewport); viewport?.removeEventListener("scroll", fitViewport);
      modal.close(); modal.remove();
    };
    const plan = literal => {
      const context = viewState.commandContext;
      if (!context) return { error: "The Daily Note is not loaded. Refresh and retry." };
      let command;
      if (editing) {
        try { command = SB.parseEditBuffer(input.value, editing.id); } catch (error) { return { error: error.message }; }
      } else {
        if (suggestions.error) return { error: suggestions.error };
        const row = literal ? null : suggestions.rows[selected];
        command = row ? SB.commandForRow(row, suggestions.command) : suggestions.command;
      }
      if (!command) return {};
      if (command.op === "undo") return context.canUndo() ? { command, description: "Undo the last change" } : { command, error: "Nothing to undo" };
      // e with a block but no new time opens it for editing.
      if (command.op === "edit" && command.body == null && !command.time) {
        const row = literal ? null : suggestions.rows[selected];
        return row ? { command, open: row, description: `Edit ${row.label}` } : { command, error: "Choose a block to edit" };
      }
      try { const result = context.preview(command); return { command, result, description: describeCommand(command, result) }; }
      catch (error) { return { command, error: error.message }; }
    };
    const openEdit = row => {
      const item = viewState.commandContext.blocks().find(block => block.entry.id === row.id);
      if (!item) return;
      editing = { id: row.id, label: row.label, back: input.value };
      input.value = SB.editBuffer(item);
      const bodyEnd = input.value.lastIndexOf(" @");
      input.setSelectionRange(bodyEnd, bodyEnd);
      update();
    };
    const leaveEdit = () => { input.value = editing.back; editing = null; selected = 0; update(); };
    const update = () => {
      try { renderSuggestions(); }
      catch (error) {
        console.error(error);
        list.empty();
        preview.textContent = typeof SB.commandSuggestions === "function" ? `Quick command error: ${error.message}`
          : "Reload Obsidian to load quick commands (Obsidian caches modules until it restarts).";
        preview.classList.add("sb-error");
      }
    };
    const renderSuggestions = () => {
      const context = viewState.commandContext;
      const otherDay = context && context.date !== moment().format("YYYY-MM-DD") ? `Commands apply to ${context.date}` : "";
      heading.textContent = editing ? `Editing ${editing.label}${otherDay ? ` · ${context.date}` : ""}` : otherDay;
      heading.hidden = !heading.textContent;
      if (footer) footer.textContent = editing ? "Enter save · type a new @start or @start-end · Esc back"
        : "Enter run · ↑↓ or Ctrl+J/K choose · Tab complete · Shift+Enter run as typed · Esc close";
      suggestions = editing ? { rows: [] } : SB.commandSuggestions(input.value, {
        recent, active: context?.active() ?? [], blocks: context?.blocks() ?? [], undo: context?.canUndo() ? "Undo the last change" : null,
      });
      selected = Math.min(selected, Math.max(0, suggestions.rows.length - 1));
      list.empty();
      suggestions.rows.forEach((row, index) => {
        const item = list.createEl("li", { cls: "sb-command-row", attr: { role: "option", "aria-selected": String(index === selected) } });
        item.createSpan({ cls: "sb-command-kind", text: { start: "Start", new: "New", end: "End", endAll: "End", edit: "Edit", open: "Open", delete: "Delete", undo: "Undo" }[row.kind] });
        item.createSpan({ text: row.label });
        if (row.kind === "end") item.createSpan({ cls: "sb-muted", text: `since ${clockLabel(row.start)}` });
        if (row.kind === "edit" || row.kind === "open" || row.kind === "delete") item.createSpan({ cls: "sb-muted", text: rangeLabel(row.start, row.end) });
        if (row.active) item.createSpan({ cls: "sb-muted", text: "active" });
        // pointerdown keeps the input focused (and a phone keyboard open) while tapping a row.
        item.addEventListener("pointerdown", event => { event.preventDefault(); selected = index; submit(false); });
        if (index === selected) item.scrollIntoView?.({ block: "nearest" });
      });
      const planned = plan(false);
      preview.textContent = planned.error || planned.description || (input.value.trim() ? "" : COMMAND_HELP);
      preview.classList.toggle("sb-error", !!planned.error);
    };
    async function submit(literal) {
      if (busy) return;
      const planned = plan(literal);
      if (!planned.command || planned.error) {
        preview.textContent = planned.error || COMMAND_HELP;
        preview.classList.add("sb-error");
        return;
      }
      if (planned.open) return openEdit(planned.open);
      busy = true;
      try {
        const context = viewState.commandContext;
        if (planned.command.op === "undo") await undoLast();
        else if (planned.command.op === "open") { close(); return await context.open(planned.result.item); }
        else await context.run(planned.command);
        close();
        new Notice(planned.description);
      } catch (error) {
        preview.textContent = error.message;
        preview.classList.add("sb-error");
      } finally { busy = false; }
    }
    input.addEventListener("input", () => { selected = 0; update(); });
    const move = step => { const rows = suggestions.rows; if (rows.length) { selected = (selected + step + rows.length) % rows.length; update(); } };
    // Ctrl+J/K/N/P are caught on window in the capture phase so Obsidian's own hotkeys (Ctrl+K inserts a link) can't swallow them first.
    const NAV_KEYS = { j: 1, n: 1, k: -1, p: -1 };
    function onNavKey(event) {
      const step = NAV_KEYS[event.key?.toLowerCase()];
      if (!step || !event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !modal.contains(event.target)) return;
      event.preventDefault(); event.stopImmediatePropagation();
      move(step);
    }
    window.addEventListener("keydown", onNavKey, true);
    input.addEventListener("keydown", event => {
      const rows = suggestions.rows;
      if (event.key === "ArrowDown") move(1);
      else if (event.key === "ArrowUp") move(-1);
      else if (event.key === "Tab") {
        const row = rows[selected];
        if (row?.kind === "edit") openEdit(row);
        else if (row?.kind === "end") {
          // Fill in the block's name, keeping any @time, and stay on that block even if other labels also match.
          const time = input.value.match(/(?:^|\s)(@\S*)$/)?.[1];
          input.value = time ? `. ${row.label} ${time}` : `. ${row.label} `;
          update();
          selected = Math.max(0, suggestions.rows.findIndex(other => other.kind === "end" && other.id === row.id));
          update();
        } else if (row?.body) {
          const time = input.value.match(/(?:^|\s)(@\S*)$/)?.[1];
          const verb = row.open ? "co" : "c";
          input.value = time ? `${verb} ${row.body} ${time}` : `${verb} ${row.body} `;
          selected = 0; update();
        }
      } else if (event.key === "Enter") submit(event.shiftKey);
      else return;
      event.preventDefault(); event.stopPropagation();
    });
    modal.addEventListener("cancel", event => { event.preventDefault(); editing ? leaveEdit() : close(); });
    modal.addEventListener("mousedown", event => { if (event.target === modal) close(); });
    commandDialog = { input };
    if (viewport) fitViewport();
    document.body.appendChild(modal); modal.showModal(); input.focus();
    update();
    try { recent = await loadRecentActivities(); } catch (error) { console.error(error); }
    if (commandDialog?.input === input) update();
  }

  async function render() {
    viewState.analysisRevision++;
    selectDailyNote();
    viewState.disposeTimeline?.();
    viewState.disposeTimeline = viewState.restoreNowAfterAttach = null;
    viewState.paintCalendarFilter = viewState.paintDateSelector = viewState.paintTimeMap = () => {};
    viewState.refreshAnalysis = null;
    viewState.commandContext = null;
    taskViews.clear();
    updateRoutineControls.length = 0;
    watch(viewState.dailyPath);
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
      viewState.selectedDate = value; switchSource = startSince = null; viewState.timelinePosition = null; viewState.requestedTimelineEnd = 0;
      viewState.taskPickerKey = null;
      await writeEmbeddedState(embeddedStateSnapshot());
      await enqueueEmbedded(async () => { selectDailyNote(); await render(); });
    };
    summary.createEl("strong", { text: `Local Daily Note · UTC block clocks · ${viewState.dailyPath}` });
    summary.appendChild(button("Open daily note", () => openSource(viewState.dailyPath), !viewState.file));
    const filters = root.createDiv({ cls: "sb-row sb-filter-row" });
    const refresh = utilities.appendChild(button("↻", () => { viewState.selectedRecord = null; return render(); }));
    refresh.setAttribute("aria-label", "Refresh"); refresh.title = "Refresh";
    const undo = window[UNDO_KEY];
    const undoLabel = undo?.timeEdit && undo.path === viewState.dailyPath ? "Undo time change" : "Undo";
    const undoButton = utilities.appendChild(button("↶", () => {
      if (window[UNDO_KEY] === undo) return undoLast().catch(error => { new Notice(error.message); });
    }, !undo || undo.path !== viewState.dailyPath || Date.now() > undo.expires));
    undoButton.setAttribute("aria-label", undoLabel); undoButton.title = undoLabel;
    const commandButton = utilities.appendChild(button("›", () => openCommandLine()));
    commandButton.setAttribute("aria-label", `Quick command (${commandHotkeyLabel})`); commandButton.title = `Quick command (${commandHotkeyLabel})`;
    if (app.isMobile) {
      const fab = root.appendChild(button("›", () => openCommandLine()));
      fab.className = "sb-command-fab";
      fab.setAttribute("aria-label", "Quick command");
    }
    utilities.appendChild(more);
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", "Schedule view");
    const names = ["Time", "Block details"], panels = new Map();
    const showTab = name => {
      viewState.activeTab = name;
      viewState.paintDateSelector();
      for (const [label, { control, panel }] of panels) {
        panel.hidden = label !== name;
        control.setAttribute("aria-selected", String(label === name));
        control.tabIndex = label === name ? 0 : -1;
      }
      if (calendarPanel) calendarPanel.hidden = name !== "Time" || viewState.timeView !== "Calendar";
      if (needsScheduleIds && (name === "Block details" || viewState.timeView === "Calendar" && viewState.analysisFilters?.from === viewState.analysisFilters?.to)) return render();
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
      viewState.timeView = name;
      const result = showTab("Time");
      logPanel.hidden = name !== "Log";
      mapPanel.hidden = name !== "Map";
      if (name === "Map") viewState.paintTimeMap();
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
      control.setAttribute("aria-selected", String(name === viewState.timeView));
      control.tabIndex = name === viewState.timeView ? 0 : -1;
    }
    logPanel.hidden = viewState.timeView !== "Log";
    mapPanel.hidden = viewState.timeView !== "Map";
    calendarToolsHost.hidden = viewState.timeView !== "Calendar";
    await showTab(viewState.activeTab);
    let renderRecordActions = () => {};
    const selectRecord = async (record, redraw) => {
      if (stamp(record.path) !== record.sourceStamp) { viewState.selectedRecord = null; new Notice("The Daily Note changed. Refresh and select the activity again."); return render(); }
      viewState.selectedRecord = { date: record.date, line: record.line };
      viewState.timeView = "Log"; viewState.activeTab = "Time";
      if (viewState.selectedDate !== record.date) return changeDate(record.date);
      if (needsScheduleIds) return render();
      showTimeView("Log");
      redraw();
    };
    const loadTime = () => renderTimeViews({ controls: filters, calendar: calendarPanel, calendarTools, log: logPanel, map: mapPanel, report, changeDate, selectRecord,
      renderRecordActions: (row, record) => renderRecordActions(row, record) });
    const scheduleMessage = (message, cls) => {
      for (const panel of [calendarPanel, panels.get("Block details").panel]) panel.createDiv({ text: message, cls });
    };
    if (!viewState.file) { scheduleMessage("The selected Daily Note does not exist. Create it to add a Plan.", "sb-muted"); return loadTime(); }
    let text = await app.vault.read(viewState.file);
    const repairedActual = SB.ensureActualIds(text);
    if (repairedActual.errors.length) { repairedActual.errors.forEach(message => scheduleMessage(message, "sb-error")); return loadTime(); }
    if (repairedActual.changed) {
      if (viewState.activeTab === "Time" && !viewState.selectedRecord && (viewState.timeView !== "Calendar" || viewState.analysisFilters?.from !== viewState.analysisFilters?.to)) { needsScheduleIds = true; return loadTime(); }
      await write(text, repairedActual.text); new Notice(`Assigned ${repairedActual.assigned.length} Actual Block ID${repairedActual.assigned.length === 1 ? "" : "s"}`); return;
    }
    const repaired = SB.ensurePlanIds(text);
    if (repaired.errors.length) { repaired.errors.forEach(message => scheduleMessage(message, "sb-error")); return loadTime(); }
    if (repaired.changed) {
      if (viewState.activeTab === "Time" && !viewState.selectedRecord && (viewState.timeView !== "Calendar" || viewState.analysisFilters?.from !== viewState.analysisFilters?.to)) { needsScheduleIds = true; return loadTime(); }
      await write(text, repaired.text); new Notice(`Assigned ${repaired.assigned.length} Scheduled Block ID${repaired.assigned.length === 1 ? "" : "s"}`); return;
    }
    const nextPath = pathForDate(addAnalysisDays(viewState.selectedDate, 1));
    watch(nextPath);
    const nextStamp = stamp(nextPath);
    const nextDay = await readNextDay(viewState.selectedDate);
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
    viewState.syncDailyText = current => {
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
    const renderedPath = viewState.dailyPath;
    const applyEdit = (fn, timeEdit = false) => enqueueEmbedded(async () => {
      if (viewState.dailyPath !== renderedPath || viewState.file?.path !== renderedPath) throw new Error("The selected daily note changed");
      const current = await app.vault.read(viewState.file);
      if (current !== text || stamp(nextPath) !== nextStamp)
        throw new Error("The Daily Note changed. Refresh and retry.");
      const after = fn(current);
      if (after !== current) { viewState.selectedRecord = null; await write(current, after, timeEdit); }
    });
    const mutate = (fn, timeEdit = false) => applyEdit(fn, timeEdit).catch(error => { new Notice(error.message); });
    const save = (changes, addition) => mutate(current => SB.editPlan(current, changes, addition, isSleep), !addition);
    const saveActualRanges = changes => mutate(current => SB.editActualRanges(current, changes, categoryOf, nextDay), true);
    // "-" as an end time reopens an ended Actual block, refused like starting while a conflicting block is active.
    const resumeBlock = item => {
      if (!commandDateOk) return new Notice("Select today's Daily Note to continue blocks");
      const category = categoryOf(item.entry);
      const conflicts = active.filter(e => SB.categoryConflict(category, categoryOf(e)));
      if (conflicts.length) return new Notice(SB.conflictMessage(category, conflicts, categoryOf));
      return mutate(current => SB.resumeOccurrence(current, item.entry.id, categoryOf, nextDay), true);
    };
    const editBlockTime = async (item, actual, edge) => {
      let { start, end } = item;
      if (end != null) end = SB.overnightEnd(start, end);
      const openSleep = !actual && isSleep(item.entry);
      const initial = edge === "start" ? start : end ?? start;
      const canResume = actual && edge === "end" && end != null && !item.inferredEnd && item.entry.role === "context";
      const value = await utcPicker(SB.clockMinute(initial), edge === "end" && openSleep, canResume);
      if (value == null) return;
      if (value === "-") return resumeBlock(item);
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
    const today = moment().format("YYYY-MM-DD");
    const commandDateOk = viewState.selectedDate === today || addAnalysisDays(viewState.selectedDate, 1) === today;
    // An active block opens in Block details with its task picker; a finished one opens selected in the Log.
    const openBlockDetails = item => {
      if (item.end == null) { viewState.taskPickerKey = item.entry.id; viewState.activeTab = "Block details"; }
      else { viewState.selectedRecord = { date: viewState.selectedDate, line: item.entry.line }; viewState.activeTab = "Time"; viewState.timeView = "Log"; }
      viewState.scrollToBlock = item.entry.id;
      return render();
    };
    const planCommand = (current, command) => {
      if (!["log", "edit", "delete", "open"].includes(command?.op) && !commandDateOk) throw new Error("Select today's Daily Note to start or end blocks");
      const result = SB.applyCommand(current, command, { now: minuteOnDate(viewState.selectedDate), categoryOf, nextDay });
      const blocked = result.ended.find(running);
      if (blocked) throw new Error(`Pause the routine timer for "${SB.commandEntryLabel(blocked)}" first`);
      return result;
    };
    viewState.commandContext = {
      date: viewState.selectedDate,
      active: () => SB.activeOccurrences(text, nextDay),
      blocks: () => SB.actualIntervals(text, nextDay),
      canUndo: undoAvailable,
      preview: command => planCommand(text, command),
      // Quick command writes stay undoable (like time edits) until the next change.
      run: async command => {
        let created = null;
        await applyEdit(current => {
          const after = planCommand(current, command).text;
          if (command.open) {
            const before = new Set(SB.actualIntervals(current, nextDay).map(item => item.entry.id));
            created = SB.actualIntervals(after, nextDay).find(item => !before.has(item.entry.id));
          }
          return after;
        }, true);
        if (created) await openBlockDetails(created);
      },
      open: openBlockDetails,
    };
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
      if (conflicts.length) { new Notice(SB.conflictMessage(category, conflicts, categoryOf)); return; }
      return mutate(current => {
        if (source && running(source)) throw new Error("Pause this block's routine timer first");
        if (since != null && (viewState.selectedDate !== moment().format("YYYY-MM-DD") || since > minuteOnDate(viewState.selectedDate)))
          throw new Error("Choose a start time at or before now on today's calendar");
        const next = SB.beginOccurrence(current, occurrence, source?.id, since == null ? currentClock() : SB.clockMinute(since), categoryOf, nextDay, since != null);
        switchSource = startSince = null;
        viewState.taskPickerKey = SB.activeOccurrences(next, nextDay).at(-1)?.id;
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
        }, viewState.selectedDate !== moment().format("YYYY-MM-DD"));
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
    let scrollTarget = null;
    if (state.mainChain.length || state.contexts.length) {
      details.createEl("h3", { text: "Active" });
      for (const e of [...state.mainChain, ...state.contexts]) {
        const card = details.createEl("div", { cls: "sb-card sb-active" });
        if (viewState.scrollToBlock === e.id) scrollTarget = card;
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
      if (record.date !== viewState.selectedDate || !item) return;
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
    const isPast = e => !isActive(e) && (viewState.selectedDate < moment().format("YYYY-MM-DD") || viewState.selectedDate === moment().format("YYYY-MM-DD") && SB.timeMinutes(e.start) < nowMinute);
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
    // Set by o / co: bring the opened block's card into view once everything above it has rendered.
    if (scrollTarget) { viewState.scrollToBlock = null; scrollTarget.scrollIntoView?.({ block: "start", behavior: "smooth" }); }
    await loadTime();
  }
  await writeEmbeddedState(embeddedStateSnapshot());
  await render();
  // Only the focused Schedule Runner tab answers the hotkey. A remount replaces the listener.
  window.__scheduleRunnerCommandKey?.();
  const onCommandKey = event => {
    if (commandDialog || !commandHotkey(event) || !root.isConnected || root.offsetParent === null) return;
    const leaf = root.closest?.(".workspace-leaf");
    if (leaf && !leaf.classList.contains("mod-active")) return;
    event.preventDefault(); event.stopPropagation();
    openCommandLine();
  };
  window.addEventListener?.("keydown", onCommandKey, true);
  window.__scheduleRunnerCommandKey = () => window.removeEventListener?.("keydown", onCommandKey, true);
  container.scheduleRunnerMount = {
    root, configKey,
    current: async () => {
      if (![...dependencies, ...viewState.analysisDependencies].every(([path, value]) => stamp(path) === value)) return false;
      const currentSources = await Promise.all([...sourceDependencies].map(async ([path, value]) => await sourceStamp(path) === value));
      return currentSources.every(Boolean);
    },
    activeTab: () => viewState.activeTab,
    timeView: () => viewState.timeView,
    mapSelection: () => viewState.mapSelection,
    analysisFilters: () => viewState.analysisFilters,
    restoreNowAfterAttach: () => viewState.restoreNowAfterAttach?.(),
    disposeTimeline: () => { viewState.analysisRevision++; viewState.disposeTimeline?.(); },
  };
} catch (error) {
  dv.el("div", error.stack || error.message, { cls: "sb-error" });
}
}
