"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const BellAudio = require("../dist/bell-audio.js");

function audioEnvironment(t, { resume = "immediate", initializationFailures = 0 } = {}) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  const contexts = [];
  const parameter = () => ({
    value: 1,
    cancelScheduledValues() {},
    setTargetAtTime(value) { this.value = value; },
    setValueAtTime(value) { this.value = value; },
    exponentialRampToValueAtTime(value) { this.value = value; },
    linearRampToValueAtTime(value) { this.value = value; },
  });
  class FakeContext {
    constructor() {
      this.state = "suspended";
      this.currentTime = 0;
      this.sampleRate = 48000;
      this.destination = {};
      this.sources = [];
      this.nodes = [];
      this.buffers = [];
      this.pendingResumes = [];
      this.resumeCalls = 0;
      this.stateListeners = new Set();
      contexts.push(this);
    }
    addEventListener(type, listener) {
      if (type === "statechange") this.stateListeners.add(listener);
    }
    emitStateChange() {
      for (const listener of this.stateListeners) listener({ target: this });
    }
    setState(state) {
      this.state = state;
      this.emitStateChange();
    }
    close() {
      this.setState("closed");
      return Promise.resolve();
    }
    node() {
      const node = { disconnected: false, connections: [],
        connect(target) { this.connections.push(target); },
        disconnect() { this.disconnected = true; this.connections = []; } };
      this.nodes.push(node);
      return node;
    }
    createGain() { return Object.assign(this.node(), { gain: parameter() }); }
    createDynamicsCompressor() {
      return Object.assign(this.node(), { threshold: parameter(), knee: parameter(), ratio: parameter(), attack: parameter(), release: parameter() });
    }
    createWaveShaper() { return Object.assign(this.node(), { curve: null, oversample: "none" }); }
    createBuffer(channels, length, sampleRate) {
      if (initializationFailures > 0) {
        initializationFailures--;
        throw new Error("Audio initialization unavailable");
      }
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      const buffer = { duration: length / sampleRate, sampleRate, length, getChannelData: (channel) => data[channel] };
      this.buffers.push(buffer);
      return buffer;
    }
    source(kind) {
      const node = Object.assign(this.node(), {
        kind, frequency: parameter(), starts: [], stops: [], ended: false,
        start(at) {
          this.starts.push(at);
          if (this.buffer) this.endTime = at + this.buffer.duration;
        },
        stop(at) { this.stops.push(at); if (!this.ended) this.endTime = at; },
      });
      this.sources.push(node);
      return node;
    }
    createBufferSource() { return this.source("sample"); }
    resume() {
      this.resumeCalls += 1;
      if (resume === "reject") return Promise.reject(new Error("Audio unavailable"));
      if (resume === "immediate") { this.setState("running"); return Promise.resolve(); }
      return new Promise(resolve => this.pendingResumes.push(resolve));
    }
    allowAudio() {
      this.setState("running");
      this.pendingResumes.splice(0).forEach(resolve => resolve());
    }
    advanceTo(at) {
      this.currentTime = at;
      for (const source of this.sources) {
        if (!source.ended && source.endTime <= at) {
          source.ended = true;
          source.onended?.();
        }
      }
    }
  }
  Object.defineProperty(globalThis, "AudioContext", { configurable: true, writable: true, value: FakeContext });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "AudioContext", previous);
    else delete globalThis.AudioContext;
  });
  return { contexts, get context() { return contexts.at(-1); } };
}

test("audio stays lazy and intentional zero volume does not initialize it", async (t) => {
  const env = audioEnvironment(t);
  const bell = new BellAudio({ volume: 0 });
  assert.equal(env.contexts.length, 0);
  assert.equal(await bell.ring(1), true);
  assert.equal(await bell.ring(3, { automatic: true }), true);
  assert.equal(env.contexts.length, 0);
  assert.equal(bell.setVolume(2), 1);
  assert.equal(bell.setVolume(-1), 0);
});

test("the bundled desk-bell recording starts promptly at full volume with guarded output", async (t) => {
  const env = audioEnvironment(t);
  const bell = new BellAudio();
  assert.equal(bell.volume, 1);
  assert.equal(await bell.unlock(), true);
  const data = bell.sampleBuffer.getChannelData(0);
  const peak = data.reduce((maximum, value) => Math.max(maximum, Math.abs(value)), 0);
  assert.ok(peak > 0.85 && peak < 0.95, "the actual recording is normalized with headroom");
  assert.ok(data.findIndex(value => Math.abs(value) > 0.05) < bell.sampleBuffer.sampleRate * 0.015,
    "leading silence must not delay the bell attack");
  assert.ok(bell.sampleBuffer.duration > 1 && bell.sampleBuffer.duration < 3, "keep the recorded natural decay");
  assert.equal(bell.master.gain.value, 1);
  assert.deepEqual(bell.compressor.connections, [bell.peakGuard]);
  assert.deepEqual(bell.peakGuard.connections, [bell.master]);
  assert.deepEqual(bell.master.connections, [env.context.destination]);
  assert.ok(bell.peakGuard.curve.every(value => Number.isFinite(value) && Math.abs(value) < 0.98),
    "even overlapping strikes remain below full scale at maximum volume");
  assert.equal(await bell.ring(2, { automatic: true }), true);
  assert.deepEqual(env.context.sources.map(source => source.starts[0]), [0, 0.22]);
  assert.equal(await bell.unlock(), true);
  assert.equal(env.context.buffers.length, 1, "reuse the decoded recording instead of decoding each strike");
  env.context.advanceTo(3);
});

test("automatic bells never queue or request audio permission while blocked", async (t) => {
  const env = audioEnvironment(t, { resume: "pending" });
  const bell = new BellAudio({ resumeTimeoutMs: 20 });
  assert.equal(await bell.ring(3, { automatic: true }), false);
  assert.equal(env.contexts.length, 0, "a scheduled cue must not create an audio context");
  const unlocking = bell.unlock();
  const results = await Promise.all([1, 2, 3].map(count => bell.ring(count, { automatic: true })));
  assert.deepEqual(results, [false, false, false]);
  assert.equal(env.context.resumeCalls, 1, "only the explicit unlock may request resume");
  env.context.allowAudio();
  assert.equal(await unlocking, true);
  assert.equal(bell.voices.size, 0);
  assert.equal(await bell.ring(1), true);
  assert.equal(bell.voices.size, 1, "enabling audio must play only the fresh manual strike");
  env.context.advanceTo(3);
});

test("a timed-out manual strike cannot play when audio unlocks later", async (t) => {
  const env = audioEnvironment(t, { resume: "pending" });
  const bell = new BellAudio({ resumeTimeoutMs: 10 });
  assert.equal(await bell.ring(1), false);
  assert.equal(bell.voices.size, 0);
  env.context.allowAudio();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(bell.voices.size, 0, "late native resume must not resurrect the old request");
  assert.equal(await bell.ring(1), true);
  assert.equal(bell.voices.size, 1);
  env.context.advanceTo(3);
});

test("rapid manual presses retain one distinct strike per press and clean their nodes", async (t) => {
  const env = audioEnvironment(t);
  const bell = new BellAudio();
  assert.equal(await bell.unlock(), true);
  const first = bell.ring();
  assert.equal(env.context.sources.length, 1, "a ready bell starts before the returned promise is awaited");
  env.context.currentTime = 0.03;
  const second = bell.ring();
  env.context.currentTime = 0.06;
  const third = bell.ring();
  assert.equal(bell.voices.size, 3);
  assert.deepEqual(env.context.sources.map(source => source.starts[0]), [0, 0.03, 0.06],
    "manual presses never queue behind the automatic bell rhythm or each other");
  assert.ok(env.context.sources.every(source => source.kind === "sample" && source.buffer === bell.sampleBuffer));
  assert.deepEqual(await Promise.all([first, second, third]), [true, true, true]);
  env.context.advanceTo(3);
  assert.equal(bell.voices.size, 0);
  assert.ok(env.context.sources.every(source => source.disconnected));
});

test("automatic three-bell sequence is spaced and Stop cancels its later strikes", async (t) => {
  const env = audioEnvironment(t);
  const bell = new BellAudio();
  await bell.unlock();
  assert.equal(await bell.ring(3, { automatic: true }), true);
  const attacks = env.context.sources;
  assert.equal(BellAudio.STRIKE_INTERVAL_SECONDS, 0.22);
  assert.deepEqual(attacks.map(source => source.starts[0]), [0, 0.22, 0.44]);
  env.context.advanceTo(0.1);
  bell.stop();
  assert.ok(attacks.slice(1).every(source => source.stops.at(-1) < source.starts[0]), "queued strikes must stop before their onset");
  env.context.advanceTo(0.2);
  assert.equal(bell.voices.size, 0);
  assert.equal(await bell.ring(), true, "manual bell remains available after automatic bells are stopped");
  assert.equal(bell.voices.size, 1);
  env.context.advanceTo(3);
});

test("Stop cancels a manual strike that is still waiting for resume", async (t) => {
  const env = audioEnvironment(t, { resume: "pending" });
  const bell = new BellAudio();
  const pending = bell.ring();
  bell.stop();
  env.context.allowAudio();
  assert.equal(await pending, false);
  assert.equal(bell.voices.size, 0);
});

test("a rejected audio resume returns false without creating bell nodes", async (t) => {
  const env = audioEnvironment(t, { resume: "reject" });
  const bell = new BellAudio();
  assert.equal(await bell.ring(), false);
  assert.equal(env.context.sources.length, 0);
});

test("audio state notifications track interruptions and recovery without replaying missed cues", async (t) => {
  const env = audioEnvironment(t);
  const states = [];
  const bell = new BellAudio({ onStateChange: state => states.push(state) });
  assert.deepEqual(states, [], "observing audio must not initialize it");
  assert.equal(await bell.unlock(), true);
  assert.deepEqual(states, ["suspended", "running"]);
  env.context.setState("interrupted");
  assert.equal(await bell.ring(3, { automatic: true }), false);
  env.context.setState("suspended");
  env.context.setState("running");
  assert.deepEqual(states, ["suspended", "running", "interrupted", "suspended", "running"]);
  assert.equal(env.context.sources.length, 0, "state recovery must not replay an earlier automatic cue");
  const strike = bell.ring();
  assert.equal(env.context.sources.length, 1, "state observation must preserve immediate manual strikes");
  assert.equal(await strike, true);
  env.context.advanceTo(3);
  await env.context.close();
  assert.equal(states.at(-1), "closed");
});

test("interrupting an existing bell sequence discards its remaining strikes before audio resumes", async (t) => {
  const env = audioEnvironment(t);
  for (const state of ["interrupted", "suspended"]) {
    const bell = new BellAudio();
    assert.equal(await bell.ring(), true, "the initial suspended notification must preserve the first manual strike");
    assert.equal(env.context.sources.length, 1);
    env.context.advanceTo(3);
    await bell.ring(3, { automatic: true });
    const sequence = env.context.sources.slice(1);
    env.context.advanceTo(3.1);
    env.context.setState(state);
    assert.equal(bell.voices.size, 0, `${state} must discard the existing sequence`);
    assert.ok(sequence.every(source => source.disconnected));
    assert.ok(sequence.slice(1).every(source => source.stops.at(-1) < source.starts[0]));
    assert.equal(await bell.unlock(), true);
    assert.equal(env.context.sources.length, 4, "Resume sound alone must not schedule a replacement bell");
    assert.equal(bell.voices.size, 0);
    const fresh = bell.ring();
    assert.equal(env.context.sources.length, 5, "a fresh manual strike must still start immediately");
    assert.equal(await fresh, true);
    env.context.advanceTo(6);
  }
});

test("a manual strike clears interrupted voices even before their statechange event arrives", async (t) => {
  const env = audioEnvironment(t);
  const bell = new BellAudio();
  await bell.unlock();
  await bell.ring(3, { automatic: true });
  const sequence = [...env.context.sources];
  env.context.advanceTo(0.1);
  env.context.state = "interrupted";
  assert.equal(await bell.ring(), true, "clearing old voices must not cancel the new manual request");
  assert.ok(sequence.every(source => source.disconnected));
  assert.ok(sequence.slice(1).every(source => source.stops.at(-1) < source.starts[0]));
  assert.equal(bell.voices.size, 1);
  assert.equal(env.context.sources.length, 4);
  assert.deepEqual(env.context.sources.at(-1).starts, [0.1]);
  env.context.advanceTo(3);
});

test("a replacement audio context ignores queued state events from its predecessor", async (t) => {
  const env = audioEnvironment(t);
  const states = [];
  const bell = new BellAudio({ onStateChange: state => states.push(state) });
  await bell.unlock();
  const previous = env.context;
  await previous.close();
  assert.equal(await bell.unlock(), true);
  assert.notEqual(bell.context, previous);
  assert.deepEqual(states, ["suspended", "running", "closed", "suspended", "running"]);
  previous.emitStateChange();
  assert.equal(states.length, 5, "a delayed closed event cannot overwrite the new running state");
  env.context.setState("suspended");
  assert.equal(states.at(-1), "suspended", "the replacement context must remain observed");
});

test("failed initialization is not published and observer errors cannot break later audio", async (t) => {
  const env = audioEnvironment(t, { initializationFailures: 1 });
  const states = [];
  const bell = new BellAudio({ onStateChange: state => {
    states.push(state);
    throw new Error("UI callback failed");
  } });
  assert.equal(await bell.unlock(), false);
  assert.equal(bell.context, null);
  assert.equal(env.context.state, "closed", "dispose the incomplete context");
  assert.deepEqual(states, [], "an incomplete audio graph must not publish a usable state");
  assert.equal(await bell.unlock(), true);
  assert.deepEqual(states, ["suspended", "running"]);
  assert.doesNotThrow(() => env.context.setState("interrupted"));
  assert.equal(await bell.ring(), true, "callback errors cannot prevent resume or the fresh strike");
  assert.equal(env.context.sources.length, 1);
  env.context.advanceTo(3);
});
