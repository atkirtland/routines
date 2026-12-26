/* Style for the routine runners. */
(function (factory) {
  if (typeof module === "object" && module.exports) module.exports = factory;
  return factory;
})(function (dependencies) {
  "use strict";
  const { SHARED_CSS, primeDurationSound } = dependencies;

  const SHARED_STYLE_ID = "routine-runner-shared-style";

  function installStyles(doc = document) {
    const stale = doc.getElementById("routine-runner-shared-selection-style");
    if (stale) stale.remove();
    let style = doc.getElementById(SHARED_STYLE_ID);
    if (!style) {
      style = doc.createElement("style");
      style.id = SHARED_STYLE_ID;
      doc.head.appendChild(style);
    }
    style.textContent = SHARED_CSS;
    // Web Audio must be resumed synchronously from a user gesture. Listening at
    // document level lets the click (or key press) that starts an async runner
    // unlock the context before the task card is rendered.
    if (!doc.__routineRunnerDurationSoundUnlock && typeof doc.addEventListener === "function") {
      doc.__routineRunnerDurationSoundUnlock = true;
      doc.addEventListener("pointerdown", primeDurationSound, true);
      doc.addEventListener("keydown", primeDurationSound, true);
    }
  }

  return { installStyles };
})
