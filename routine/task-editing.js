/* Task editing for the routine runners. */
(function (factory) {
  if (typeof module === "object" && module.exports) module.exports = factory;
  return factory;
})(function (dependencies) {
  "use strict";
  const { requireCore } = dependencies;

  function model(content, rootLine, focusLine = rootLine, defaultEstimateMs) {
    const core = requireCore();
    const parsed = core.parseRoutineText(content, defaultEstimateMs);
    const sourceRoot = core.taskAtLine(parsed, rootLine);
    if (!sourceRoot) return null;
    const allowed = new Set(core.flatten([sourceRoot]).map(node => node.id));
    let focus = parsed.tasks.find(node => node.line === focusLine && allowed.has(node.id)) || sourceRoot;
    const map = new Map(parsed.tasks.map(node => [node.id, node]));
    const path = core.taskPath(focus, map).filter(node => allowed.has(node.id));
    const descendants = core.flatten(sourceRoot.children);
    return {
      root: sourceRoot,
      focus,
      path,
      children: focus.children,
      leaves: core.flatten([sourceRoot]).filter(node => core.isRunnableLeaf(node) && !node.checked),
      hasIncompleteDescendants: descendants.some(node => node.checkable !== false && !node.checked),
      complete: core.flatten([sourceRoot]).filter(node => node.checkable !== false && node.checked).length,
      total: core.flatten([sourceRoot]).filter(node => node.checkable !== false).length,
    };
  }

  function multiRootModel(content, rootLines, defaultEstimateMs) {
    const core = requireCore();
    const parsed = core.parseRoutineText(content, defaultEstimateMs);
    const roots = [...new Set(rootLines || [])].map(line => core.taskAtLine(parsed, line)).filter(Boolean);
    if (!roots.length) return null;
    if (roots.length === 1) return model(content, roots[0].line, roots[0].line, defaultEstimateMs);
    const root = { id: "__linked_roots__", parentId: null, line: -1, raw: "", display: "Linked tasks", checkable: false, checked: false, selected: true, children: roots };
    roots.forEach(task => { task.parentId = root.id; });
    const all = core.flatten([root]), descendants = core.flatten(root.children);
    return {
      root, focus: root, path: [root], children: root.children,
      leaves: all.filter(node => core.isRunnableLeaf(node) && !node.checked),
      hasIncompleteDescendants: descendants.some(node => node.checkable !== false && !node.checked),
      complete: all.filter(node => node.checkable !== false && node.checked).length,
      total: all.filter(node => node.checkable !== false).length,
    };
  }

  const sessionModel = options => options.rootLines?.length
    ? multiRootModel(options.content, options.rootLines, options.defaultEstimateMs)
    : model(options.content, options.rootLine, options.rootLine, options.defaultEstimateMs);

  function replacementForTask(rawLine, replacementFromTasksPlugin = null, status = null) {
    const core = requireCore();
    if (!rawLine?.match(core.TASK_LINE_RE)) throw new Error("Referenced line is no longer a task");
    if (replacementFromTasksPlugin && status === null) return replacementFromTasksPlugin;
    const symbol = status?.symbol ?? "x";
    return rawLine.replace(core.TASK_LINE_RE, (m, p1, p2, p3, p4) => `${p1}${symbol}${p3}${p4}`);
  }

  function localLifecycleParts(instant = new Date()) {
    const pad = value => String(value).padStart(2, "0");
    const offsetMinutes = -instant.getTimezoneOffset();
    const offset = offsetMinutes === 0 ? "Z"
      : `${offsetMinutes < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(offsetMinutes) / 60))}:${pad(Math.abs(offsetMinutes) % 60)}`;
    return {
      date: `${instant.getFullYear()}-${pad(instant.getMonth() + 1)}-${pad(instant.getDate())}`,
      time: `${pad(instant.getHours())}:${pad(instant.getMinutes())}:${pad(instant.getSeconds())}${offset}`,
    };
  }

  function stampLifecycleTime(line, type, time) {
    const dateEmoji = type === "DONE" ? "✅" : type === "CANCELLED" ? "❌" : null;
    const withoutStale = String(line).replace(/\s*🕐\uFE0F?\s*\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})/gu, "");
    if (!dateEmoji || !new RegExp(`${dateEmoji}\\uFE0F?\\s*\\d{4}-\\d{2}-\\d{2}`, "u").test(withoutStale)) return withoutStale;
    return requireCore().insertBeforeTasksMetadata(withoutStale, `🕐 ${time}`);
  }

  async function completeTaskTransaction(app, file, content, line, status = null, result = null, instant = new Date()) {
    const lines = content.split(/\r?\n/);
    const rawLine = lines[line];
    const api = app.plugins?.plugins?.["obsidian-tasks-plugin"]?.apiV1;
    const terminal = !status || ["DONE", "CANCELLED", "NON_TASK"].includes(status.type);
    const transformed = terminal && typeof api?.executeToggleTaskDoneCommand === "function"
      ? api.executeToggleTaskDoneCommand(rawLine, file.path)
      : null;
    let replacement = replacementForTask(rawLine, transformed, status);
    if (status && terminal) {
      let settings = null;
      try { settings = await app.plugins?.plugins?.["obsidian-tasks-plugin"]?.loadData?.(); } catch (_) {}
      const { date } = localLifecycleParts(instant);
      replacement = replacement.split("\n").map(value => {
        const match = value.match(requireCore().TASK_LINE_RE);
        if (!match || match[2] === " ") return value;
        let changed = value.replace(requireCore().TASK_LINE_RE, (m, p1, p2, p3, p4) => `${p1}${status.symbol}${p3}${p4}`)
          .replace(/\s+[✅❌]\s*\d{4}-\d{2}-\d{2}/gu, "").replace(/\s+$/, "");
        if (status.type === "DONE" && settings?.setDoneDate !== false) changed += ` ✅ ${date}`;
        if (status.type === "CANCELLED" && settings?.setCancelledDate !== false) changed += ` ❌ ${date}`;
        return changed;
      }).join("\n");
    }
    const lifecycleType = status?.type || "DONE";
    const { time } = localLifecycleParts(instant);
    replacement = replacement.split("\n").map(value => stampLifecycleTime(value, lifecycleType, time)).join("\n");
    if (result) {
      const label = result.goalCount != null
        ? `🏁 ${requireCore().formatDuration(result.elapsedMs)} 🥅 ${result.count || 0}`
        : `🏁 ${requireCore().formatDuration(result.elapsedMs)}`;
      replacement = replacement.split("\n").map(value => {
        const match = value.match(requireCore().TASK_LINE_RE);
        return match && match[2] !== " " ? requireCore().insertBeforeTasksMetadata(value, label) : value;
      }).join("\n");
    }
    lines.splice(line, 1, ...replacement.split("\n"));
    const next = lines.join("\n");
    await app.vault.modify(file, next);
    return { content: next, undo: { start: line, beforeLines: [rawLine], afterLines: replacement.split("\n") } };
  }

  async function completeTask(app, file, content, line, status = null, result = null) {
    return (await completeTaskTransaction(app, file, content, line, status, result)).content;
  }

  function undoReplacements(content, tokens) {
    let lines = String(content).split(/\r?\n/);
    for (const token of [...tokens].reverse()) {
      const after = token?.afterLines || [], before = token?.beforeLines || [];
      const matches = [];
      for (let i = 0; i <= lines.length - after.length; i++) {
        if (after.every((value, offset) => lines[i + offset] === value)) matches.push(i);
      }
      if (matches.length !== 1) return { ok: false, reason: matches.length ? "completed text is ambiguous" : "completed text was edited" };
      let at = Number(token?.start);
      if (!Number.isInteger(at) || !after.every((value, offset) => lines[at + offset] === value)) {
        at = matches[0];
      }
      lines.splice(at, after.length, ...before);
    }
    return { ok: true, content: lines.join("\n") };
  }

  async function undoCompletionTransactions(app, file, content, tokens) {
    const result = undoReplacements(content, tokens);
    if (!result.ok) throw new Error(`Could not rewind: ${result.reason}. No changes were made.`);
    await app.vault.modify(file, result.content);
    return result.content;
  }

  async function saveTaskComment(app, file, task, comment) {
    const content = await app.vault.read(file);
    const lines = content.split("\n");
    let line = task.line;
    if (lines[line] !== task.sourceLine) {
      const matches = lines.flatMap((value, index) => value === task.sourceLine ? [index] : []);
      if (matches.length !== 1) throw new Error("Task changed or is ambiguous. Reload the routine before saving a comment.");
      line = matches[0];
    }
    const replacement = requireCore().withTaskComment(lines[line], comment);
    lines[line] = replacement;
    await app.vault.modify(file, lines.join("\n"));
    return { line, sourceLine: replacement, comment: requireCore().taskCommentParts(replacement.match(requireCore().TASK_LINE_RE)[4]).comment };
  }

  function locateTask(content, task) {
    const core = requireCore(), parsed = core.parseRoutineText(content);
    let found = parsed.tasks.find(node => node.line === task.line && node.sourceLine === task.sourceLine);
    if (found) return { parsed, task: found };
    const matches = parsed.tasks.filter(node => node.sourceLine === task.sourceLine);
    if (matches.length !== 1) throw new Error(matches.length ? "Task is ambiguous; reload before editing the tree." : "Task changed; reload before editing the tree.");
    return { parsed, task: matches[0] };
  }

  function subtreeEnd(tasks, task, lines) {
    const next = tasks.find(node => node.line > task.line && node.indent <= task.indent);
    let end = next ? next.line : lines.length;
    for (let index = task.line + 1; index < end; index++) {
      if (/^#{1,6}\s/.test(lines[index])) { end = index; break; }
      if (lines[index].trim() && !lines[index].match(requireCore().TASK_LINE_RE)) {
        const indent = (lines[index].match(/^[ \t]*/) || [""])[0].replace(/\t/g, "    ").length;
        if (indent <= task.indent) { end = index > task.line + 1 && !lines[index - 1].trim() ? index - 1 : index; break; }
      }
    }
    return end;
  }

  async function moveTask(app, file, task, delta) {
    const content = await app.vault.read(file), lines = content.split(/\r?\n/);
    const { parsed, task: source } = locateTask(content, task);
    const siblings = parsed.tasks.filter(node => node.parentId === source.parentId);
    const index = siblings.findIndex(node => node.id === source.id), targetIndex = index + delta;
    if (index < 0 || targetIndex < 0 || targetIndex >= siblings.length) throw new Error("Task cannot move in that direction.");
    const first = delta < 0 ? siblings[targetIndex] : source;
    const second = delta < 0 ? source : siblings[targetIndex];
    const firstEnd = subtreeEnd(parsed.tasks, first, lines);
    const secondEnd = subtreeEnd(parsed.tasks, second, lines);
    if (firstEnd !== second.line) throw new Error("Only adjacent sibling task blocks can be moved safely.");
    lines.splice(first.line, secondEnd - first.line,
      ...lines.slice(second.line, secondEnd), ...lines.slice(first.line, firstEnd));
    const next = lines.join("\n");
    await app.vault.modify(file, next);
    const offset = delta < 0 ? first.line - source.line : secondEnd - second.line;
    requireCore().flatten([task]).forEach(node => { node.line += offset; });
    return next;
  }

  async function addTaskAfter(app, file, task, description, forceChild = false) {
    const name = String(description).replace(/[\r\n]+/g, " ").trim();
    if (!name) throw new Error("Enter a task description.");
    const content = await app.vault.read(file), lines = content.split(/\r?\n/);
    const { parsed, task: source } = locateTask(content, task);
    const asChild = forceChild;
    const indent = asChild ? source.indent + 2 : source.indent;
    const insertion = subtreeEnd(parsed.tasks, source, lines);
    const raw = `${" ".repeat(indent)}- [ ] ${name}`;
    lines.splice(insertion, 0, raw);
    const next = lines.join("\n");
    await app.vault.modify(file, next);
    const added = requireCore().parseRoutineText(next).tasks.find(node => node.line === insertion);
    return { content: next, task: added };
  }

  async function updateTaskEstimate(app, file, task, estimateMs) {
    const content = await app.vault.read(file), lines = content.split(/\r?\n/);
    const { task: source } = locateTask(content, task), core = requireCore();
    const match = lines[source.line].match(core.TASK_LINE_RE);
    if (!match) throw new Error("Referenced line is no longer a task.");
    const duration = core.formatDuration(Math.max(0, estimateMs));
    const description = core.TIME_GOAL_RE.test(match[4])
      ? match[4].replace(core.TIME_GOAL_RE, `⏱️ ${duration}`)
      : core.insertBeforeTasksMetadata(match[4], `⏱️ ${duration}`);
    lines[source.line] = `${match[1]}${match[2]}${match[3]}${description}`;
    const next = lines.join("\n");
    await app.vault.modify(file, next);
    return { content: next, line: source.line, sourceLine: lines[source.line], estimateMs: Math.max(0, estimateMs) };
  }

  async function checkTask(app, file, task, status = null, instant = new Date()) {
    const content = await app.vault.read(file);
    const { task: source } = locateTask(content, task);
    // A tree checkbox is a direct status edit, not a recurrence command, but
    // terminal statuses still use the same configured date/time handling as Done.
    const selectedStatus = status || { symbol: "x", name: "Done", type: "DONE" };
    const transaction = await completeTaskTransaction(app, file, content, source.line, selectedStatus, null, instant);
    return { content: transaction.content, line: source.line, sourceLine: transaction.undo.afterLines[0],
      checked: selectedStatus.symbol !== " ", undo: transaction.undo };
  }

  async function deleteTask(app, file, task) {
    const content = await app.vault.read(file), lines = content.split(/\r?\n/);
    const { parsed, task: source } = locateTask(content, task);
    const end = subtreeEnd(parsed.tasks, source, lines);
    lines.splice(source.line, end - source.line);
    const next = lines.join("\n");
    await app.vault.modify(file, next);
    return { content: next, start: source.line, count: end - source.line };
  }

  return {
    model, multiRootModel, sessionModel, replacementForTask, localLifecycleParts,
    stampLifecycleTime, completeTaskTransaction, completeTask, undoReplacements,
    undoCompletionTransactions, saveTaskComment, moveTask, addTaskAfter, updateTaskEstimate,
    checkTask, deleteTask,
  };
})
