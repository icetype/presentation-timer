"use strict";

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

module.exports = { audioEnvironment };
