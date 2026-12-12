/* Clock recovery and cue decisions. No DOM, networking or audio side effects. */
(function (root, factory) {
  "use strict";
  const api = factory(typeof module === "object" && module.exports
    ? require("./timer-core.js") : root.PresentationTimerCore);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.PresentationTimerRun = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (core) {
  "use strict";

  // Each tab owns its running schedule. A later selection in another tab only
  // supplies the defaults for a fresh run, never the schedule of this one.
  function localSnapshot(saved, now) {
    const index = core.DEFAULT_PRESETS.findIndex(p => p.id === saved?.preset?.id);
    if (index < 0 || !core.validatePreset(saved.preset).valid || typeof saved.running !== "boolean"
      || !Number.isFinite(saved.savedAt) || !Number.isFinite(saved.elapsedMs) || saved.elapsedMs < 0) return null;
    const elapsedMs = saved.elapsedMs + (saved.running ? Math.max(0, now - saved.savedAt) : 0);
    if (!Number.isSafeInteger(Math.floor(elapsedMs))) return null;
    const { id, name, warning, talkEnd, sessionEnd } = saved.preset;
    return { index, preset: { id, name: name.trim(), warning, talkEnd, sessionEnd }, elapsedMs, running: saved.running };
  }

  function recoveryTarget(url, matches, saved) {
    if (matches(saved) && saved.role === "host" && saved.hostToken) return { saved };
    const code = url.searchParams.get("inviteRoom");
    const sessionId = url.searchParams.get("inviteSession");
    if (!/^\d{6}$/.test(code) || !/^[a-f0-9]{32}$/.test(sessionId)) return null;
    const next = new URL(url.href);
    next.searchParams.set("room", code);
    next.searchParams.set("session", sessionId);
    next.searchParams.set("pair", "1");
    next.searchParams.set("usePresenterClock", "1");
    for (const key of ["reconnect", "inviteRoom", "inviteSession"]) next.searchParams.delete(key);
    return { url: next, code, sessionId };
  }

  class SharedCues {
    constructor() { this.reset(); }
    reset() { this.runId = null; this.count = 0; }
    read(view, { hold, quiet, viewer, ended }) {
      const state = view.state;
      const elapsedMs = hold ?? view.elapsedMs;
      const passed = core.highestPassedBell(elapsedMs, state.preset);
      if (this.runId !== state.runId) {
        this.runId = state.runId;
        this.count = state.status === "ready" ? 0 : passed;
      }
      const running = view.running && !ended;
      let bell = null;
      // A pending pause can span a boundary even though the authoritative
      // pause precedes it. Never advance the cue cursor from speculative time.
      if (!running) this.count = passed;
      else if (hold == null && !quiet && passed > this.count) {
        this.count = passed;
        if (!viewer) bell = passed;
      }
      return { elapsedMs, running, ...core.getPhase(elapsedMs, state.preset), bell };
    }
  }

  return Object.freeze({ localSnapshot, recoveryTarget, SharedCues });
});
