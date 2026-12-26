/* Reusable nested-task component for Routine Runner and other DataviewJS views. */
import RR from "./routine-runner.js";
import cache from "./shared/cache.js";
import notifications from "./shared/notifications.js";
import taskEditing from "./routine/task-editing.js";
import session from "./routine/session.js";
import selection from "./routine/selection.js";
import runView from "./routine/run-view.js";
import style from "./routine/style.js";

export default function createRoutineRunnerEmbed(SHARED_CSS) {
  const components = { requireCore: () => RR, SHARED_CSS };
  for (const factory of [cache, notifications, taskEditing, session, selection, runView, style]) {
    Object.assign(components, factory(components));
  }
  const { requireCore: _core, SHARED_CSS: _css, sessionModel, taskKey, showTaskEditMenu, ...api } = components;
  return api;
}
