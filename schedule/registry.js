/* Schedule Runner registry. */
(function (factory) {
  if (typeof module === "object" && module.exports) module.exports = factory;
  return factory;
})(function () {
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

  function inlineClassifications(taskText) {
    const matches = [...String(taskText).matchAll(/#t\/([^\s#]+)/gu)].map(m => m[1]);
    return matches.length ? matches.map(x => `(${x})`).join("/") : null;
  }
  function resolveTaskClassification(taskText, pageProject) { return inlineClassifications(taskText) || pageProject || true; }

  return {
    parseRegistryYaml, tokenize, parseExpression, validateRegistry, classify, formatExpression,
    shouldShowClassification, scopeToken, inheritedRequirement, inlineClassifications,
    resolveTaskClassification,
  };
})
