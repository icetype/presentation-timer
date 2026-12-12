"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { SharedCues, localSnapshot } = require("../dist/run-state.js");
const preset = require("../dist/timer-core.js").DEFAULT_PRESETS[1];

for (const [index, second] of [preset.warning, preset.talkEnd, preset.sessionEnd].entries()) {
  test("delayed pause before bell " + (index + 1) + " preserves exactly one future cue", () => {
    const cues = new SharedCues();
    const state = { status: "running", runId: "run", preset };
    const read = (elapsedMs, options = {}) => cues.read({ state, elapsedMs, running: state.status === "running" }, options);
    const boundary = second * 1000;
    const before = boundary - 250;
    read(before);
    const held = read(boundary + 1200, { hold: before, quiet: true });
    assert.equal(held.bell, null);
    assert.equal(held.elapsedMs, before);
    state.status = "paused";
    assert.equal(read(before).bell, null);
    state.status = "running";
    assert.equal(read(boundary).bell, index + 1);
    assert.equal(read(boundary + 100).bell, null);
  });
}

test("invalid tab records cannot replace the selected preset", () => {
  const record = { preset, elapsedMs: 5000, running: true, savedAt: 1000 };
  for (const change of [{ running: 1 }, { elapsedMs: -1 }, { savedAt: NaN },
    { preset: { ...preset, id: "unknown" } }, { preset: { ...preset, warning: 0 } }]) {
    assert.equal(localSnapshot({ ...record, ...change }, 2000), null);
  }
  assert.equal(localSnapshot(record, 2000).elapsedMs, 6000);
});
