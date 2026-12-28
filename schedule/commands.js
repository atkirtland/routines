/* Schedule Runner quick commands.
 *
 *   w email            start now (switches away from conflicting blocks)
 *   w email @-3        start 3 minutes ago
 *   w email @1405      start at 14:05 UTC
 *   x reddit @1405-1420  log a completed interval
 *   .                  end the only active block
 *   . dish             end the active block matching "dish"
 *   .. @-2             end every active block 2 minutes ago
 */
export default function (dependencies) {
  "use strict";
  const {
    DAY_MINUTES, clockMinute, timeMinutes, overnightEnd, activeOccurrences, beginOccurrence,
    finishOccurrence, recordOccurrence, categoryConflict, blockBodyParts, parseSection,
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
  function parseCommand(input) {
    let rest = String(input ?? "").trim(), time = null;
    if (!rest) return null;
    const suffix = rest.match(SUFFIX_RE);
    if (suffix) {
      time = parseTimeSpec(suffix[1]);
      if (!time) throw new Error(`Unrecognized time "@${suffix[1]}". Use @-5, @1405 or @1405-1420`);
      rest = rest.slice(0, suffix.index).trim();
    }
    if (rest.startsWith(".")) {
      if (time?.kind === "range") throw new Error("Use a single time when ending blocks");
      if (rest.startsWith("..")) {
        if (rest.slice(2).trim()) throw new Error("Use .. alone to end every active block");
        return { op: "endAll", time };
      }
      return { op: "end", match: rest.slice(1).trim(), time };
    }
    if (!rest) throw new Error("Type an activity before the time");
    if (/\^|\[\[|\]\]/.test(rest)) throw new Error("Commands can't contain [[links]] or ^");
    return { op: time?.kind === "range" ? "log" : "start", body: rest.replace(/\s+/g, " "), time };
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
    if (!command) throw new Error("Type an activity, or . to end one");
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
      // End all but one conflict here; beginOccurrence switches from the last.
      const source = conflicts.at(-1);
      if (source && timeMinutes(source.start) > at) throw new Error(`"${commandEntryLabel(source)}" started after ${label(at)}`);
      const base = endAt(text, conflicts.slice(0, -1));
      const result = beginOccurrence(base, target, source?.id ?? null, clockMinute(at), categoryOf, nextDay, at !== now);
      return { text: result, ended: conflicts, at };
    }
    let targets;
    if (command.op === "endAll") targets = [...active].reverse();
    else if (command.id) targets = active.filter(entry => entry.id === command.id);
    else targets = active.filter(entry => matchesQuery(commandEntryLabel(entry), command.match));
    if (!targets.length) throw new Error(command.match ? `No active block matches "${command.match}"` : "Nothing is active");
    if (command.op === "end" && targets.length > 1) throw new Error(`${targets.length} active blocks match; choose one`);
    return { text: endAt(text, targets), ended: targets, at };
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

  function commandSuggestions(input, { recent = [], active = [], limit = 8 } = {}) {
    let command = null, error = null;
    try { command = parseCommand(input); } catch (caught) { error = caught.message; }
    const raw = String(input ?? "").trim(), withoutTime = raw.replace(SUFFIX_RE, "").trim();
    if (raw.startsWith("..")) {
      return { command, error, rows: active.length ? [{ kind: "endAll", label: `All ${active.length} active block${active.length === 1 ? "" : "s"}` }] : [] };
    }
    if (raw.startsWith(".")) {
      const query = withoutTime.slice(1).trim();
      const rows = active.filter(entry => matchesQuery(commandEntryLabel(entry), query))
        .map(entry => ({ kind: "end", id: entry.id, label: commandEntryLabel(entry), start: entry.start }));
      return { command, error, rows };
    }
    const body = withoutTime.replace(/\s+/g, " "), query = body.toLowerCase(), firstWord = query.split(" ")[0];
    const activeLabels = new Set(active.map(commandEntryLabel));
    const rows = recent.filter(item => matchesQuery(item.body, body)).map(item => {
      const lower = item.body.toLowerCase();
      const boost = !query ? 1 : lower === query ? 100 : lower.startsWith(query) ? 4 : lower.split(" ")[0] === firstWord ? 2 : 1;
      return { kind: "start", body: item.body, label: item.body, active: activeLabels.has(item.body), rank: item.score * boost };
    }).sort((a, b) => a.active - b.active || b.rank - a.rank).slice(0, limit);
    if (body && !rows.some(row => row.body === body)) rows.push({ kind: "new", body, label: body });
    return { command, error, rows };
  }
  function commandForRow(row, command) {
    const time = command?.time ?? null;
    if (row.kind === "end") return { op: "end", id: row.id, time };
    if (row.kind === "endAll") return { op: "endAll", time };
    return { op: time?.kind === "range" ? "log" : "start", body: row.body, time };
  }

  return { parseCommand, applyCommand, recentActivities, commandSuggestions, commandForRow, commandEntryLabel };
}
