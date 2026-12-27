"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { DEFAULT_PRESETS, parseTime, formatTime, validatePreset, getPhase, getTimeline, Timer } = require("../dist/timer-core.js");

const preset = { id: "test", name: "Test talk", warning: 8, talkEnd: 10, sessionEnd: 15 };

function clockTimer() {
  let clock = 100000;
  const timer = new Timer(preset, () => clock);
  return { timer, advance: (ms) => { clock += ms; } };
}

test("parseTime accepts only minutes:seconds and bounds seconds", () => {
  for (const [input, expected] of [["0:00", 0], ["08:09", 489], [" 15:00 ", 900], ["999:59", 59999]]) {
    assert.equal(parseTime(input), expected);
  }
  for (const input of ["", "10", "10:0", "1:60", "-1:00", "1:01.5", "1000:00", "1e2:00", "1:00junk", "1:00\n1:00", null, 10]) {
    assert.equal(parseTime(input), null, String(input));
  }
});

test("formatTime handles zero, long talks, and fractional seconds without signs", () => {
  assert.equal(formatTime(0), "00:00");
  assert.equal(formatTime(609), "10:09");
  assert.equal(formatTime(59999), "999:59");
  assert.equal(formatTime(60.9), "01:00");
  for (const invalid of [-1, NaN, Infinity, "60", null]) assert.throws(() => formatTime(invalid), TypeError);
});

test("presets require valid ascending cumulative times and a usable name", () => {
  for (const p of DEFAULT_PRESETS) assert.equal(validatePreset(p).valid, true);
  assert.equal(validatePreset(preset).valid, true);
  for (const change of [
    { warning: 0 }, { warning: 10 }, { warning: 10.5 }, { talkEnd: 7 },
    { sessionEnd: 10 }, { sessionEnd: 60000 }, { name: " " }, { name: "x".repeat(41) },
  ]) {
    assert.equal(validatePreset({ ...preset, ...change }).valid, false, JSON.stringify(change));
  }
  assert.equal(validatePreset(null).valid, false);
  assert.throws(() => new Timer({ ...preset, talkEnd: 5 }), RangeError);
});

test("phase boundaries switch immediately with a full Q&A countdown", () => {
  assert.deepEqual(
    [0, 1, 7999, 8000, 9999, 10000, 14999, 15000, 15999, 16000].map((ms) => {
      const state = getPhase(ms, preset);
      return [state.phase, state.displaySeconds, state.nextBell];
    }),
    [["presentation", 10, 1], ["presentation", 10, 1], ["presentation", 3, 1],
      ["warning", 2, 2], ["warning", 1, 2], ["qa", 5, 3], ["qa", 1, 3],
      ["overtime", 0, null], ["overtime", 0, null], ["overtime", 1, null]]
  );
  assert.equal(getPhase(7999, preset).label, "PRESENTATION");
  assert.equal(getPhase(8000, preset).label, "WRAP UP");
  assert.equal(getPhase(9999, preset).label, "WRAP UP");
  assert.equal(getPhase(10000, preset).label, "Q&A");
  assert.equal(getPhase(15000, preset).label, "OVERTIME");
  assert.equal(getPhase(10000, preset).phaseProgress, 0);
  assert.equal(getPhase(12500, preset).phaseProgress, 0.5);
  assert.equal(getPhase(20000, preset).progress, 1);
  assert.throws(() => getPhase(-1, preset), TypeError);
});

test("bells fire exactly once at each milestone", () => {
  const { timer, advance } = clockTimer();
  assert.equal(timer.tick().bell, null);
  timer.start();
  advance(7999);
  assert.equal(timer.tick().bell, null);
  advance(1);
  assert.equal(timer.tick().bell, 1);
  assert.equal(timer.tick().bell, null);
  advance(2000);
  assert.equal(timer.tick().bell, 2);
  assert.equal(timer.tick().bell, null);
  advance(5000);
  assert.equal(timer.tick().bell, 3);
  advance(200000);
  assert.equal(timer.tick().bell, null);
});

test("delayed or throttled callbacks catch up from timestamps and avoid stale bell cascades", () => {
  const { timer, advance } = clockTimer();
  timer.start();
  advance(12500);
  const delayed = timer.tick();
  assert.equal(delayed.elapsedMs, 12500);
  assert.equal(delayed.phase, "qa");
  assert.equal(delayed.displaySeconds, 3);
  assert.equal(delayed.bell, 2);
  assert.equal(timer.tick().bell, null);
  timer.reset().start();
  advance(60000);
  const late = timer.tick();
  assert.equal(late.phase, "overtime");
  assert.equal(late.label, "OVERTIME");
  assert.equal(late.displaySeconds, 45);
  assert.equal(late.bell, 3);
  assert.equal(timer.tick().bell, null);
  advance(61400);
  assert.equal(timer.tick().displaySeconds, 106);
  assert.equal(timer.tick().bell, null, "later catch-up must not replay any bell");
});

test("overtime counts upward across minute boundaries and pause/resume preserves it", () => {
  const { timer, advance } = clockTimer();
  timer.start();
  advance(15000);
  const boundary = timer.tick();
  assert.equal(boundary.label, "OVERTIME");
  assert.equal(boundary.displaySeconds, 0);
  assert.equal(boundary.bell, 3);
  advance(12750);
  const counting = timer.tick();
  assert.equal(counting.overtimeSeconds, 12);
  assert.equal(counting.remainingSeconds, 0);
  assert.equal(counting.progress, 1);
  assert.equal(counting.nextBell, null);
  timer.pause();
  advance(600000);
  const paused = timer.tick();
  assert.equal(paused.running, false);
  assert.equal(paused.displaySeconds, 12);
  assert.equal(paused.elapsedMs, 27750);
  assert.equal(paused.bell, null);
  timer.start();
  advance(250);
  assert.equal(timer.tick().displaySeconds, 13);
  advance(60000);
  const resumed = timer.tick();
  assert.equal(resumed.displaySeconds, 73);
  assert.equal(formatTime(resumed.displaySeconds), "01:13");
  assert.equal(resumed.bell, null, "resuming overtime must not replay end bells");
});

test("pause and resume preserve milliseconds and exclude all paused time", () => {
  const { timer, advance } = clockTimer();
  timer.start();
  advance(4321);
  timer.pause();
  const pausedPosition = getTimeline(timer.getElapsedMs(), timer.preset).positionFraction;
  advance(120000);
  assert.equal(timer.getElapsedMs(), 4321);
  assert.equal(getTimeline(timer.getElapsedMs(), timer.preset).positionFraction, pausedPosition);
  assert.equal(timer.tick().displaySeconds, 6);
  timer.start();
  advance(3678);
  assert.equal(timer.tick().bell, null);
  advance(1);
  assert.equal(timer.tick().bell, 1);
  assert.equal(timer.getElapsedMs(), 8000);
  assert.ok(getTimeline(timer.getElapsedMs(), timer.preset).positionFraction > pausedPosition);
});

test("pausing across an unrendered bell boundary neither rings nor queues that bell", () => {
  for (const boundaryMs of [8000, 10000, 15000]) {
    for (const renderWhilePaused of [false, true]) {
      const { timer, advance } = clockTimer();
      timer.start();
      advance(boundaryMs - 1);
      timer.tick();
      advance(2);
      timer.pause();
      if (renderWhilePaused) {
        const paused = timer.tick();
        assert.equal(paused.running, false);
        assert.equal(paused.elapsedMs, boundaryMs + 1);
        assert.equal(paused.bell, null);
      }
      advance(30000);
      timer.start();
      assert.equal(timer.tick().bell, null, "resume must not replay the boundary consumed while paused");
    }
  }
});

test("repeated start and pause calls do not change the clock", () => {
  const { timer, advance } = clockTimer();
  timer.pause().pause().start();
  advance(1000);
  timer.start();
  advance(1000);
  assert.equal(timer.getElapsedMs(), 2000);
  timer.pause();
  advance(2000);
  timer.pause();
  assert.equal(timer.getElapsedMs(), 2000);
});

test("reset re-arms bells and restores the full countdown", () => {
  const { timer, advance } = clockTimer();
  timer.start();
  advance(8000);
  assert.equal(timer.tick().bell, 1);
  timer.pause();
  timer.reset();
  assert.equal(timer.tick().displaySeconds, 10);
  assert.equal(timer.tick().bell, null);
  timer.start();
  advance(8000);
  assert.equal(timer.tick().bell, 1);
  timer.reset().setPreset(DEFAULT_PRESETS[1]);
  assert.equal(timer.tick().displaySeconds, 1200);
  assert.equal(timer.running, false);
});

test("preset changes automatically reset running, paused, Q&A and overtime timers and re-arm all bells", () => {
  const nextPreset = { id: "next", name: "Next talk", warning: 2, talkEnd: 4, sessionEnd: 6 };
  for (const scenario of [
    { name: "running", elapsed: 3000 },
    { name: "paused", elapsed: 9000, paused: true },
    { name: "Q&A", elapsed: 12000 },
    { name: "overtime", elapsed: 19000 },
  ]) {
    const { timer, advance } = clockTimer();
    timer.start();
    advance(scenario.elapsed);
    timer.tick();
    if (scenario.paused) timer.pause();
    assert.equal(timer.setPreset(nextPreset), timer);
    assert.equal(timer.running, false, scenario.name);
    assert.equal(timer.getElapsedMs(), 0, scenario.name);
    assert.equal(getTimeline(timer.getElapsedMs(), timer.preset).positionFraction, 0, scenario.name);
    assert.deepEqual(timer.preset, nextPreset);
    assert.equal(timer.tick().displaySeconds, 4);
    assert.equal(timer.tick().bell, null);
    advance(5000);
    assert.equal(timer.getElapsedMs(), 0, "the new preset waits for an explicit Start");
    timer.start();
    for (const bell of [1, 2, 3]) {
      advance(2000);
      assert.equal(timer.tick().bell, bell, `${scenario.name}: bell ${bell} is re-armed`);
      assert.equal(timer.tick().bell, null);
    }
  }
});

test("invalid preset changes preserve an active timer and its bell state", () => {
  const { timer, advance } = clockTimer();
  timer.start();
  advance(8500);
  assert.equal(timer.tick().bell, 1);
  const before = timer.preset;
  assert.throws(() => timer.setPreset({ ...preset, warning: 11 }), RangeError);
  assert.equal(timer.preset, before);
  assert.equal(timer.running, true);
  assert.equal(timer.getElapsedMs(), 8500);
  assert.equal(timer.tick().bell, null, "an invalid edit cannot re-arm an already-fired bell");
  advance(1500);
  assert.equal(timer.tick().bell, 2);
});

test("a backward clock adjustment neither reverses the timer nor stalls future ticks", () => {
  const { timer, advance } = clockTimer();
  timer.start();
  advance(6000);
  assert.equal(timer.getElapsedMs(), 6000);
  advance(-3600000);
  assert.equal(timer.getElapsedMs(), 6000);
  advance(1000);
  assert.equal(timer.getElapsedMs(), 7000);
  advance(1000);
  assert.equal(timer.tick().bell, 1);
  timer.pause();
  advance(-3600000);
  timer.start();
  advance(2000);
  assert.equal(timer.tick().bell, 2);
});

test("caller changes to a preset cannot silently change a running timer", () => {
  const original = { ...preset };
  const timer = new Timer(original, () => 0);
  original.talkEnd = 100;
  assert.equal(timer.tick().displaySeconds, 10);
  assert.equal(Object.isFrozen(timer.preset), true);
});

test("invalid clocks fail before starting instead of corrupting elapsed time", () => {
  assert.throws(() => new Timer(preset, 123), TypeError);
  const timer = new Timer(preset, () => NaN);
  assert.throws(() => timer.start(), TypeError);
  assert.equal(timer.running, false);
});
