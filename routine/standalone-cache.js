/* Standalone Routine Runner cache persistence, matching, and restoration. */
(function (factory) {
  if (typeof module === "object" && module.exports) module.exports = factory;
  return factory;
})(function (dependencies) {
  "use strict";
  const {
    CACHE_NAME, CACHE_PATH, CACHE_VERSION, Notice, RR, RRE, app, coordinator, state, viewGeneration,
    enqueueAction, isCurrentView, reportDiagnostics, currentSectionLabel, flatten, nodeMap,
    taskPath, enabledLeaves, loadFileData, recomputeTasksForSection, sectionLineRange, render,
  } = dependencies;

  function yamlTools() {
    try { return window.require?.("obsidian") ?? {}; } catch (e) { return {}; }
  }

  function cacheFrontmatter(text, cacheFile) {
    const match = text.match(/^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m);
    const yamlText = match ? match[1] : text.trim();
    if (!yamlText) throw new Error("expected YAML state");
    const { parseYaml } = yamlTools();
    let parsed;
    if (typeof parseYaml === "function") {
      parsed = parseYaml(yamlText);
    } else {
      // `window.require("obsidian")` is unavailable in some Obsidian contexts
      // (notably mobile/restricted WebViews). JSON is valid YAML, so files we
      // write can be parsed directly; ordinary hand-edited YAML comes from
      // Obsidian's own metadata cache.
      try { parsed = JSON.parse(yamlText); } catch (e) {
        parsed = match ? app.metadataCache.getFileCache(cacheFile)?.frontmatter : null;
      }
      if (!parsed) throw new Error("Obsidian has not parsed the YAML frontmatter yet");
    }
    if (!parsed || typeof parsed !== "object") throw new Error("frontmatter must be a mapping");
    if (parsed["routine-runner-state-version"] !== CACHE_VERSION) {
      throw new Error(`unsupported state version ${parsed["routine-runner-state-version"] ?? "(missing)"}`);
    }
    if (parsed.routine !== null && parsed.routine !== undefined && typeof parsed.routine !== "object") {
      throw new Error("routine must be a mapping or null");
    }
    if (parsed.sessions !== undefined && !Array.isArray(parsed.sessions)) throw new Error("sessions must be a list");
    for (const session of parsed.sessions ?? []) {
      if (!session || typeof session !== "object" || typeof session["source-file"] !== "string") throw new Error("each session needs a source-file");
      parseStartedAt(session["started-at"]);
    }
    if (parsed.routine && !Array.isArray(parsed.routine.tasks)) throw new Error("routine.tasks must be a list");
    return { version: CACHE_VERSION, routine: parsed.routine ?? null, sessions: parsed.sessions ?? [] };
  }

  function isoOrNull(ms) {
    return ms == null ? null : new Date(ms).toISOString();
  }

  function parseStartedAt(value) {
    if (value == null || value === "") return null;
    const ms = Date.parse(value);
    if (!Number.isFinite(ms)) throw new Error(`invalid started-at timestamp: ${value}`);
    return ms;
  }

  function taskRecord(task, map = nodeMap()) {
    return {
      id: task.id,
      parent: task.parentId,
      "task-path": taskPath(task, map).map((part) => part.display),
      "source-line": task.sourceLine,
      "line-hint": task.line,
      retired: state.retiredIds.includes(task.id),
      selected: task.selected !== false,
    };
  }

  function sessionRecord(task, session, map = nodeMap()) {
    return {
      "source-file": state.file.path,
      "ancestry-path": taskPath(task, map).map((part) => part.display),
      "source-line": task.sourceLine,
      "line-hint": task.line,
      "elapsed-before-start": Math.max(0, Math.round(session.elapsedBeforeStartMs || 0)),
      "started-at": isoOrNull(session.startedAt),
      ...(task.goalCount != null || session.count ? { count: Math.max(0, session.count || 0) } : {}),
    };
  }

  function mergedSessionLedger() {
    if (!state.file || !state.runTasks.length) return [...state.sessionLedger];
    const map = nodeMap();
    const ids = new Set(Object.keys(state.sessions));
    const ledger = state.sessionLedger.filter((entry) => {
      if (entry["source-file"] !== state.file.path) return true;
      const match = matchTaskRecord(entry, flatten(state.runTasks), map, false);
      return !match || !ids.has(match.id);
    });
    for (const [id, session] of Object.entries(state.sessions)) {
      const task = map.get(id);
      if (task) ledger.push(sessionRecord(task, session, map));
    }
    return ledger;
  }

  function cacheObject() {
    let routine = null;
    if (state.screen === "run" && state.file) {
      const map = nodeMap();
      routine = {
        "source-file": state.file.path,
        section: state.sectionIdx === "" ? null : currentSectionLabel(),
        "section-line-hint": state.sectionIdx === "" ? null : state.headings[Number(state.sectionIdx)]?.line,
        options: { "leave-unchecked": state.leaveUnchecked },
        timing: state.timing,
        progress: {
          "completed-count": state.completedCount,
          "total-leaf-count": state.totalLeafCount,
          "processed-leaf-count": state.processedLeafCount,
        },
        "active-leaf": state.activeLeafId,
        "focused-task": state.focusId,
        "initial-tree-order": state.initialTreeOrder,
        "action-history": state.actionHistory,
        tasks: flatten(state.runTasks).map((task) => taskRecord(task, map)),
      };
    }
    return { "routine-runner-state-version": CACHE_VERSION, routine, sessions: mergedSessionLedger() };
  }

  function serializeCache(value) {
    const { stringifyYaml } = yamlTools();
    // Pretty JSON is also valid YAML. This fallback keeps persistence working
    // where Obsidian's CommonJS exports are intentionally not exposed.
    const yaml = typeof stringifyYaml === "function"
      ? stringifyYaml(value).trimEnd()
      : JSON.stringify(value, null, 2);
    return `${yaml}\n`;
  }

  function queueSave() {
    if (!state.cacheWritable) return Promise.resolve();
    const snapshot = serializeCache(cacheObject());
    const save = coordinator.saveTail.catch(() => {}).then(async () => {
      const existing = app.vault.getAbstractFileByPath(CACHE_PATH);
      if (existing) {
        const current = await app.vault.read(existing);
        if (current !== snapshot) await app.vault.modify(existing, snapshot);
      } else {
        await RRE.ensureCacheFolder(app, CACHE_PATH);
        await app.vault.create(CACHE_PATH, snapshot);
      }
      coordinator.latestWrittenCacheText = snapshot;
      coordinator.initialized = true;
      state.cacheError = null;
    }).catch((error) => {
      state.cacheError = `Could not save ${CACHE_NAME}: ${error.message}`;
      new Notice(state.cacheError, 8000);
      throw error;
    });
    coordinator.saveTail = save;
    return save;
  }

  function scheduleCountSave() {
    if (coordinator.countSaveTimer) clearTimeout(coordinator.countSaveTimer);
    coordinator.countSaveGeneration = viewGeneration;
    coordinator.countSaveTimer = setTimeout(() => {
      coordinator.countSaveTimer = null;
      // State is shared, so a replacement view may safely inherit this debounce.
      enqueueAction(queueSave);
    }, 300);
  }

  async function flushCountSave() {
    if (coordinator.countSaveTimer) {
      clearTimeout(coordinator.countSaveTimer);
      coordinator.countSaveTimer = null;
      await queueSave();
    } else {
      await coordinator.saveTail.catch(() => {});
    }
  }

  function arraysEqual(a, b) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => item === b[i]);
  }

  // Identity is deliberately source-based instead of being written into task lines.
  // Exact text and ancestry dominate; the old line number breaks nearby ties.
  function matchTaskRecord(record, candidates, map, reportAmbiguity = true) {
    const source = record?.["source-line"];
    // Paths cached under older display rules may still carry metadata.
    const path = (record?.["task-path"] ?? record?.["ancestry-path"])?.map(RR.taskDisplay);
    const hint = Number(record?.["line-hint"]);
    const scored = candidates.map((task) => {
      const candidatePath = taskPath(task, map).map((part) => part.display);
      let score = 0;
      if (source === task.sourceLine) score += 100;
      if (arraysEqual(path, candidatePath)) score += 80;
      if (path?.at(-1) === candidatePath.at(-1)) score += 20;
      const distance = Number.isFinite(hint) ? Math.abs(task.line - hint) : 100000;
      if (arraysEqual(path?.slice(0, -1), candidatePath.slice(0, -1))) score += 60;
      if (distance === 0) score += 70;
      else if (distance <= 3) score += 30 - distance * 5;
      return { task, score, distance };
    }).filter((item) => item.score >= 70)
      .sort((a, b) => b.score - a.score || a.distance - b.distance);
    if (!scored.length) return null;
    if (scored.length > 1 && scored[0].score === scored[1].score && scored[0].distance === scored[1].distance) {
      if (reportAmbiguity) return { ambiguous: true };
      return null;
    }
    return scored[0].task;
  }

  function removeSessionsForIds(ids) {
    const remove = new Set(ids);
    for (const id of remove) delete state.sessions[id];
    if (!state.file) return;
    const map = nodeMap();
    state.sessionLedger = state.sessionLedger.filter((entry) => {
      if (entry["source-file"] !== state.file.path) return true;
      const task = matchTaskRecord(entry, flatten(state.runTasks), map, false);
      return !task || !remove.has(task.id);
    });
  }

  function hydrateSessions() {
    state.sessions = {};
    const tasks = flatten(state.runTasks);
    const map = nodeMap();
    const warnings = [];
    for (const entry of state.sessionLedger) {
      if (entry?.["source-file"] !== state.file.path) continue;
      const match = matchTaskRecord(entry, tasks, map);
      if (!match) { warnings.push(`Unmatched cached session near line ${entry?.["line-hint"] ?? "?"}`); continue; }
      if (match.ambiguous) { warnings.push(`Ambiguous cached session near line ${entry?.["line-hint"] ?? "?"}`); continue; }
      if (state.sessions[match.id]) { warnings.push(`Multiple cached sessions matched “${match.display}”`); continue; }
      state.sessions[match.id] = {
        elapsedBeforeStartMs: Math.max(0, Number(entry["elapsed-before-start"]) || 0),
        startedAt: parseStartedAt(entry["started-at"]),
        count: Math.max(0, Number(entry.count) || 0),
      };
    }
    // A malformed/manual edit must not create several live clocks.
    for (const [id, session] of Object.entries(state.sessions)) {
      if (id !== state.focusId && session.startedAt !== null) session.startedAt = null;
    }
    // Unmatched and ambiguous records stay in the ledger. Guessing would risk
    // attaching elapsed time to an unrelated task after source edits.
    reportDiagnostics(warnings);
  }

  function ledgerEntryMatchesRecord(entry, record) {
    return entry?.["source-file"] === state.file?.path
      && (entry["source-line"] === record?.["source-line"]
        || arraysEqual(entry["ancestry-path"], record?.["task-path"]));
  }

  async function restoreRoutine(saved) {
    state.timing = saved.timing || {};
    const file = app.vault.getAbstractFileByPath(saved?.["source-file"] ?? "");
    if (!file) throw new Error(`routine source file not found: ${saved?.["source-file"] ?? "(missing)"}`);
    state.file = file;
    const data = await loadFileData(file);
    state.headings = data.headings;
    state.totalLines = data.totalLines;
    state.allTasks = data.tasks;
    if (saved.section == null) state.sectionIdx = "";
    else {
      const choices = data.headings.map((h, idx) => ({ h, idx })).filter(({ h }) => h.text === saved.section);
      choices.sort((a, b) => Math.abs(a.h.line - Number(saved["section-line-hint"])) - Math.abs(b.h.line - Number(saved["section-line-hint"])));
      state.sectionIdx = choices.length ? String(choices[0].idx) : "";
    }
    recomputeTasksForSection();
    // Include completed source tasks while restoring: processed rows must remain
    // in the stable run tree and may carry reversible completion history.
    const restoreRange = state.sectionIdx === "" ? { start: 0, end: state.totalLines }
      : sectionLineRange(state.headings, state.totalLines, Number(state.sectionIdx));
    const available = state.allTasks.filter(task => task.line >= restoreRange.start && task.line < restoreRange.end);
    const availableMap = new Map(state.allTasks.map(task => [task.id, task]));
    const used = new Set();
    const restored = [];
    const warnings = [];
    let pruned = false;
    for (const record of saved.tasks ?? []) {
      const match = matchTaskRecord(record, available.filter((t) => !used.has(t.id)), availableMap);
      const label = (record?.["task-path"] ?? []).join(" → ") || record?.["source-line"] || "unknown task";
      if (!match) {
        pruned = true;
        if (record?.retired) {
          state.sessionLedger = state.sessionLedger.filter((entry) => !ledgerEntryMatchesRecord(entry, record));
        } else {
          warnings.push(`Missing cached task “${label}” (formerly near line ${record?.["line-hint"] ?? "?"})`);
        }
        continue;
      }
      if (match.ambiguous) { pruned = true; warnings.push(`Removed ambiguous routine task “${label}” (formerly near line ${record?.["line-hint"] ?? "?"})`); continue; }
      used.add(match.id);
      restored.push({ ...match, id: record.id, parentId: record.parent ?? null, selected: record.selected !== false, children: [] });
    }
    const restoredMap = new Map(restored.map((task) => [task.id, task]));
    for (const task of restored) if (task.parentId && restoredMap.has(task.parentId)) restoredMap.get(task.parentId).children.push(task);
    state.runTasks = restored.filter((task) => !task.parentId || !restoredMap.has(task.parentId));
    if (!state.runTasks.length) {
      state.retiredIds = [];
      state.sessions = {};
      state.completedCount = Math.max(0, Number(saved.progress?.["completed-count"]) || 0);
      state.totalLeafCount = Math.max(0, Number(saved.progress?.["total-leaf-count"]) || 0);
      state.processedLeafCount = Math.max(0, Number(saved.progress?.["processed-leaf-count"]) || 0);
      state.screen = "done";
      reportDiagnostics(warnings);
      return true;
    }
    state.retiredIds = (saved.tasks ?? []).filter((task) => task.retired).map((task) => task.id).filter((id) => restoredMap.has(id));
    state.leaveUnchecked = Boolean(saved.options?.["leave-unchecked"]);
    state.completedCount = Math.max(0, Number(saved.progress?.["completed-count"]) || 0);
    state.totalLeafCount = Math.max(0, Number(saved.progress?.["total-leaf-count"]) || enabledLeaves(state.runTasks).length);
    state.processedLeafCount = Math.max(0, Number(saved.progress?.["processed-leaf-count"]) || 0);
    state.actionHistory = Array.isArray(saved["action-history"]) ? saved["action-history"] : [];
    state.initialTreeOrder = Array.isArray(saved["initial-tree-order"]) ? saved["initial-tree-order"] : flatten(state.runTasks).map(task => task.id);
    state.activeLeafId = restoredMap.has(saved["active-leaf"]) ? saved["active-leaf"] : enabledLeaves(state.runTasks).find((t) => !state.retiredIds.includes(t.id))?.id;
    state.focusId = restoredMap.has(saved["focused-task"]) ? saved["focused-task"] : state.activeLeafId;
    if (!state.activeLeafId || !state.focusId) throw new Error("cached routine has no remaining active task");
    state.screen = "run";
    hydrateSessions();
    reportDiagnostics([...coordinator.diagnostics, ...warnings]);
    return pruned;
  }

  async function resetMissingCache() {
    state.sessionLedger = [];
    state.sessions = {};
    state.runTasks = [];
    state.retiredIds = [];
    state.activeLeafId = null;
    state.focusId = null;
    state.index = 0;
    state.completedCount = 0;
    state.totalLeafCount = 0;
    state.processedLeafCount = 0;
    state.actionHistory = [];
    state.initialTreeOrder = [];
    state.cacheError = null;
    state.cacheWritable = true;
    state.screen = "setup";
    coordinator.diagnostics = [];
    coordinator.latestWrittenCacheText = null;
    coordinator.initialized = false;
    render();
    await queueSave();
  }

  async function initializeFromCache() {
    // A source-note-triggered Dataview rerun can arrive while the previous view is
    // between editing the source note and committing its new cache snapshot.
    // Never inspect disk until that complete transaction and its writes settle.
    if (coordinator.countSaveTimer) {
      clearTimeout(coordinator.countSaveTimer);
      coordinator.countSaveTimer = null;
      enqueueAction(queueSave);
    }
    // Recheck the tail identities: an action completing while we await it may
    // have appended a save, and a transferred debounce may append an action.
    while (true) {
      const actionTail = coordinator.actionTail;
      await actionTail.catch(() => {});
      const saveTail = coordinator.saveTail;
      await saveTail.catch(() => {});
      if (actionTail === coordinator.actionTail && saveTail === coordinator.saveTail) break;
    }
    if (!isCurrentView()) return;

    const cacheFile = app.vault.getAbstractFileByPath(CACHE_PATH);
    if (!cacheFile) {
      await resetMissingCache();
      return;
    }
    try {
      const cacheText = await app.vault.read(cacheFile);
      if (!isCurrentView()) return;
      if (!cacheText.trim()) {
        await resetMissingCache();
        return;
      }

      // A source-note edit can rerun Dataview after this cache snapshot was
      // written. The shared state is already newer and fully validated, so
      // reloading identical bytes could reset a timer or replay navigation.
      if (coordinator.initialized && cacheText === coordinator.latestWrittenCacheText) {
        state.cacheError = null;
        state.cacheWritable = true;
        render();
        return;
      }

      const cached = cacheFrontmatter(cacheText, cacheFile);
      state.cacheError = null;
      state.cacheWritable = true;
      coordinator.diagnostics = [];
      state.sessionLedger = cached.sessions;
      if (cached.routine) {
        const routinePruned = await restoreRoutine(cached.routine);
        // Preserve the persisted paused/running state. A non-null started-at
        // naturally accounts for time spent closed; intervals only repaint.
        render();
        // Persist the successfully restored subset once so stale/ambiguous task
        // records do not warn again on every Dataview rerun.
        if (routinePruned) queueSave();
      } else {
        state.screen = "setup";
        state.runTasks = [];
        state.sessions = {};
        render();
      }
      coordinator.initialized = true;
      // A manual/foreign edit must remain distinguishable from our last write.
      coordinator.latestWrittenCacheText = null;
    } catch (error) {
      state.cacheWritable = false;
      state.cacheError = `${CACHE_NAME} was not loaded: ${error.message}. Fix its YAML and rerun this block; it will not be overwritten.`;
      render();
    }
  }

  return {
    queueSave, scheduleCountSave, flushCountSave, removeSessionsForIds, hydrateSessions,
    resetMissingCache, initializeFromCache,
  };
})
