/* Reusable nested-task component for Routine Runner and other DataviewJS views. */
(function (root) {
  "use strict";

  const paths = [
    "shared/cache.js",
    "shared/notifications.js",
    "routine/task-editing.js",
    "routine/session.js",
    "routine/selection.js",
    "routine/run-view.js",
    "routine/style.js",
  ];

  function initialize(factories, SHARED_CSS, RR) {
    function requireCore() {
      if (!RR) throw new Error("RoutineRunner core must be loaded before routine-runner-embed.js");
      return RR;
    }
    const components = { requireCore, SHARED_CSS };
    for (const factory of factories) Object.assign(components, factory(components));
    const { requireCore: _core, SHARED_CSS: _css, sessionModel, taskKey, showTaskEditMenu, ...api } = components;
    root.RoutineRunnerEmbed = api;
    return api;
  }

  if (typeof module === "object" && module.exports) {
    const fs = require("node:fs");
    const path = require("node:path");
    module.exports = initialize(paths.map(name => require("./" + name)), fs.readFileSync(path.join(__dirname, "routine/shared.css"), "utf8"), root.RoutineRunner);
    return;
  }

  return async function loadRoutineRunnerEmbed(loader) {
    const factories = await Promise.all(paths.map(name => loader.load(name)));
    return initialize(factories, await loader.read("routine/shared.css"), root.RoutineRunner);
  };
})(globalThis)
