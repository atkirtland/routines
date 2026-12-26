/* Session for the routine runners. */
(function (factory) {
  if (typeof module === "object" && module.exports) module.exports = factory;
  return factory;
})(function (dependencies) {
  "use strict";
  const { requireCore, model, multiRootModel } = dependencies;

  function createRunState() {
    return { focusKey: null, activeLeafKey: null, retired: [], sessions: {}, completedCount: 0, processedCount: 0, runTree: [], initialRunTree: [], actionHistory: [] };
  }

  // The host owns the envelope and storage location.  This deliberately small
  // serializer is shared by standalone and scheduled hosts so a session never
  // acquires host-specific fields (Actual entries, UI nodes, file objects, etc.).
  function serializeSession(state) {
    const clean = JSON.parse(JSON.stringify(state || createRunState()));
    delete clean.intervalId;
    clean.schemaVersion = 2;
    return clean;
  }

  function deserializeSession(value) {
    const fresh = createRunState();
    if (!value || typeof value !== "object") return fresh;
    const state = Object.assign(fresh, JSON.parse(JSON.stringify(value)));
    state.sessions = state.sessions && typeof state.sessions === "object" ? state.sessions : {};
    Object.values(state.sessions).forEach(session => {
      session.elapsedBeforeStartMs = Math.max(0, Number(session.elapsedBeforeStartMs) || 0);
      session.startedAt = session.startedAt == null || !Number.isFinite(Number(session.startedAt)) ? null : Number(session.startedAt);
      session.count = Math.max(0, Number(session.count) || 0);
    });
    state.retired = Array.isArray(state.retired) ? state.retired : [];
    state.selected = Array.isArray(state.selected) ? state.selected : [];
    state.order = Array.isArray(state.order) ? state.order : [];
    state.runTree = Array.isArray(state.runTree) ? state.runTree : [];
    state.initialRunTree = Array.isArray(state.initialRunTree) ? state.initialRunTree : [];
    state.actionHistory = Array.isArray(state.actionHistory) ? state.actionHistory : [];
    // Keys are display paths. Re-normalize any saved under older display rules
    // (which kept metadata such as ➕/🏁/✅) so sessions and history still match.
    const norm = key => key == null ? key : requireCore().normalizeTaskKey(key);
    const sessions = {};
    Object.entries(state.sessions).forEach(([key, session]) => {
      const existing = sessions[norm(key)];
      if (!existing || session.elapsedBeforeStartMs > existing.elapsedBeforeStartMs) sessions[norm(key)] = session;
    });
    state.sessions = sessions;
    ["retired", "selected", "order"].forEach(field => { state[field] = [...new Set(state[field].map(norm))]; });
    if (Array.isArray(state.treeOrder)) state.treeOrder = [...new Set(state.treeOrder.map(norm))];
    if (state.enabled && typeof state.enabled === "object") state.enabled = Object.fromEntries(Object.entries(state.enabled).map(([key, value]) => [norm(key), value]));
    state.focusKey = norm(state.focusKey); state.activeLeafKey = norm(state.activeLeafKey);
    state.actionHistory.forEach(action => { action.key = norm(action.key); action.retiredKeys = (action.retiredKeys || []).map(norm); });
    const normalizeTree = node => {
      node.display = requireCore().taskDisplay(node.display);
      if (node._runKey != null) node._runKey = norm(node._runKey);
      (node.children || []).forEach(normalizeTree);
    };
    state.runTree.forEach(normalizeTree); state.initialRunTree.forEach(normalizeTree);
    if (!state.screen) state.screen = state.activeLeafKey || Object.keys(state.sessions).length ? "run" : "select";
    state.schemaVersion = 2;
    return state;
  }

  function sessionElapsedTotal(state, now = Date.now()) {
    return Object.values(state?.sessions || {}).reduce((sum, session) => sum + requireCore().elapsedForSession(session, now), 0);
  }

  function setRunnerMode(timing, mode, now = Date.now(), unassignedKey = timing.unassignedKey) {
    if (timing.since != null && (timing.mode === "task" || timing.mode === "unassigned")) {
      const field = timing.mode === "task" ? "taskMs" : "unassignedMs";
      const elapsed = Math.max(0, now - timing.since);
      timing[field] = (timing[field] || 0) + elapsed;
      if (timing.mode === "unassigned" && timing.unassignedKey) {
        timing.unassignedByTask = timing.unassignedByTask || {};
        timing.unassignedByTask[timing.unassignedKey] = (timing.unassignedByTask[timing.unassignedKey] || 0) + elapsed;
      }
    }
    timing.mode = mode;
    timing.since = now;
    if (mode === "unassigned") timing.unassignedKey = unassignedKey;
  }

  function runnerTotals(timing, now = Date.now()) {
    const snapshot = { ...timing, unassignedByTask: { ...(timing.unassignedByTask || {}) } };
    setRunnerMode(snapshot, snapshot.mode, now);
    return { elapsedMs: (snapshot.taskMs || 0) + (snapshot.unassignedMs || 0), unassignedMs: snapshot.unassignedMs || 0 };
  }

  function subtreeElapsedTotal(state, node, keyOf, now = Date.now()) {
    const keys = new Set(requireCore().flatten([node]).map(keyOf));
    const taskMs = [...keys].reduce((sum, key) => sum + requireCore().elapsedForSession(state.sessions?.[key], now), 0);
    const timing = { ...(state.timing || {}), unassignedByTask: { ...(state.timing?.unassignedByTask || {}) } };
    if (timing.mode === "unassigned") setRunnerMode(timing, "unassigned", now);
    const unassignedMs = [...keys].reduce((sum, key) => sum + (timing.unassignedByTask?.[key] || 0), 0);
    return taskMs + unassignedMs;
  }

  function toggleRunnerPause(timing, session, now = Date.now()) {
    if (timing.mode === "break") {
      if (timing.resumeTask) session.startedAt = now;
      setRunnerMode(timing, timing.resumeTask ? "task" : "unassigned", now);
    } else {
      timing.resumeTask = session.startedAt != null;
      if (timing.resumeTask) {
        session.elapsedBeforeStartMs = (session.elapsedBeforeStartMs || 0) + Math.max(0, now - session.startedAt);
        session.startedAt = null;
      }
      setRunnerMode(timing, "break", now);
    }
  }

  function runningSession(state) {
    return state?.screen === "run" && Object.values(state.sessions || {}).some(session => session?.startedAt != null);
  }

  function enabledLeaves(tasks) {
    const leaves = [];
    function visit(node, ancestorsEnabled) {
      const enabled = ancestorsEnabled && node.selected !== false;
      if (requireCore().isRunnableLeaf(node)) {
        if (enabled) leaves.push(node);
        return;
      }
      node.children.forEach(child => visit(child, enabled));
    }
    tasks.forEach(node => visit(node, true));
    return leaves;
  }

  // Display paths are readable and survive Tasks metadata changes, but the
  // display alone is not an identity: routines commonly repeat labels such as
  // "work" and "break". Disambiguate only same-named siblings so existing
  // keys for uniquely named tasks remain compatible.
  function taskKey(node, map) {
    const core = requireCore();
    return core.taskPath(node, map).map(part => {
      const siblings = part.parentId ? (map.get(part.parentId)?.children || [])
        : [...map.values()].filter(candidate => !candidate.parentId);
      const matches = siblings.filter(candidate => candidate.display === part.display);
      if (matches.length < 2) return part.display;
      return `${part.display}\u001f${matches.findIndex(candidate => candidate.id === part.id) + 1}`;
    }).join("\u0000");
  }

  // Standalone supplies an open-task tree to the shared selector. Scheduled
  // roots need the same pruning before they reach that selector.
  function openSelectionTree(node) {
    if (!node || (node.checkable !== false && node.checked)) return null;
    const children = node.children.map(openSelectionTree).filter(Boolean);
    if (node.checkable === false && !children.length) return null;
    if (node.children.length && !children.length) return null;
    return { ...node, children };
  }

  // Undo is a rewind: the chosen action and every later one are reverted.
  function rewindTitle(history, key) {
    const index = (history || []).findIndex(action => action.key === key);
    if (index < 0) return null;
    const later = history.length - index - 1;
    return `Undo — reopen this task${later ? ` and undo ${later} later action${later === 1 ? "" : "s"}` : ""}`;
  }

  function confirmRewind(history, key) {
    const index = (history || []).findIndex(action => action.key === key);
    if (index < 0) return false;
    const count = history.length - index;
    if (count <= 1 || typeof confirm !== "function") return true;
    return confirm(`Undo ${count} actions (this task and everything completed or skipped after it)? Completed tasks will be unchecked in the note.`);
  }

  function lineForKey(content, rootLine, key, defaultEstimateMs) {
    const core = requireCore(), current = model(content, rootLine, rootLine, defaultEstimateMs);
    if (!current) return null;
    const all = core.flatten([current.root]), map = new Map(all.map(node => [node.id, node]));
    return all.find(node => taskKey(node, map) === key)?.line ?? null;
  }
  function lineForKeys(content, rootLines, key, defaultEstimateMs) {
    const core = requireCore(), current = multiRootModel(content, rootLines, defaultEstimateMs);
    if (!current) return null;
    const all = core.flatten([current.root]), map = new Map(all.map(node => [node.id, node]));
    return all.find(node => taskKey(node, map) === key)?.line ?? null;
  }

  // Adding linked roots can introduce a synthetic parent or disambiguate names.
  // Move saved keys to their new paths, then extend the queue without restarting clocks.
  function appendSessionTasks(state, content, previousRootLines, rootLines) {
    const core = requireCore();
    const previous = multiRootModel(content, previousRootLines);
    const next = multiRootModel(content, rootLines);
    if (!previous || !next) throw new Error("A selected task no longer exists");
    const oldNodes = core.flatten([previous.root]), nextNodes = core.flatten([next.root]);
    const oldMap = new Map(oldNodes.map(node => [node.id, node]));
    const nextMap = new Map(nextNodes.map(node => [node.id, node]));
    const nextByLine = new Map(nextNodes.filter(node => node.line >= 0).map(node => [node.line, node]));
    const keys = new Map(oldNodes.map(node => [taskKey(node, oldMap),
      node.line >= 0 && nextByLine.has(node.line) ? taskKey(nextByLine.get(node.line), nextMap) : taskKey(node, oldMap)]));
    const remap = key => keys.get(key) ?? key;
    const result = serializeSession(state);
    for (const field of ["focusKey", "activeLeafKey"]) result[field] = remap(result[field]);
    for (const field of ["retired", "selected", "order", "treeOrder"]) {
      if (Array.isArray(result[field])) result[field] = result[field].map(remap);
    }
    for (const field of ["sessions", "enabled"]) {
      if (result[field]) result[field] = Object.fromEntries(Object.entries(result[field]).map(([key, value]) => [remap(key), value]));
    }
    if (result.timing?.unassignedByTask) result.timing.unassignedByTask = Object.fromEntries(
      Object.entries(result.timing.unassignedByTask).map(([key, value]) => [remap(key), value]));
    if (result.timing?.unassignedKey) result.timing.unassignedKey = remap(result.timing.unassignedKey);
    for (const action of result.actionHistory || []) {
      action.key = remap(action.key);
      action.retiredKeys = (action.retiredKeys || []).map(remap);
    }
    const previousLines = new Set(oldNodes.map(node => node.line));
    const addedKeys = new Set(nextNodes.filter(node => node.line >= 0 && !previousLines.has(node.line) && !node.checked)
      .map(node => taskKey(node, nextMap)));
    const extend = roots => {
      const saved = new Map(core.flatten(roots).map(node => [remap(node._runKey), node]));
      const retain = node => {
        const key = taskKey(node, nextMap), prior = saved.get(key);
        const children = node.children.map(retain).filter(Boolean);
        if (!prior && !addedKeys.has(key) && !children.length) return null;
        return { ...node, ...(prior || {}), id: node.id, parentId: node.parentId, line: node.line,
          _runKey: key, children, selected: prior ? prior.selected : true };
      };
      const root = retain(next.root);
      return root ? [root] : [];
    };
    if (result.runTree?.length) {
      result.runTree = extend(result.runTree);
      result.initialRunTree = extend(result.initialRunTree || []);
      result.totalLeafCount = (result.processedCount || 0) + enabledLeaves(result.runTree)
        .filter(node => !new Set(result.retired || []).has(node._runKey)).length;
    }
    if (result.screen === "summary" && addedKeys.size) { result.screen = "select"; result.summary = null; }
    return result;
  }

  return {
    createRunState, serializeSession, deserializeSession, sessionElapsedTotal, setRunnerMode,
    runnerTotals, subtreeElapsedTotal, toggleRunnerPause, runningSession, enabledLeaves, taskKey,
    openSelectionTree, rewindTitle, confirmRewind, lineForKey, lineForKeys, appendSessionTasks,
  };
})
