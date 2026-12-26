/* Notifications for the routine runners. */
(function (factory) {
  if (typeof module === "object" && module.exports) module.exports = factory;
  return factory;
})(function (dependencies) {
  "use strict";
  const { requireCore } = dependencies;

  let durationAudioContext = null;

  function audioContext() {
    if (durationAudioContext) return durationAudioContext;
    const AudioContext = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioContext) return null;
    try { durationAudioContext = new AudioContext(); } catch (_) { return null; }
    return durationAudioContext;
  }

  function primeDurationSound() {
    const context = audioContext();
    if (context?.state === "suspended") context.resume().catch(() => {});
  }

  function playDurationSound() {
    const context = audioContext();
    if (!context) return false;
    try {
      if (context.state === "suspended") context.resume().catch(() => {});
      const start = context.currentTime;
      const gain = context.createGain();
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.16, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.55);
      gain.connect(context.destination);
      [[659.25, 0], [880, 0.2]].forEach(([frequency, delay]) => {
        const oscillator = context.createOscillator();
        oscillator.type = "sine";
        oscillator.frequency.setValueAtTime(frequency, start + delay);
        oscillator.connect(gain);
        oscillator.start(start + delay);
        oscillator.stop(start + delay + 0.32);
      });
      return true;
    } catch (_) { return false; }
  }

  // Obsidian desktop runs this view in Electron's renderer, where the standard
  // Web Notification constructor is the supported system-notification path.
  // This is intentionally the same call that works in Obsidian's dev console:
  // new Notification(title, { body }). Most mobile WebViews do not expose it.
  function sendDesktopNotification(title, body) {
    const WebNotification = globalThis.Notification;
    const show = () => {
      try {
        const notification = new WebNotification(title, { body: body || "", silent: true });
        // Construction can succeed before the OS reports a delivery failure.
        notification.onerror = error => {
          console.warn("Routine Runner: Notification failed", error);
        };
        return true;
      }
      catch (error) { console.warn("Routine Runner: Notification failed", error); return false; }
    };
    if (typeof WebNotification !== "function" || WebNotification.permission === "denied") return false;
    if (WebNotification.permission === "granted") return show();
    // Some Electron versions expose the constructor without a meaningful
    // permission property. In that case, try the known-working constructor.
    if (WebNotification.permission == null) return show();
    Promise.resolve(WebNotification.requestPermission?.())
      .then(permission => { if (permission === "granted") show(); })
      .catch(error => console.warn("Routine Runner: notification permission failed", error));
    return true;
  }

  function notifyDurationEnd(task) {
    playDurationSound();
    const core = requireCore();
    sendDesktopNotification("Planned time reached", task ? `${task.display} (${core.formatDuration(task.estimateMs)})` : "");
  }

  function crossedPlannedDuration(previousElapsed, elapsed, estimateMs) {
    return Number(estimateMs) > 0 && previousElapsed < estimateMs && elapsed >= estimateMs;
  }

  return {
    crossedPlannedDuration, primeDurationSound, playDurationSound, sendDesktopNotification,
    notifyDurationEnd,
  };
})
