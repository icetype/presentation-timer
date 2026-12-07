"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const { SessionClient, PROTOCOL, PEER_ID_PREFIX } = require("../dist/peer-sync.js");

const PRESET = { id: "standard", name: "Standard talk", warning: 8, talkEnd: 10, sessionEnd: 15 };
const EPOCH = 1700000000000;
const differentSessionId = (id) => `${id[0] === "0" ? "1" : "0"}${id.slice(1)}`;

function cryptoForCode(code) {
  return { getRandomValues(array) {
    webcrypto.getRandomValues(array);
    if (array instanceof Uint32Array && array.length === 1) array[0] = Number(code);
    return array;
  } };
}

class Emitter {
  constructor() { this.listeners = new Map(); }
  on(name, callback) {
    if (!this.listeners.has(name)) this.listeners.set(name, []);
    this.listeners.get(name).push(callback);
    return this;
  }
  off(name, callback) {
    const remaining = (this.listeners.get(name) || []).filter((listener) => listener !== callback);
    if (remaining.length) this.listeners.set(name, remaining);
    else this.listeners.delete(name);
    return this;
  }
  emit(name, ...args) { for (const callback of this.listeners.get(name) || []) callback(...args); }
}

function waitForEvent(t, emitter, name, timeoutMs = 1000) {
  return new Promise((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); emitter.off(name, onEvent); };
    const onEvent = (...args) => { cleanup(); resolve(args); };
    // Background reconnect timers are unref'd. Give each awaited event a
    // referenced deadline that fails clearly if the event never arrives.
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for ${name} after ${timeoutMs} ms`));
    }, timeoutMs);
    emitter.on(name, onEvent);
    t.after(cleanup);
  });
}

function network() {
  const registered = new Map();
  const peers = [];
  const sent = [];
  let sequence = 0;
  let rejectHosts = 0;
  let blackhole = false;
  let reconnectLagMs = 0;

  class Connection extends Emitter {
    constructor(owner, peer, metadata) {
      super(); this.owner = owner; this.peer = peer; this.metadata = metadata; this.open = false; this.partner = null;
      owner.connections.add(this);
    }
    send(message) {
      if (!this.open) throw new Error("closed");
      const copy = JSON.parse(JSON.stringify(message));
      sent.push(copy);
      if (blackhole) return;
      const partner = this.partner;
      queueMicrotask(() => { if (partner?.open) partner.emit("data", copy); });
    }
    close() {
      const wasOpen = this.open;
      this.open = false;
      this.owner.connections.delete(this);
      if (wasOpen) this.emit("close");
      if (this.partner?.open) {
        this.partner.open = false;
        this.partner.owner.connections.delete(this.partner);
        this.partner.emit("close");
      }
    }
  }

  class Peer extends Emitter {
    constructor(id, options) {
      super(); this.id = id || `viewer-${++sequence}`; this.options = options;
      this.open = false; this.disconnected = false; this.destroyed = false; this.connections = new Set();
      this.signalGeneration = 0;
      peers.push(this);
      queueMicrotask(() => {
        if (this.destroyed) return;
        if (registered.has(this.id) || (this.id.startsWith(PEER_ID_PREFIX) && rejectHosts-- > 0)) {
          this.emit("error", { type: "unavailable-id" }); return;
        }
        registered.set(this.id, this); this.open = true; this.emit("open", this.id);
      });
    }
    connect(id, options) {
      const outbound = new Connection(this, id, options.metadata);
      queueMicrotask(() => {
        if (this.destroyed) return;
        const target = registered.get(id);
        if (!target) { this.emit("error", { type: "peer-unavailable" }); return; }
        const inbound = new Connection(target, this.id, options.metadata);
        outbound.partner = inbound; inbound.partner = outbound;
        target.emit("connection", inbound);
        outbound.open = inbound.open = true;
        inbound.emit("open"); outbound.emit("open");
      });
      return outbound;
    }
    disconnect() {
      this.signalGeneration += 1;
      this.open = false; this.disconnected = true;
      if (registered.get(this.id) === this) registered.delete(this.id);
      this.emit("disconnected");
    }
    reconnect() {
      if (this.destroyed || !this.disconnected) throw new Error("invalid reconnect");
      this.disconnected = false;
      this.emit("reconnect-start");
      const generation = this.signalGeneration;
      const finish = () => {
        if (this.destroyed || generation !== this.signalGeneration) return;
        if (registered.has(this.id)) { this.emit("error", { type: "unavailable-id" }); return; }
        this.open = true; registered.set(this.id, this); this.emit("open", this.id);
      };
      if (reconnectLagMs) setTimeout(finish, reconnectLagMs); else finish();
    }
    destroy() {
      this.signalGeneration += 1;
      this.destroyed = true; this.open = false;
      if (registered.get(this.id) === this) registered.delete(this.id);
      for (const connection of [...this.connections]) connection.close();
      this.emit("close");
    }
  }
  return { Peer, peers, registered, sent, rejectHostAttempts: (count) => { rejectHosts = count; },
    setBlackhole: (value) => { blackhole = value; }, setReconnectLag: (value) => { reconnectLagMs = value; } };
}

function fixture(t, options = {}) {
  const net = network();
  const clients = [];
  const make = (offset = 0, extra = {}) => {
    let mono = offset;
    let wall = EPOCH;
    const updates = [];
    const client = new SessionClient({ PeerClass: net.Peer, cryptoImpl: webcrypto, now: () => mono,
      wallNow: () => wall, onChange: (view) => updates.push(view), pollIntervalMs: 100000,
      reconnectDelayMs: 100000, openTimeoutMs: 1000, requestTimeoutMs: 300,
      restoreRetryDelaysMs: [1, 1], endDelayMs: 5, diagnostics: false, ...options, ...extra });
    clients.push(client);
    return { client, updates, advance: (ms) => { mono += ms; wall += ms; }, setWall: (value) => { wall = value; } };
  };
  t.after(() => clients.forEach((client) => client.leave()));
  return { net, make };
}

const settle = async () => { for (let index = 0; index < 12; index += 1) await Promise.resolve(); };

test("two-second peer heartbeats preserve immediate controls and continuous timing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t, { pollIntervalMs: undefined, requestTimeoutMs: undefined });
  const host = f.make(); const viewer = f.make(60000);
  const advance = async (ms) => {
    host.advance(ms); viewer.advance(ms); t.mock.timers.tick(ms); await settle();
  };
  const pingCount = () => f.net.sent.filter((message) => message.type === "ping").length;
  await host.client.create(PRESET); await viewer.client.join(host.client.code);
  assert.equal(pingCount(), 1, "joining measures the clock immediately");
  await advance(1999);
  assert.equal(pingCount(), 1, "idle synchronization does not send half-second heartbeats");
  await advance(1);
  assert.equal(pingCount(), 2, "the next heartbeat starts after two seconds");
  await host.client.command("start"); await settle();
  assert.equal(viewer.client.getView().running, true, "Start is pushed without waiting for a heartbeat");
  await advance(1000);
  assert.equal(pingCount(), 2);
  assert.equal(host.client.getView().elapsedMs, 1000);
  assert.equal(viewer.client.getView().elapsedMs, 1000, "the shared clock advances between heartbeats");
  await host.client.command("pause"); await settle();
  assert.equal(viewer.client.getView().running, false, "Pause is also pushed immediately");
  await advance(1000);
  assert.equal(pingCount(), 3);
  assert.equal(viewer.client.getView().elapsedMs, 1000);
});

test("peer freshness allows the heartbeat interval and response timeout before reporting loss", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t, { pollIntervalMs: undefined, requestTimeoutMs: undefined });
  const host = f.make(); const viewer = f.make();
  const advance = async (ms) => {
    host.advance(ms); viewer.advance(ms); t.mock.timers.tick(ms); await settle();
  };
  await host.client.create(PRESET); await viewer.client.join(host.client.code);
  await host.client.command("start"); await settle();
  f.net.setBlackhole(true);
  await advance(2000);
  await advance(1501);
  assert.equal(viewer.client.getView().connectionStatus, "connected", "the previous 3.5-second freshness limit is too early");
  await advance(1998);
  assert.equal(viewer.client.getView().connected, true, "an in-flight heartbeat still has time to respond");
  assert.equal(viewer.client.getView().elapsedMs, 5499);
  await advance(1);
  assert.equal(viewer.client.getView().connectionStatus, "reconnecting");
  assert.equal(viewer.client.getView().elapsedMs, 5500, "a missing response does not freeze the timer");
});

test("creates a six-digit room and joins with skewed device clocks", async (t) => {
  const f = fixture(t);
  const host = f.make(500);
  const viewer = f.make(800000);
  const created = await host.client.create(PRESET);
  assert.match(host.client.code, /^\d{6}$/);
  assert.equal(PROTOCOL, "presentation-timer-v3");
  assert.equal(PEER_ID_PREFIX, "presentation-timer-v3-");
  assert.match(created.state.sessionId, /^[0-9a-f]{32}$/);
  assert.equal(created.pending, false);
  assert.equal(created.role, "host");
  assert.equal(created.connected, true);
  const joined = await viewer.client.join(host.client.code);
  assert.equal(joined.connected, true);
  assert.equal(joined.pending, false);
  assert.equal(joined.role, "viewer");
  assert.equal(viewer.client.exportCredentials().sessionId, created.state.sessionId);
  assert.equal(joined.elapsedMs, 0);
  assert.equal(host.client.getView().viewerCount, 1);
  await host.client.command("start");
  await settle();
  host.advance(1234); viewer.advance(1234);
  assert.equal(host.client.getView().elapsedMs, 1234);
  assert.equal(viewer.client.getView().elapsedMs, 1234);
  assert.equal(f.net.peers[0].options.config, undefined, "preserve PeerJS STUN/TURN defaults");
});

test("host pause, resume, reset, and preset changes propagate immediately", async (t) => {
  const f = fixture(t);
  const host = f.make();
  const viewer = f.make(60000);
  await host.client.create(PRESET);
  await viewer.client.join(host.client.code);
  const firstRun = host.client.getView().state.runId;
  const firstSession = host.client.getView().state.sessionId;
  await host.client.command("start");
  host.advance(9500); viewer.advance(9500);
  await host.client.command("pause"); await settle();
  host.advance(20000); viewer.advance(20000);
  assert.equal(viewer.client.getView().elapsedMs, 9500);
  assert.equal(viewer.client.getView().running, false);
  await host.client.command("start"); await settle();
  host.advance(750); viewer.advance(750);
  assert.equal(viewer.client.getView().elapsedMs, 10250);
  await host.client.command("reset"); await settle();
  assert.equal(viewer.client.getView().elapsedMs, 0);
  assert.notEqual(viewer.client.getView().state.runId, firstRun);
  assert.equal(viewer.client.getView().state.sessionId, firstSession, "Reset keeps the session identity");
  await host.client.command("set-preset", { preset: { ...PRESET, name: "Long", warning: 100, talkEnd: 200, sessionEnd: 300 } });
  await settle();
  assert.equal(viewer.client.getView().state.preset.talkEnd, 200);
  assert.equal(viewer.client.getView().state.sessionId, firstSession, "preset changes keep the same session");
});

test("preset changes atomically reset active, paused, Q&A and overtime sessions on both peers", async (t) => {
  const nextPreset = { ...PRESET, name: "Next talk", warning: 2, talkEnd: 4, sessionEnd: 6 };
  for (const scenario of [
    { name: "running", elapsed: 3000 },
    { name: "paused", elapsed: 9000, paused: true },
    { name: "Q&A", elapsed: 12000 },
    { name: "overtime", elapsed: 19000 },
  ]) {
    const f = fixture(t);
    const host = f.make(); const viewer = f.make(60000);
    await host.client.create(PRESET); await viewer.client.join(host.client.code);
    await host.client.command("start"); await settle();
    host.advance(scenario.elapsed); viewer.advance(scenario.elapsed);
    if (scenario.paused) { await host.client.command("pause"); await settle(); }
    const before = host.client.getView().state;
    const messages = f.net.sent.length;
    const updates = viewer.updates.length;
    await host.client.command("set-preset", { preset: nextPreset });
    await settle();
    const next = host.client.getView().state;
    assert.equal(next.status, "ready", scenario.name);
    assert.equal(next.elapsedAtAnchorMs, 0);
    assert.equal(next.revision, before.revision + 1);
    assert.notEqual(next.runId, before.runId);
    assert.equal(next.sessionId, before.sessionId);
    assert.equal(next.expiresAt, before.expiresAt);
    assert.deepEqual(next.preset, nextPreset);
    assert.equal(host.client.getView().running, false);
    assert.deepEqual(viewer.client.getView().state, next);
    assert.equal(viewer.client.getView().elapsedMs, 0);
    const broadcasts = f.net.sent.slice(messages).filter(message => message.type === "state");
    assert.equal(broadcasts.length, 1, "one complete reset-and-preset snapshot is broadcast");
    const changed = viewer.updates.slice(updates).filter(view => view.state?.revision > before.revision);
    assert.equal(changed.length, 1, "the presenter display never receives an intermediate reset with the old preset");
    assert.deepEqual(changed[0].state, next);
    host.advance(1000); viewer.advance(1000);
    assert.equal(host.client.getView().elapsedMs, 0);
    assert.equal(viewer.client.getView().elapsedMs, 0);
    await host.client.command("start"); await settle();
    host.advance(500); viewer.advance(500);
    assert.equal(viewer.client.getView().elapsedMs, 500, "Start begins the new preset from zero");
  }
});

test("invalid preset changes do not reset or broadcast over an active peer timer", async (t) => {
  const f = fixture(t);
  const host = f.make(); const viewer = f.make();
  await host.client.create(PRESET); await viewer.client.join(host.client.code);
  await host.client.command("start"); await settle();
  host.advance(9000); viewer.advance(9000);
  const before = host.client.getView().state;
  const messages = f.net.sent.length;
  await assert.rejects(host.client.command("set-preset", { preset: { ...PRESET, warning: 11 } }), { code: "INVALID_PRESET" });
  assert.equal(host.client.getView().state, before);
  assert.equal(host.client.getView().running, true);
  assert.equal(host.client.getView().elapsedMs, 9000);
  assert.deepEqual(viewer.client.getView().state, before);
  assert.equal(f.net.sent.length, messages);
});

test("viewer controls and arbitrary incoming mutation messages cannot change host state", async (t) => {
  const f = fixture(t);
  const host = f.make(); const viewer = f.make();
  await host.client.create(PRESET); await viewer.client.join(host.client.code);
  await assert.rejects(viewer.client.command("start"), { code: "READ_ONLY" });
  await assert.rejects(viewer.client.end(), { code: "READ_ONLY" });
  viewer.client._connection.send({ protocol: PROTOCOL, type: "command", action: "start" });
  await settle();
  assert.equal(host.client.getView().state.revision, 0);
  assert.equal(host.client.getView().running, false);
  const secret = host.client.exportCredentials().hostToken;
  assert.ok(secret.length >= 32);
  assert.equal(JSON.stringify(f.net.sent).includes(secret), false);
  assert.equal(f.net.peers.some((peer) => peer.id.includes(secret)), false);
});

test("room-code collisions retry with a new cryptographic numeric code", async (t) => {
  const f = fixture(t);
  f.net.rejectHostAttempts(2);
  const host = f.make();
  await host.client.create(PRESET);
  const attempts = f.net.peers.filter((peer) => peer.id.startsWith(PEER_ID_PREFIX));
  assert.equal(attempts.length, 3);
  assert.equal(attempts[0].destroyed, true);
  assert.equal(attempts[1].destroyed, true);
  assert.equal(attempts[2].open, true);
  assert.match(host.client.code, /^\d{6}$/);
});

test("exhausted code collisions stop cleanly without creating an authoritative timer", async (t) => {
  const f = fixture(t);
  f.net.rejectHostAttempts(8);
  const host = f.make();
  await assert.rejects(host.client.create(PRESET), { code: "CODE_IN_USE" });
  const attempts = f.net.peers.filter(peer => peer.id.startsWith(PEER_ID_PREFIX));
  assert.equal(attempts.length, 8);
  assert.ok(attempts.every(peer => peer.destroyed));
  assert.equal(host.client.getView().connectionStatus, "unavailable");
  assert.equal(host.client.getView().state, null);
  assert.equal(host.client.pending, false);
  assert.equal(host.client._timers.size, 0);
  await assert.rejects(host.client.command("start"), { code: "READ_ONLY" });
});

test("signaling disconnection leaves an established host and data channel usable", async (t) => {
  const f = fixture(t);
  const host = f.make(); const viewer = f.make(10000);
  await host.client.create(PRESET); await viewer.client.join(host.client.code);
  host.client._peer.disconnect();
  assert.equal(host.client.getView().signalingConnected, false);
  assert.equal(host.client.getView().connectionStatus, "reconnecting");
  assert.equal(host.client.getView().connected, true, "local host controls remain available");
  await host.client.command("start"); await settle();
  host.advance(1000); viewer.advance(1000);
  await viewer.client.refresh();
  assert.equal(viewer.client.getView().connected, true);
  assert.equal(viewer.client.getView().elapsedMs, 1000);
  await host.client.command("pause"); await settle();
  assert.equal(viewer.client.getView().running, false);
});

test("an asynchronous signaling reconnect does not destroy a healthy data channel", async (t) => {
  const f = fixture(t, { reconnectDelayMs: 1 });
  f.net.setReconnectLag(35);
  const host = f.make(); const viewer = f.make();
  await host.client.create(PRESET); await viewer.client.join(host.client.code);
  const originalPeer = host.client._peer;
  const originalChannel = [...host.client._channels][0];
  originalPeer.disconnect();
  await new Promise((resolve) => setTimeout(resolve, 12));
  assert.equal(originalPeer.disconnected, false, "real PeerJS clears this before open");
  assert.equal(originalPeer.open, false, "socket is still reconnecting");
  assert.equal(host.client._peerOpening, true);
  assert.equal(originalPeer.destroyed, false);
  assert.equal(originalChannel.open, true);
  await host.client.command("start"); await settle();
  assert.equal(viewer.client.getView().running, true);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(host.client._peer, originalPeer);
  assert.equal(originalPeer.destroyed, false);
  assert.equal(originalChannel.open, true);
  assert.equal(host.client.getView().signalingConnected, true);
  assert.equal(host.client._signalingReconnect, null);
  assert.equal(host.client._peerOpening, false);
});

test("a bounded signaling reconnect timeout retries only signaling and preserves existing transport", async (t) => {
  const f = fixture(t, { reconnectDelayMs: 1, openTimeoutMs: 12 });
  f.net.setReconnectLag(100);
  const host = f.make(); const viewer = f.make();
  await host.client.create(PRESET); await viewer.client.join(host.client.code);
  const peer = host.client._peer;
  const channel = [...host.client._channels][0];
  peer.disconnect();
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(host.client._peer, peer);
  assert.equal(peer.destroyed, false);
  assert.equal(channel.open, true);
  assert.ok(peer.signalGeneration >= 2, "a timed-out signaling handshake was reset without destroy");
  await host.client.command("start"); await settle();
  assert.equal(viewer.client.getView().running, true);
});

test("a missing room reports a clear terminal error instead of infinite connecting", async (t) => {
  const f = fixture(t);
  const viewer = f.make();
  await assert.rejects(viewer.client.join("012-345"), { code: "ROOM_NOT_FOUND" });
  assert.equal(viewer.client.code, "012345");
  assert.equal(viewer.client.getView().connectionStatus, "unavailable");
  assert.equal(viewer.client.getView().pending, false);
  assert.match(viewer.client.getView().error, /No timekeeper/);
});

test("an interrupted presenter automatically reconnects after half a second", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t, { reconnectDelayMs: undefined });
  const host = f.make(), viewer = f.make();
  await host.client.create(PRESET);
  await viewer.client.join(host.client.code);
  await host.client.command("start"); await settle();
  viewer.client._connection.close();
  assert.equal(host.client.getView().viewerCount, 0);
  t.mock.timers.tick(499); await settle();
  assert.equal(host.client.getView().viewerCount, 0);
  t.mock.timers.tick(1); await settle();
  assert.equal(viewer.client.getView().connected, true);
  assert.equal(viewer.client.getView().running, true);
  assert.equal(host.client.getView().viewerCount, 1);
});

test("a broken display connection keeps time and accepts a fresh connection", async (t) => {
  const f = fixture(t);
  const host = f.make(); const viewer = f.make(1000000);
  await host.client.create(PRESET); await viewer.client.join(host.client.code);
  await host.client.command("start"); await settle();
  host.advance(2000); viewer.advance(2000);
  viewer.client._connection.close();
  assert.equal(viewer.client.getView().connectionStatus, "reconnecting");
  host.advance(1000); viewer.advance(1000);
  assert.equal(viewer.client.getView().elapsedMs, 3000);
  await viewer.client.refresh();
  assert.equal(viewer.client.getView().connected, true);
  assert.equal(viewer.client.getView().elapsedMs, 3000);
  assert.equal(host.client.getView().viewerCount, 1);
});

for (const sleeper of ["timekeeper", "presenter"]) {
  test(`reconnecting after the ${sleeper} sleeps immediately restores elapsed time`, async (t) => {
    const f = fixture(t);
    const host = f.make(); const viewer = f.make(5000);
    await host.client.create(PRESET); await viewer.client.join(host.client.code);
    await host.client.command("start"); await settle();
    viewer.client._connection.close();
    const asleep = sleeper === "timekeeper" ? host : viewer;
    const awake = sleeper === "timekeeper" ? viewer : host;
    asleep.setWall(EPOCH + 60000); // Its monotonic clock stopped.
    awake.advance(60000);
    assert.equal(awake.client.getView().elapsedMs, 60000);
    await viewer.client.refresh();
    for (const device of [host, viewer]) assert.equal(device.client.getView().elapsedMs, 60000);
    host.advance(1000); viewer.advance(1000);
    for (const device of [host, viewer]) assert.equal(device.client.getView().elapsedMs, 61000);
  });
}

for (const action of ["pause", "reset"]) {
  test(`a returning presenter honors ${action} during sleep`, async (t) => {
    const f = fixture(t);
    const host = f.make(); const viewer = f.make();
    await host.client.create(PRESET); await viewer.client.join(host.client.code);
    await host.client.command("start"); await settle();
    viewer.client._connection.close();
    host.advance(8000);
    await host.client.command(action);
    host.advance(52000); viewer.setWall(EPOCH + 60000);
    await viewer.client.refresh();
    assert.equal(viewer.client.getView().running, false);
    assert.equal(viewer.client.getView().elapsedMs, action === "pause" ? 8000 : 0);
  });
}

test("refresh is single-flight and stale/no-response status does not freeze elapsed time", async (t) => {
  const f = fixture(t, { pollIntervalMs: 2000, requestTimeoutMs: 25 });
  const host = f.make(); const viewer = f.make();
  await host.client.create(PRESET); await viewer.client.join(host.client.code);
  await host.client.command("start"); await settle();
  host.advance(4000); viewer.advance(4000);
  assert.equal(viewer.client.getView().connected, false);
  f.net.setBlackhole(true);
  const one = viewer.client.refresh(); const two = viewer.client.refresh();
  assert.equal(one, two);
  await assert.rejects(one, { code: "TIMEOUT" });
  assert.equal(viewer.client.getView().connectionStatus, "reconnecting");
  assert.equal(viewer.client.getView().elapsedMs, 4000);
});

test("older or invalid snapshots cannot replace a newer confirmed state", async (t) => {
  const f = fixture(t);
  const host = f.make(); const viewer = f.make();
  await host.client.create(PRESET); await viewer.client.join(host.client.code);
  const old = host.client.getView().state;
  await host.client.command("start"); await settle();
  const channel = [...host.client._channels][0];
  channel.send({ protocol: PROTOCOL, type: "state", state: old, requestId: null });
  await settle();
  assert.equal(viewer.client.getView().state.revision, 1);
  assert.equal(viewer.client.getView().running, true);
  channel.send({ protocol: PROTOCOL, type: "state", state: { ...old, code: "999999", revision: 50 }, requestId: null });
  await settle();
  assert.equal(viewer.client.getView().state.revision, 1);
  assert.equal(viewer.client.getView().connectionStatus, "reconnecting");
});

test("a different session identity is rejected before clock or lower/equal/higher revision updates", async (t) => {
  const f = fixture(t);
  for (const revision of [0, 1, 10]) {
    const host = f.make(); const viewer = f.make();
    await host.client.create(PRESET); await viewer.client.join(host.client.code);
    await host.client.command("start"); await settle();
    const original = viewer.client.getView().state;
    const oldClock = structuredClone(viewer.client._clock.best);
    const foreignId = differentSessionId(original.sessionId);
    f.net.setBlackhole(true);
    const refreshing = viewer.client.refresh();
    const rejected = assert.rejects(refreshing, { code: "SESSION_CHANGED" });
    viewer.client._connection.emit("data", {
      protocol: PROTOCOL, type: "state", requestId: viewer.client._ping.id,
      state: { ...original, sessionId: foreignId, revision },
      serverReceivedAt: EPOCH + 999000, serverSentAt: EPOCH + 999000,
    });
    await rejected; await settle();
    assert.equal(viewer.client.getView().connectionStatus, "replaced");
    assert.equal(viewer.client.getView().state, null);
    assert.equal(viewer.client.getView().running, false);
    assert.equal(viewer.client.exportCredentials().sessionId, original.sessionId);
    assert.deepEqual(viewer.client._clock.best, oldClock, "foreign clock samples must not be applied");
    assert.equal(viewer.updates.some(view => view.state?.sessionId === foreignId), false);
    assert.equal(viewer.client._peer, null);
    assert.equal(viewer.client._timers.size, 0);
    f.net.setBlackhole(false);
  }
});

test("a missed End followed by code reuse stays terminal until an explicit fresh join", async (t) => {
  const f = fixture(t);
  const original = f.make(); const viewer = f.make();
  await original.client.create(PRESET); await viewer.client.join(original.client.code);
  await original.client.command("start"); await settle();
  const code = original.client.code;
  const originalId = original.client.sessionId;
  f.net.setBlackhole(true);
  await original.client.end(); await settle();
  assert.equal(viewer.client.getView().connectionStatus, "reconnecting");
  f.net.setBlackhole(false);
  const replacement = f.make(0, { cryptoImpl: cryptoForCode(code) });
  await replacement.client.create(PRESET);
  assert.equal(replacement.client.code, code);
  assert.notEqual(replacement.client.sessionId, originalId);
  await assert.rejects(viewer.client.refresh(), { code: "SESSION_CHANGED" });
  await settle();
  assert.equal(viewer.client.getView().connectionStatus, "replaced");
  assert.equal(viewer.client.getView().state, null);
  assert.equal(viewer.client.exportCredentials().sessionId, originalId);
  assert.equal(viewer.client.exportCredentials().code, code);
  const peerCount = f.net.peers.length;
  await viewer.client.refresh();
  await replacement.client.command("start"); await settle();
  assert.equal(f.net.peers.length, peerCount, "terminal refresh must not create another connection");
  assert.equal(viewer.client.getView().connectionStatus, "replaced");
  assert.equal(viewer.client._retryTimer, null);
  viewer.client.leave();
  await viewer.client.join(code);
  assert.equal(viewer.client.getView().state.sessionId, replacement.client.sessionId, "explicit manual Join may select the new session");
});

test("pinned display links and restored viewers reject a different session on their first response", async (t) => {
  const f = fixture(t);
  const host = f.make();
  await host.client.create(PRESET);
  const wrongId = differentSessionId(host.client.sessionId);
  for (const restore of [false, true]) {
    const viewer = f.make();
    const operation = restore
      ? viewer.client.restore({ code: host.client.code, sessionId: wrongId, hostToken: null })
      : viewer.client.join(host.client.code, { sessionId: wrongId });
    await assert.rejects(operation, { code: "SESSION_CHANGED" });
    assert.equal(viewer.client.getView().connectionStatus, "replaced");
    assert.equal(viewer.client.getView().state, null);
    assert.equal(viewer.client._clock.best, null);
    assert.equal(viewer.client.exportCredentials().sessionId, wrongId);
  }
});

test("restoration requires a valid instance identity and a matching host snapshot", async (t) => {
  const f = fixture(t);
  const host = f.make(); await host.client.create(PRESET);
  const saved = host.client.exportCredentials();
  const viewer = f.make();
  const before = f.net.peers.length;
  for (const credentials of [
    { code: saved.code },
    { ...saved, sessionId: undefined },
    { ...saved, sessionId: "bad" },
    { ...saved, state: { ...saved.state, sessionId: differentSessionId(saved.sessionId) } },
  ]) {
    await assert.rejects(viewer.client.restore(credentials), { code: "INVALID_RESTORE" });
  }
  await assert.rejects(viewer.client.join(saved.code, { sessionId: "bad" }), { code: "INVALID_SESSION_ID" });
  assert.equal(f.net.peers.length, before, "invalid restoration must fail before opening a peer");
});

test("host export and restore preserve running time across reload and an ID-reclaim retry", async (t) => {
  const f = fixture(t);
  const original = f.make(500);
  await original.client.create(PRESET); await original.client.command("start");
  original.advance(5000);
  const saved = original.client.exportCredentials();
  const oldRun = saved.state.runId;
  assert.equal(saved.transport, "peer");
  assert.equal(saved.sessionId, saved.state.sessionId);
  original.client.leave();
  f.net.rejectHostAttempts(1);
  const restored = f.make(10);
  restored.setWall(EPOCH + 8000);
  const view = await restored.client.restore(saved);
  assert.equal(view.elapsedMs, 8000);
  assert.equal(view.state.runId, oldRun);
  assert.equal(view.state.sessionId, saved.sessionId);
  assert.equal(view.state.revision, saved.state.revision + 1);
  assert.equal(restored.client.code, saved.code);
  assert.equal(view.pending, false);
  const viewer = f.make(90000);
  viewer.setWall(EPOCH + 8000);
  await viewer.client.join(saved.code);
  assert.equal(viewer.client.getView().elapsedMs, 8000);
});

test("a paused host restores without counting reload time", async (t) => {
  const f = fixture(t);
  const first = f.make();
  await first.client.create(PRESET); await first.client.command("start");
  first.advance(1234); await first.client.command("pause");
  const saved = first.client.exportCredentials(); first.client.leave();
  const second = f.make(); second.setWall(EPOCH + 60000);
  await second.client.restore(saved);
  assert.equal(second.client.getView().elapsedMs, 1234);
  assert.equal(second.client.getView().running, false);
  assert.equal(second.client.getView().state.status, "paused");
});

test("an existing presenter display reconnects to a reloaded host without losing the run", async (t) => {
  const f = fixture(t);
  const first = f.make(3000); const viewer = f.make(900000);
  await first.client.create(PRESET); await viewer.client.join(first.client.code);
  await first.client.command("start"); await settle();
  first.advance(5000); viewer.advance(5000);
  const saved = first.client.exportCredentials();
  first.client.leave();
  viewer.advance(3000);
  assert.equal(viewer.client.getView().elapsedMs, 8000);
  const second = f.make(20); second.setWall(EPOCH + 8000);
  await second.client.restore(saved);
  await viewer.client.refresh();
  assert.equal(viewer.client.getView().elapsedMs, 8000);
  assert.equal(viewer.client.getView().state.runId, saved.state.runId);
  assert.equal(viewer.client.getView().state.sessionId, saved.sessionId);
  assert.equal(viewer.client.getView().connected, true);
  await second.client.command("pause"); await settle();
  viewer.advance(1000);
  assert.equal(viewer.client.getView().elapsedMs, 8000);
});

for (const status of ["ready", "running", "paused"]) {
  test(`simultaneous reload restores the same ${status} timer when the Presenter returns first`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fixture(t, { reconnectDelayMs: 500 });
    const host = f.make(), display = f.make();
    await host.client.create(PRESET); await display.client.join(host.client.code);
    if (status !== "ready") {
      await host.client.command("start"); host.advance(5000); display.advance(5000);
      if (status === "paused") await host.client.command("pause");
    }
    const original = host.client.exportCredentials(), saved = display.client.exportCredentials();
    display.client.leave(); host.client.leave();
    const returning = f.make(), restored = f.make();
    returning.setWall(EPOCH + 8000); restored.setWall(EPOCH + 8000);
    await assert.rejects(returning.client.restore(saved), { code: "ROOM_NOT_FOUND" });
    assert.equal(returning.client.getView().connectionStatus, "reconnecting");
    t.mock.timers.tick(500); await settle();
    assert.equal(returning.client.getView().connectionStatus, "reconnecting");
    await restored.client.restore(original);
    t.mock.timers.tick(1000); await settle();
    const result = returning.client.getView();
    assert.equal(result.connected, true);
    assert.equal(result.state.sessionId, original.sessionId);
    assert.equal(result.state.runId, original.state.runId);
    assert.equal(result.state.status, status);
    assert.equal(result.elapsedMs, status === "running" ? 8000 : status === "paused" ? 5000 : 0);
    await assert.rejects(returning.client.command("start"), { code: "READ_ONLY" });
  });
}

test("a timekeeper reclaims the saved room automatically after reloading without signaling", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t);
  const host = f.make();
  await host.client.create(PRESET); await host.client.command("start");
  const saved = host.client.exportCredentials();
  host.client.leave();
  let offline = true;
  class TransientPeer extends f.net.Peer {
    constructor(id, options) {
      if (offline) throw Error("temporarily offline");
      super(id, options);
    }
  }
  const returning = f.make(0, { PeerClass: TransientPeer, reconnectDelayMs: 500 });
  await assert.rejects(returning.client.restore(saved), { code: "SIGNALING_UNAVAILABLE" });
  assert.equal(returning.client.getView().connected, false);
  await assert.rejects(returning.client.command("reset"), { code: "READ_ONLY" });
  offline = false;
  returning.advance(3500); t.mock.timers.tick(500); await settle();
  assert.equal(returning.client.getView().connected, true);
  assert.equal(returning.client.code, saved.code);
  assert.equal(returning.client.getView().state.runId, saved.state.runId);
  assert.equal(returning.client.getView().elapsedMs, 3500);
});

test("restoring while the original timekeeper owns the ID cannot create a second authority", async (t) => {
  const f = fixture(t);
  const first = f.make();
  await first.client.create(PRESET);
  const second = f.make();
  await assert.rejects(second.client.restore(first.client.exportCredentials()), { code: "CODE_IN_USE" });
  assert.equal(second.client.getView().connected, false);
  assert.equal(second.client.getView().state, null);
  assert.equal(second.client.getView().pending, false);
  assert.equal(second.client._peer, null);
  await assert.rejects(second.client.command("start"), { code: "READ_ONLY" });
  assert.equal(first.client.getView().connected, true);
});

test("end sends an explicit terminal notice before cleanup and clears authoritative state", async (t) => {
  const f = fixture(t);
  const host = f.make(); const viewer = f.make();
  await host.client.create(PRESET); await viewer.client.join(host.client.code);
  const sessionId = host.client.sessionId;
  const code = host.client.code;
  await host.client.end(); await settle();
  assert.ok(f.net.sent.some(message => message.type === "ended" && message.code === code && message.sessionId === sessionId));
  assert.equal(host.client.getView().state, null);
  assert.equal(host.client.getView().connectionStatus, "idle");
  assert.equal(host.client.exportCredentials().hostToken, null);
  assert.equal(viewer.client.getView().state, null);
  assert.equal(viewer.client.getView().connectionStatus, "expired");
  assert.equal(viewer.client.getView().connected, false);
});

test("automatic expiry gives its end notice the same flush interval as explicit End", async (t) => {
  const f = fixture(t, { endDelayMs: 30 });
  const host = f.make(); const viewer = f.make();
  await host.client.create(PRESET); await viewer.client.join(host.client.code);
  const peer = host.client._peer;
  const expiring = host.client._expireGracefully();
  await settle();
  assert.equal(viewer.client.getView().connectionStatus, "expired");
  assert.equal(peer.destroyed, false, "signaling/transport remain alive during the flush interval");
  await expiring;
  assert.equal(peer.destroyed, true);
  assert.equal(host.client.getView().connectionStatus, "expired");
  assert.equal(host.client.getView().state, null);
});

test("host reads enforce the deadline even before a delayed expiry callback", async (t) => {
  const f = fixture(t, { sessionTtlMs: 60000 });
  for (const status of ["ready", "running", "paused"]) {
    const host = f.make();
    await host.client.create(PRESET);
    if (status !== "ready") await host.client.command("start");
    if (status === "paused") await host.client.command("pause");
    host.advance(59999);
    assert.equal(host.client.getView().connectionStatus, "connected");
    host.advance(1);
    const notifications = host.updates.length;
    for (let read = 0; read < 3; read += 1) {
      const view = host.client.getView();
      assert.equal(view.connectionStatus, "expired", status);
      assert.equal(view.state, null);
      assert.equal(view.connected, false);
      assert.equal(view.running, false);
    }
    assert.equal(host.updates.length, notifications, "read-only expiry checks must not emit recursively");
    host.client.leave();
  }
});

test("host actions cannot change an expired session while its callback is delayed", async (t) => {
  const f = fixture(t, { sessionTtlMs: 60000 });
  for (const action of ["start", "pause", "reset", "set-preset", "end"]) {
    const host = f.make();
    await host.client.create(PRESET);
    if (action !== "start") await host.client.command("start");
    const previous = host.client.getView().state;
    host.advance(60001);
    const result = action === "end" ? host.client.end()
      : host.client.command(action, { preset: { ...PRESET, name: "Changed" } });
    await assert.rejects(result, { code: "EXPIRED" });
    assert.equal(host.client.getView().connectionStatus, "expired", action);
    assert.equal(host.client.getView().running, false);
    assert.equal(host.client._state, previous, "no new revision or preset may be committed while the end notice flushes");
    host.client.leave();
  }
});

test("host refresh expires once and preserves the end-notice flush after a delayed callback", async (t) => {
  const f = fixture(t, { sessionTtlMs: 60000, endDelayMs: 30 });
  const host = f.make(); const viewer = f.make();
  await host.client.create(PRESET); await viewer.client.join(host.client.code);
  const peer = host.client._peer;
  const closed = waitForEvent(t, peer, "close");
  host.advance(60000);
  await host.client.refresh(); await settle();
  assert.equal(host.client.getView().connectionStatus, "expired");
  assert.equal(viewer.client.getView().connectionStatus, "expired");
  assert.equal(peer.destroyed, false, "the transport remains alive during the flush interval");
  peer.emit("open"); // A late signaling event cannot restore a live host.
  await host.client.refresh();
  assert.equal(host.client.getView().connectionStatus, "expired");
  assert.equal(f.net.sent.filter(message => message.type === "ended").length, 1);
  await closed;
  assert.equal(host.client._state, null);
  assert.equal(host.client._timers.size, 0);
});

test("a viewer heartbeat cannot receive live state after the host deadline", async (t) => {
  const f = fixture(t, { sessionTtlMs: 60000, endDelayMs: 30 });
  const host = f.make(); const viewer = f.make();
  await host.client.create(PRESET); await viewer.client.join(host.client.code);
  const closed = waitForEvent(t, host.client._peer, "close");
  const sentBefore = f.net.sent.length;
  host.advance(60001);
  await assert.rejects(viewer.client.refresh(), { code: "EXPIRED" });
  const sentAfter = f.net.sent.slice(sentBefore);
  assert.equal(sentAfter.filter(message => message.type === "state").length, 0);
  assert.equal(sentAfter.filter(message => message.type === "ended").length, 1);
  assert.equal(host.client.getView().connectionStatus, "expired");
  assert.equal(viewer.client.getView().connectionStatus, "expired");
  await closed;
});

test("an End notice received during signaling reconnection cannot restart an expired presenter display", async (t) => {
  const f = fixture(t, { reconnectDelayMs: 1 });
  f.net.setReconnectLag(60);
  const host = f.make(); const viewer = f.make();
  await host.client.create(PRESET); await viewer.client.join(host.client.code);
  const peer = viewer.client._peer;
  const reconnectStarted = waitForEvent(t, peer, "reconnect-start");
  peer.disconnect();
  await reconnectStarted;
  assert.ok(viewer.client._signalingReconnect);
  await host.client.end();
  await settle();
  assert.equal(viewer.client.getView().connectionStatus, "expired");
  assert.equal(viewer.client._retryTimer, null);
  assert.equal(viewer.client._peer, null);
  assert.equal(viewer.client._state, null);
});

test("a replacement detected during signaling reconnect cannot revive from late callbacks", async (t) => {
  const f = fixture(t, { reconnectDelayMs: 1 });
  f.net.setReconnectLag(35);
  const host = f.make(); const viewer = f.make();
  await host.client.create(PRESET); await viewer.client.join(host.client.code);
  const original = host.client.getView().state;
  const peer = viewer.client._peer;
  const reconnectStarted = waitForEvent(t, peer, "reconnect-start");
  peer.disconnect();
  await reconnectStarted;
  assert.ok(viewer.client._signalingReconnect);
  const channel = [...host.client._channels][0];
  channel.send({ protocol: PROTOCOL, type: "state", requestId: null,
    state: { ...original, sessionId: differentSessionId(original.sessionId) } });
  await settle();
  await new Promise(resolve => setTimeout(resolve, 45));
  assert.equal(viewer.client.getView().connectionStatus, "replaced");
  assert.equal(viewer.client._peer, null);
  assert.equal(viewer.client._state, null);
  assert.equal(viewer.client._retryTimer, null);
  assert.equal(viewer.client._timers.size, 0);
  assert.equal(viewer.client.exportCredentials().sessionId, original.sessionId);
});

test("an End notice from another instance terminates with SESSION_CHANGED", async (t) => {
  const f = fixture(t);
  const host = f.make(); const viewer = f.make();
  await host.client.create(PRESET); await viewer.client.join(host.client.code);
  const originalId = host.client.sessionId;
  const channel = [...host.client._channels][0];
  channel.send({ protocol: PROTOCOL, type: "ended", code: host.client.code, sessionId: differentSessionId(originalId) });
  await settle();
  assert.equal(viewer.client.getView().connectionStatus, "replaced");
  assert.equal(viewer.client._error.code, "SESSION_CHANGED");
  assert.equal(viewer.client.exportCredentials().sessionId, originalId);
});

test("automatic host expiry remains terminal if it cancels an in-flight signaling reconnect", async (t) => {
  const f = fixture(t, { reconnectDelayMs: 1 });
  f.net.setReconnectLag(60);
  const host = f.make();
  await host.client.create(PRESET);
  const peer = host.client._peer;
  const reconnectStarted = waitForEvent(t, peer, "reconnect-start");
  peer.disconnect();
  await reconnectStarted;
  assert.ok(host.client._signalingReconnect);
  await host.client._expireGracefully();
  await settle();
  assert.equal(host.client.getView().connectionStatus, "expired");
  assert.equal(host.client._retryTimer, null);
  assert.equal(host.client._peer, null);
  assert.equal(host.client._state, null);
});

test("a disconnected presenter display enforces expiry from its calibrated host clock", async (t) => {
  const f = fixture(t, { sessionTtlMs: 60000 });
  const host = f.make(1000); const viewer = f.make(400000);
  await host.client.create(PRESET); await viewer.client.join(host.client.code);
  await host.client.command("start"); await settle();
  viewer.client._connection.close();
  viewer.advance(60001);
  assert.equal(viewer.client.getView().connectionStatus, "expired");
  assert.equal(viewer.client.getView().state, null);
  assert.equal(viewer.client.getView().running, false);
  await viewer.client.refresh();
  assert.equal(viewer.client._peer, null);
  assert.equal(viewer.client._state, null);
  assert.equal(viewer.client.getView().connectionStatus, "expired");
});

test("leaving during a connection attempt prevents late callbacks from reviving it", async (t) => {
  const f = fixture(t);
  const host = f.make();
  const creating = host.client.create(PRESET);
  host.client.leave();
  await assert.rejects(creating, { code: "CANCELLED" });
  await settle();
  assert.equal(host.client.getView().state, null);
  assert.equal(host.client.code, "");
  assert.equal(host.client.getView().connectionStatus, "idle");
  assert.equal(host.client._timers.size, 0);
  assert.equal(host.client._cancelers.size, 0);
});

test("a presenter invitation binds one timekeeper and hands over only a display address", async t => {
  const f = fixture(t);
  const presenter = f.make().client;
  await presenter.create(PRESET, { invitation: true });
  const room = presenter.exportCredentials();
  const bridges = [f.make().client, f.make().client];
  const hosts = [f.make().client, f.make().client];
  await Promise.all(hosts.map(host => host.create(PRESET)));
  await Promise.all(bridges.map(bridge => bridge.join(room.code, { sessionId: room.sessionId })));
  const targets = hosts.map(host => ({ code: host.code, sessionId: host.sessionId }));
  const results = await Promise.allSettled(bridges.map((bridge, i) => bridge.pair(targets[i])));
  const winner = results.findIndex(r => r.status === "fulfilled");
  assert.notEqual(winner, -1);
  assert.equal(results[1 - winner].reason.code, "INVITATION_USED");
  assert.deepEqual(presenter.getView().state.destination, targets[winner]);
  assert.equal(presenter.getView().state.revision, 1);
  await bridges[winner].pair(targets[winner]);
  const resume = presenter.exportCredentials();
  presenter.leave();
  await presenter.restore(resume);
  assert.deepEqual(presenter.getView().state.destination, targets[winner]);
  assert.equal(JSON.stringify(f.net.sent).includes(hosts[winner].exportCredentials().hostToken), false);
  await presenter.join(targets[winner].code, { sessionId: targets[winner].sessionId });
  await hosts[winner].command("start"); await settle();
  assert.equal(presenter.getView().running, true);
  presenter.leave();
  assert.equal(hosts[winner].getView().running, true);
});

test("handover monitors never count as presenters and a committed peer cannot control the next timer", async t => {
  const f = fixture(t);
  const original = f.make().client, next = f.make().client, presenter = f.make().client;
  const monitor = f.make(0, { observer: true }).client;
  await original.create(PRESET);
  const from = { code: original.code, sessionId: original.sessionId };
  await next.create(PRESET, { handoverFrom: from });
  const target = { code: next.code, sessionId: next.sessionId };
  await monitor.join(target.code, target);
  assert.equal(monitor.getView().viewerCount, 0);
  assert.equal(next.getView().viewerCount, 0);
  await assert.rejects(next.command("start"), /waiting/i);
  await original.command("prepare-handover", { target });
  await original.command("cancel-handover", { target });
  await original.command("start");
  await assert.rejects(original.command("prepare-handover", { target }));
  await original.command("reset");
  await original.command("prepare-handover", { target });
  await presenter.join(target.code, target);
  await monitor.refresh();
  assert.equal(monitor.getView().viewerCount, 1);
  await original.command("commit-handover", { target });
  await assert.rejects(original.command("start"), /next timekeeper/i);
  await assert.rejects(original.command("cancel-handover", { target }));
  await next.command("accept-handover");
  await next.command("start");
  await settle();
  assert.equal(presenter.getView().running, true);
  assert.deepEqual(next.getView().state.preset, PRESET);
});

test("only an updated handover client can claim a time-limited peer handover invitation", async t => {
  const f = fixture(t);
  const original = f.make().client, invite = f.make().client, candidate = f.make().client, next = f.make().client;
  await original.create(PRESET);
  const source = { code: original.code, sessionId: original.sessionId };
  const bank = [{ ...PRESET, id: "short", warning: 3 }, PRESET, { ...PRESET, id: "long", sessionEnd: 30 }];
  await invite.create(PRESET, { invitation: true, handoverFrom: source, handoverPresets: bank });
  assert.equal(invite.getView().state.expiresAt - invite.getView().state.anchorServerMs, 600000);
  await candidate.join(invite.code);
  assert.deepEqual(candidate.getView().state.handoverPresets, bank);
  await next.create(PRESET, { handoverFrom: source });
  const target = { code: next.code, sessionId: next.sessionId };
  candidate._connection.send({ protocol: PROTOCOL, type: "pair", sessionId: invite.sessionId, destination: target });
  await settle();
  assert.equal(invite.getView().state.destination, null);
  await candidate.pair(target);
  assert.deepEqual(invite.getView().state.destination, target);
});

for (const status of ["ready", "paused", "running"]) {
  test("presenter recovery carries the " + status + " clock across browser clocks", async t => {
    const f = fixture(t);
    const lectern = f.make();
    const scanner = f.make(90000);
    const elapsedMs = status === "ready" ? 0 : 245000;
    const owner = f.make();
    const display = f.make();
    const bank = [{ ...PRESET, id: "short", name: "Lightning" }, PRESET, { ...PRESET, id: "long", name: "Plenary" }];
    await owner.client.create(PRESET, { presets: bank });
    await display.client.join(owner.client.code);
    assert.deepEqual(display.client.getView().state.presets, bank);
    const edited = { ...bank[2], warning: 14, talkEnd: 16, sessionEnd: 20 };
    await owner.client.command("set-preset", { preset: edited });
    await owner.client.command("set-preset", { preset: PRESET });
    await settle();
    const stored = display.client.getView().state.presets;
    assert.deepEqual(stored, [bank[0], PRESET, edited]);
    await lectern.client.create(PRESET, { invitation: true, clock: { status, elapsedMs }, handoverPresets: stored });
    lectern.advance(6000);
    await scanner.client.join(lectern.client.code);
    const source = scanner.client.getView();
    assert.equal(source.state.recoveredClock, true);
    const next = f.make();
    await next.client.create(source.state.preset, { presets: source.state.handoverPresets, clock: { status: source.state.status, elapsedMs: source.elapsedMs } });
    assert.deepEqual(next.client.getView().state.presets, stored);
    next.advance(4000);
    assert.equal(next.client.getView().state.status, status);
    assert.equal(next.client.getView().elapsedMs, elapsedMs + (status === "running" ? 10000 : 0));
    assert.deepEqual(next.client.getView().state.preset, PRESET);
  });
}
