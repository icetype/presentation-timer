"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { DEFAULT_PRESETS, getPhase, getTimeline } = require("../dist/timer-core.js");

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} should equal ${expected}`);
}

test("timeline uses one proportional scale with Q&A ending at 95%", () => {
  const preset = DEFAULT_PRESETS[1];
  const timeline = getTimeline(22 * 60 * 1000, preset);
  near(timeline.reminderFraction, 0.684);
  near(timeline.talkEndFraction - timeline.reminderFraction, 0.076);
  near(timeline.sessionEndFraction - timeline.talkEndFraction, 0.19);
  near(1 - timeline.sessionEndFraction, 0.05);
  near(timeline.positionFraction, 0.836);
  assert.equal(timeline.sessionEndFraction, 0.95);
  assert.equal(timeline.fadeStartFraction, 0.975);
  assert.equal(getPhase(22 * 60 * 1000, preset).displaySeconds, 180);

  for (const [seconds, fraction] of [[0, 0], [1080, 0.684], [1200, 0.76], [1500, 0.95]]) {
    near(getTimeline(seconds * 1000, preset).positionFraction, fraction);
  }
});

test("timeline preserves time ratios for every preset and short or long custom schedules", () => {
  const presets = [
    ...DEFAULT_PRESETS,
    { name: "Shortest", warning: 1, talkEnd: 2, sessionEnd: 3 },
    { name: "Longest", warning: 1, talkEnd: 59998, sessionEnd: 59999 },
  ];
  for (const preset of presets) {
    const before = { ...preset };
    const timeline = getTimeline(preset.sessionEnd * 500, preset);
    near(timeline.positionFraction, 0.475);
    near(timeline.reminderFraction / timeline.talkEndFraction, preset.warning / preset.talkEnd);
    near(timeline.talkEndFraction / timeline.sessionEndFraction, preset.talkEnd / preset.sessionEnd);
    assert.ok(timeline.reminderFraction > 0);
    assert.ok(timeline.reminderFraction < timeline.talkEndFraction);
    assert.ok(timeline.talkEndFraction < timeline.sessionEndFraction);
    assert.deepEqual(preset, before, "timeline calculation must not change saved or synchronized presets");
  }
});

test("overtime fades halfway through its 5% span and caps only the marker", () => {
  const preset = DEFAULT_PRESETS[1];
  const endMs = preset.sessionEnd * 1000;
  const timeline = getTimeline(endMs, preset);
  const overtimeSpanMs = timeline.horizonMs - endMs;
  assert.ok(Math.abs(overtimeSpanMs - endMs / 19) < 1e-8);
  near(getTimeline(endMs + overtimeSpanMs / 2, preset).positionFraction, timeline.fadeStartFraction);
  assert.ok(getTimeline(timeline.horizonMs - 1, preset).positionFraction < 1);
  assert.equal(getTimeline(timeline.horizonMs, preset).positionFraction, 1);
  assert.equal(getTimeline(timeline.horizonMs + 1, preset).positionFraction, 1);

  for (const extraSeconds of [135, 3600, 1000000]) {
    const elapsedMs = endMs + extraSeconds * 1000;
    assert.equal(getTimeline(elapsedMs, preset).positionFraction, 1);
    assert.equal(getPhase(elapsedMs, preset).overtimeSeconds, extraSeconds,
      "the full overtime counter must continue after the marker reaches the edge");
  }
});

test("timeline rejects invalid elapsed time and invalid schedules before producing CSS positions", () => {
  for (const elapsedMs of [-1, NaN, Infinity, -Infinity, "0", null, undefined]) {
    assert.throws(() => getTimeline(elapsedMs, DEFAULT_PRESETS[1]), TypeError);
  }
  for (const preset of [null, {}, { ...DEFAULT_PRESETS[1], warning: 0 },
    { ...DEFAULT_PRESETS[1], talkEnd: DEFAULT_PRESETS[1].sessionEnd }, { ...DEFAULT_PRESETS[1], sessionEnd: 60000 }]) {
    assert.throws(() => getTimeline(0, preset), RangeError);
  }
  assert.equal(getTimeline(Number.MAX_VALUE, DEFAULT_PRESETS[1]).positionFraction, 1);
});
