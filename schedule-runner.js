/* Schedule Runner core. Works in Obsidian (window.ScheduleRunner) and Node. */
(function (root) {
  "use strict";

  const paths = [
    "schedule/registry.js",
    "schedule/modes.js",
    "schedule/blocks.js",
    "schedule/block-editing.js",
    "schedule/analysis-model.js",
  ];

  function initialize(factories) {
    const components = {};
    for (const factory of factories) Object.assign(components, factory(components));
    const { TIME, splitTags, isSleepEntry, categoryMap, randomUniqueId, editedBlockBody, nextOccurrence, lineEnding, ...api } = components;
    root.ScheduleRunner = api;
    return api;
  }

  if (typeof module === "object" && module.exports) {
    module.exports = initialize(paths.map(name => require("./" + name)));
    return;
  }

  return async function loadScheduleRunner(loader) {
    return initialize(await Promise.all(paths.map(name => loader.load(name))));
  };
})(globalThis)
