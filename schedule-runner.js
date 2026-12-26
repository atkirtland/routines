/* Schedule Runner core. Works in Obsidian (window.ScheduleRunner) and Node. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.ScheduleRunner = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const graphemes = s => Array.from(String(s).normalize("NFC"));
  const isSpace = c => /\s/u.test(c || "");

  // Small, dependency-free YAML reader for the registry schema. It supports
  // indentation-based mappings/lists, inline lists, strings, booleans, null,
  // and numbers. Keeping this here avoids relying on Obsidian's parseYaml
  // export being installed as a DataviewJS global (it normally is not).
  function parseRegistryYaml(source) {
    const rows = String(source).split(/\r?\n/).map((raw, index) => {
      const withoutComment = raw.replace(/\s+#.*$/, "");
      return { index: index + 1, indent: withoutComment.match(/^\s*/)[0].replace(/\t/g, "  ").length, text: withoutComment.trim() };
    }).filter(row => row.text);
    const scalar = value => {
      const s = value.trim();
      if (s === "[]") return [];
      if (s.startsWith("[") && s.endsWith("]")) return s.slice(1, -1).split(",").map(x => scalar(x)).filter(x => x !== "");
      if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return s.slice(1, -1);
      if (/^-?\d+(?:\.\d+)?$/.test(s)) return Number(s);
      if (s === "true") return true;
      if (s === "false") return false;
      if (s === "null" || s === "~") return null;
      return s;
    };
    function block(at, indent) {
      const list = rows[at]?.indent === indent && rows[at].text.startsWith("- ");
      const value = list ? [] : {};
      while (at < rows.length && rows[at].indent === indent && rows[at].text.startsWith("- ") === list) {
        const row = rows[at];
        if (list) {
          const rest = row.text.slice(2).trim();
          if (!rest) {
            if (!rows[at + 1] || rows[at + 1].indent <= indent) value.push(null);
            else { const child = block(at + 1, rows[at + 1].indent); value.push(child.value); at = child.at - 1; }
          } else value.push(scalar(rest));
        } else {
          const match = row.text.match(/^([^:]+):(?:\s+(.*))?$/);
          if (!match) throw new Error(`Invalid registry YAML on line ${row.index}: ${row.text}`);
          const key = match[1].trim(), rest = match[2];
          if (Object.prototype.hasOwnProperty.call(value, key)) throw new Error(`Duplicate registry key '${key}' on line ${row.index}`);
          if (rest !== undefined) value[key] = scalar(rest);
          else if (!rows[at + 1] || rows[at + 1].indent <= indent) value[key] = {};
          else { const child = block(at + 1, rows[at + 1].indent); value[key] = child.value; at = child.at - 1; }
        }
        at++;
      }
      return { value, at };
    }
    if (!rows.length) throw new Error("Registry YAML is empty");
    if (rows[0].indent !== 0) throw new Error(`Registry YAML must start at column 1 (line ${rows[0].index})`);
    const parsed = block(0, 0);
    if (parsed.at !== rows.length) throw new Error(`Unexpected indentation in registry YAML on line ${rows[parsed.at].index}`);
    return parsed.value;
  }

  function tokenize(source, knownCodes) {
    const s = String(source || "").normalize("NFC");
    const known = [...(knownCodes || [])].sort((a, b) => b.length - a.length);
    const out = [];
    for (let i = 0; i < s.length;) {
      if (isSpace(s[i])) { i++; continue; }
      if (",/()".includes(s[i])) { out.push({ type: s[i], value: s[i++] }); continue; }
      const hit = known.find(code => s.startsWith(code, i));
      if (hit) { out.push({ type: "code", value: hit }); i += hit.length; continue; }
      const cp = String.fromCodePoint(s.codePointAt(i));
      out.push({ type: "code", value: cp, unknown: true }); i += cp.length;
    }
    return out;
  }

  function parseExpression(source, registry) {
    if (source === true || source == null || String(source).trim() === "") return { type: "true" };
    const codes = registry ? [...registry.codes, ...registry.aliases.keys()] : [];
    const t = tokenize(source, codes); let i = 0;
    const primary = () => {
      if (t[i]?.type === "(") { i++; const n = union(); if (t[i]?.type !== ")") throw new Error("Missing closing parenthesis"); i++; return n; }
      if (t[i]?.type !== "code") throw new Error(`Expected project code at token ${i + 1}`);
      const x = t[i++]; return { type: "code", code: x.value, unknown: x.unknown };
    };
    const intersection = () => {
      const nodes = [primary()];
      while (t[i] && t[i].type !== "," && t[i].type !== ")") {
        if (t[i].type === "/") i++;
        nodes.push(primary());
      }
      return nodes.length === 1 ? nodes[0] : { type: "and", nodes };
    };
    const union = () => {
      const nodes = [intersection()];
      while (t[i]?.type === ",") { i++; nodes.push(intersection()); }
      return nodes.length === 1 ? nodes[0] : { type: "or", nodes };
    };
    const result = union();
    if (i !== t.length) throw new Error(`Unexpected token ${t[i].value}`);
    return result;
  }

  function validateRegistry(raw) {
    const errors = [], projects = raw?.projects || {}, codes = Object.keys(projects);
    const codeSet = new Set(codes), aliases = new Map();
    for (const code of codes) {
      const p = projects[code] || {};
      if (graphemes(code).length !== 1) errors.push(`Project code '${code}' must be one grapheme for compact notation`);
      for (const parent of p.parents || []) if (!codeSet.has(parent)) errors.push(`Project '${code}' has unknown parent '${parent}'`);
      for (const alias of p.aliases || []) {
        if (codeSet.has(alias) || aliases.has(alias)) errors.push(`Alias '${alias}' is duplicated or shadows a code`);
        else aliases.set(alias, code);
      }
    }
    const visiting = new Set(), done = new Set();
    function visit(code) {
      if (visiting.has(code)) { errors.push(`Hierarchy cycle involving '${code}'`); return; }
      if (done.has(code)) return;
      visiting.add(code); for (const p of projects[code]?.parents || []) if (codeSet.has(p)) visit(p);
      visiting.delete(code); done.add(code);
    }
    codes.forEach(visit);
    for (const [n, group] of (raw?.["exclusive-groups"] || []).entries()) {
      if (!Array.isArray(group) || group.length < 2) errors.push(`Exclusive group ${n + 1} must contain at least two codes`);
      for (const code of group || []) if (!codeSet.has(code) && !aliases.has(code)) errors.push(`Exclusive group ${n + 1} has unknown code '${code}'`);
    }
    const settings = raw?.settings || {};
    if (settings["warning-level"] != null && !["all", "conflicts-and-unconfirmed", "conflicts-only", "none"].includes(settings["warning-level"]))
      errors.push(`Unknown warning-level '${settings["warning-level"]}'`);
    if (settings["new-scope-style"] != null && !["compact", "slash"].includes(settings["new-scope-style"]))
      errors.push(`Unknown new-scope-style '${settings["new-scope-style"]}'`);
    if (settings["undo-seconds"] != null && (!Number.isFinite(settings["undo-seconds"]) || settings["undo-seconds"] < 0))
      errors.push("undo-seconds must be a non-negative number");
    if (errors.length) return { ok: false, errors };
    const canonical = c => aliases.get(c) || c;
    const parents = new Map(codes.map(c => [c, new Set((projects[c].parents || []).map(canonical))]));
    const closure = new Map();
    function ancestors(c) {
      if (closure.has(c)) return closure.get(c);
      const set = new Set([c]); closure.set(c, set);
      for (const p of parents.get(c) || []) for (const x of ancestors(p)) set.add(x);
      return set;
    }
    codes.forEach(ancestors);
    const exclusive = (raw["exclusive-groups"] || []).map(g => new Set(g.map(canonical)));
    // A child cannot imply two members of one exclusive group.
    for (const c of codes) for (const g of exclusive) {
      const hits = [...g].filter(x => ancestors(c).has(x));
      if (hits.length > 1) errors.push(`Project '${c}' implies mutually exclusive codes: ${hits.join(", ")}`);
    }
    const projectOrder = new Map(codes.map((code, index) => [code, index]));
    return errors.length ? { ok: false, errors } : { ok: true, errors: [], raw, projects, projectOrder, codes: codeSet, aliases, canonical, ancestors, exclusive };
  }

  function toDNF(node, reg, flags = { unknown: false }) {
    if (node.type === "true") return { terms: [new Set()], unknown: false };
    if (node.type === "code") {
      const c = reg.canonical(node.code);
      if (!reg.codes.has(c)) { flags.unknown = true; return { terms: [new Set([`?${node.code}`])], unknown: true }; }
      return { terms: [new Set([c])], unknown: false };
    }
    const parts = node.nodes.map(n => toDNF(n, reg, flags));
    if (node.type === "or") return { terms: parts.flatMap(p => p.terms), unknown: parts.some(p => p.unknown) };
    let terms = [new Set()];
    for (const part of parts) terms = terms.flatMap(a => part.terms.map(b => new Set([...a, ...b])));
    return { terms, unknown: parts.some(p => p.unknown) };
  }
  function expanded(term, reg) {
    const out = new Set(term);
    for (const c of term) if (!c.startsWith("?")) for (const p of reg.ancestors(c)) out.add(p);
    return out;
  }
  function impossible(term, reg) {
    const e = expanded(term, reg);
    return reg.exclusive.some(g => [...g].filter(x => e.has(x)).length > 1);
  }
  function termImplies(a, b, reg) {
    const ea = expanded(a, reg);
    return [...b].every(x => ea.has(x));
  }
  function classify(taskSource, blockSource, reg) {
    const t = toDNF(parseExpression(taskSource, reg), reg), b = toDNF(parseExpression(blockSource, reg), reg);
    if (t.unknown || b.unknown) return { state: "unconfirmed", unknown: true };
    const tLive = t.terms.filter(x => !impossible(x, reg)), bLive = b.terms.filter(x => !impossible(x, reg));
    if (!tLive.length || !bLive.length) return { state: "conflict", unknown: false };
    const entails = tLive.every(tt => bLive.some(bt => termImplies(tt, bt, reg)));
    if (entails) return { state: "confirmed", unknown: false };
    const compatible = tLive.some(tt => bLive.some(bt => !impossible(new Set([...tt, ...bt]), reg)));
    return { state: compatible ? "unconfirmed" : "conflict", unknown: false };
  }

  function expressionStyle(source, fallback = "compact") {
    return String(source).includes("/") ? "slash" : String(source).match(/[^,()]\s+[^,()]/u) ? fallback : "compact";
  }
  function formatExpression(source, reg, requestedStyle = "preserve") {
    if (source === true || source == null || String(source).trim() === "") return true;
    const style = requestedStyle === "preserve"
      ? expressionStyle(source, reg.raw?.settings?.["new-scope-style"] || "compact")
      : requestedStyle;
    const order = code => reg.projectOrder.get(reg.canonical(code)) ?? Number.MAX_SAFE_INTEGER;
    const render = (node, parent = null) => {
      if (node.type === "true") return "true";
      if (node.type === "code") return reg.codes.has(reg.canonical(node.code)) ? reg.canonical(node.code) : node.code;
      const nodes = node.type === "and" ? [...node.nodes].sort((a, b) => {
        const ac = a.type === "code" ? order(a.code) : Number.MAX_SAFE_INTEGER;
        const bc = b.type === "code" ? order(b.code) : Number.MAX_SAFE_INTEGER;
        return ac - bc;
      }) : node.nodes;
      const separator = node.type === "or" ? "," : style === "slash" ? "/" : "";
      const rendered = nodes.map(child => render(child, node.type));
      const value = [...new Set(rendered)].join(separator);
      return parent === "and" && node.type === "or" ? `(${value})` : value;
    };
    return render(parseExpression(source, reg));
  }
  function shouldShowClassification(state, setting = "conflicts-and-unconfirmed") {
    if (setting === "none") return false;
    if (setting === "conflicts-only") return state === "conflict";
    if (setting === "all") return true;
    return state === "conflict" || state === "unconfirmed";
  }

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
  // Modes and analysis share the same tag rules as the calendar.
  function splitTags(tags) {
    return String(tags || "").split(",").map(tag => tag.trim()).filter(Boolean);
  }
  function entryTags(entry) {
    const token = entry.body?.trim().split(/\s+/, 1)[0] || "";
    return token.startsWith("[[") || token.startsWith('"') ? "" : token;
  }
  const isSleepEntry = entry => splitTags(entryTags(entry)).includes("z");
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
  function compileModes(config) {
    const source = config?.modes ?? config ?? {};
    const defaultColor = source.default?.color || "#969696";
    const modes = Object.entries(source).flatMap(([name, mode]) => {
      if (name === "default" || typeof mode?.pattern !== "string") return [];
      let regex;
      try { regex = new RegExp(mode.pattern); }
      catch (error) { throw new Error(`Invalid mode pattern for "${name}": ${error.message}`); }
      return [{ name, label: mode.label || name, color: mode.color || defaultColor, alwaysShow: Boolean(mode.alwaysShow), regex }];
    });
    const groups = Object.entries(config?.groups || {}).map(([name, group]) => {
      if (!Array.isArray(group?.members) || group.members.some(member => !modes.some(mode => mode.name === member)))
        throw new Error(`Mode group "${name}" must list defined modes with patterns`);
      return { name, label: group.label || name[0].toUpperCase() + name.slice(1), members: group.members,
        exclusive: group.exclusive === true, analysisRow: group.analysisRow === true,
        colorPriority: Number.isFinite(group.colorPriority) ? group.colorPriority : null };
    });
    return { modes, defaultColor, groups };
  }
  function matchingModes(compiled, tags) {
    const branches = splitTags(tags);
    return compiled.modes.filter(mode => branches.some(tag => mode.regex.test(tag)));
  }
  function groupCategories(compiled, tags, legacyCategory, groups = compiled.groups) {
    const matches = matchingModes(compiled, tags);
    return Object.fromEntries(groups.flatMap(group => {
      const member = group.members.find(name => matches.some(mode => mode.name === name))
        ?? (group.name === "intentional" && group.members.includes(legacyCategory) ? legacyCategory : undefined);
      return member ? [[group.name, member]] : [];
    }));
  }
  function modeColor(compiled, tags, legacyCategory) {
    const colorGroups = compiled.groups.filter(group => group.colorPriority != null)
      .sort((a, b) => a.colorPriority - b.colorPriority);
    const categories = groupCategories(compiled, tags, legacyCategory, colorGroups);
    const group = colorGroups.find(group => Object.hasOwn(categories, group.name));
    const category = group && categories[group.name];
    return compiled.modes.find(mode => mode.name === category)?.color
      ?? matchingModes(compiled, tags)[0]?.color ?? compiled.defaultColor;
  }
  // Older callers supply a single intentional category. The runner supplies
  // one selected mode per exclusive group.
  const categoryMap = category => typeof category === "string" ? { intentional: category } : category || {};
  function categoryConflict(first, second) {
    const other = categoryMap(second);
    for (const [group, member] of Object.entries(categoryMap(first))) {
      if (member && Object.hasOwn(other, group) && other[group] && other[group] !== member)
        return { group, first: member, second: other[group] };
    }
    return null;
  }
  function analysisRecords(text, date, openEnd = null, nextDay) {
    return actualIntervals(text, nextDay).flatMap(({ entry, start, end }) => {
      const provisional = end == null;
      const finish = provisional ? openEnd : overnightEnd(start, end);
      if (finish == null || finish < start) return [];
      const tags = entryTags(entry);
      const notes = tags ? entry.body.trim().slice(tags.length).trim() : entry.body;
      return [{ date, start, end: finish, duration: finish - start, tags, notes, category: entry.category, provisional, line: entry.line }];
    }).sort((a, b) => a.start - b.start);
  }
  function filterAnalysisRecords(records, query) {
    const terms = splitTags(query).map(tag => tag.toLowerCase());
    return terms.length ? records.filter(record => splitTags(record.tags).some(tag =>
      terms.some(term => tag.toLowerCase().includes(term)))) : records;
  }
  function summarizeModes(compiled, records) {
    const totals = new Map(compiled.modes.map(mode => [mode.name, { mode, count: 0, duration: 0 }]));
    for (const record of records) {
      for (const mode of matchingModes(compiled, record.tags)) {
        const row = totals.get(mode.name);
        row.count++;
        row.duration += record.duration;
      }
    }
    return [...totals.values()].filter(row => row.count || row.mode.alwaysShow);
  }
  function analysisRows(records, dates) {
    const byDate = new Map(dates.map(date => [date, []]));
    for (const record of records) byDate.get(record.date)?.push(record);
    return [...byDate].map(([date, items]) => {
      const ends = [];
      const blocks = items.sort((a, b) => a.start - b.start).map(record => {
        let lane = ends.findIndex(end => end <= record.start);
        if (lane < 0) lane = ends.length;
        ends[lane] = Math.max(record.end, record.start + 1);
        return { ...record, lane };
      });
      return { date, blocks, lanes: Math.max(1, ends.length) };
    });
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
  function scopeToken(body, reg) {
    const token = String(body || "").trim().split(/\s+/, 1)[0];
    if (!token || token.startsWith("[[") || token.startsWith('"')) return null;
    try {
      const ast = parseExpression(token, reg), dnf = toDNF(ast, reg);
      if (dnf.unknown) return null;
      return token;
    } catch (_) { return null; }
  }
  function inheritedRequirement(entry, reg, style = "preserve") {
    const scopes = [];
    for (let p = entry; p; p = p.parent) {
      const scope = scopeToken(p.body, reg); if (scope) scopes.unshift(`(${scope})`);
    }
    if (!scopes.length) return true;
    const source = scopes.join("/");
    return formatExpression(source, reg, style === "preserve" ? (scopes.some(x => x.includes("/")) ? "slash" : reg.raw?.settings?.["new-scope-style"] || "compact") : style);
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
  function inlineClassifications(taskText) {
    const matches = [...String(taskText).matchAll(/#t\/([^\s#]+)/gu)].map(m => m[1]);
    return matches.length ? matches.map(x => `(${x})`).join("/") : null;
  }
  function resolveTaskClassification(taskText, pageProject) { return inlineClassifications(taskText) || pageProject || true; }

  return { DAY_MINUTES, MAX_CLOCK_MINUTE, overnightEnd, clockSpans, replaceEntryBody, planIntervals, editPlan, deleteBlock, activeOccurrences, planForOccurrence, occurrenceRoot, beginOccurrence, recordOccurrence, finishOccurrence, clockMinute, timeMinutes, slug, parseRegistryYaml, tokenize, parseExpression, validateRegistry, classify, formatExpression, shouldShowClassification, parseSection, planEntry, allBlockIds, randomBlockId, ensurePlanIds, ensureActualIds,
    entryTags, compileModes, matchingModes, groupCategories, categoryConflict, modeColor, analysisRecords, filterAnalysisRecords, summarizeModes, analysisRows,
    actualState, actualIntervals, validateActualIntervals, startBlock, switchBlock, switchDepth, endBlock, completedPlanSlugs, taskLinks, taskLink, taskBlockIds, taskBlockId, doneTaskActuals, editActualTime, editActualRanges, blockBodyParts, blockBody, editActualBody, progressFor, scopeToken, inheritedRequirement,
    replaceIfUnchanged, inlineClassifications, resolveTaskClassification, hhmm, ensureActual, appendActual };
});
