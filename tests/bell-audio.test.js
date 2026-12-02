"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const BellAudio = require("../dist/bell-audio.js");

function audioEnvironment(t, { resume = "immediate" } = {}) {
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
      this.pendingResumes = [];
      this.resumeCalls = 0;
      contexts.push(this);
    }
    node() {
      const node = { disconnected: false, connect() {}, disconnect() { this.disconnected = true; } };
      this.nodes.push(node);
      return node;
    }
    createGain() { return Object.assign(this.node(), { gain: parameter() }); }
    createDynamicsCompressor() {
      return Object.assign(this.node(), { threshold: parameter(), knee: parameter(), ratio: parameter(), attack: parameter(), release: parameter() });
    }
    createBuffer(channels, length, sampleRate) {
      return { duration: length / sampleRate, getChannelData: () => new Float32Array(length) };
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
    createOscillator() { return this.source("oscillator"); }
    createBufferSource() { return this.source("transient"); }
    resume() {
      this.resumeCalls += 1;
      if (resume === "reject") return Promise.reject(new Error("Audio unavailable"));
      if (resume === "immediate") { this.state = "running"; return Promise.resolve(); }
      return new Promise(resolve => this.pendingResumes.push(resolve));
    }
    allowAudio() {
      this.state = "running";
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
  await Promise.all([bell.ring(), bell.ring(), bell.ring()]);
  assert.equal(bell.voices.size, 3);
  assert.equal(env.context.sources.filter(source => source.kind === "transient").length, 3);
  env.context.advanceTo(3);
  assert.equal(bell.voices.size, 0);
  assert.ok(env.context.sources.every(source => source.disconnected));
});

test("automatic three-bell sequence is spaced and Stop cancels its later strikes", async (t) => {
  const env = audioEnvironment(t);
  const bell = new BellAudio();
  await bell.unlock();
  assert.equal(await bell.ring(3, { automatic: true }), true);
  const attacks = env.context.sources.filter(source => source.kind === "transient");
  assert.deepEqual(attacks.map(source => source.starts[0]), [0.008, 0.808, 1.608]);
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
