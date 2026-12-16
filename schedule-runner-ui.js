/* Schedule Runner Obsidian/Dataview UI adapter. */
(async function ({ dv, app, moment, Notice, config }) {
const DIR = dv.current().file.folder;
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

  const root = dv.container;
  let blockSelectorOpen = false;
  // "switch" picks a replacement main block; "context" only adds an
  // overlapping context and is available even while a routine is running.
  let selectorMode = "switch", scrollToSelector = false;
  let taskPickerKey = null;
  const closedTaskPickers = new Set();
  root.empty(); root.addClass("sb-root");
  const style = document.createElement("style");
  style.textContent = `.sb-root{display:grid;gap:.7em}.sb-card{border:1px solid var(--background-modifier-border);border-radius:8px;padding:.8em}.sb-active{border-color:var(--interactive-accent)}.sb-row{display:flex;gap:.5em;align-items:center;flex-wrap:wrap}.sb-row button{padding:5px 10px}.sb-task-badge{font-size:.7em;font-weight:700;letter-spacing:.06em;padding:.15em .45em;border:1px solid var(--interactive-accent);border-radius:999px;color:var(--interactive-accent)}.sb-muted{color:var(--text-muted)}.sb-error{color:var(--color-red)}.sb-progress{height:6px;background:var(--background-modifier-border);border-radius:3px;overflow:hidden}.sb-progress i{display:block;height:100%;background:var(--interactive-accent)}.sb-indent{margin-left:calc(var(--depth)*1em)}.rr-embedded{margin-top:.65em}`;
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
    else await app.vault.modify(file, after);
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
  const editTime = async (text, entry, edge = "start") => {
    const value = await utcPicker(edge === "end" ? entry.end : entry.start); if (!value) return;
    try { await write(text, SB.editActualTime(text, entry.line, edge, value)); } catch (x) { new Notice(x.message); }
  };
  const actualPlanSlug = entry => entry.id?.match(/^a-(.+)-\d+$/)?.[1] || null;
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
      if (stateFile) await app.vault.modify(stateFile, snapshot);
      else {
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
    const view = RRE.renderSession(sessionHost, {
      app, content: evidence.taskText, rootLine: evidence.lineIndex, rootLines, state: runState,
      sourcePath: evidence.target.path, rootBlockId: evidences.map(item => item.blockId).join("+"),
      onStateChange: saveEmbeddedState,
      onComment: (task, comment) => enqueueEmbedded(async () => {
        Object.assign(task, await RRE.saveTaskComment(app, evidence.target, task, comment));
      }),
      onMove: (task, delta) => enqueueEmbedded(() => RRE.moveTask(app, evidence.target, task, delta)),
      onAdd: (task, description) => enqueueEmbedded(async () => {
        const result = await RRE.addTaskAfter(app, evidence.target, task, description, task.parentId === null);
        const added = { ...result.task, id: `live-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, children: [], selected: true };
        const parentKey = task._runKey || runState.focusKey || "";
        added._runKey = task.parentId === null ? `${parentKey}\u0000${added.display}` : `${parentKey.slice(0, parentKey.lastIndexOf("\u0000"))}${parentKey.includes("\u0000") ? "\u0000" : ""}${added.display}`;
        saveEmbeddedState();
        return added;
      }),
      onEstimate: (task, value) => enqueueEmbedded(() => RRE.updateTaskEstimate(app, evidence.target, task, value)),
      onCheck: (task, status) => enqueueEmbedded(() => RRE.checkTask(app, evidence.target, task, status)),
      onDelete: task => enqueueEmbedded(() => RRE.deleteTask(app, evidence.target, task)),
      onEditError: error => new Notice(`Task tree was not changed: ${error.message}`, 8000),
      onRefresh: () => enqueueEmbedded(render).catch(error => new Notice(`Schedule runner refresh failed: ${error.message}`)),
      selectionCollapsible: true,
      canStart: taskBlockStarted,
      startBlockedReason: "Start this time block before starting its tasks.",
      renderSelectionActions: header => RRE.renderPurgeCacheButton(header, purgeOptions),
      summaryActionLabel: "Back to task selection",
      onSummaryAction: () => {
        resetRunState("select");
        saveEmbeddedState();
        enqueueEmbedded(render).catch(error => new Notice(`Schedule runner refresh failed: ${error.message}`));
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
        });
        embeddedCoordinator.actionTail = completion.catch(error => { new Notice(`Task completion failed: ${error.message}`); });
        await embeddedCoordinator.actionTail;
        return undoToken;
      },
      onRewind: async actions => {
        const tokens = actions.filter(action => action.kind === "done" && action.undo).map(action => action.undo);
        if (!tokens.length) return;
        const rewind = enqueueEmbedded(async () => {
          const current = await app.vault.read(evidence.target);
          await RRE.undoCompletionTransactions(app, evidence.target, current, tokens);
        });
        embeddedCoordinator.actionTail = rewind.catch(() => {});
        try { await rewind; } catch (error) { new Notice(error.message); throw error; }
      },
    });
    embeddedCoordinator.disposers.push(view.dispose);
  };
  // This picker edits only the chosen Actual occurrence. Plan links remain suggestions.
  const addTaskPicker = async (card, entry, planned, routineKey, running) => {
    const current = (await taskEvidences(entry.body)).filter(item => item.isTask);
    const row = card.createDiv({ cls: "sb-row" });
    const panel = card.createDiv({ cls: "sb-task-picker" });
    panel.hidden = taskPickerKey !== entry.id && (current.length > 0 || closedTaskPickers.has(entry.id));
    let loaded = false;
    const open = async (remember = true) => {
      panel.hidden = false;
      if (remember) taskPickerKey = entry.id;
      closedTaskPickers.delete(entry.id);
      if (loaded) return;
      loaded = true;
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
      panel.createDiv({ cls: "sb-muted", text: "Add tasks while you work; your current task and timer continue. Pause the routine before removing existing tasks." });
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
              if (node.selected === false) return;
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
              allowReorder: false,
              locked: node => running && RR.flatten([node]).some(part => protectedLines.has(part.line)),
              onReset: () => {
                nodes.forEach(node => { node.selected = initialFlags.get(node.line); });
              },
            });
          };
          refreshTreeSelection = () => {
            const covered = coveredLines(selected.values());
            nodes.forEach(node => { node.selected = node.children.length > 0 || covered.has(node.line); });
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
          const active = SB.actualState(before);
          if (![...active.mainChain, ...active.contexts].some(item => item.id === entry.id)) throw new Error("This block is no longer active.");
          const previousEvidence = (await taskEvidences(active.section.entries.find(item => item.id === entry.id).body)).filter(item => item.isTask);
          const additive = previousEvidence.every(item => selected.has(keyFor(item)));
          if (!additive && Object.entries(embeddedRuns.states).some(([key, value]) =>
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
            const after = source.lines.join("\n");
            if (after !== source.before) await app.vault.modify(source.target, after);
          }
          before = await app.vault.read(file);
          const fresh = SB.actualState(before).section.entries.find(item => item.id === entry.id);
          if (!fresh) throw new Error("This block no longer exists.");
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
          // Locate the body from the ID suffix so a description such as "0900"
          // cannot accidentally replace the block's start time.
          const original = lines[fresh.line];
          const bodyEnd = original.lastIndexOf(`^${fresh.id}`);
          const bodyStart = original.lastIndexOf(fresh.body, bodyEnd - 1);
          lines[fresh.line] = original.slice(0, bodyStart) + body + original.slice(bodyStart + fresh.body.length);
          const previousKeys = evidence.filter(item => item.isTask).map(keyFor).sort();
          const nextKeys = [...linkKeys].sort();
          if (JSON.stringify(previousKeys) !== JSON.stringify(nextKeys)) {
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
          taskPickerKey = null;
          closedTaskPickers.add(entry.id);
          saveEmbeddedState();
          await write(before, lines.join("\n"));
        } catch (error) { new Notice(error.message); }
      })));
      controls.appendChild(button("Cancel", () => { taskPickerKey = null; closedTaskPickers.add(entry.id); panel.hidden = true; }));
    };
    row.appendChild(button("Choose tasks", open));
    if (!panel.hidden) await open(false);
  };
  const completeTask = async (_dailyText, evidence) => {
    if (!evidence.blockId || evidence.lineIndex < 0 || !/- \[ \]/.test(evidence.line)) return new Notice("Linked canonical task is not an incomplete checkbox");
    try {
      const current = await app.vault.read(evidence.target);
      await RRE.completeTask(app, evidence.target, current, evidence.lineIndex);
      await render();
    } catch (error) { new Notice(`Task completion failed: ${error.message}`); }
  };

  async function render() {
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
      selectedDate = value;
      blockSelectorOpen = false;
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
    const planSlug = e => e.id?.replace(/^p-/, "");
    const isActive = e => [...state.mainChain, ...state.contexts].some(a => actualPlanSlug(a) === planSlug(e));
    const hasOccurred = e => state.section.entries.some(a => actualPlanSlug(a) === planSlug(e));
    const plannedFor = (actual, predicate) => { const slug = actualPlanSlug(actual); return slug ? SB.planEntry(plan, `p-${slug}`, predicate) : null; };
    const routineKeyFor = e => plannedFor(e)?.id || e.id;
    const runningForRoutineKey = key => Object.entries(embeddedRuns.states)
      .some(([sessionKey, session]) => (sessionKey === key || sessionKey.startsWith(`${key}::`)) && RRE.runningSession(session));
    const switchBlocked = (source, target) => SB.actualState(source).mainChain.slice(SB.switchDepth(source, target))
      .some(e => runningForRoutineKey(routineKeyFor(e)));
    const renderedPath = dailyPath;
    const activate = target => enqueueEmbedded(async () => {
      try {
        if (dailyPath !== renderedPath || file?.path !== renderedPath) throw new Error("The selected daily note changed");
        const current = await app.vault.read(file);
        const fresh = SB.planEntry(SB.parseSection(current, "Plan"), target.id);
        if (!fresh) throw new Error("This planned block no longer exists. Refresh the runner.");
        if (fresh.role === "main" && switchBlocked(current, fresh)) throw new Error("Pause the routine timer before switching this scheduled block.");
        if (fresh.role === "context" && SB.actualState(current).contexts.some(e => actualPlanSlug(e) === planSlug(fresh))) throw new Error("This context is already active");
        const next = fresh.role === "main" ? SB.switchBlock(current, fresh) : SB.startBlock(current, fresh);
        blockSelectorOpen = false;
        const started = SB.actualState(next);
        taskPickerKey = (fresh.role === "main" ? started.mainLeaf : started.contexts.find(e => actualPlanSlug(e) === planSlug(fresh)))?.id;
        await write(current, next);
      } catch (error) { new Notice(error.message); }
    });
    let selector;
    const openSelector = async mode => {
      blockSelectorOpen = true;
      // A mode change rebuilds the selector, which then opens and scrolls itself.
      if (selectorMode !== mode) { selectorMode = mode; scrollToSelector = true; return render(); }
      selector.hidden = false;
      selector.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    };
    const openSwitch = () => openSelector("switch");
    const openContext = () => openSelector("context");
    const attachedRoutineKeys = new Set();
    if (state.mainChain.length || state.contexts.length) {
      root.createEl("h3", { text: "Active" });
      for (const e of [...state.mainChain, ...state.contexts]) {
        const card = root.createEl("div", { cls: "sb-card sb-active" });
        const evidences = await taskEvidences(e.body);
        const row = card.createEl("div", { cls: "sb-row" }); onBlockMenu(addBodyLabel(row, e.body, evidences), e);
        const time = row.createEl("button", { text: e.role === "context" ? `${e.start}-` : e.start }); time.onclick = () => editTime(text, e);
        if (e.role === "context" && e.end) { const end = row.createEl("button", { text: e.end }); end.onclick = () => editTime(text, e, "end"); }
        const planned = plannedFor(e);
        const routineKey = planned?.id || e.id;
        attachedRoutineKeys.add(routineKey);
        Object.keys(embeddedRuns.states).filter(key => key.startsWith(`${routineKey}::`)).forEach(key => attachedRoutineKeys.add(key));
        const routineRunning = runningForRoutineKey(routineKey);
        if (e.role === "main") {
          row.appendChild(button("Switch block", openSwitch, routineRunning));
          if (e === state.mainLeaf) row.appendChild(button("Add context", openContext));
        }
        else row.appendChild(button("End", () => enqueueEmbedded(async () => {
          try {
            if (runningForRoutineKey(routineKey)) throw new Error("Pause the routine timer first.");
            const current = await app.vault.read(file), fresh = SB.actualState(current).contexts.find(a => a.id === e.id);
            if (!fresh) throw new Error("This context is no longer active.");
            await write(current, SB.endBlock(current, fresh));
          } catch (x) { new Notice(x.message); }
        }), routineRunning));
        if (routineRunning) card.createDiv({ cls: "sb-muted", text: "Pause the routine timer before switching or ending this scheduled block." });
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
      root.createEl("h3", { text: "Recent contexts" });
      for (const e of endedContexts) {
        const row = root.createEl("div", { cls: "sb-row sb-muted" }); row.createEl("span", { text: e.body });
        const planned = plannedFor(e, p => p.role === "context");
        if (planned?.end) {
          const minutes = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(2));
          const late = minutes(e.end) - minutes(planned.end);
          if (late > 0) row.createEl("span", { text: `Ended ${late}m late`, cls: "sb-error" });
        }
        const start = row.createEl("button", { text: e.start }); start.onclick = () => editTime(text, e, "start");
        const end = row.createEl("button", { text: e.end }); end.onclick = () => editTime(text, e, "end");
      }
    }
    if (!state.mainLeaf) {
      const selectionControls = root.createDiv({ cls: "sb-row" });
      selectionControls.appendChild(button("Select time block", openSwitch));
    }
    if (!blockSelectorOpen) selectorMode = "switch";
    const contextOnly = selectorMode === "context";
    selector = root.createDiv({ cls: "sb-block-selector" });
    selector.hidden = !!state.mainLeaf && !blockSelectorOpen;
    selector.createEl("h3", { text: contextOnly ? "Add context" : "Select time block" });
    selector.createEl("p", { text: contextOnly
      ? "The context runs alongside the current block, which keeps running."
      : "The current block stays active until you choose its replacement. Contexts run alongside it.", cls: "sb-muted" });
    selector.appendChild(button("Cancel", () => { blockSelectorOpen = false; selector.hidden = true; }));
    selector.createEl("h4", { text: contextOnly ? "Planned contexts" : "Upcoming / active blocks" });
    if (plan.start < 0) selector.createEl("div", { text: "Add a ## Plan section to the selected note.", cls: "sb-muted" });
    if (plan.revision) selector.createEl("div", { text: `Using plan revision: ${plan.revision.heading}`, cls: "sb-muted" });
    const nowHHMM = SB.hhmm(new Date());
    const modeAllows = x => contextOnly ? x.role === "context" : x.role !== "boundary";
    const selectable = plan.entries.filter(x => modeAllows(x) && !x.superseded && (!hasOccurred(x) || isActive(x)));
    const isPast = e => !isActive(e) && e.start < nowHHMM;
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
          const affected = state.mainChain.findIndex(a => SB.taskBlockIds(a.body).includes(evidence.blockId));
          const descendantBlocked = affected >= 0 && state.mainChain.slice(affected + 1).some(a => !SB.taskBlockIds(a.body).includes(evidence.blockId));
          row.appendChild(button("Done", () => completeTask(text, evidence), evidence.completed || evidence.lineIndex < 0 || descendantBlocked || evidence.hasIncompleteDescendants));
        }
      }
      const blocked = e.role === "main" && switchBlocked(text, e);
      const occurred = new RegExp(`\\^a-${e.id.replace(/^p-/, "")}-\\d+\\b`).test(text);
      const active = [...state.mainChain, ...state.contexts].some(a => actualPlanSlug(a) === e.id.replace(/^p-/, ""));
      const missed = !occurred && !active && e.start < nowHHMM;
      const activeLeafOrContext = active && (e.role === "context" || routineKeyFor(state.mainLeaf || {}) === e.id);
      row.appendChild(button(e.role === "main" && state.mainChain.length ? "Switch here" : missed ? "Start late" : "Start", () => activate(e), blocked || activeLeafOrContext));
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
      selector.createEl("h4", { text: contextOnly ? "Ended contexts" : "Ended blocks" });
      for (const e of endedBlocks) {
        const row = selector.createDiv({ cls: "sb-row" });
        addBodyLabel(row, e.body, await taskEvidences(e.body));
        row.appendChild(button("Restart", () => activate(e), e.role === "main" && switchBlocked(text, e)));
      }
    }
    selector.createEl("h4", { text: contextOnly ? "Unplanned context" : "Unplanned block" });
    const description = selector.createEl("input", { type: "text", placeholder: "Block description", value: "" });
    description.setAttribute("aria-label", "Unplanned block description");
    const tools = selector.createDiv({ cls: "sb-row" });
    const startUnplanned = context => enqueueEmbedded(async () => {
      try {
        if (dailyPath !== renderedPath) throw new Error("The selected daily note changed");
        const body = description.value.trim();
        if (!body) throw new Error("Enter a block description first.");
        if (/[\r\n]/.test(body)) throw new Error("Use a single-line block description.");
        const current = await app.vault.read(file);
        if (!context && SB.actualState(current).mainChain.some(e => runningForRoutineKey(routineKeyFor(e))))
          throw new Error("Pause the routine timer before switching this scheduled block.");
        const id = SB.randomBlockId("a", current);
        blockSelectorOpen = false;
        taskPickerKey = id;
        await write(current, SB.appendActual(current, `- ${SB.hhmm(new Date())}${context ? "-" : ""} ${body} ^${id}`));
      } catch (error) { new Notice(error.message); }
    });
    if (!contextOnly) tools.appendChild(button("Start new block", () => startUnplanned(false), state.mainChain.some(e => runningForRoutineKey(routineKeyFor(e)))));
    tools.appendChild(button("Start new context", () => startUnplanned(true)));
    if (scrollToSelector) { scrollToSelector = false; selector.scrollIntoView?.({ block: "nearest", behavior: "smooth" }); }
  }
  await writeEmbeddedState(embeddedStateSnapshot());
  await render();
} catch (error) {
  dv.el("div", error.stack || error.message, { cls: "sb-error" });
}
})(globalThis.__scheduleRunnerEntry);
