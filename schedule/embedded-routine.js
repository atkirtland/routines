/* Scheduled task links, embedded sessions, and task selection. */
export default async function ({
  SB, RR, RRE, viewState, STATE_PATH, app, moment, Notice, button, watch, onTaskRefresh,
  refreshTasks, render, selectDailyNote, readNextDay, updateRoutineControls, write,
}) {
  const taskEvidence = async link => {
    // An empty link path is Obsidian's current-note shorthand: [[#^block-id]].
    const target = link.path
      ? app.metadataCache.getFirstLinkpathDest(link.path, viewState.dailyPath)
      : viewState.file || app.vault.getAbstractFileByPath(viewState.dailyPath);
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
      if (typeof saved.selectedDate === "string" && moment(saved.selectedDate, "YYYY-MM-DD", true).isValid()) viewState.selectedDate = saved.selectedDate;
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
    selectedDate: viewState.selectedDate,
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
      if (evidence.target.path === viewState.dailyPath && !viewState.syncDailyText(await app.vault.read(viewState.file))) {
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
    panel.hidden = forPlan || (viewState.taskPickerKey !== entry.id && (current.length > 0 || viewState.closedTaskPickers.has(entry.id)));
    let loaded = false;
    const open = async (remember = true) => {
      panel.hidden = false;
      if (!forPlan && remember) viewState.taskPickerKey = entry.id;
      if (!forPlan) viewState.closedTaskPickers.delete(entry.id);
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
      const pickerPath = viewState.dailyPath;
      controls.appendChild(button("Use selected tasks", () => enqueueEmbedded(async () => {
        try {
          if (viewState.dailyPath !== pickerPath) throw new Error("The selected daily note changed");
          let before = await app.vault.read(viewState.file);
          const nextDay = await readNextDay(viewState.selectedDate);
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
            links.push(path === viewState.file.path ? `[[#^${id}]]` : `[[${path}#^${id}|^${id}]]`);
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
          before = await app.vault.read(viewState.file);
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
                const target = item.path ? app.metadataCache.getFirstLinkpathDest(item.path, viewState.dailyPath) : viewState.file;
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
            viewState.taskPickerKey = null;
            viewState.closedTaskPickers.add(entry.id);
            saveEmbeddedState();
          }
          const after = lines.join(before.includes("\r\n") ? "\r\n" : "\n");
          if (after !== before) await write(before, after);
          else panel.hidden = true;
        } catch (error) { new Notice(error.message); }
      })));
      controls.appendChild(button("Cancel", () => {
        if (!forPlan) { viewState.taskPickerKey = null; viewState.closedTaskPickers.add(entry.id); }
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
  return {
    taskEvidences, embeddedCoordinator, embeddedRuns, enqueueEmbedded, embeddedStateSnapshot,
    writeEmbeddedState, saveEmbeddedState, addEmbeddedRoutine, addTaskPicker, completeTask,
  };
}
