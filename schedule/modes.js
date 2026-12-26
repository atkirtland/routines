/* Schedule Runner modes. */
(function (factory) {
  if (typeof module === "object" && module.exports) module.exports = factory;
  return factory;
})(function () {
  "use strict";

  // Modes and analysis share the same tag rules as the calendar.
  function splitTags(tags) {
    return String(tags || "").split(",").map(tag => tag.trim()).filter(Boolean);
  }
  function entryTags(entry) {
    const token = entry.body?.trim().split(/\s+/, 1)[0] || "";
    return token.startsWith("[[") || token.startsWith('"') ? "" : token;
  }
  const isSleepEntry = entry => splitTags(entryTags(entry)).includes("z");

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

  return {
    splitTags, entryTags, isSleepEntry, compileModes, matchingModes, groupCategories, categoryMap,
    categoryConflict, modeColor,
  };
})
