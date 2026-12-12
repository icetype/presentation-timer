"use strict";
const { PEER_ID_PREFIX } = require("../dist/peer-sync.js");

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

module.exports = { network };
