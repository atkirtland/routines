/* Schedule Runner blocks. */
(function (factory) {
  if (typeof module === "object" && module.exports) module.exports = factory;
  return factory;
})(function (dependencies) {
  "use strict";
  const { isSleepEntry } = dependencies;

  const TIME = "\\d{2,3}[0-5]\\d";
  const DAY_MINUTES = 1440, MAX_CLOCK_MINUTE = 1000 * 60 - 1;
  const BLOCK_ID = "[\\p{L}\\p{N}_-]+";
  const MAIN_RE = new RegExp(`^(\\s*)[-*+]\\s+(${TIME})(?:\\s+\\+(\\d+)([mh]))?\\s+(.+?)(?:\\s+\\^(${BLOCK_ID}))?\\s*$`, "u");
  const CONTEXT_RE = new RegExp(`^(\\s*)[-*+]\\s+(${TIME})-(${TIME})?\\s+(.+?)(?:\\s+\\^(${BLOCK_ID}))?\\s*$`, "u");
  const BOUNDARY_RE = new RegExp(`^(\\s*)[-*+]\\s+(${TIME})\\s+—(?:\\s+\\^(${BLOCK_ID}))?\\s*$`, "u");
  const heading = (lines, name) => lines.findIndex(x => new RegExp(`^##\\s+${name}\\s*$`, "i").test(x));
  const indentOf = s => s.replace(/\t/g, "    ").length;
  function sectionEnd(lines, start) { let i = start + 1; while (i < lines.length && !/^#{1,2}\s/.test(lines[i])) i++; return i; }
  function parseSection(text, name) {
    const lines = String(text).split(/\r?\n/), start = heading(lines, name);
    if (start < 0) return { lines, start: -1, end: -1, entries: [] };
    const end = sectionEnd(lines, start), entries = [], revisions = [];
    let stack = [];
    for (let i = start + 1; i < end; i++) {
      let m, role;
      // A ### subheading starts a revision (e.g. a mid-day replan); only the
      // last one is current, but earlier entries still resolve Actual links.
      if ((m = lines[i].match(/^###\s+(.*?)\s*$/))) { revisions.push({ line: i, heading: m[1] }); stack = []; continue; }
      if ((m = lines[i].match(BOUNDARY_RE))) role = "boundary";
      else if ((m = lines[i].match(CONTEXT_RE))) role = "context";
      else if ((m = lines[i].match(MAIN_RE))) role = "main";
      else continue;
      const indent = indentOf(m[1]);
      while (stack.length && stack.at(-1).indent >= indent) stack.pop();
      const parent = stack.at(-1)?.entry || null;
      const entry = role === "boundary"
        ? { role, line: i, indent, start: m[2], id: m[3] || null, parent }
        : role === "context"
          ? { role, line: i, indent, start: m[2], end: m[3] || null, body: m[4], id: m[5] || null, parent }
          : { role, line: i, indent, start: m[2], duration: m[3] ? Number(m[3]) * (m[4] === "h" ? 60 : 1) : null, body: m[5], id: m[6] || null, parent };
      const timer = role === "context" && entry.body.match(/^\+(\d+)([mh])\s+(.+)$/u);
      if (timer) {
        entry.duration = Number(timer[1]) * (timer[2] === "h" ? 60 : 1);
        entry.body = timer[3];
      }
      const intent = entry.body?.match(/\s+%%intent:([^%\s]+)%%$/u);
      if (intent) {
        entry.category = intent[1];
        entry.body = entry.body.slice(0, intent.index);
      }
      entry.revision = revisions.length - 1;
      entries.push(entry);
      if (role === "main" || (name === "Plan" && role === "context")) stack.push({ indent, entry });
    }
    const current = revisions.length - 1;
    for (const entry of entries) entry.superseded = entry.revision !== current;
    return { lines, start, end, entries, revisions, revision: revisions[current] || null };
  }
  // Resolve a Plan ID that may be repeated across revisions: the current
  // revision wins, otherwise the most recent revision that used it.
  function planEntry(section, id, predicate = () => true) {
    const matches = (section?.entries || []).filter(entry => entry.id && entry.id === id && predicate(entry));
    return matches.find(entry => !entry.superseded) || matches.at(-1) || null;
  }
  function allBlockIds(text) {
    const ids = [], re = /(?:^|\s)\^([\p{L}\p{N}_-]+)\s*$/u;
    String(text).split(/\r?\n/).forEach((line, index) => { const m = line.match(re); if (m) ids.push({ id: m[1], line: index }); });
    return ids;
  }
  function uniqueId(base, used) {
    let id = base, n = 2;
    while (used.has(id)) id = `${base}-${n++}`;
    used.add(id); return id;
  }
  function randomToken(length = 10) {
    const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
    const bytes = new Uint8Array(length);
    if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
    else for (let i = 0; i < length; i++) bytes[i] = Math.floor(Math.random() * 256);
    return Array.from(bytes, value => alphabet[value % alphabet.length]).join("");
  }
  function randomUniqueId(prefix, used, suffix = "") {
    let id;
    do id = `${prefix}-${randomToken()}${suffix}`; while (used.has(id));
    used.add(id);
    return id;
  }
  function randomBlockId(prefix, text = "", suffix = "") {
    const used = new Set(allBlockIds(text).map(x => x.id));
    return randomUniqueId(prefix, used, suffix);
  }
  function ensurePlanIds(text) {
    const section = parseSection(text, "Plan");
    if (section.start < 0) return { text: String(text), changed: false, assigned: [], errors: [] };
    const ids = allBlockIds(text), errors = [];
    const counts = new Map();
    // A revision may reuse an earlier revision's ID so a replanned block keeps
    // its Actual occurrences and routine session; IDs stay unique per revision.
    for (const entry of section.entries) if (entry.id) {
      const key = `${entry.revision}\u0000${entry.id}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    for (const [key, count] of counts) if (count > 1) errors.push(`Duplicate block ID '^${key.split("\u0000")[1]}'`);
    if (errors.length) return { text: String(text), changed: false, assigned: [], errors };
    const used = new Set(ids.map(x => x.id)), lines = section.lines.slice(), assigned = [];
    for (const entry of section.entries) {
      if (entry.id || entry.superseded) continue;
      const id = randomUniqueId("p", used);
      lines[entry.line] = `${lines[entry.line].replace(/\s+$/, "")} ^${id}`;
      entry.id = id;
      assigned.push({ line: entry.line, id, role: entry.role });
    }
    return { text: lines.join(lineEnding(text)), changed: assigned.length > 0, assigned, errors: [] };
  }
  function ensureActualIds(text) {
    const original = String(text), section = parseSection(original, "Actual");
    if (section.start < 0) return { text: original, changed: false, assigned: [], errors: [] };
    const ids = allBlockIds(original);
    // `^null-end` was emitted by an older End implementation. Treat it as a
    // missing boundary ID so duplicate legacy values can repair themselves.
    const used = new Set(ids.filter(x => x.id !== "null-end").map(x => x.id));
    const lines = section.lines.slice(), assigned = [];
    const activeMain = [];
    for (const entry of section.entries) {
      const endingMain = entry.role === "boundary"
        ? [...activeMain].reverse().find(main => main.indent === entry.indent)
        : null;
      if (entry.role === "main" || entry.role === "boundary")
        while (activeMain.length && activeMain.at(-1).indent >= entry.indent) activeMain.pop();
      const legacyNullEnd = entry.role === "boundary" && entry.id === "null-end";
      if (!entry.id || legacyNullEnd) {
        const id = entry.role === "boundary"
          ? uniqueId(`${endingMain?.id || "a-boundary"}-end`, used)
          : randomUniqueId("a", used, "-1");
        const sourceLine = legacyNullEnd ? lines[entry.line].replace(/\s+\^null-end\s*$/, "") : lines[entry.line].replace(/\s+$/, "");
        lines[entry.line] = `${sourceLine} ^${id}`;
        entry.id = id;
        assigned.push({ line: entry.line, id, role: entry.role });
      }
      if (entry.role === "main") activeMain.push(entry);
    }
    const repairedText = lines.join(lineEnding(original)), counts = new Map(), errors = [];
    for (const entry of parseSection(repairedText, "Actual").entries)
      if (entry.id) counts.set(entry.id, (counts.get(entry.id) || 0) + 1);
    for (const [id, count] of counts) if (count > 1) errors.push(`Duplicate block ID '^${id}'`);
    return { text: repairedText, changed: assigned.length > 0, assigned, errors };
  }
  function actualState(text, nextDay) {
    const s = parseSection(text, "Actual"), activeMain = [], contexts = [];
    for (const e of s.entries) {
      if (e.role === "context" && !e.end) contexts.push(e);
      if (e.role === "boundary") { while (activeMain.length && activeMain.at(-1).indent >= e.indent) activeMain.pop(); }
      if (e.role === "main") {
        while (activeMain.length && activeMain.at(-1).indent >= e.indent) activeMain.pop();
        activeMain.push(e);
      }
    }
    const inferred = nextDay && actualIntervals(text, nextDay).find(item => item.inferredEnd);
    const mainChain = inferred ? activeMain.filter(entry => entry.line !== inferred.entry.line) : activeMain;
    return { section: s, mainChain, mainLeaf: mainChain.at(-1) || null,
      contexts: inferred ? contexts.filter(entry => entry.line !== inferred.entry.line) : contexts };
  }
  const hhmm = d => `${String(d.getUTCHours()).padStart(2,"0")}${String(d.getUTCMinutes()).padStart(2,"0")}`;
  const timeMinutes = value => Number(value.slice(0, -2)) * 60 + Number(value.slice(-2));
  const overnightEnd = (start, end) => end < start && start < DAY_MINUTES ? end + DAY_MINUTES : end;
  const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
  function progressFor(plan, actual, now = new Date()) {
    const current = timeMinutes(typeof now === "string" ? now : hhmm(now));
    let start, end, kind;
    if (plan.role === "context" && plan.end) { start = timeMinutes(plan.start); end = overnightEnd(start, timeMinutes(plan.end)); kind = "anchored"; }
    else if (plan.role === "main" && plan.duration && actual) { start = timeMinutes(actual.start); end = start + plan.duration; kind = "relative"; }
    else return null;
    const elapsed = current - start, duration = Math.max(1, end - start);
    return { kind, start, end, elapsed, duration, percent: clamp(elapsed / duration * 100, 0, 100), overrun: Math.max(0, elapsed - duration) };
  }
  const slug = s => String(s || "block").replace(/^p-/, "").replace(/[^\p{L}\p{N}-]+/gu, "-").replace(/^-|-$/g, "").toLocaleLowerCase("en-US") || "block";
  function nextOccurrence(text, planId) {
    const re = new RegExp(`\\^a-${slug(planId)}-(\\d+)\\b`, "g"); let n = 0, m; while ((m = re.exec(text))) n = Math.max(n, +m[1]); return n + 1;
  }
  const lineEnding = text => text.includes("\r\n") ? "\r\n" : "\n";
  function ensureActual(text) {
    if (/^##\s+Actual\s*$/mi.test(text)) return text;
    const newline = lineEnding(text);
    const separator = text.endsWith(newline) ? newline : newline + newline;
    return text + separator + "## Actual" + newline;
  }
  function appendActual(text, line) {
    const base = ensureActual(text), lines = String(base).split(/\r?\n/), actual = heading(lines, "Actual");
    const end = sectionEnd(lines, actual);
    let insert = end;
    while (insert > actual + 1 && !lines[insert - 1].trim()) insert--;
    if (insert === actual + 1) lines.splice(insert, 0, "", line);
    else lines.splice(insert, 0, line);
    return lines.join(lineEnding(text));
  }
  function taskLinks(body) {
    const links = [];
    const pattern = /\[\[([^#\]|]*)#\^([\p{L}\p{N}_-]+)(?:\|[^\]]+)?\]\]/gu;
    for (const match of String(body || "").matchAll(pattern))
      links.push({ path: match[1].trim(), blockId: match[2] });
    return links;
  }
  function taskLink(body) { return taskLinks(body)[0] || null; }
  function taskBlockIds(body) { return taskLinks(body).map(link => link.blockId); }
  function taskBlockId(body) { return taskLink(body)?.blockId || null; }

  function completedPlanSlugs(text) {
    const source = String(text), completed = new Set([...source.matchAll(/%%\s*scheduled-block-ended:\s*([\p{L}\p{N}_-]+)\s*%%/gu)].map(m => m[1]));
    const paused = new Set([...source.matchAll(/%%\s*scheduled-block-paused:\s*([\p{L}\p{N}_-]+)\s*%%/gu)].map(m => m[1]));
    const state = actualState(source), active = new Set([...state.mainChain, ...state.contexts].map(entry => entry.id));
    for (const entry of state.section.entries) {
      if (!entry.id || active.has(entry.id) || paused.has(entry.id)) continue;
      const planSlug = entry.id.match(/^a-(.+)-\d+$/)?.[1];
      if (planSlug && (entry.role === "main" || (entry.role === "context" && entry.end))) completed.add(planSlug);
    }
    return completed;
  }

  // An entry body is "<tags> <comment> <task links>": the first space-separated
  // token is the tags, the remaining text is the comment, then links. Links
  // keep their order so they still line up with the rendered task evidence.
  const BODY_LINK_RE = /\[\[[^\]]+\]\]/gu;
  function blockBodyParts(body) {
    const value = String(body || ""), links = value.match(BODY_LINK_RE) || [];
    const rest = value.replace(BODY_LINK_RE, " ").replace(/ {2,}/g, " ").trim();
    const space = rest.indexOf(" ");
    return { tags: space < 0 ? rest : rest.slice(0, space), comment: space < 0 ? "" : rest.slice(space + 1).trim(), links };
  }
  function blockBody({ tags = "", comment = "", links = [] }) {
    return [tags, comment, ...links].filter(Boolean).join(" ") || '"Block"';
  }
  function replaceEntryBody(line, entry, body) {
    const prefix = line.match(new RegExp(`^\\s*[-*+]\\s+${TIME}(?:-(?:${TIME})?)?(?:\\s+\\+\\d+[mh])?\\s+`));
    if (!prefix || !line.startsWith(entry.body, prefix[0].length)) throw new Error("The block changed. Refresh and retry.");
    const start = prefix[0].length;
    return line.slice(0, start) + body + line.slice(start + entry.body.length);
  }
  function editedBlockBody(entry, changes) {
    const clean = value => String(value ?? "").replace(/\s+/g, " ").trim();
    const parts = blockBodyParts(entry.body);
    const tags = "tags" in changes ? clean(changes.tags) : parts.tags;
    const comment = "comment" in changes ? clean(changes.comment) : parts.comment;
    if (/\s/.test(tags)) throw new Error("Tags can't contain spaces");
    if (!tags && comment) throw new Error("Add tags before a comment");
    if (/\[\[|\]\]|\^/.test(tags + comment)) throw new Error("Tags and comments can't contain [[links]] or ^");
    if (!tags && !parts.links.length) throw new Error("Enter tags or keep a task.");
    return blockBody({ tags, comment, links: parts.links });
  }

  function actualIntervals(text, nextDay) {
    const section = parseSection(text, "Actual"), entries = section.entries;
    const intervals = entries.map((entry, index) => {
      if (entry.role === "boundary") return null;
      if (entry.role === "context") return { entry, start: timeMinutes(entry.start), end: entry.end ? timeMinutes(entry.end) : null };
      const boundary = entries.slice(index + 1).find(candidate => candidate.role !== "context" && candidate.indent <= entry.indent);
      return { entry, start: timeMinutes(entry.start), end: boundary ? timeMinutes(boundary.start) : null, boundaryLine: boundary?.line };
    }).filter(Boolean);
    return inferSleepEnd(intervals, nextDay, "Actual");
  }

  // An open final sleep block belongs to the note on which it began. Its
  // endpoint is the earliest activity in the corresponding next-day section.
  function inferSleepEnd(intervals, nextDay, section) {
    if (!nextDay?.text || !intervals.length) return intervals;
    const next = parseSection(nextDay.text, section).entries.filter(entry =>
      entry.role !== "boundary" && (section !== "Plan" || !entry.superseded));
    if (!next.length) return intervals;
    const end = DAY_MINUTES + Math.min(...next.map(entry => timeMinutes(entry.start)));
    if (end > MAX_CLOCK_MINUTE) return intervals;
    // Extended-hour entries after the next morning belong after the sleep.
    const last = intervals.filter(item => item.start < end)
      .reduce((latest, item) => !latest || item.start >= latest.start ? item : latest, null);
    if (last && last.end == null && !last.entry.parent &&
        (nextDay.isSleep || isSleepEntry)(last.entry)) {
      last.end = end;
      last.inferredEnd = true;
    }
    return intervals;
  }

  function clockMinute(minute) {
    if (!Number.isInteger(minute) || minute < 0 || minute > MAX_CLOCK_MINUTE) throw new Error("Choose a valid UTC time");
    return String(Math.floor(minute / 60)).padStart(2, "0") + String(minute % 60).padStart(2, "0");
  }
  function planIntervals(text, nextDay) {
    const entries = parseSection(text, "Plan").entries.filter(e => !e.superseded);
    const enclosing = [];
    const intervals = entries.flatMap((entry, index) => {
      while (enclosing.length && enclosing.at(-1).entry.indent >= entry.indent) enclosing.pop();
      if (entry.role === "boundary") return [];
      const start = timeMinutes(entry.start);
      let end = entry.end ? overnightEnd(start, timeMinutes(entry.end)) : null;
      if (entry.role === "main") {
        const next = entries.slice(index + 1).find(e => e.role !== "context" && e.indent <= entry.indent);
        const limits = [next && timeMinutes(next.start), enclosing.at(-1)?.end].filter(Number.isFinite);
        if (limits.length && Math.min(...limits) > start) end = Math.min(...limits);
      }
      const interval = { entry, start, end };
      enclosing.push(interval);
      return [interval];
    });
    return inferSleepEnd(intervals, nextDay, "Plan");
  }

  function activeOccurrences(text, nextDay) {
    const state = actualState(text, nextDay);
    return [...state.mainChain, ...state.contexts];
  }
  function planForOccurrence(section, entry) {
    const planSlug = entry.id?.match(/^a-(.+)-\d+$/)?.[1];
    if (!planSlug) return null;
    const matches = section.entries.filter(e => e.id && slug(e.id) === planSlug && e.role !== "boundary");
    return matches.find(e => !e.superseded) || matches.at(-1) || null;
  }
  const occurrenceRoot = id => id?.replace(/-c\d+$/, "");

  return {
    TIME, DAY_MINUTES, MAX_CLOCK_MINUTE, overnightEnd, replaceEntryBody, planIntervals,
    activeOccurrences, planForOccurrence, occurrenceRoot, clockMinute, timeMinutes, slug,
    parseSection, planEntry, allBlockIds, randomBlockId, randomUniqueId, ensurePlanIds,
    ensureActualIds, actualState, actualIntervals, completedPlanSlugs, taskLinks, taskLink,
    taskBlockIds, taskBlockId, blockBodyParts, blockBody, editedBlockBody, progressFor, hhmm,
    ensureActual, appendActual, nextOccurrence, lineEnding,
  };
})
