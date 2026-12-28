/* Schedule Runner quick commands.
 *
 *   c w email            create: start now (refused while a conflicting block is active)
 *   c w email @-3        start 3 minutes ago
 *   c w email @1405      start at 14:05 UTC
 *   c x reddit @1405-1420  log a completed interval
 *   .                    end the only active block
 *   . dish               end the active block matching "dish"
 *   .. @-2               end every active block 2 minutes ago
 *   co w email           create, then open the new block's details
 *   e dish               edit a block (the UI opens it for editing)
 *   o dish               open a block's details (handled by the UI)
 *   e dish @-3           move the matching block's start
 *   d dish               delete a block
 *   u                    undo the last quick command (handled by the UI)
 */
export default function (dependencies) {
  "use strict";
  const {
    DAY_MINUTES, clockMinute, timeMinutes, overnightEnd, activeOccurrences, beginOccurrence,
    finishOccurrence, recordOccurrence, categoryConflict, blockBodyParts, parseSection,
    actualIntervals, actualState, editActualRanges, editActualBody, deleteBlock,
  } = dependencies;

  const CLOCK = "(\\d{1,3}):?([0-5]\\d)";
  const CLOCK_RE = new RegExp(`^${CLOCK}$`), RANGE_RE = new RegExp(`^${CLOCK}-${CLOCK}$`);
  const RELATIVE_RE = /^-(?:(\d+)h)?(?:(\d+)m?)?$/;
  const SUFFIX_RE = /(?:^|\s)@(\S*)$/;

  function parseTimeSpec(value) {
    let m;
    if ((m = value.match(RANGE_RE))) return { kind: "range", start: +m[1] * 60 + +m[2], end: +m[3] * 60 + +m[4] };
    if ((m = value.match(CLOCK_RE))) return { kind: "clock", minute: +m[1] * 60 + +m[2] };
    if ((m = value.match(RELATIVE_RE)) && (m[1] || m[2])) return { kind: "relative", minutes: +(m[1] || 0) * 60 + +(m[2] || 0) };
    return null;
  }
  function splitTime(input) {
    let rest = String(input ?? "").trim(), time = null;
    const suffix = rest.match(SUFFIX_RE);
    if (suffix) {
      time = parseTimeSpec(suffix[1]);
      if (!time) throw new Error(`Unrecognized time "@${suffix[1]}". Use @-5, @1405 or @1405-1420`);
      rest = rest.slice(0, suffix.index).trim();
    }
    return { rest, time };
  }
  function checkBody(body) {
    if (!body) throw new Error("Type an activity before the time");
    if (/\^|\[\[|\]\]/.test(body)) throw new Error("Commands can't contain [[links]] or ^");
    return body.replace(/\s+/g, " ");
  }
  const VERBS = "c create · co create+open · o open · e edit · d delete · . end · .. end all · u undo";
  const verbOf = text => text.startsWith(".") ? "." : (text.match(/^(co|[a-z])(?:\s|$)/)?.[1] ?? null);
  function parseCommand(input) {
    if (!String(input ?? "").trim()) return null;
    const { rest: full, time } = splitTime(input);
    const verb = verbOf(full);
    let rest = verb === "." ? full : full.slice(verb?.length ?? 1).trim();
    if (verb === "u") {
      if (rest || time) throw new Error("Use u alone to undo");
      return { op: "undo" };
    }
    if (verb === "o") {
      if (time) throw new Error("Open doesn't take a time");
      return { op: "open", match: rest };
    }
    if (verb === "e" || verb === "d") {
      if (verb === "d" && time) throw new Error("Delete doesn't take a time");
      if (time?.kind === "range") throw new Error("Open the block with e, then type its new range");
      return verb === "e" ? { op: "edit", match: rest, time, body: null } : { op: "delete", match: rest };
    }
    if (verb !== "." && verb !== "c" && verb !== "co") throw new Error(`Start with a command: ${VERBS}`);
    if (verb === ".") {
      if (time?.kind === "range") throw new Error("Use a single time when ending blocks");
      if (rest.startsWith("..")) {
        if (rest.slice(2).trim()) throw new Error("Use .. alone to end every active block");
        return { op: "endAll", time };
      }
      return { op: "end", match: rest.slice(1).trim(), time };
    }
    const command = { op: time?.kind === "range" ? "log" : "start", body: checkBody(rest), time };
    return verb === "co" ? { ...command, open: true } : command;
  }
  // The text of an opened block in the edit view: "tags comment @start[-end]".
  function editBuffer(item) {
    const { tags, comment } = blockBodyParts(item.entry.body);
    const range = clockMinute(item.start) + (item.end == null ? "" : "-" + clockMinute(overnightEnd(item.start, item.end)));
    return `${[tags, comment].filter(Boolean).join(" ")} @${range}`;
  }
  function parseEditBuffer(input, id) {
    const { rest, time } = splitTime(input);
    return { op: "edit", id, body: checkBody(rest), time };
  }

  // A clock time means the latest matching time not after now, so 00:30
  // typed after midnight on the previous day's note means 24:30.
  const latestClock = (minute, now) => minute < DAY_MINUTES && minute + DAY_MINUTES <= now ? minute + DAY_MINUTES : minute;
  function commandMinute(spec, now) {
    if (!spec) return now;
    if (spec.kind === "relative") return now - spec.minutes;
    if (spec.kind === "clock") return latestClock(spec.minute, now);
    throw new Error("Use a single time");
  }
  const label = minute => clockMinute(minute).replace(/(\d{2})$/, ":$1");
  function checkTime(minute, now) {
    if (minute < 0) throw new Error("That time is before this note's day");
    if (minute > now) throw new Error(`${label(minute)} is in the future`);
  }

  const commandEntryLabel = entry => String(entry?.body || "")
    .replace(/\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_, target, alias) => alias || target.split("#").pop())
    .replace(/\s+/g, " ").trim();
  const matchesQuery = (text, query) => {
    const value = String(text).toLowerCase();
    return String(query || "").toLowerCase().split(/\s+/).filter(Boolean).every(word => value.includes(word));
  };

  function applyCommand(text, command, { now, categoryOf = entry => entry.category, nextDay } = {}) {
    if (!Number.isInteger(now)) throw new Error("No current time for this note");
    if (!command) throw new Error(VERBS);
    if (command.op === "undo") throw new Error("Undo is handled by the Schedule Runner");
    if (command.op === "edit" || command.op === "delete" || command.op === "open") {
      const blocks = actualIntervals(text, nextDay);
      const matches = command.id ? blocks.filter(item => item.entry.id === command.id)
        : blocks.filter(item => matchesQuery(commandEntryLabel(item.entry), command.match));
      if (!matches.length) throw new Error(command.id ? "This block no longer exists" : `No block matches "${command.match}"`);
      if (matches.length > 1) throw new Error(`${matches.length} blocks match; choose one`);
      const item = matches[0];
      if (command.op === "open") return { text, ended: [], item };
      if (command.op === "delete") {
        return { text: deleteBlock(text, item.entry.id, true), ended: item.end == null ? [item.entry] : [], item };
      }
      return editCommand(text, command, item, { now, categoryOf, nextDay });
    }
    if (command.op === "log") {
      const start = latestClock(command.time.start, now), end = overnightEnd(start, command.time.end);
      if (end <= start) throw new Error("Choose an end later than the start");
      return { text: recordOccurrence(text, { body: command.body, start, end }, categoryOf, nextDay), ended: [], start, end };
    }
    const at = commandMinute(command.time, now);
    checkTime(at, now);
    const active = activeOccurrences(text, nextDay);
    const endAt = (current, entries) => {
      for (const entry of entries) {
        if (timeMinutes(entry.start) > at) throw new Error(`"${commandEntryLabel(entry)}" started after ${label(at)}`);
      }
      for (const entry of entries) current = finishOccurrence(current, entry.id, clockMinute(at), nextDay);
      return current;
    };
    if (command.op === "start") {
      const target = { body: command.body };
      const category = categoryOf(target);
      const conflicts = active.filter(entry => categoryConflict(category, categoryOf(entry)));
      if (conflicts.length) throw new Error(conflictMessage(category, conflicts, categoryOf));
      const result = beginOccurrence(text, target, null, clockMinute(at), categoryOf, nextDay, at !== now);
      return { text: result, ended: [], at };
    }
    let targets;
    if (command.op === "endAll") targets = [...active].reverse();
    else if (command.id) targets = active.filter(entry => entry.id === command.id);
    else targets = active.filter(entry => matchesQuery(commandEntryLabel(entry), command.match));
    if (!targets.length) throw new Error(command.match ? `No active block matches "${command.match}"` : "Nothing is active");
    if (command.op === "end" && targets.length > 1) throw new Error(`${targets.length} active blocks match; choose one`);
    return { text: endAt(text, targets), ended: targets, at };
  }

  // Starting never ends other blocks: end or switch from the conflicting one first.
  function conflictMessage(category, conflicts, categoryOf) {
    const names = conflicts.map(entry => `"${commandEntryLabel(entry)}"`).join(", ");
    const group = categoryConflict(category, categoryOf(conflicts[0])).group;
    return conflicts.length > 1 ? `${names} are active in ${group}; end them first` : `${names} is active in ${group}; end it or switch from it first`;
  }

  function editCommand(text, { time, body }, item, { now, categoryOf, nextDay }) {
    const id = item.entry.id;
    const itemEnd = item.end == null ? null : overnightEnd(item.start, item.end);
    let current = text, ended = [], start = item.start, end = itemEnd;
    if (time) {
      if (time.kind === "range") {
        start = latestClock(time.start, now);
        end = overnightEnd(start, time.end);
        if (end < start) throw new Error("Choose an end at or after the start");
        checkTime(end, now);
      } else start = commandMinute(time, now);
      checkTime(start, now);
      if (end != null && end < start) throw new Error(`Choose a start at or before ${label(end)}`);
      if (item.end == null && end != null) {
        // A range on an active block ends it.
        if (start !== item.start) current = editActualRanges(current, [{ id, start, end: null }], categoryOf, nextDay);
        current = finishOccurrence(current, id, clockMinute(end), nextDay);
        ended = [item.entry];
      } else if (start !== item.start || end !== itemEnd) {
        current = editActualRanges(current, [{ id, start, end }], categoryOf, nextDay);
      }
    }
    if (body != null) {
      const { tags, comment } = blockBodyParts(item.entry.body);
      if (body !== [tags, comment].filter(Boolean).join(" ")) {
        const fresh = actualState(current).section.entries.find(entry => entry.id === id);
        if (!fresh) throw new Error("This block no longer exists");
        const [newTags, ...words] = body.split(" ");
        current = editActualBody(current, fresh.line, { tags: newTags, comment: words.join(" ") }, categoryOf, nextDay);
      }
    }
    return { text: current, ended, item, start, end, body };
  }

  // Recent Actual activities ranked by frequency, decaying by half every three days.
  function recentActivities(notes, today) {
    const todayMs = Date.parse(`${today}T00:00:00Z`), items = new Map();
    for (const { date, text } of notes) {
      if (!text) continue;
      const age = Math.max(0, (todayMs - Date.parse(`${date}T00:00:00Z`)) / 86400000);
      for (const entry of parseSection(text, "Actual").entries) {
        if (entry.role === "boundary") continue;
        const { tags, comment } = blockBodyParts(entry.body);
        if (!tags || tags.startsWith('"')) continue;
        const body = [tags, comment].filter(Boolean).join(" ");
        const item = items.get(body) || { body, score: 0, count: 0, last: -Infinity };
        item.score += 0.5 ** (age / 3);
        item.count++;
        item.last = Math.max(item.last, todayMs / 60000 - age * DAY_MINUTES + timeMinutes(entry.start));
        items.set(body, item);
      }
    }
    return [...items.values()].sort((a, b) => b.score - a.score || b.last - a.last);
  }

  function commandSuggestions(input, { recent = [], active = [], blocks = [], undo = null, limit = 8 } = {}) {
    let command = null, error = null;
    try { command = parseCommand(input); } catch (caught) { error = caught.message; }
    const raw = String(input ?? "").trim(), withoutTime = raw.replace(SUFFIX_RE, "").trim();
    const verb = verbOf(withoutTime);
    if (!raw) return { command, error, rows: [] };
    if (raw === "c" || raw === "co") error = null; // Nothing typed yet; offer recent activities.
    if (verb === "u") return { command, error, rows: undo ? [{ kind: "undo", label: undo }] : [] };
    if (verb === "e" || verb === "d" || verb === "o") {
      const query = withoutTime.slice(1).trim();
      const rows = blocks.filter(item => matchesQuery(commandEntryLabel(item.entry), query))
        .sort((a, b) => (a.end != null) - (b.end != null) || b.start - a.start).slice(0, limit)
        .map(item => ({ kind: { e: "edit", d: "delete", o: "open" }[verb], id: item.entry.id, label: commandEntryLabel(item.entry), start: item.start, end: item.end }));
      return { command, error, rows };
    }
    if (verb !== "." && verb !== "c" && verb !== "co") return { command, error, rows: [] };
    if (raw.startsWith("..")) {
      return { command, error, rows: active.length ? [{ kind: "endAll", label: `All ${active.length} active block${active.length === 1 ? "" : "s"}` }] : [] };
    }
    if (raw.startsWith(".")) {
      const query = withoutTime.slice(1).trim();
      const rows = active.filter(entry => matchesQuery(commandEntryLabel(entry), query))
        .map(entry => ({ kind: "end", id: entry.id, label: commandEntryLabel(entry), start: entry.start }));
      return { command, error, rows };
    }
    const body = withoutTime.slice(verb.length).trim().replace(/\s+/g, " "), query = body.toLowerCase(), firstWord = query.split(" ")[0];
    const activeLabels = new Set(active.map(commandEntryLabel));
    const rows = recent.filter(item => matchesQuery(item.body, body)).map(item => {
      const lower = item.body.toLowerCase();
      const boost = !query ? 1 : lower === query ? 100 : lower.startsWith(query) ? 4 : lower.split(" ")[0] === firstWord ? 2 : 1;
      return { kind: "start", body: item.body, label: item.body, active: activeLabels.has(item.body), rank: item.score * boost };
    }).sort((a, b) => a.active - b.active || b.rank - a.rank).slice(0, limit);
    if (body && !rows.some(row => row.body === body)) rows.push({ kind: "new", body, label: body });
    if (verb === "co") rows.forEach(row => { row.open = true; });
    return { command, error, rows };
  }
  function commandForRow(row, command) {
    const time = command?.time ?? null;
    if (row.kind === "end") return { op: "end", id: row.id, time };
    if (row.kind === "endAll") return { op: "endAll", time };
    if (row.kind === "undo") return { op: "undo" };
    if (row.kind === "delete") return { op: "delete", id: row.id };
    if (row.kind === "edit") return { op: "edit", id: row.id, time, body: null };
    if (row.kind === "open") return { op: "open", id: row.id };
    const created = { op: time?.kind === "range" ? "log" : "start", body: row.body, time };
    return row.open ? { ...created, open: true } : created;
  }

  return { parseCommand, parseEditBuffer, editBuffer, applyCommand, recentActivities, commandSuggestions, commandForRow, commandEntryLabel, conflictMessage };
}
