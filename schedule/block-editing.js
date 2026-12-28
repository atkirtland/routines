/* Schedule Runner block editing. */
export default function (dependencies) {
  "use strict";
  const {
    TIME, DAY_MINUTES, MAX_CLOCK_MINUTE, actualState, actualIntervals, allBlockIds, appendActual,
    categoryConflict, categoryMap, editedBlockBody, hhmm, isSleepEntry, lineEnding, nextOccurrence,
    overnightEnd, parseSection, randomBlockId, randomUniqueId, replaceEntryBody, slug, timeMinutes,
    clockMinute, planIntervals, activeOccurrences, planForOccurrence, occurrenceRoot, taskBlockIds,
  } = dependencies;

  function doneTaskActuals(text, canonicalId, now = new Date()) {
    let result = String(text), state = actualState(result);
    const hasTask = entry => taskBlockIds(entry.body).includes(canonicalId);
    const affectedMain = state.mainChain.map((entry, index) => ({ entry, index })).filter(x => hasTask(x.entry));
    if (affectedMain.some(x => state.mainChain.slice(x.index + 1).some(child => !hasTask(child))))
      throw new Error("Done is unavailable while an affected task block has an active descendant");
    for (const context of state.contexts.filter(hasTask)) {
      result = endBlock(result, context, now);
      state = actualState(result);
    }
    while (state.mainLeaf && hasTask(state.mainLeaf)) {
      result = endBlock(result, state.mainLeaf, now);
      state = actualState(result);
    }
    return result;
  }
  function startBlock(text, plan, now = new Date()) {
    if (!plan?.id) throw new Error("Planned blocks need a block ID");
    const state = actualState(text), time = hhmm(now), occ = nextOccurrence(text, plan.id);
    if (plan.role === "context") return appendActual(text, `- ${time}- ${plan.body} ^a-${slug(plan.id)}-${occ}`);
    const ancestors = []; for (let p = plan; p; p = p.parent) if (p.role === "main") ancestors.unshift(p);
    const actualPlanSlug = e => e.id?.match(/^a-(.+)-\d+$/)?.[1] || null;
    let shared = 0;
    while (shared < state.mainChain.length && shared < ancestors.length && actualPlanSlug(state.mainChain[shared]) === slug(ancestors[shared].id)) shared++;
    if (shared < state.mainChain.length) throw new Error("End the current main leaf before starting another main block");
    if (shared === ancestors.length) throw new Error("This main block is already active");
    let result = text;
    ancestors.slice(shared).forEach((p, offset) => {
      const depth = shared + offset;
      result = appendActual(result, `${"  ".repeat(depth)}- ${time} ${p.body} ^a-${slug(p.id)}-${nextOccurrence(result, p.id)}`);
    });
    return result;
  }
  function switchDepth(text, plan) {
    if (!plan?.id || plan.role !== "main") throw new Error("Select a main block to switch to");
    const chain = actualState(text).mainChain, ancestors = [];
    for (let p = plan; p; p = p.parent) if (p.role === "main") ancestors.unshift(p);
    let shared = 0;
    while (shared < chain.length && shared < ancestors.length && chain[shared].id?.match(/^a-(.+)-\d+$/)?.[1] === slug(ancestors[shared].id)) shared++;
    // Returning to an active ancestor starts a new occurrence of that ancestor.
    return Math.min(shared, ancestors.length - 1);
  }
  function switchBlock(text, plan, now = new Date()) {
    const depth = switchDepth(text, plan), ancestors = [];
    for (let p = plan; p; p = p.parent) if (p.role === "main") ancestors.unshift(p);
    let result = text;
    ancestors.slice(depth).forEach((p, offset) => {
      result = appendActual(result, `${"  ".repeat(depth + offset)}- ${hhmm(now)} ${p.body} ^a-${slug(p.id)}-${nextOccurrence(result, p.id)}`);
    });
    return result;
  }
  function endBlock(text, actual, now = new Date()) {
    const time = typeof now === "string" ? now : hhmm(now), state = actualState(text);
    if (!actual?.id) throw new Error("Actual blocks need a block ID; reopen Schedule Runner to assign one automatically");
    if (actual.role === "main") {
      if (state.mainLeaf?.line !== actual.line) throw new Error("A main parent cannot end while a descendant is active");
      return appendActual(text, `${" ".repeat(actual.indent)}- ${time} — ^${actual.id}-end`);
    }
    const lines = text.split(/\r?\n/), current = lines[actual.line];
    if (!current || actual.end) throw new Error("Context occurrence is not running");
    lines[actual.line] = current.replace(new RegExp(`(${TIME})-`), `$1-${time}`);
    return lines.join(lineEnding(text));
  }

  function editActualTime(text, entryLine, edge, value, newEnd, categoryOf, nextDay) {
    if (!new RegExp(`^${TIME}$`).test(value)) throw new Error("Use a valid UTC HHMM time");
    const state = actualState(text), entry = state.section.entries.find(e => e.line === entryLine);
    if (!entry) throw new Error("Actual entry no longer exists");
    const inferred = nextDay && actualIntervals(text, nextDay).find(item => item.entry.line === entryLine && item.inferredEnd);
    if (inferred && edge === "end") {
      return editActualRanges(text, [{ id: entry.id, start: inferred.start,
        end: overnightEnd(inferred.start, timeMinutes(value)) }], categoryOf, nextDay);
    }
    const lines = state.section.lines.slice();
    if (edge === "end" && entry.role !== "context") throw new Error("Only context entries have editable inline end times");
    if (edge === "start") {
      lines[entry.line] = lines[entry.line].replace(new RegExp(`(${TIME})(?=-|\\s)`), value);
    } else {
      if (!entry.end) throw new Error("End the context before editing its end time");
      lines[entry.line] = lines[entry.line].replace(new RegExp(`(${TIME})-${TIME}`), `$1-${value}`);
    }
    if (newEnd != null) {
      if (edge !== "start" || !entry.end || !new RegExp(`^${TIME}$`).test(newEnd))
        throw new Error("Choose a valid end for a completed block");
      lines[entry.line] = lines[entry.line].replace(new RegExp(`(${TIME})-${TIME}`), `$1-${newEnd}`);
    }
    const result = lines.join(lineEnding(text)), validation = validateActualIntervals(result, categoryOf, new Set([entry.id]), nextDay);
    if (!validation.ok) throw new Error(validation.errors[0]);
    return result;
  }

  function editActualBody(text, entryLine, changes, categoryOf = entry => entry.category, nextDay) {
    const state = actualState(text), entry = state.section.entries.find(e => e.line === entryLine);
    if (!entry || entry.role === "boundary") throw new Error("Actual entry no longer exists");
    const lines = state.section.lines.slice(), original = lines[entry.line];
    const body = editedBlockBody(entry, changes);
    lines[entry.line] = replaceEntryBody(original, entry, body);
    const result = lines.join(lineEnding(text));
    if (JSON.stringify(categoryOf(entry)) !== JSON.stringify(categoryOf({ ...entry, body }))) {
      const validation = validateActualIntervals(result, categoryOf, new Set([entry.id]), nextDay);
      if (!validation.ok) throw new Error(validation.errors[0]);
    }
    return result;
  }

  function editActualRanges(text, changes, categoryOf, nextDay) {
    const before = actualIntervals(text, nextDay);
    const byId = new Map(before.map(item => [item.entry.id, item]));
    const edited = new Set(changes.map(change => change.id));
    const boundaries = new Set(before.filter(item => !edited.has(item.entry.id)).map(item => item.boundaryLine));
    const lines = text.split(/\r?\n/), used = new Set(allBlockIds(text).map(item => item.id));
    const clockPrefix = new RegExp(`^(\\s*[-*+]\\s+)${TIME}(?:-(?:${TIME})?)?`);
    for (const { id, start, end } of changes) {
      const item = byId.get(id);
      if (!item) throw new Error("This occurrence no longer exists");
      if ((item.end == null) !== (end == null)) throw new Error("Use End to close an active occurrence");
      if (end != null && end < start) throw new Error("Choose an end at or after the start");
      const { entry } = item;
      const active = end == null;
      const legacy = entry.role === "main";
      const wrapped = !legacy && item.end != null && item.end < item.start && item.start < DAY_MINUTES;
      const storedEnd = wrapped && start < DAY_MINUTES && end >= DAY_MINUTES && end - DAY_MINUTES < start ? end - DAY_MINUTES : end;
      const times = clockMinute(start) + (active ? (legacy ? "" : "-") : "-" + clockMinute(storedEnd));
      const keepBoundary = legacy && boundaries.has(entry.line) && (!active || start !== item.start);
      lines[entry.line] = lines[entry.line].replace(clockPrefix, (_, prefix) => {
        const boundary = keepBoundary ? `${prefix}${entry.start} — ^${randomUniqueId("a-boundary", used)}${lineEnding(text)}` : "";
        return boundary + prefix + times;
      });
    }
    const result = lines.join(lineEnding(text));
    const validation = validateActualIntervals(result, categoryOf, edited, nextDay);
    if (!validation.ok) throw new Error(validation.errors[0]);
    return result;
  }

  function rangeText(start, end) {
    if (end == null || end <= start) throw new Error("Choose an end later than the start");
    return clockMinute(start) + "-" + clockMinute(end);
  }
  function writePlanRange(lines, entry, start, end) {
    const times = end == null ? clockMinute(start) + "-" : rangeText(start, end);
    lines[entry.line] = lines[entry.line].replace(new RegExp(`^(\\s*[-*+]\\s+)${TIME}(?:-(?:${TIME})?)?`), (_, prefix) => prefix + times);
  }
  // Changing a legacy row can remove an implicit boundary for its neighbors.
  function preservePlanSpans(lines, before, edited) {
    const legacy = before.filter(i => i.entry.role === "main" && !edited.has(i.entry.id));
    while (legacy.length) {
      const spans = new Map(planIntervals(lines.join("\n")).map(i => [i.entry.line, i.end]));
      const changed = legacy.filter(i => !edited.has(i.entry.id) && spans.get(i.entry.line) !== i.end);
      if (!changed.length) break;
      for (const old of changed) {
        if (old.end == null) {
          lines[old.entry.line] = lines[old.entry.line].replace(new RegExp(`^(\\s*[-*+]\\s+${TIME})`), "$1-");
        } else writePlanRange(lines, old.entry, old.start, old.end);
        edited.add(old.entry.id);
      }
    }
  }
  function editPlan(text, changes, addition = null, isSleep = isSleepEntry) {
    const newline = text.includes("\r\n") ? "\r\n" : "\n";
    if (addition && !/^##\s+Plan\s*$/mi.test(text)) text += newline + "## Plan" + newline;
    const section = parseSection(text, "Plan"), lines = section.lines;
    const before = planIntervals(text);
    const edited = new Set();
    for (const change of changes) {
      const item = before.find(i => i.entry.id === change.id);
      if (!item) throw new Error("The current plan changed. Refresh and try again.");
      if ("start" in change) {
        if (change.end == null && !isSleep(item.entry)) throw new Error("Choose an end later than the start");
        writePlanRange(lines, item.entry, change.start, change.end);
        edited.add(change.id);
      }
      if ("body" in change) lines[item.entry.line] = replaceEntryBody(lines[item.entry.line], item.entry, editedBlockBody(item.entry, change.body));
      if ("category" in change) {
        const marker = categoryMarker(change.category);
        lines[item.entry.line] = lines[item.entry.line].replace(/(?:\s+%%intent:[^%\s]+%%)?(\s+\^[^\s]+\s*)$/, (_, suffix) => marker + suffix);
      }
    }
    if (edited.size) preservePlanSpans(lines, before, edited);
    if (addition) {
      const body = addition.body.trim();
      if (!body || /[\r\n]/.test(body)) throw new Error("Enter a single-line block label");
      let at = section.end;
      const firstLine = (section.revision?.line ?? section.start) + 1;
      while (at > firstLine && !lines[at - 1].trim()) at--;
      const times = addition.end == null && isSleep({ body }) ? clockMinute(addition.start) + "-" : rangeText(addition.start, addition.end);
      lines.splice(at, 0, "- " + times + " " + body + categoryMarker(addition.category) + " ^" + randomBlockId("p", text));
      if (/^\s*[-*+]\s+/.test(lines[firstLine])) lines.splice(firstLine, 0, "");
    }
    return lines.join(newline);
  }
  function deleteBlock(text, id, actual) {
    const before = actual ? actualIntervals(text) : planIntervals(text);
    const target = before.find(item => item.entry.id === id);
    if (!target) throw new Error("This block no longer exists");
    const { entry } = target;
    const lines = text.split(/\r?\n/);
    const removed = lines[entry.line];
    lines[entry.line] = "";
    if (!actual) preservePlanSpans(lines, before, new Set([id]));
    if (actual && entry.role === "main") {
      const ends = new Map(actualIntervals(lines.join("\n")).map(item => [item.entry.line, item.end]));
      if (before.some(item => item.entry.line < entry.line && ends.get(item.entry.line) !== item.end)) {
        // The start of a legacy Actual block may also close earlier blocks.
        const prefix = removed.match(new RegExp(`^\\s*[-*+]\\s+${TIME}`))[0];
        lines[entry.line] = `${prefix} — ^${randomBlockId("a-boundary", text)}`;
      }
    }
    if (!lines[entry.line]) lines.splice(entry.line, 1);
    return lines.join(lineEnding(text));
  }
  function categoryMarker(category) {
    if (!category) return "";
    if (/[\s%]/u.test(category)) throw new Error("Use a category code without spaces or %");
    return " %%intent:" + category + "%%";
  }

  function finishOccurrence(text, id, now = new Date(), nextDay) {
    const entry = activeOccurrences(text, nextDay).find(e => e.id === id);
    if (!entry) throw new Error("This occurrence is no longer active");
    const time = typeof now === "string" ? now : hhmm(now);
    if (timeMinutes(entry.start) >= DAY_MINUTES && timeMinutes(time) < timeMinutes(entry.start))
      throw new Error("Choose an end at or after this block’s start");
    if (entry.role !== "main") return endBlock(text, entry, now);
    // Preserve inferred history and independent lifetimes in a legacy chain.
    const intervals = actualIntervals(text);
    const lines = text.split(/\r?\n/);
    const setRange = (e, end) => {
      lines[e.line] = lines[e.line].replace(new RegExp(`^(\\s*[-*+]\\s+${TIME})`), (_, prefix) => prefix + "-" + end);
    };
    setRange(entry, time);
    for (const old of [...intervals].reverse()) {
      if (old.entry.role !== "main" || old.end == null) continue;
      const after = actualIntervals(lines.join("\n")).find(i => i.entry.line === old.entry.line);
      if (after.end !== old.end) setRange(old.entry, clockMinute(old.end));
    }
    return lines.join(lineEnding(text));
  }
  // Reopen an ended occurrence by clearing its end, keeping the same entry and anchor.
  function resumeOccurrence(text, id, categoryOf = entry => entry.category, nextDay) {
    const intervals = actualIntervals(text, nextDay);
    const item = intervals.find(interval => interval.entry.id === id);
    if (!item) throw new Error("This occurrence no longer exists");
    if (item.end == null) throw new Error("This block is already active");
    if (item.inferredEnd) throw new Error("This block's end comes from the next day's first activity");
    if (item.entry.role !== "context") throw new Error("Only blocks with an inline end time can continue");
    const { entry } = item, root = occurrenceRoot(id);
    const planSection = parseSection(text, "Plan"), plan = planForOccurrence(planSection, entry);
    const active = activeOccurrences(text, nextDay);
    if (active.some(e => occurrenceRoot(e.id) === root || plan && planForOccurrence(planSection, e)?.id === plan.id))
      throw new Error("This block is already active in a later entry");
    // Any later conflicting block would overlap the reopened, open-ended one.
    const category = categoryOf(entry);
    for (const other of intervals) {
      if (other === item || other.start < item.start) continue;
      const conflict = categoryConflict(category, categoryOf(other.entry));
      if (conflict)
        throw new Error(`"${other.entry.body || other.entry.id}" comes later in ${conflict.group}; continuing would overlap it`);
    }
    const lines = text.split(/\r?\n/);
    lines[entry.line] = lines[entry.line].replace(new RegExp(`^(\\s*[-*+]\\s+${TIME})-${TIME}`), "$1-");
    const result = lines.join(lineEnding(text));
    const validation = validateActualIntervals(result, categoryOf, new Set([id]), nextDay);
    if (!validation.ok) throw new Error(validation.errors[0]);
    return result;
  }
  function beginOccurrence(text, target, sourceId = null, now = new Date(), categoryOf = entry => entry.category, nextDay, validateHistory = false) {
    let plan = null;
    let origin = null;
    if (target.planId) {
      plan = parseSection(text, "Plan").entries.find(e => e.id === target.planId && !e.superseded && e.role !== "boundary");
      if (!plan) throw new Error("This block is no longer in the current plan");
    } else if (target.actualId) {
      origin = parseSection(text, "Actual").entries.find(e => e.id === target.actualId && e.role !== "boundary");
      if (!origin) throw new Error("This occurrence no longer exists");
      plan = planForOccurrence(parseSection(text, "Plan"), origin);
    }
    const entry = origin ?? plan ?? target;
    const body = (entry.body ?? "").trim();
    if (!body || /[\r\n]/.test(body)) throw new Error("Enter a single-line block description");
    const category = categoryOf(entry);
    const active = activeOccurrences(text, nextDay);
    if (plan && active.some(e => e.id?.match(/^a-(.+)-\d+$/)?.[1] === slug(plan.id))) throw new Error("This block is already active");
    if (origin && !plan && active.some(e => occurrenceRoot(e.id) === occurrenceRoot(origin.id))) throw new Error("This block is already active");
    for (const running of active) {
      if (running.id === sourceId) continue;
      const conflict = categoryConflict(category, categoryOf(running));
      if (conflict) throw new Error(`End the active ${conflict.group} category before starting this one`);
    }
    const time = typeof now === "string" ? now : hhmm(now);
    const source = active.find(e => e.id === sourceId);
    if (validateHistory && source && timeMinutes(time) < timeMinutes(source.start))
      throw new Error("Choose a start at or after the conflicting block’s start");
    const base = sourceId ? finishOccurrence(text, sourceId, now, nextDay) : text;
    let id;
    if (plan) {
      id = "a-" + slug(plan.id) + "-" + nextOccurrence(base, plan.id);
    } else if (origin) {
      const prefix = occurrenceRoot(origin.id) + "-c";
      const used = new Set(allBlockIds(base).map(block => block.id));
      let number = 2;
      while (used.has(prefix + number)) number++;
      id = prefix + number;
    } else {
      id = randomBlockId("a", base);
    }
    const result = appendActual(base, "- " + time + "- " + body + categoryMarker(Object.values(categoryMap(category)).includes(entry.category) ? entry.category : null) + " ^" + id);
    if (validateHistory) {
      const edited = new Set([id, sourceId]);
      const validation = validateActualIntervals(result, categoryOf, edited, nextDay);
      if (!validation.ok) throw new Error(validation.errors[0]);
    }
    return result;
  }
  function clockSpans(start, end) {
    if (end == null || end >= start || start >= DAY_MINUTES) return [[start, end]];
    return end === 0 ? [[start, DAY_MINUTES]] : [[0, end], [start, DAY_MINUTES]];
  }
  const actualSpans = ({ entry, start, end }) => entry.role === "context" ? clockSpans(start, end) : [[start, end]];
  const actualOverlap = (first, second) => {
    const overlapSpans = item => {
      const spans = actualSpans(item);
      const end = item.end == null ? null : overnightEnd(item.start, item.end);
      if (item.entry.role === "context" && end !== item.end) spans.push([DAY_MINUTES, end]);
      return spans;
    };
    const other = overlapSpans(second);
    return overlapSpans(first).some(([a, b]) => other.some(([c, d]) => a < (d ?? Infinity) && c < (b ?? Infinity)));
  };
  function recordOccurrence(text, { body, start, end }, categoryOf = entry => entry.category, nextDay) {
    body = body.trim();
    if (!body || /[\r\n]/.test(body)) throw new Error("Enter a single-line block description");
    const id = randomBlockId("a", text);
    const result = appendActual(text, `- ${rangeText(start, end)} ${body} ^${id}`);
    const intervals = actualIntervals(result, nextDay);
    const recorded = intervals.pop();
    const category = categoryOf(recorded.entry);
    for (const other of intervals) {
      const conflict = categoryConflict(category, categoryOf(other.entry));
      if (conflict && actualOverlap(recorded, other)) throw new Error(`${conflict.group} category intervals overlap`);
    }
    return result;
  }
  function validateActualIntervals(text, categoryOf = entry => entry.category, edited = null, nextDay) {
    const intervals = actualIntervals(text, nextDay), errors = [];
    const categories = intervals.map(item => [item, categoryOf(item.entry)])
      .filter(([, category]) => Object.keys(categoryMap(category)).length);
    for (const [index, [item, category]] of categories.entries()) {
      for (const [other, prior] of categories.slice(0, index)) {
        const conflict = categoryConflict(category, prior);
        if (conflict && (!edited || edited.has(item.entry.id) || edited.has(other.entry.id)) && actualOverlap(item, other))
          errors.push(`${conflict.group} category intervals overlap`);
      }
    }
    for (const interval of intervals) {
      const { entry, start, end } = interval;
      if ((entry.role !== "context" || start >= DAY_MINUTES) && end != null && end < start) errors.push(`'${entry.body || entry.id}' ends before it starts`);
      if (!entry.parent) continue;
      const parent = intervals.find(x => x.entry === entry.parent);
      if (parent && !actualSpans(interval).every(([a, b]) => actualSpans(parent).some(([c, d]) =>
        a >= c && (d == null || (a <= d && (b == null || b <= d))))))
        errors.push(`'${entry.body || entry.id}' falls outside its parent interval`);
    }
    return { ok: errors.length === 0, errors, intervals };
  }

  function replaceIfUnchanged(current, write) {
    const lines = String(current).split(/\r?\n/);
    if (Array.isArray(write.afterLines)) {
      const actual = lines.slice(write.start, write.start + write.afterLines.length);
      if (actual.length !== write.afterLines.length || actual.some((x, i) => x !== write.afterLines[i])) return { ok: false, text: current };
      lines.splice(write.start, write.afterLines.length, ...(write.beforeLines || []));
      return { ok: true, text: lines.join(current.includes("\r\n") ? "\r\n" : "\n") };
    }
    if (lines[write.line] !== write.after) return { ok: false, text: current };
    lines.splice(write.line, 1, ...(write.before == null ? [] : [write.before]));
    return { ok: true, text: lines.join(current.includes("\r\n") ? "\r\n" : "\n") };
  }

  return {
    clockSpans, editPlan, deleteBlock, beginOccurrence, recordOccurrence, finishOccurrence, resumeOccurrence,
    validateActualIntervals, startBlock, switchBlock, switchDepth, endBlock, doneTaskActuals,
    editActualTime, editActualRanges, editActualBody, replaceIfUnchanged,
  };
}
