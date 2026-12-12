/* Wire fields and transitions shared by the two-device transports. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PresentationTimerHandover = api;
})(globalThis, function () {
  "use strict";
  function address(value) {
    return value && typeof value.code === "string" && /^\d{6}$/.test(value.code)
      && typeof value.sessionId === "string" && /^[a-f0-9]{32}$/.test(value.sessionId);
  }
  function same(a, b) {
    return Boolean(a && b && a.code === b.code && a.sessionId === b.sessionId);
  }
  function ref(value) { return Object.freeze({ code: value.code, sessionId: value.sessionId }); }
  function validPresets(bank, active, check) {
    const ids = ["short", "standard", "long"];
    return Array.isArray(bank) && bank.length === ids.length
      && ids.every((id, i) => bank[i]?.id === id && check(bank[i]))
      && bank.some(p => ["id", "name", "warning", "talkEnd", "sessionEnd"].every(key => p[key] === active?.[key]));
  }
  function withActivePreset(bank, preset) {
    if (!bank?.some(p => p.id === preset.id)) return undefined;
    return bank.map(p => p.id === preset.id ? preset : p);
  }
  function copyBank(bank) {
    return Object.freeze(bank.map(({ id, name, warning, talkEnd, sessionEnd }) =>
      Object.freeze({ id, name, warning, talkEnd, sessionEnd })));
  }
  function validClock(clock) {
    return clock && ["ready", "paused", "running"].includes(clock.status)
      && Number.isFinite(clock.elapsedMs) && clock.elapsedMs >= 0
      && (clock.status !== "ready" || clock.elapsedMs === 0);
  }
  function validCount(value) {
    return Number.isSafeInteger(value) && value > 0 && value <= 10000;
  }
  function adjustedElapsed(elapsedMs, seconds) {
    if (![1, 10, 60].includes(Math.abs(seconds)) || !Number.isInteger(seconds)) {
      throw new RangeError("Use a 1, 10 or 60 second adjustment.");
    }
    return Math.max(0, elapsedMs + seconds * 1000);
  }
  function validSound(value) {
    return typeof value?.autoBells === "boolean" && Number.isFinite(value.volume) && value.volume >= 0 && value.volume <= 1;
  }
  function fields(state) {
    const result = {};
    if (state.handoverFrom && validCount(state.expectedPresenters)) result.expectedPresenters = state.expectedPresenters;
    if (state.recoveredClock === true) result.recoveredClock = true;
    if (state.presets) result.presets = copyBank(state.presets);
    if (state.invitation && state.handoverPresets) result.handoverPresets = copyBank(state.handoverPresets);
    if (state.invitation && state.handoverFrom && validSound(state.handoverSound)) {
      const { volume, autoBells } = state.handoverSound;
      result.handoverSound = Object.freeze({ volume, autoBells });
    }
    if (address(state.handoverFrom)) result.handoverFrom = ref(state.handoverFrom);
    if (address(state.handoverTo)) result.handoverTo = ref(state.handoverTo);
    if (state.awaitingHandover === true) result.awaitingHandover = true;
    if (state.handoverCommitted === true) result.handoverCommitted = true;
    return result;
  }
  function validate(state) {
    return (state.expectedPresenters === undefined || (state.handoverFrom && validCount(state.expectedPresenters)))
      && (state.handoverSound === undefined || (state.invitation && state.handoverFrom && validSound(state.handoverSound)))
      && (!state.handoverFrom || (address(state.handoverFrom) && state.handoverFrom.code !== state.code))
      && (!state.handoverTo || (address(state.handoverTo) && state.handoverTo.code !== state.code && state.status === "ready" && !state.invitation && !state.awaitingHandover))
      && (!state.handoverCommitted || Boolean(state.handoverTo))
      && (!state.awaitingHandover || (Boolean(state.handoverFrom) && !state.invitation && state.status === "ready"));
  }
  const actions = ["prepare-handover", "commit-handover", "cancel-handover", "accept-handover"];
  // Apply to a private copy before publishing its revision. A committed source
  // is read-only even if a delayed controller retries an old timer action.
  function apply(state, type, target) {
    if (state.handoverCommitted) throw Error("The next timekeeper now controls the timer.");
    if (type === "accept-handover" && state.awaitingHandover) {
      delete state.awaitingHandover;
      return;
    }
    if (state.awaitingHandover) throw Error("Waiting for the current timekeeper to finish the handover.");
    if (type === "prepare-handover" && state.status === "ready" && !state.handoverTo && address(target) && target.code !== state.code) {
      state.handoverTo = ref(target);
      return;
    }
    if (type === "commit-handover" && same(state.handoverTo, target)) {
      state.handoverCommitted = true;
      return;
    }
    if (type === "cancel-handover" && same(state.handoverTo, target)) {
      delete state.handoverTo;
      return;
    }
    if (actions.includes(type)) throw Error("Handover changed. Check the current connection and try again.");
    if (state.handoverTo) throw Error("Cancel handover before starting or editing this timer.");
  }
  return Object.freeze({ address, same, ref, fields, withActivePreset, validClock, validCount, adjustedElapsed, validSound, validPresets, validate, actions, apply, inviteTtl: 10 * 60 * 1000 });
});
