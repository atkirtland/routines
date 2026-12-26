/* Run view for the routine runners. */
(function (factory) {
  if (typeof module === "object" && module.exports) module.exports = factory;
  return factory;
})(function (dependencies) {
  "use strict";
  const {
    requireCore, crossedPlannedDuration, notifyDurationEnd, primeDurationSound, renderBreadcrumbs,
    setRunnerMode, showStatusMenu, toggleRunnerPause, confirmRewind, createRunState, enabledLeaves,
    openSelectionTree, renderSelection, rewindTitle, runnerTotals, sessionElapsedTotal,
    sessionModel, subtreeElapsedTotal, taskKey,
  } = dependencies;

  function renderRunCard(container, options) {
    const core = requireCore();
    const task = options.task;
    const session = options.session;
    const timing = options.timing || {};
    if (timing.mode !== "break") setRunnerMode(timing, session.startedAt == null ? "unassigned" : "task", Date.now(), options.taskKey);
    const header = container.createDiv({ cls: "rr-header rr-embedded-header" });
    header.createDiv({ cls: "rr-progress-label", text: options.progressLabel });
    const stop = header.createEl("button", { cls: "rr-btn-stop", text: "Stop" });
    stop.addEventListener("click", () => options.onStop?.());
    const runnerPause = header.createEl("button", { cls: "rr-btn", text: timing.mode === "break" ? "Resume runner" : "Pause runner" });
    runnerPause.addEventListener("click", () => {
      toggleRunnerPause(timing, session);
      options.onStateChange?.();
      dispose();
      options.onRefresh?.();
    });
    header.createDiv({ cls: "rr-est", text: timing.mode === "break" ? "On a break — runner paused" : "" });

    const card = container.createDiv({ cls: "rr-card" });
    const crumbs = card.createDiv({ cls: "rr-task-text rr-embedded-crumbs" });
    let closeComment = () => {};
    const openComment = (anchor, node) => {
      closeComment();
      const menu = document.body.createDiv({ cls: "rr-status-menu" });
      menu.createDiv({ cls: "rr-est", text: node.display });
      const row = menu.createDiv({ cls: "rr-tools-row" });
      const input = row.createEl("input", { cls: "rr-input", attr: { type: "text", placeholder: "Task comment…", "aria-label": "Task comment" } });
      input.value = node.comment || "";
      const save = row.createEl("button", { cls: "rr-tool-btn", text: "Save comment" });
      const cancel = row.createEl("button", { cls: "rr-tool-btn", text: "Close" });
      const feedback = menu.createDiv({ cls: "rr-est", attr: { role: "status" } });
      const outside = event => { if (!menu.contains(event.target)) closeComment(); };
      const escape = event => { if (event.key === "Escape") { event.preventDefault(); closeComment(); } };
      closeComment = () => {
        menu.remove();
        document.removeEventListener("pointerdown", outside, true);
        document.removeEventListener("keydown", escape, true);
      };
      document.addEventListener("pointerdown", outside, true);
      document.addEventListener("keydown", escape, true);
      cancel.addEventListener("click", () => closeComment());
      const rect = anchor.getBoundingClientRect();
      menu.style.width = "min(360px, calc(100vw - 16px))";
      const box = menu.getBoundingClientRect();
      menu.style.left = `${Math.max(4, Math.min(rect.left, innerWidth - box.width - 4))}px`;
      menu.style.top = `${Math.max(4, Math.min(rect.bottom + 6, innerHeight - box.height - 4))}px`;
      input.focus();
      save.addEventListener("click", async () => {
        save.disabled = true;
        try { await options.onComment(node, input.value); feedback.textContent = "Comment saved"; }
        catch (error) { feedback.textContent = `Comment not saved: ${error.message}`; }
        finally { save.disabled = false; }
      });
      input.addEventListener("keydown", event => {
        if (event.key === "Enter") { event.preventDefault(); save.click(); }
        event.stopPropagation();
      });
    };
    renderBreadcrumbs(crumbs, options.path, task.line, (_line, node) => { if (timing.mode !== "break") options.onFocus?.(node); }, false, options.onComment ? openComment : null);
    card.createDiv({ cls: "rr-est", text: `Estimated: ${core.formatDuration(task.estimateMs)}` });
    const changed = () => options.onStateChange?.();
    if (task.goalCount != null) {
      const row = card.createDiv({ cls: "rr-count-row" });
      const minus = row.createEl("button", { cls: "rr-btn rr-count-btn", text: "−" });
      const value = row.createSpan({ cls: "rr-count-value", text: String(session.count || 0) });
      row.createSpan({ cls: "rr-count-sep", text: "/" });
      row.createSpan({ cls: "rr-count-goal", text: String(task.goalCount) });
      const plus = row.createEl("button", { cls: "rr-btn rr-count-btn", text: "+" });
      const setCount = number => { session.count = Math.max(0, number); value.textContent = String(session.count); changed(); };
      minus.addEventListener("click", () => setCount((session.count || 0) - 1));
      plus.addEventListener("click", () => setCount((session.count || 0) + 1));
      value.addEventListener("click", () => {
        const input = document.createElement("input"); input.type = "number"; input.className = "rr-count-input"; input.value = String(session.count || 0);
        value.replaceWith(input); input.focus(); input.select();
        const commit = () => { setCount(Number.parseInt(input.value, 10) || 0); input.replaceWith(value); };
        input.addEventListener("blur", commit);
        input.addEventListener("keydown", event => { if (event.key === "Enter") input.blur(); if (event.key === "Escape") { input.value = String(session.count || 0); input.blur(); } });
      });
    }
    // Preparing Web Audio during the click that starts a routine avoids browser
    // autoplay restrictions when the chime is needed later without a gesture.
    primeDurationSound();
    card.addEventListener("pointerdown", primeDurationSound, { once: true });
    const timerRow = card.createDiv({ cls: "rr-timer-row" });
    const timer = timerRow.createDiv({ cls: "rr-timer", text: "0:00" });
    const bar = card.createDiv({ cls: "rr-bar" });
    const fill = bar.createDiv({ cls: "rr-bar-fill" });
    let previousElapsed = core.elapsedForSession(session);
    const repaint = () => {
      const elapsed = core.elapsedForSession(session);
      const remaining = task.estimateMs - elapsed;
      if (crossedPlannedDuration(previousElapsed, elapsed, task.estimateMs)) {
        (options.onDurationEnd || notifyDurationEnd)(task);
      }
      previousElapsed = elapsed;
      timer.textContent = core.formatDuration(options.countDown === false ? elapsed : remaining);
      const overdue = remaining < 0;
      fill.style.width = `${task.estimateMs ? Math.min(100, elapsed / task.estimateMs * 100) : 0}%`;
      timer.classList.toggle("rr-overdue", overdue); fill.classList.toggle("rr-overdue", overdue);
    };
    repaint();
    const interval = setInterval(repaint, options.redrawIntervalMs || 1000);
    let wakeLock = null, disposed = false;
    if (timing.mode !== "break" && typeof navigator !== "undefined" && "wakeLock" in navigator) navigator.wakeLock.request("screen").then(lock => { if (disposed) lock.release().catch(() => {}); else wakeLock = lock; }).catch(() => {});
    const dispose = () => { if (disposed) return; disposed = true; closeComment(); clearInterval(interval); wakeLock?.release().catch(() => {}); wakeLock = null; };
    const buttons = card.createDiv({ cls: "rr-btn-row" });
    const pause = buttons.createEl("button", { cls: "rr-btn", text: session.startedAt == null ? "Resume" : "Pause" });
    pause.disabled = timing.mode === "break";
    pause.title = "Pause only this task; runner time continues as unassigned time";
    pause.addEventListener("click", () => { options.onPause?.(); setRunnerMode(timing, session.startedAt == null ? "unassigned" : "task", Date.now(), options.taskKey); pause.textContent = session.startedAt == null ? "Resume" : "Pause"; repaint(); changed(); });
    const skip = buttons.createEl("button", { cls: "rr-btn", text: "Skip" });
    skip.addEventListener("click", () => { dispose(); options.onSkip?.(); });
    const done = buttons.createEl("button", { cls: "rr-btn rr-btn-primary", text: "Done" });
    skip.disabled = done.disabled = timing.mode === "break";
    const finish = status => { done.disabled = true; Promise.resolve(options.onDone?.(status)).catch(error => { done.disabled = false; throw error; }); };
    done.addEventListener("click", () => finish(null));
    done.title = "Right-click to choose a Tasks status";
    done.addEventListener("contextmenu", event => { event.preventDefault(); if (timing.mode !== "break") showStatusMenu(options.app, done, finish); });
    return { dispose, repaint };
  }

  function renderSummary(container, summary, options = {}) {
    container.createDiv({ cls: "rr-header" }).createEl("h3", { text: "Routine complete 🎉" });
    container.createDiv({ cls: "rr-embedded-progress", text: `${summary.elapsedMs != null ? `${requireCore().formatDuration(summary.elapsedMs)} total · ` : ""}${summary.processedCount} of ${summary.totalLeafCount} leaf tasks processed · ${summary.completedCount} completed` });
    if (summary.unassignedMs != null) container.createDiv({ cls: "rr-est", text: `${requireCore().formatDuration(summary.unassignedMs)} unassigned · breaks excluded` });
    if (options.actionLabel) {
      const action = container.createEl("button", { cls: "rr-btn rr-btn-primary", text: options.actionLabel });
      action.addEventListener("click", options.onAction);
    }
  }

  function renderRunner(container, options) {
    const core = requireCore();
    const state = options.state || createRunState();
    const current = sessionModel(options);
    container.empty?.();
    if (!current) {
      container.createDiv({ cls: "rr-embedded-error", text: "Referenced task no longer exists." });
      return { model: null, dispose() {} };
    }
    const runRoots = state.runTree?.length ? state.runTree : [current.root];
    const all = core.flatten(runRoots);
    const map = new Map(all.map(node => [node.id, node]));
    const keyOf = node => node._runKey || taskKey(node, map);
    const byKey = new Map(all.map(node => [keyOf(node), node]));
    const retired = new Set(state.retired || []);
    // The note is authoritative for completion: a task checked there (in an
    // earlier run, by hand, or by Done before a reload) counts as processed.
    const fileAll = core.flatten([current.root]);
    const fileMap = new Map(fileAll.map(node => [node.id, node]));
    const checkedInFile = new Set(fileAll.filter(node => node.checked).map(node => taskKey(node, fileMap)));
    const isDone = node => node.checked || retired.has(keyOf(node)) || checkedInFile.has(keyOf(node));
    const orderIndex = new Map((state.order || []).map((key, index) => [key, index]));
    const leaves = all.filter(node => core.isRunnableLeaf(node) && !isDone(node))
      .sort((a, b) => (orderIndex.get(keyOf(a)) ?? Number.MAX_SAFE_INTEGER) - (orderIndex.get(keyOf(b)) ?? Number.MAX_SAFE_INTEGER));
    // A parent is offered once every child branch has been handled in this
    // run: checked, skipped (retired), or never part of the run at all.
    const handledInRun = node => {
      const runNode = byKey.get(taskKey(node, fileMap));
      return node.checked || !runNode || retired.has(keyOf(runNode));
    };
    const readyParents = core.readyParents(fileAll.filter(node => !node.parentId), handledInRun,
      node => byKey.has(taskKey(node, fileMap)))
      .map(node => byKey.get(taskKey(node, fileMap)))
      .filter(node => node && !retired.has(keyOf(node)));
    let activeLeaf = byKey.get(state.activeLeafKey);
    const activeIsReadyParent = activeLeaf?.children.length && readyParents.includes(activeLeaf);
    if (!activeLeaf || isDone(activeLeaf) || (activeLeaf.children.length && !activeIsReadyParent)) activeLeaf = readyParents[0] || leaves[0] || null;
    if (!activeLeaf) {
      container.createDiv({ cls: "rr-embedded-done", text: "Routine complete 🎉" });
      container.createDiv({ cls: "rr-embedded-progress", text: `${state.processedCount || 0} processed; ${state.completedCount || 0} completed.` });
      return { model: current, dispose() {} };
    }
    state.activeLeafKey = keyOf(activeLeaf);
    let focus = byKey.get(state.focusKey);
    const activePath = core.taskPath(activeLeaf, map);
    if (!focus || !activePath.some(node => node.id === focus.id)) focus = activeLeaf;
    state.focusKey = keyOf(focus);

    const settle = (session, now = Date.now()) => {
      if (session?.startedAt != null) {
        session.elapsedBeforeStartMs = (Number(session.elapsedBeforeStartMs) || 0) + Math.max(0, now - Number(session.startedAt));
        session.startedAt = null;
      }
    };
    const session = state.sessions[state.focusKey] || (state.sessions[state.focusKey] = {
      elapsedBeforeStartMs: 0, startedAt: state.timing?.mode === "break" ? null : Date.now(), count: 0,
    });
    const advance = () => {
      settle(session);
      const affected = core.flatten([focus]).filter(node => core.isRunnableLeaf(node) && !retired.has(keyOf(node))).length;
      const retiredKeys = core.flatten([focus]).map(keyOf); retiredKeys.forEach(key => retired.add(key));
      state.actionHistory = [...(state.actionHistory || []), { key: keyOf(focus), kind: "skip", retiredKeys, affected }];
      state.retired = [...retired]; state.focusKey = null; state.activeLeafKey = null;
      state.processedCount = (state.processedCount || 0) + affected;
      options.onStateChange?.(state);
      if (options.onRefresh) options.onRefresh(); else renderRunner(container, options);
    };
    const finish = async status => {
      settle(session);
      const affected = core.flatten([focus]).filter(node => core.isRunnableLeaf(node) && !retired.has(keyOf(node))).length;
      state.completedCount = (state.completedCount || 0) + 1;
      state.processedCount = (state.processedCount || 0) + affected;
      core.flatten([focus]).forEach(node => retired.add(keyOf(node)));
      state.retired = [...retired]; options.onStateChange?.(state);
      try {
        const elapsedMs = focus.children.length ? subtreeElapsedTotal(state, focus, keyOf) : core.elapsedForSession(session);
        const undo = await options.onComplete?.(focus.line, { elapsedMs, count: session.count, goalCount: focus.goalCount }, status, keyOf(focus));
        state.actionHistory = [...(state.actionHistory || []), { key: keyOf(focus), kind: "done", retiredKeys: core.flatten([focus]).map(keyOf), affected, undo: undo || null }];
        options.onStateChange?.(state);
        if (options.onRefresh) options.onRefresh(); else renderRunner(container, options);
      } catch (error) {
        state.completedCount--; state.processedCount -= affected;
        core.flatten([focus]).forEach(node => retired.delete(keyOf(node)));
        state.retired = [...retired]; options.onStateChange?.(state);
        throw error;
      }
    };
    const view = renderRunCard(container, {
      app: options.app, task: focus, taskKey: keyOf(focus), session, path: activePath,
      timing: state.timing || (state.timing = { taskMs: sessionElapsedTotal(state) }),
      onRefresh: () => options.onRefresh ? options.onRefresh() : renderRunner(container, options),
      redrawIntervalMs: options.redrawIntervalMs,
      progressLabel: focus.children.length
        ? "All child tasks have a status — mark a status for this parent"
        : `Leaf ${Math.max(1, (state.processedCount || 0) + 1)} of ${state.totalLeafCount || leaves.length}`,
      onStop: () => {
        setRunnerMode(state.timing, "stopped");
        Object.values(state.sessions || {}).forEach(value => settle(value));
        state.screen = "select"; state.focusKey = null; state.activeLeafKey = null;
        options.onStateChange?.(state); options.onStop?.(state);
        if (options.onRefresh) options.onRefresh(); else renderSession(container, options);
      },
      onFocus: node => {
        settle(session); state.focusKey = keyOf(node); options.onStateChange?.(state);
        if (options.onRefresh) options.onRefresh(); else renderRunner(container, options);
      },
      onStateChange: () => options.onStateChange?.(state),
      onPause: () => { if (session.startedAt == null) session.startedAt = Date.now(); else settle(session); },
      onSkip: advance,
      onDone: finish,
      onComment: options.onComment,
    });
    const treeHost = container.createDiv({ cls: "rr-run-tree" });
    const activeKeys = new Set(activePath.map(keyOf));
    const syncTree = () => {
      state.treeOrder = core.flatten(runRoots).map(keyOf);
      state.enabled = Object.fromEntries(core.flatten(runRoots).map(node => [keyOf(node), node.selected !== false]));
      state.totalLeafCount = (state.processedCount || 0) + enabledLeaves(runRoots).filter(node => !retired.has(keyOf(node))).length;
      options.onStateChange?.(state);
    };
    renderSelection(treeHost, {
      app: options.app, state, tasks: runRoots, keyOf, currentKey: state.activeLeafKey, processed: all.filter(isDone).map(keyOf),
      locked: node => activeKeys.has(keyOf(node)), render: () => options.onRefresh ? options.onRefresh() : renderRunner(container, options),
      onChange: syncTree,
      onMove: options.onMove,
      onAdd: options.onAdd,
      onEstimate: options.onEstimate,
      onCheck: async (node, status) => {
        const affected = core.flatten([node]).filter(part => core.isRunnableLeaf(part) && !retired.has(keyOf(part))).length;
        const retiredKeys = core.flatten([node]).map(keyOf);
        const updated = await options.onCheck?.(node, status);
        retiredKeys.forEach(value => retired.add(value));
        state.retired = [...retired];
        state.processedCount = (state.processedCount || 0) + affected;
        state.completedCount = (state.completedCount || 0) + 1;
        state.actionHistory = [...(state.actionHistory || []), { key: keyOf(node), kind: "done", retiredKeys, affected, undo: updated?.undo || null }];
        options.onStateChange?.(state);
        return updated;
      },
      onDelete: options.onDelete,
      addRootAsChild: true,
      onEditError: error => options.onEditError?.(error),
      onReset: () => {
        const initial = JSON.parse(JSON.stringify(state.initialRunTree || []));
        const initialMap = new Map(core.flatten(initial).map(node => [keyOf(node), node]));
        core.flatten(runRoots).forEach(node => { const saved = initialMap.get(keyOf(node)); if (saved && !retired.has(keyOf(node))) node.selected = saved.selected !== false; });
      },
      rewindTitle: (_node, key) => rewindTitle(state.actionHistory, key),
      onRewind: async (_node, key) => {
        const history = state.actionHistory || [], index = history.findIndex(action => action.key === key);
        if (index < 0 || !confirmRewind(history, key)) return;
        const undone = history.slice(index);
        // The host reverts note edits and reports failures; on failure nothing
        // in the run state changes either.
        try { await options.onRewind?.(undone); } catch (error) { console.error(error); return; }
        settle(session);
        const nextRetired = new Set(state.retired || []);
        undone.forEach(action => (action.retiredKeys || []).forEach(value => nextRetired.delete(value)));
        state.retired = [...nextRetired]; state.processedCount = Math.max(0, (state.processedCount || 0) - undone.reduce((sum, action) => sum + (action.affected || 0), 0));
        state.completedCount = Math.max(0, (state.completedCount || 0) - undone.filter(action => action.kind === "done").length);
        const rewindNode = byKey.get(key);
        const rewindLeaf = rewindNode && (core.isRunnableLeaf(rewindNode) ? rewindNode : core.flatten([rewindNode]).find(core.isRunnableLeaf));
        state.actionHistory = history.slice(0, index); state.activeLeafKey = rewindLeaf ? keyOf(rewindLeaf) : key; state.focusKey = key;
        const selected = state.sessions[key] || (state.sessions[key] = { elapsedBeforeStartMs: 0, startedAt: null, count: 0 });
        if (state.timing?.mode !== "break") selected.startedAt = Date.now();
        options.onStateChange?.(state); if (options.onRefresh) options.onRefresh(); else renderRunner(container, options);
      },
    });
    return { model: current, state, dispose: view.dispose };
  }

  function renderSession(container, options) {
    const core = requireCore();
    const state = options.state || createRunState();
    const current = sessionModel(options);
    const notify = () => options.onStateChange?.(state);
    if (!current) {
      container.empty?.();
      container.createDiv({ cls: "rr-embedded-error", text: "The linked root task is missing or is no longer a task. The saved routine was retained." });
      return { model: null, state, dispose() {} };
    }
    const all = core.flatten([current.root]);
    const map = new Map(all.map(node => [node.id, node]));
    const keyOf = node => taskKey(node, map);
    const leaves = all.filter(node => core.isRunnableLeaf(node) && !node.checked);
    const validKeys = new Set(leaves.map(keyOf));
    state.source = options.sourcePath || state.source;
    state.rootBlockId = options.rootBlockId || state.rootBlockId;

    if (!state.screen || state.screen === "select") {
      state.screen = "select";
      state.selected = Array.isArray(state.selected) ? state.selected : [];
      state.order = Array.isArray(state.order) ? state.order : [];
      state.enabled = state.enabled && typeof state.enabled === "object" ? state.enabled : {};
      container.empty?.();
      if (!state.selectionInitialized) {
        const prior = new Set(state.selected);
        all.forEach(node => { state.enabled[keyOf(node)] = node.children.length || !prior.size || prior.has(keyOf(node)); });
        state.selectionInitialized = true;
      }
      state.selected = state.selected.filter(key => validKeys.has(key));
      const order = state.treeOrder?.length ? state.treeOrder : state.order;
      const orderIndex = new Map(order.map((key, index) => [key, index]));
      const sortTree = nodes => {
        nodes.sort((a, b) => (orderIndex.get(keyOf(a)) ?? Number.MAX_SAFE_INTEGER) - (orderIndex.get(keyOf(b)) ?? Number.MAX_SAFE_INTEGER));
        nodes.forEach(node => sortTree(node.children));
      };
      sortTree(current.root.children);
      current.root.selected = state.enabled[keyOf(current.root)] !== false;
      core.flatten(current.root.children).forEach(node => { node.selected = state.enabled[keyOf(node)] !== false; });
      const selectionRoot = openSelectionTree(current.root);
      const selectionTasks = selectionRoot ? [selectionRoot] : [];
      const syncSelection = () => {
        const ordered = core.flatten(selectionTasks);
        ordered.forEach(node => { state.enabled[keyOf(node)] = node.selected !== false; });
        state.treeOrder = ordered.map(keyOf);
        state.selected = enabledLeaves(selectionTasks).map(keyOf).filter(key => validKeys.has(key));
        state.order = core.flatten(selectionTasks).filter(core.isRunnableLeaf).map(keyOf);
        notify();
      };
      syncSelection();
      const header = container.createDiv({ cls: "rr-selection-header" });
      const selectedCount = state.selected.length;
      const start = header.createEl("button", { cls: "rr-btn rr-btn-primary", text: selectedCount ? `Start routine (${selectedCount} leaf task${selectedCount === 1 ? "" : "s"})` : "Select at least one leaf task" });
      const startBlocked = options.canStart === false;
      start.disabled = !selectedCount || startBlocked;
      if (startBlocked && options.startBlockedReason) start.title = options.startBlockedReason;
      const selectionTree = container.createDiv({ cls: "rr-selection-tree" });
      if (options.selectionCollapsible) {
        state.selectionTreeOpen = state.selectionTreeOpen === true;
        selectionTree.hidden = !state.selectionTreeOpen;
        const toggle = header.createEl("button", { cls: "rr-btn", text: state.selectionTreeOpen ? "Hide task tree" : "Show task tree" });
        toggle.setAttribute("aria-expanded", String(state.selectionTreeOpen));
        toggle.addEventListener("click", () => {
          state.selectionTreeOpen = !state.selectionTreeOpen;
          selectionTree.hidden = !state.selectionTreeOpen;
          toggle.textContent = state.selectionTreeOpen ? "Hide task tree" : "Show task tree";
          toggle.setAttribute("aria-expanded", String(state.selectionTreeOpen));
          notify();
        });
      }
      options.renderSelectionActions?.(header);
      start.addEventListener("click", () => {
        if (options.canStart === false) return;
        primeDurationSound();
        syncSelection();
        const selectedKeys = new Set(state.selected);
        const retainSelected = (node, ancestorsEnabled = true) => {
          const enabled = ancestorsEnabled && node.selected !== false;
          if (core.isRunnableLeaf(node)) return enabled && selectedKeys.has(keyOf(node)) ? { ...node, children: [] } : null;
          const children = node.children.map(child => retainSelected(child, enabled)).filter(Boolean);
          return children.length ? { ...node, selected: true, children } : null;
        };
        const selectedRoots = selectionTasks.map(node => retainSelected(node)).filter(Boolean);
        state.retired = [];
        // Starting from the selection screen begins a new run. Do not inherit
        // paused clocks left by a prior run that was stopped back to selection.
        state.sessions = {};
        state.timing = {};
        state.focusKey = null;
        state.activeLeafKey = null;
        state.totalLeafCount = selectedCount;
        core.flatten(selectedRoots).forEach(node => { node._runKey = keyOf(node); });
        state.runTree = JSON.parse(JSON.stringify(selectedRoots));
        state.initialRunTree = JSON.parse(JSON.stringify(selectedRoots));
        state.actionHistory = [];
        state.processedCount = 0; state.completedCount = 0; state.summary = null;
        state.screen = "run"; notify();
        if (options.onRefresh) options.onRefresh(); else renderSession(container, options);
      });
      renderSelection(selectionTree, {
        app: options.app,
        state,
        tasks: selectionTasks,
        render: () => renderSession(container, options),
        onChange: syncSelection,
        onMove: options.onMove,
        onAdd: options.onAdd,
        onEstimate: options.onEstimate,
        onCheck: options.onCheck,
        onDelete: options.onDelete,
        addRootAsChild: true,
        onEditError: error => options.onEditError?.(error),
        onReset: () => {
          core.flatten(selectionTasks).forEach(node => { node.selected = true; });
          state.enabled = {};
        },
      });
      return { model: current, state, dispose() {} };
    }

    const stableRoots = state.runTree?.length ? state.runTree : [current.root];
    const stableLeaves = enabledLeaves(stableRoots);
    const stableKeys = new Set(core.flatten(stableRoots).map(node => node._runKey || keyOf(node)));
    const retiredKeys = new Set(state.retired || []);
    const hasReadyParent = core.readyParents([current.root],
      node => node.checked || !stableKeys.has(keyOf(node)) || retiredKeys.has(keyOf(node)),
      node => stableKeys.has(keyOf(node)) && !retiredKeys.has(keyOf(node))).length > 0;
    if (state.screen === "summary" || (!hasReadyParent && !stableLeaves.some(node => !new Set(state.retired).has(node._runKey || keyOf(node))))) {
      if (!state.summary) {
        if (state.timing) setRunnerMode(state.timing, "stopped");
        state.summary = { ...(state.timing ? runnerTotals(state.timing) : { elapsedMs: sessionElapsedTotal(state) }), processedCount: state.processedCount || 0, completedCount: state.completedCount || 0, totalLeafCount: state.totalLeafCount || 0 };
      }
      state.screen = "summary"; notify();
      container.empty?.();
      renderSummary(container, state.summary, {
        actionLabel: options.summaryActionLabel,
        onAction: options.onSummaryAction,
      });
      options.onFinish?.(state.summary);
      return { model: current, state, dispose() {} };
    }
    return renderRunner(container, options);
  }

  return { renderRunCard, renderSummary, renderRunner, renderSession };
})
