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
  const modePath = config.modesPath ?? [DIR.split("/").slice(0, -1).join("/"), "time/modes.json"].filter(Boolean).join("/");
  const modeFile = await app.vault.adapter.exists?.(modePath);
  const modes = modeFile ? JSON.parse(await app.vault.adapter.read(modePath)) : { w: { pattern: "^w" }, p: { pattern: "^p" } };
  const modePatterns = Object.entries(modes).filter(([name, mode]) => name !== "default" && typeof mode?.pattern === "string")
    .map(([name, mode]) => [name, new RegExp(mode.pattern)]);
  function categoryOf(entry) {
    const token = entry.body?.trim().split(/\s+/, 1)[0] ?? "";
    const tags = token.startsWith("[[") || token.startsWith('"') ? [] : token.split(",");
    return modePatterns.find(([, pattern]) => tags.some(tag => tag && pattern.test(tag)))?.[0] ?? entry.category;
  }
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
  let syncDailyText;
  async function refreshTasks(path) {
    const target = app.vault.getAbstractFileByPath(path);
    if (!target) return;
    const content = await app.vault.read(target);
    if (path === dailyPath && !syncDailyText(content)) { await render(); return; }
    watch(path);
    for (const update of taskViews.get(path) || []) update(content);
    updateRoutineControls.forEach(update => update());
  }
  let switchSource = null, scrollToSelector = false;
  let taskPickerKey = null;
  const closedTaskPickers = new Set();
  root.empty(); root.addClass("sb-root");
  const style = document.createElement("style");
  style.textContent = `.sb-root{display:grid;gap:.7em}.sb-card{border:1px solid var(--background-modifier-border);border-radius:8px;padding:.8em}.sb-active{border-color:var(--interactive-accent)}.sb-row{display:flex;gap:.5em;align-items:center;flex-wrap:wrap}.sb-row button{padding:5px 10px}.sb-task-badge{font-size:.7em;font-weight:700;letter-spacing:.06em;padding:.15em .45em;border:1px solid var(--interactive-accent);border-radius:999px;color:var(--interactive-accent)}.sb-muted{color:var(--text-muted)}.sb-error{color:var(--color-red)}.sb-progress{height:6px;background:var(--background-modifier-border);border-radius:3px;overflow:hidden}.sb-progress i{display:block;height:100%;background:var(--interactive-accent)}.sb-indent{margin-left:calc(var(--depth)*1em)}.rr-embedded{margin-top:.65em}`;
  style.textContent += `
    .sb-time-scroll{height:clamp(260px,50vh,600px);overflow:auto;border:1px solid var(--background-modifier-border);scrollbar-gutter:stable}
    .sb-axis-row{display:grid;grid-template-columns:4em minmax(0,var(--sb-plan-width,1fr)) minmax(0,var(--sb-actual-width,1fr))}
    .sb-time-head{position:sticky;top:0;z-index:4;background:var(--background-primary)}
    .sb-lane-notes{position:absolute;inset:0 1.4em 0 0}
    .sb-create-strip{position:absolute;inset:0 0 0 auto;width:1.4em;cursor:crosshair;border-left:1px dashed var(--background-modifier-border)}
    .sb-day{position:relative;background:repeating-linear-gradient(to bottom,var(--background-modifier-border) 0 1px,transparent 1px 120px)}
    .sb-hour{position:absolute;font-size:.8em;color:var(--text-muted)}
    .sb-lane{position:relative;border-left:1px solid var(--background-modifier-border)}
    .sb-day>.sb-lane:nth-child(2),.sb-create-strip{touch-action:none}
    .sb-day .sb-note{position:absolute;display:block;box-sizing:border-box;min-height:0;padding:0 4px;overflow:hidden;text-align:left;line-height:1.1;background:var(--background-secondary);border:1px solid var(--interactive-accent);border-radius:3px;user-select:none}
    .sb-note[data-mismatch=true]{border-inline-start:4px solid var(--color-orange)}
    .sb-note[aria-pressed=true],.sb-range-preview{outline:2px solid var(--interactive-accent);z-index:2}
    .sb-edge{position:absolute;left:0;width:100%;height:min(5px,25%);cursor:ns-resize}.sb-edge-start{top:0}.sb-edge-end{bottom:0}
    .sb-range-preview{position:absolute;inset-inline:0;background:var(--text-selection);pointer-events:none}
    .sb-create-time{position:absolute;inset-inline-start:100%;margin-inline-start:.25em;padding:.15em .35em;border:1px solid var(--background-modifier-border);border-radius:3px;background:var(--background-primary);color:var(--text-normal);font-size:.8em;font-variant-numeric:tabular-nums;white-space:nowrap}
    .sb-day>.sb-lane:last-child .sb-create-time{inset-inline-start:auto;inset-inline-end:.25em}
    .sb-now{position:absolute;inset-inline:0;border-top:2px solid var(--color-red);pointer-events:none;z-index:3}
    .sb-now button{position:absolute;right:0;bottom:0;pointer-events:auto;font-size:.75em}
    .sb-timeline>.sb-row{margin-bottom:.4em}`;
  root.appendChild(style);

  const button = (label, fn, disabled = false) => { const b = document.createElement("button"); b.textContent = label; b.disabled = disabled; b.onclick = fn; return b; };
  const undoRecord = (before, after, extra = null) => {
    const beforeLines = before.split(/\r?\n/), afterLines = after.split(/\r?\n/);
    let start = 0; while (start < beforeLines.length && start < afterLines.length && beforeLines[start] === afterLines[start]) start++;
    let suffix = 0; while (suffix < beforeLines.length - start && suffix < afterLines.length - start && beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]) suffix++;
    return { path: dailyPath, expires: Date.now() + (rawRegistry.settings?.["undo-seconds"] || 10) * 1000,
      start, beforeLines: beforeLines.slice(start, beforeLines.length - suffix), afterLines: afterLines.slice(start, afterLines.length - suffix), extra };
  };
  const write = async (before, after) => {
    if (!file) { file = await app.vault.create(dailyPath, after); }
    else {
      const checked = current => {
        if (current !== before) throw new Error("The Daily Note changed. Refresh and retry.");
        return after;
      };
      if (app.vault.process) await app.vault.process(file, checked);
      else await app.vault.modify(file, checked(await app.vault.read(file)));
    }
    window[UNDO_KEY] = undoRecord(before, after);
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
  const utcPicker = async initial => {
    const nativeValue = await textPicker("UTC time", `${initial.slice(0, 2)}:${initial.slice(2)}`, "time");
    const value = nativeValue?.replace(":", "");
    if (value == null) return null;
    if (!/^(?:[01]\d|2[0-3])[0-5]\d$/.test(value)) { new Notice("Use a valid UTC HHMM time"); return null; }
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
  // Right-click (or long-press on touch) a running block's name to edit its
  // project tags and comment on its Actual line.
  const blockEditor = entry => new Promise(resolve => {
    const parts = SB.blockBodyParts(entry.body);
    let settled = false; const modal = document.createElement("dialog"); modal.createEl("h3", { text: "Edit block" });
    const field = (labelText, value, placeholder) => {
      const label = modal.createEl("label", { text: labelText }); label.style.display = "block";
      const input = label.createEl("input", { type: "text", value, placeholder }); input.style.width = "100%"; input.style.display = "block";
      return input;
    };
    const tags = field("Tags", parts.tags, "No spaces, e.g. w or p/運");
    const comment = field("Comment", parts.comment, "Block comment…");
    const row = modal.createDiv({ cls: "sb-row" });
    const finish = value => { if (settled) return; settled = true; resolve(value); modal.close(); modal.remove(); };
    const save = () => finish({ tags: tags.value, comment: comment.value });
    row.appendChild(button("Cancel", () => finish(null))); row.appendChild(button("Save", save));
    for (const input of [tags, comment]) input.addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); save(); } });
    modal.addEventListener("cancel", event => { event.preventDefault(); finish(null); });
    document.body.appendChild(modal); modal.showModal(); comment.focus(); comment.select();
  });
  let blockEditorOpen = false;
  const editBlock = async entry => {
    // Touch long-press can also fire contextmenu; open only one editor.
    if (blockEditorOpen) return;
    blockEditorOpen = true;
    let changes; try { changes = await blockEditor(entry); } finally { blockEditorOpen = false; }
    if (!changes) return;
    try {
      const current = await app.vault.read(file);
      const fresh = SB.actualState(current).section.entries.find(item => item.id === entry.id && item.line === entry.line)
        || SB.actualState(current).section.entries.find(item => entry.id && item.id === entry.id);
      if (!fresh) throw new Error("This block no longer exists.");
      const after = SB.editActualBody(current, fresh.line, changes);
      if (after !== current) await write(current, after);
    } catch (x) { new Notice(x.message); }
  };
  const onBlockMenu = (element, entry) => {
    element.title = "Right-click or long-press to edit tags and comment";
    element.addEventListener("contextmenu", event => { event.preventDefault(); event.stopPropagation(); editBlock(entry); });
    let timer = null;
    const clear = () => { clearTimeout(timer); timer = null; };
    element.addEventListener("pointerdown", event => {
      if (event.pointerType !== "touch") return;
      clear(); timer = setTimeout(() => { timer = null; editBlock(entry); }, 550);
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
  const addTaskPicker = async (card, entry, planned, routineKey, running, forPlan = false) => {
    let current = forPlan ? [] : (await taskEvidences(entry.body)).filter(item => item.isTask);
    const row = card.createDiv({ cls: "sb-row" });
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
          const lookup = text => forPlan
            ? SB.parseSection(text, "Plan").entries.find(item => !item.superseded && item.id === entry.id)
            : SB.activeOccurrences(text).find(item => item.id === entry.id);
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
    row.appendChild(button("Choose tasks", open));
    if (!panel.hidden) await open(false);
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

  let timelinePosition = null, restoreNowAfterAttach, disposeTimeline;
  function renderTimeline({ text, openPicker, start, isActive, continueActual, canContinue, save, recordActual, saveActualTime, endOccurrence, switchFrom, running, plannedFor }) {
    const plans = SB.planIntervals(text), actuals = SB.actualIntervals(text);
    let today = selectedDate === moment().format("YYYY-MM-DD");
    const minuteNow = () => SB.timeMinutes(SB.hhmm(new Date()));
    const scale = 2, day = 1440;
    const clock = m => m === day ? "24:00" : SB.clockMinute(m).replace(/^(..)/, "$1:");
    const host = root.createDiv({ cls: "sb-timeline" });
    const bar = host.createDiv({ cls: "sb-row" });
    bar.appendChild(button("Select time block", openPicker));
    let region = false, selected = new Set();
    const regionButton = button("Select region", () => {
      region = !region; selected.clear(); paintSelection();
      regionButton.setAttribute("aria-pressed", String(region));
      regionButton.textContent = region ? "Finish selecting" : "Select region";
    });
    bar.appendChild(regionButton);
    const detail = host.createDiv({ cls: "sb-row" });
    const view = host.createDiv({ cls: "sb-time-scroll" });
    const headings = view.createDiv({ cls: "sb-axis-row sb-time-head" });
    for (const label of ["UTC", "Plan", "Actual"]) headings.createEl("strong", { text: label });
    const grid = view.createDiv({ cls: "sb-axis-row sb-day" });
    grid.style.height = day * scale + "px";
    const axis = grid.createDiv(), planLane = grid.createDiv({ cls: "sb-lane" }), actualLane = grid.createDiv({ cls: "sb-lane" });
    const planNotes = planLane.createDiv({ cls: "sb-lane-notes" });
    const actualNotes = actualLane.createDiv({ cls: "sb-lane-notes" });
    planLane.createDiv({ cls: "sb-create-strip" }).title = "Drag to add a planned block at any time";
    const actualStrip = actualLane.createDiv({ cls: "sb-create-strip" });
    actualStrip.title = "Drag to log a completed block";
    const place = (el, start, end) => {
      el.style.top = start * scale + "px";
      el.style.height = Math.max(3, (end - start) * scale) + "px";
    };
    const label = (item, actual) => {
      const { start, end, entry } = item;
      let timing = clock(start) + "–" + (end == null ? actual ? "active" : "?" : clock(end));
      const until = end ?? (actual && today ? minuteNow() : null);
      if (until != null) {
        const spans = actual && entry.role === "context" ? SB.clockSpans(start, until) : [[start, until]];
        const minutes = spans.reduce((sum, [from, to]) => sum + to - from, 0);
        if (minutes >= 0) {
          const hours = Math.floor(minutes / 60), rest = minutes % 60;
          const duration = hours ? hours + "h" + (rest ? rest + "m" : "") : rest + "m";
          timing += " (" + duration + ")";
        }
      }
      const category = categoryOf(entry);
      return timing + " " + entry.body + (category ? " · " + category : "");
    };
    const setBlockLabel = (box, title) => {
      if (box.title === title) return;
      box.title = title;
      box.setAttribute("aria-label", title);
    };
    for (let hour = 0; hour < 24; hour++) {
      const tick = axis.createDiv({ cls: "sb-hour", text: clock(hour * 60) });
      tick.style.top = hour * 60 * scale + "px";
    }
    const linked = new Map();
    for (const a of actuals) {
      const id = plannedFor(a.entry)?.id;
      if (!id) continue;
      if (!linked.has(id)) linked.set(id, []);
      linked.get(id).push(a);
    }
    function timingStatus(item) {
      const matches = linked.get(item.entry.id) || [];
      const current = today ? minuteNow() : selectedDate < moment().format("YYYY-MM-DD") ? day : 0;
      if (!matches.length) return item.start < current ? "Missed start" : "";
      const notes = [];
      for (const a of matches) {
        if (a.start < item.start) notes.push("Started " + (item.start - a.start) + " min early");
        if (a.start > item.start) notes.push("Started " + (a.start - item.start) + " min late");
        const end = a.end ?? current;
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
      const columns = [], boxes = new Map(), activeBoxes = [];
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
        const end = item.end ?? (actual ? (today ? minuteNow() : day) : item.start + 1);
        const spans = actual && item.entry.role === "context" ? SB.clockSpans(item.start, end) : [[item.start, end]];
        if (actual && item.end == null && end === 0 && item.start > 0 && item.entry.role === "context") spans.unshift([0, 0]);
        return spans.map(([start, end]) => ({ item, start, end }));
      });
      for (const { item, start, end } of segments.sort((a, b) => a.start - b.start)) {
        if (start >= clusterEnd) { finishCluster(); clusterEnd = -1; }
        let col = columns.findIndex(min => min <= start);
        if (col < 0) col = columns.length;
        clusterEnd = Math.max(clusterEnd, end, start + 1);
        columns[col] = Math.max(end, start + 1);
        const box = lane.createEl("button", { cls: "sb-note" });
        box.textContent = item.entry.body;
        if (actual) setBlockLabel(box, label(item, true));
        box.setAttribute("data-id", item.entry.id);
        if (actual && item.end == null) activeBoxes.push({ box, item, start, grows: end !== day });
        box.onclick = event => { if (event.detail === 0 || actual) inspect(item, actual); };
        box.oncontextmenu = event => {
          event.preventDefault(); event.stopPropagation();
          showBlockActions(item, actual);
        };
        if (!actual) {
          markTiming(item, box);
          for (const edge of ["end", "start"]) {
            const handle = box.createEl("span", { cls: "sb-edge sb-edge-" + edge });
            handle.setAttribute("data-edge", edge);
          }
        }
        boxes.set(item.entry.id, box);
        cluster.push([box, col]); place(box, start, end);
      }
      finishCluster();
      return { boxes, maxColumns, activeBoxes };
    }
    const { boxes: planBoxes, maxColumns: planColumns } = layout(plans, planNotes, false);
    view.style.setProperty("--sb-plan-width", planColumns + "fr");
    const renderActuals = () => {
      actualNotes.empty();
      const { activeBoxes, maxColumns: actualColumns } = layout(actuals, actualNotes, true);
      view.style.setProperty("--sb-actual-width", actualColumns + "fr");
      // Let dense days scroll horizontally so concurrent blocks keep readable labels.
      const width = planColumns > 1 || actualColumns > 1 ? (4 + 8 * (planColumns + actualColumns)) + "em" : "";
      grid.style.minWidth = headings.style.minWidth = width;
      return activeBoxes;
    };
    let activeBoxes = renderActuals();
    function paintSelection() {
      for (const [id, box] of planBoxes) box.setAttribute("aria-pressed", String(selected.has(id)));
    }
    const setEnd = async item => {
      const value = await utcPicker(SB.clockMinute(item.start));
      return value == null ? null : SB.timeMinutes(value);
    };
    function showBlockActions(item, actual) {
      const modal = document.createElement("dialog");
      modal.createEl("h3", { text: label(item, actual) });
      const actions = modal.createDiv({ cls: "sb-row" });
      const close = () => { modal.close(); modal.remove(); };
      const actionLabel = actual || linked.has(item.entry.id) ? "Continue now" : "Start now";
      actions.appendChild(button(actionLabel, () => {
        close();
        return actual ? continueActual(item.entry) : start(item.entry);
      }, actual ? !canContinue(item.entry) : isActive(item.entry)));
      actions.appendChild(button("Edit time", () => {
        close();
        return editBlockTime(item, actual);
      }));
      actions.appendChild(button("Cancel", close));
      modal.addEventListener("cancel", event => { event.preventDefault(); close(); });
      document.body.appendChild(modal);
      modal.showModal();
    }
    async function editBlockTime(item, actual) {
      if (actual && !item.entry.end) {
        const value = await utcPicker(item.entry.start);
        if (value != null) await saveActualTime(item.entry, value);
        return;
      }
      const initial = clock(item.start) + "–" + (item.end == null ? "" : clock(item.end));
      const value = await textPicker("Edit UTC start and end (HH:MM–HH:MM)", initial);
      if (value == null || value === initial) return;
      const match = value.match(/^([01]\d|2[0-3]):?([0-5]\d)\s*[-–]\s*([01]\d|2[0-3]|24):?([0-5]\d)$/);
      if (!match) return new Notice("Enter a UTC range such as 09:03–09:47");
      const startTime = match[1] + match[2], endTime = match[3] + match[4];
      const start = SB.timeMinutes(startTime), end = SB.timeMinutes(endTime);
      if (end > day || (!actual && end <= start))
        return new Notice("Choose a later end within the supported UTC day");
      if (actual) await saveActualTime(item.entry, startTime, endTime);
      else await save([{ id: item.entry.id, start, end }]);
    }
    async function inspect(item, actual) {
      detail.empty();
      detail.createEl("strong", { text: label(item, actual) });
      detail.appendChild(button("Edit time", () => editBlockTime(item, actual)));
      if (actual) {
        if (item.end == null) {
          detail.appendChild(button("End", () => endOccurrence(item.entry), running(item.entry)));
          detail.appendChild(button("Switch block", () => switchFrom(item.entry), running(item.entry)));
        } else {
          detail.appendChild(button("Continue now", () => continueActual(item.entry), !canContinue(item.entry)));
        }
        return;
      }
      const status = timingStatus(item);
      if (status) detail.createSpan({ text: status });
      detail.appendChild(button("Start now", () => start(item.entry), isActive(item.entry)));
      detail.appendChild(button("Move plan to now", async () => {
        const end = item.end ?? await setEnd(item);
        if (end != null) {
          const start = minuteNow();
          if (end <= item.start) return new Notice("Choose an end later than the start");
          await save([{ id: item.entry.id, start, end: start + end - item.start }]);
        }
      }, !today));
      const pickerHost = detail.createDiv();
      await addTaskPicker(pickerHost, item.entry, null, null, false, true);
    }
    let gesture = null;
    const minuteAt = event => Math.max(0, Math.min(day, Math.round((event.clientY - grid.getBoundingClientRect().top) / scale)));
    const edgesOf = items => items.flatMap(p => [p.start, p.end]).filter(Number.isFinite).sort((a, b) => a - b);
    const planEdges = edgesOf(plans), actualEdges = edgesOf(actuals);
    function snap(minute, edges) {
      let result = Math.round(minute / 5) * 5, closest = 3;
      for (const edge of edges) {
        const distance = Math.abs(edge - minute);
        if (distance < closest) { result = edge; closest = distance; }
      }
      return result;
    }
    const beginGesture = (event, lane, mode, item, edges) => {
      const minute = minuteAt(event);
      gesture = { lane, pointer: event.pointerId, origin: mode === "create" ? snap(minute, edges) : minute,
        y: event.clientY, mode, item, edges, moved: false, changes: [] };
      lane.setPointerCapture(event.pointerId);
      event.preventDefault();
    };
    planLane.onpointerdown = event => {
      if (gesture || event.button !== 0) return;
      const id = event.target.closest("[data-id]")?.getAttribute("data-id");
      const item = plans.find(p => p.entry.id === id);
      const edge = event.target.getAttribute("data-edge");
      const mode = region && (!item || !selected.has(id)) ? "region" : item ? edge || "move" : "create";
      if (mode !== "region" && (!selected.has(id) || edge)) selected.clear();
      if (item && mode !== "region") selected.add(id);
      paintSelection();
      beginGesture(event, planLane, mode, item, planEdges);
    };
    actualLane.onpointerdown = event => {
      if (gesture || event.button !== 0 || event.target.closest("[data-id]")) return;
      if (event.pointerType === "touch" && event.target !== actualStrip) return;
      beginGesture(event, actualLane, "create", null, actualEdges);
    };
    function preview(event) {
      const g = gesture;
      if (!g || g.pointer !== event.pointerId) return;
      const at = g.mode === "create" ? snap(minuteAt(event), g.edges) : minuteAt(event);
      g.moved ||= Math.abs(event.clientY - g.y) >= 3;
      if (!g.moved) return;
      const low = Math.min(at, g.origin), high = Math.max(at, g.origin);
      if (g.mode === "region" || g.mode === "create") {
        g.overlay ??= g.lane.createDiv({ cls: "sb-range-preview" });
        g.range = { start: low, end: high };
        place(g.overlay, low, high);
        if (g.mode === "create") {
          g.timeLabel ??= g.overlay.createSpan({ cls: "sb-create-time" });
          g.timeLabel.textContent = clock(low) + "–" + clock(high);
          const nearTop = at < g.origin || at === 0;
          g.timeLabel.style.top = nearTop ? "0" : "";
          g.timeLabel.style.bottom = nearTop ? "" : "0";
        } else {
          selected = new Set(plans.filter(p => p.end != null && p.start >= low && p.end <= high).map(p => p.entry.id));
          paintSelection();
        }
      } else {
        const group = plans.filter(p => selected.has(p.entry.id));
        let delta = at - g.origin;
        if (g.mode === "move") delta = Math.max(-Math.min(...group.map(p => p.start)), Math.min(delta, day - Math.max(...group.map(p => p.end ?? p.start + 1))));
        g.changes = group.map(p => {
          let start = p.start, end = p.end;
          if (g.mode === "move") { start += delta; if (end != null) end += delta; }
          else if (g.mode === "start") start = Math.min(at, (end ?? day) - 1);
          else end = Math.max(at, start + 1);
          place(planBoxes.get(p.entry.id), start, end ?? start + 1);
          return { id: p.entry.id, start, end };
        });
      }
    }
    const resetPreview = () => {
      for (const p of plans) place(planBoxes.get(p.entry.id), p.start, p.end ?? p.start + 1);
    };
    for (const lane of [planLane, actualLane]) {
      lane.onpointermove = preview;
      lane.onlostpointercapture = () => {
        if (gesture?.lane !== lane) return;
        gesture.overlay?.remove(); gesture = null;
        if (lane === planLane) resetPreview();
      };
      lane.onpointerup = async event => {
        if (gesture?.lane !== lane || gesture.pointer !== event.pointerId) return;
        preview(event);
        const g = gesture;
        gesture = null; g.overlay?.remove(); lane.releasePointerCapture(event.pointerId);
        if (lane === planLane) resetPreview();
        if (!g.moved) { if (g.item) inspect(g.item, false); return; }
        if (g.mode === "create" && g.range.start < g.range.end) {
          const body = await textPicker(lane === actualLane ? "Log completed block" : "New planned block");
          if (!body) return;
          if (lane === actualLane) await recordActual({ body, ...g.range });
          else await save([], { body, ...g.range });
        } else if (g.changes.length) {
          for (const change of g.changes.filter(c => c.end == null)) {
            change.end = await setEnd(change);
            if (change.end == null) return;
          }
          await save(g.changes);
        }
      };
    }
    const position = (minute) => { view.scrollTop = minute * scale - view.clientHeight / 2; };
    if (today) {
      const line = grid.createDiv({ cls: "sb-now" });
      const pick = button("Now · Choose block", openPicker);
      line.appendChild(pick);
      const goToNow = button("Go to now", () => position(minuteNow()));
      bar.appendChild(goToNow);
      let previousMinute, timer, observer;
      const stopClock = () => {
        if (timer == null) return;
        window.clearInterval(timer);
        timer = null;
      };
      const tick = () => {
        if (!host.isConnected) { stopClock(); return; }
        if (selectedDate !== moment().format("YYYY-MM-DD")) {
          today = false;
          line.remove();
          goToNow.remove();
          renderActuals();
          for (const p of plans) markTiming(p, planBoxes.get(p.entry.id));
          stopClock();
          return;
        }
        const now = minuteNow();
        if (now === previousMinute) return;
        if (previousMinute != null) {
          const previousCenter = Math.max(0, previousMinute * scale - view.clientHeight / 2);
          if (view.clientHeight && Math.abs(view.scrollTop - previousCenter) < 4) position(now);
          if (now < previousMinute) activeBoxes = renderActuals();
        }
        previousMinute = now;
        line.style.top = now * scale + "px";
        for (const p of plans) markTiming(p, planBoxes.get(p.entry.id));
        for (const { box, item, start, grows } of activeBoxes) {
          if (grows) place(box, start, Math.max(start, now));
          setBlockLabel(box, label(item, true));
        }
      };
      const resumeClock = () => {
        if (!today || !host.isConnected) return;
        tick();
        if (today && timer == null && typeof window.setInterval === "function") timer = window.setInterval(tick, 15000);
      };
      const restoreNowIfReset = () => {
        if (today && view.clientHeight && view.scrollTop === 0) position(minuteNow());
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
      disposeTimeline = () => { observer?.disconnect(); stopClock(); };
    } else {
      if (timelinePosition?.path === dailyPath) view.scrollTop = timelinePosition.top;
      else position(plans[0]?.start ?? actuals[0]?.start ?? 720);
      view.onscroll = () => { timelinePosition = { path: dailyPath, top: view.scrollTop }; };
    }
  }

  async function render() {
    disposeTimeline?.();
    disposeTimeline = restoreNowAfterAttach = null;
    taskViews.clear();
    updateRoutineControls.length = 0;
    watch(dailyPath);
    embeddedCoordinator.disposers.splice(0).forEach(dispose => dispose());
    [...root.children].filter(x => x !== style).forEach(x => x.remove());
    const title = root.createEl("div", { cls: "sb-row" });
    const dateLabel = title.createEl("label", { text: "Daily note " });
    const dateInput = dateLabel.createEl("input", { type: "date", value: selectedDate });
    dateInput.setAttribute("aria-label", "Daily note date");
    dateInput.onchange = async () => {
      const value = dateInput.value;
      if (!moment(value, "YYYY-MM-DD", true).isValid()) { dateInput.value = selectedDate; return; }
      dateInput.disabled = true;
      clearTimeout(embeddedCoordinator.saveTimer);
      selectedDate = value; switchSource = null; timelinePosition = null;
      taskPickerKey = null;
      await writeEmbeddedState(embeddedStateSnapshot());
      await enqueueEmbedded(async () => { selectDailyNote(); await render(); });
    };
    title.createEl("strong", { text: `Local Daily Note · UTC block clocks · ${dailyPath}` });
    title.appendChild(button("Refresh", render));
    const undo = window[UNDO_KEY];
    title.appendChild(button("Undo", async () => {
      if (!undo || undo.path !== dailyPath || Date.now() > undo.expires) return;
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
      } else {
        await app.vault.modify(file, result.text);
      }
      window[UNDO_KEY] = null; await render();
    }, !undo || undo.path !== dailyPath || Date.now() > undo.expires));
    if (!file) { root.createEl("div", { text: "The selected Daily Note does not exist. Create it to add a Plan.", cls: "sb-muted" }); return; }
    let text = await app.vault.read(file);
    const repairedActual = SB.ensureActualIds(text);
    if (repairedActual.errors.length) { repairedActual.errors.forEach(message => root.createEl("div", { text: message, cls: "sb-error" })); return; }
    if (repairedActual.changed) { await write(text, repairedActual.text); new Notice(`Assigned ${repairedActual.assigned.length} Actual Block ID${repairedActual.assigned.length === 1 ? "" : "s"}`); return; }
    const repaired = SB.ensurePlanIds(text);
    if (repaired.errors.length) { repaired.errors.forEach(message => root.createEl("div", { text: message, cls: "sb-error" })); return; }
    if (repaired.changed) { await write(text, repaired.text); new Notice(`Assigned ${repaired.assigned.length} Scheduled Block ID${repaired.assigned.length === 1 ? "" : "s"}`); return; }
    const plan = SB.parseSection(text, "Plan"), state = SB.actualState(text);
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
    const mutate = fn => enqueueEmbedded(async () => {
      try {
        if (dailyPath !== renderedPath || file?.path !== renderedPath) throw new Error("The selected daily note changed");
        const current = await app.vault.read(file);
        if (current !== text) throw new Error("The Daily Note changed. Refresh and retry.");
        const after = fn(current);
        if (after !== current) await write(current, after);
      } catch (error) { new Notice(error.message); }
    });
    const saveActualTime = (entry, edge, value, end) => mutate(current => {
      const fresh = SB.actualState(current).section.entries.find(item => item.id === entry.id);
      if (!fresh) throw new Error("This block no longer exists");
      return SB.editActualTime(current, fresh.line, edge, value, end);
    });
    const editTime = async (entry, edge = "start") => {
      const value = await utcPicker(edge === "end" ? entry.end : entry.start);
      if (value) await saveActualTime(entry, edge, value);
    };
    const save = (changes, addition) => mutate(current => SB.editPlan(current, changes, addition));
    const recordActual = addition => mutate(current => SB.recordOccurrence(current, addition, categoryOf));
    const endOccurrence = e => mutate(current => {
      if (running(e)) throw new Error("Pause this block's routine timer first");
      return SB.finishOccurrence(current, e.id);
    });
    const activate = (target, source = null, occurrence = target.id ? { planId: target.id } : target) => {
      const category = categoryOf(target);
      const prior = category && active.find(e => categoryOf(e) && categoryOf(e) !== category && e.id !== source?.id);
      if (prior) {
        if (source) { new Notice("End the active intentional category before switching this block."); return; }
        if (!window.confirm(`End ${categoryOf(prior)} and start ${category}?`)) return;
        source = prior;
      }
      return mutate(current => {
        if (source && running(source)) throw new Error("Pause this block's routine timer first");
        const next = SB.beginOccurrence(current, occurrence, source?.id, new Date(), categoryOf);
        switchSource = null;
        taskPickerKey = SB.activeOccurrences(next).at(-1)?.id;
        return next;
      });
    };
    let selector;
    const openSelector = source => {
      if (switchSource !== (source?.id ?? null)) {
        switchSource = source?.id ?? null; scrollToSelector = true; return render();
      }
      selector.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    };
    renderTimeline({ text, openPicker: () => openSelector(null), start: e => activate(e), isActive, save, recordActual,
      continueActual: e => activate(e, null, { actualId: e.id }), canContinue,
      saveActualTime: (entry, start, end) => saveActualTime(entry, "start", start, end),
      endOccurrence, switchFrom: openSelector, running, plannedFor });
    const attachedRoutineKeys = new Set();
    if (state.mainChain.length || state.contexts.length) {
      root.createEl("h3", { text: "Active" });
      for (const e of [...state.mainChain, ...state.contexts]) {
        const card = root.createEl("div", { cls: "sb-card sb-active" });
        const evidences = await taskEvidences(e.body);
        const row = card.createEl("div", { cls: "sb-row" }); onBlockMenu(addBodyLabel(row, e.body, evidences), e);
        const time = row.createEl("button", { text: e.role === "context" ? `${e.start}-` : e.start }); time.onclick = () => editTime(e);
        if (e.role === "context" && e.end) { const end = row.createEl("button", { text: e.end }); end.onclick = () => editTime(e, "end"); }
        const planned = plannedFor(e);
        const routineKey = routineKeyFor(e);
        attachedRoutineKeys.add(routineKey);
        Object.keys(embeddedRuns.states).filter(key => key.startsWith(`${routineKey}::`)).forEach(key => attachedRoutineKeys.add(key));
        const routineRunning = runningForRoutineKey(routineKey);
        if (categoryOf(e)) row.createSpan({ text: categoryOf(e) });
        const switchButton = button("Switch block", () => openSelector(e), routineRunning);
        row.appendChild(switchButton);
        const endButton = button("End", () => endOccurrence(e), routineRunning);
        row.appendChild(endButton);
        const pauseHint = card.createDiv({ cls: "sb-muted", text: "Pause the routine timer before switching or ending this scheduled block." });
        const updateControls = () => {
          switchButton.disabled = endButton.disabled = running(e);
          pauseHint.hidden = !switchButton.disabled;
        };
        updateRoutineControls.push(updateControls);
        updateControls();
        const progress = planned && SB.progressFor(planned, e, new Date());
        if (progress) { const bar = card.createDiv({ cls: "sb-progress" }); const fill = bar.createEl("i"); fill.style.width = `${progress.percent}%`; if (progress.overrun) card.createDiv({ text: `Overrun ${progress.overrun}m`, cls: "sb-error" }); }
        await addTaskPicker(card, e, planned, routineKey, routineRunning);
        await addEmbeddedRoutine(card, evidences, routineKey, true);
      }
    }
    for (const [key, routine] of Object.entries(embeddedRuns.states)) {
      if (!attachedRoutineKeys.has(key) && RRE.runningSession(routine)) {
        const warning = root.createDiv({ cls: "sb-card sb-error" });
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
    const endedContexts = state.section.entries.filter(e => e.role === "context" && e.end).slice(-5).reverse();
    if (endedContexts.length) {
      root.createEl("h3", { text: "Recently ended" });
      for (const e of endedContexts) {
        const row = root.createEl("div", { cls: "sb-row sb-muted" }); row.createEl("span", { text: e.body });
        const planned = plannedFor(e);
        if (planned?.end) {
          const minutes = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(2));
          const late = minutes(e.end) - minutes(planned.end);
          if (late > 0) row.createEl("span", { text: `Ended ${late}m late`, cls: "sb-error" });
        }
        const start = row.createEl("button", { text: e.start }); start.onclick = () => editTime(e, "start");
        const end = row.createEl("button", { text: e.end }); end.onclick = () => editTime(e, "end");
      }
    }
    const source = active.find(e => e.id === switchSource);
    selector = root.createDiv({ cls: "sb-block-selector" });
    selector.createEl("h3", { text: source ? "Switch from " + source.body : "Start a block" });
    if (source) selector.appendChild(button("Cancel", () => openSelector(null)));
    selector.createEl("h4", { text: "Upcoming / active blocks" });
    if (plan.start < 0) selector.createEl("div", { text: "Add a ## Plan section to the selected note.", cls: "sb-muted" });
    if (plan.revision) selector.createEl("div", { text: `Using plan revision: ${plan.revision.heading}`, cls: "sb-muted" });
    const nowHHMM = SB.hhmm(new Date());
    const modeAllows = x => x.role !== "boundary";
    const selectable = plan.entries.filter(x => modeAllows(x) && !x.superseded && (!hasOccurred(x) || isActive(x)));
    const isPast = e => !isActive(e) && (selectedDate < moment().format("YYYY-MM-DD") || selectedDate === moment().format("YYYY-MM-DD") && e.start < nowHHMM);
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
      row.appendChild(button(source ? "Switch here" : isPast(e) ? "Start late" : "Start", () => activate(e, source), isActive(e) || !!source && running(source)));
      await addTaskPicker(card, e, null, null, false, true);
      const scheduledProgress = e.role === "context" && e.end ? SB.progressFor(e, null, new Date()) : null;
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
        row.appendChild(button("Restart", () => activate(e, source), !!source && running(source)));
      }
    }
    selector.createEl("h4", { text: "Unplanned block" });
    const description = selector.createEl("input", { type: "text", placeholder: "Block description", value: "" });
    description.setAttribute("aria-label", "Unplanned block description");
    const tools = selector.createDiv({ cls: "sb-row" });
    tools.appendChild(button("Start new block", () => activate({ body: description.value }, source), !!source && running(source)));
    if (scrollToSelector) { scrollToSelector = false; selector.scrollIntoView?.({ block: "nearest", behavior: "smooth" }); }
  }
  await writeEmbeddedState(embeddedStateSnapshot());
  await render();
  container.scheduleRunnerMount = {
    root, configKey,
    current: () => [...dependencies].every(([path, value]) => stamp(path) === value),
    restoreNowAfterAttach: () => restoreNowAfterAttach?.(),
    disposeTimeline: () => disposeTimeline?.(),
  };
} catch (error) {
  dv.el("div", error.stack || error.message, { cls: "sb-error" });
}
})(globalThis.__scheduleRunnerEntry);
