/* Presentation Timer — dependency-free timing and validation. */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.PresentationTimerCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const MAX_SECONDS = 999 * 60 + 59;
  const DEFAULT_PRESETS = Object.freeze([
    Object.freeze({ id: "short", name: "Short talk", warning: 600, talkEnd: 720, sessionEnd: 900 }),
    Object.freeze({ id: "standard", name: "Standard talk", warning: 1080, talkEnd: 1200, sessionEnd: 1500 }),
    Object.freeze({ id: "long", name: "Long talk", warning: 1500, talkEnd: 1800, sessionEnd: 2400 }),
  ]);

  /** Parse 1–3 minute digits and exactly two second digits; return null if invalid. */
  function parseTime(value) {
    if (typeof value !== "string") return null;
    const match = /^(\d{1,3}):([0-5]\d)$/.exec(value.trim());
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
  }

  /** Display nonnegative seconds as MM:SS (minute values may exceed two digits). */
  function formatTime(seconds) {
    if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) {
      throw new TypeError("Time must be a finite, nonnegative number of seconds.");
    }
    const whole = Math.floor(seconds);
    return String(Math.floor(whole / 60)).padStart(2, "0") + ":" + String(whole % 60).padStart(2, "0");
  }

  /** Return field-specific errors. All three times are elapsed seconds from the start. */
  function validatePreset(preset) {
    const errors = {};
    const value = preset && typeof preset === "object" ? preset : {};
    if (typeof value.name !== "string" || !value.name.trim() || value.name.trim().length > 40) {
      errors.name = "Use a preset name of 1–40 characters.";
    }
    for (const field of ["warning", "talkEnd", "sessionEnd"]) {
      if (!Number.isInteger(value[field]) || value[field] <= 0 || value[field] > MAX_SECONDS) {
        errors[field] = "Enter a time from 0:01 to 999:59.";
      }
    }
    if (!errors.warning && !errors.talkEnd && value.warning >= value.talkEnd) {
      errors.warning = "The reminder must come before the talk ends.";
    }
    if (!errors.talkEnd && !errors.sessionEnd && value.talkEnd >= value.sessionEnd) {
      errors.sessionEnd = "Q&A must end after the talk ends.";
    }
    return { valid: Object.keys(errors).length === 0, errors };
  }

  function checkedPreset(preset) {
    const validation = validatePreset(preset);
    if (!validation.valid) {
      const error = new RangeError(Object.values(validation.errors).join(" "));
      error.errors = validation.errors;
      throw error;
    }
    return Object.freeze({
      id: preset.id,
      name: preset.name.trim(),
      warning: preset.warning,
      talkEnd: preset.talkEnd,
      sessionEnd: preset.sessionEnd,
    });
  }

  function phaseFor(elapsedMs, preset) {
    const elapsedSeconds = elapsedMs / 1000;
    let phase, label, remainingSeconds = 0, overtimeSeconds = 0, phaseProgress, nextBell;
    if (elapsedSeconds < preset.talkEnd) {
      phase = elapsedSeconds < preset.warning ? "presentation" : "warning";
      label = phase === "warning" ? "WRAP UP" : "PRESENTATION";
      remainingSeconds = Math.ceil(preset.talkEnd - elapsedSeconds);
      phaseProgress = elapsedSeconds / preset.talkEnd;
      nextBell = phase === "presentation" ? 1 : 2;
    } else if (elapsedSeconds < preset.sessionEnd) {
      phase = "qa";
      label = "Q&A";
      remainingSeconds = Math.ceil(preset.sessionEnd - elapsedSeconds);
      phaseProgress = (elapsedSeconds - preset.talkEnd) / (preset.sessionEnd - preset.talkEnd);
      nextBell = 3;
    } else {
      phase = "overtime";
      label = "OVERTIME";
      overtimeSeconds = Math.floor(elapsedSeconds - preset.sessionEnd);
      phaseProgress = 1;
      nextBell = null;
    }
    return {
      phase,
      label,
      remainingSeconds,
      overtimeSeconds,
      displaySeconds: phase === "overtime" ? overtimeSeconds : remainingSeconds,
      progress: Math.min(1, elapsedSeconds / preset.sessionEnd),
      phaseProgress: Math.min(1, phaseProgress),
      nextBell,
    };
  }

  function getPhase(elapsedMs, preset) {
    if (typeof elapsedMs !== "number" || !Number.isFinite(elapsedMs) || elapsedMs < 0) {
      throw new TypeError("Elapsed time must be finite, nonnegative milliseconds.");
    }
    return phaseFor(elapsedMs, checkedPreset(preset));
  }

  /**
   * One linear scale for the complete timeline: Q&A ends at 95%, and the final
   * 5% shows overtime. Its second half fades out; the marker stays at the edge.
   */
  function getTimeline(elapsedMs, preset) {
    if (typeof elapsedMs !== "number" || !Number.isFinite(elapsedMs) || elapsedMs < 0) {
      throw new TypeError("Elapsed time must be finite, nonnegative milliseconds.");
    }
    const schedule = checkedPreset(preset);
    const sessionEndFraction = 0.95;
    const sessionEndMs = schedule.sessionEnd * 1000;
    const horizonMs = sessionEndMs / sessionEndFraction;
    return {
      reminderFraction: sessionEndFraction * schedule.warning / schedule.sessionEnd,
      talkEndFraction: sessionEndFraction * schedule.talkEnd / schedule.sessionEnd,
      sessionEndFraction,
      positionFraction: elapsedMs >= horizonMs ? 1 : elapsedMs / sessionEndMs * sessionEndFraction,
      fadeStartFraction: 0.975,
      horizonMs,
    };
  }

  function highestPassedBell(elapsedMs, preset) {
    if (elapsedMs >= preset.sessionEnd * 1000) return 3;
    if (elapsedMs >= preset.talkEnd * 1000) return 2;
    return elapsedMs >= preset.warning * 1000 ? 1 : 0;
  }

  /**
   * Timestamp-based timer, with no interval or browser dependencies.
   * start/pause/reset/setPreset return this. tick() supplies a one-shot bell number.
   * Both progress values run from 0 to 1. The warning shares the presentation's
   * phase progress. A delayed tick emits only the latest crossed bell.
   */
  class Timer {
    constructor(preset, now = () => Date.now()) {
      if (typeof now !== "function") throw new TypeError("The clock must be a function.");
      this.preset = checkedPreset(preset);
      this.running = false;
      this._now = now;
      this._elapsedMs = 0;
      this._baseElapsedMs = 0;
      this._startedAt = null;
      this._lastClockAt = null;
      this._lastBell = 0;
    }

    _readClock() {
      const stamp = this._now();
      if (typeof stamp !== "number" || !Number.isFinite(stamp)) {
        throw new TypeError("The clock must return finite milliseconds.");
      }
      return stamp;
    }

    getElapsedMs() {
      if (this.running) {
        const stamp = this._readClock();
        // Rebase a backward wall-clock correction so the display never gains time
        // and immediately continues advancing on subsequent clock readings.
        if (stamp < this._lastClockAt) this._startedAt -= this._lastClockAt - stamp;
        this._lastClockAt = stamp;
        this._elapsedMs = Math.max(this._elapsedMs, this._baseElapsedMs + stamp - this._startedAt);
      }
      return this._elapsedMs;
    }

    start() {
      if (this.running) return this;
      const stamp = this._readClock();
      this._baseElapsedMs = this._elapsedMs;
      this._startedAt = stamp;
      this._lastClockAt = stamp;
      this.running = true;
      return this;
    }

    pause() {
      const elapsedMs = this.getElapsedMs();
      this._lastBell = Math.max(this._lastBell, highestPassedBell(elapsedMs, this.preset));
      this.running = false;
      this._startedAt = null;
      this._lastClockAt = null;
      return this;
    }

    reset() {
      this.running = false;
      this._elapsedMs = 0;
      this._baseElapsedMs = 0;
      this._startedAt = null;
      this._lastClockAt = null;
      this._lastBell = 0;
      return this;
    }

    restore({ elapsedMs, running, lastBell }) {
      if (!Number.isFinite(elapsedMs) || elapsedMs < 0 || typeof running !== "boolean") {
        throw new TypeError("Invalid saved timer state.");
      }
      this.reset();
      this._elapsedMs = elapsedMs;
      this._lastBell = Math.max(
        highestPassedBell(elapsedMs, this.preset),
        Number.isInteger(lastBell) && lastBell >= 0 && lastBell <= 3 ? lastBell : 0,
      );
      if (running) this.start();
      return this;
    }

    setPreset(preset) {
      // Validate before changing a running timer. A valid preset starts a
      // fresh, stopped countdown with all automatic bells armed again.
      this.preset = checkedPreset(preset);
      return this.reset();
    }

    tick() {
      const elapsedMs = this.getElapsedMs();
      const highestPassed = highestPassedBell(elapsedMs, this.preset);
      // Pausing between display ticks can cross a bell boundary. Consume it
      // silently while paused so Pause neither starts nor queues a new bell.
      const bell = this.running && highestPassed > this._lastBell ? highestPassed : null;
      this._lastBell = Math.max(this._lastBell, highestPassed);
      return { elapsedMs, running: this.running, ...phaseFor(elapsedMs, this.preset), bell };
    }
  }

  return Object.freeze({ MAX_SECONDS, DEFAULT_PRESETS, parseTime, formatTime, validatePreset, getPhase, getTimeline, highestPassedBell, Timer });
});
