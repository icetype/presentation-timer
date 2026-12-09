"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { readStoredJson, detectTransport, recentSession } = require("../dist/browser-support.js");

const options = (fetchImpl) => ({
  baseUrl: "", protocol: "https:", hostname: "timer.example",
  href: "https://timer.example/conference/", fetchImpl, timeoutMs: 30,
});

function storage(entries = []) {
  const values = new Map(entries);
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

test("renaming migrates saved presets once and keeps newer preferences", () => {
  const oldKey = "stage-timer.settings.v1";
  const newKey = "presentation-timer.settings.v1";
  const original = { selectedIndex: 2, volume: 0.3, presets: [{ name: "Conference" }] };
  const saved = storage([[oldKey, JSON.stringify(original)]]);
  assert.deepEqual(readStoredJson(saved, newKey, [oldKey]), original);
  assert.equal(saved.getItem(oldKey), null);
  assert.deepEqual(JSON.parse(saved.getItem(newKey)), original);
  saved.setItem(oldKey, JSON.stringify({ volume: 1 }));
  assert.deepEqual(readStoredJson(saved, newKey, [oldKey]), original);
});

test("a failed storage migration keeps the original data available", () => {
  const saved = storage([["old", '{"volume":0.5}']]);
  saved.setItem = () => { throw new Error("Quota"); };
  assert.deepEqual(readStoredJson(saved, "new", ["old"]), { volume: 0.5 });
  assert.equal(saved.getItem("old"), '{"volume":0.5}');
  const denied = { getItem() { throw new Error("Blocked"); } };
  assert.equal(readStoredJson(denied, "new", ["old"]), null);
});

test("explicit relay, GitHub Pages and downloaded files need no service probe", async () => {
  const forbidden = async () => { throw new Error("Should not fetch"); };
  assert.equal(await detectTransport({ ...options(forbidden), baseUrl: "https://relay.example", requested: "peer" }), "relay");
  assert.equal(await detectTransport({ ...options(forbidden), requested: "relay" }), "relay");
  assert.equal(await detectTransport({ ...options(forbidden), hostname: "person.github.io" }), "peer");
  assert.equal(await detectTransport({ ...options(forbidden), protocol: "file:" }), "peer");
});

test("only a confirmed relay or static-host response determines automatic transport", async () => {
  const relay = async (url) => {
    assert.equal(String(url), "https://timer.example/conference/api/health");
    return Response.json({ ok: true, serverSentAt: 1000 });
  };
  assert.equal(await detectTransport(options(relay)), "relay");
  assert.equal(await detectTransport(options(async () => new Response("Not found", { status: 404 }))), "peer");
  assert.equal(await detectTransport(options(async () => new Response("<html></html>", { headers: { "Content-Type": "text/html" } }))), "peer");
  await assert.rejects(detectTransport(options(async () => Response.json({ unexpected: true }))), /try again/);
});

test("temporary service errors do not silently select peer mode and retry can recover", async () => {
  let count = 0;
  const fetchImpl = async () => ++count === 1
    ? new Response("Temporarily unavailable", { status: 503 })
    : Response.json({ ok: true, serverSentAt: 1000 });
  await assert.rejects(detectTransport(options(fetchImpl)), /try again/);
  assert.equal(await detectTransport(options(fetchImpl)), "relay");
  await assert.rejects(detectTransport(options(async () => { throw new TypeError("Offline"); })), /try again/);
});

test("a service probe times out even when fetch ignores cancellation", async () => {
  let signal;
  const fetchImpl = async (_, init) => {
    signal = init.signal;
    return new Promise(() => {});
  };
  await assert.rejects(detectTransport({ ...options(fetchImpl), timeoutMs: 5 }), /try again/);
  assert.equal(signal.aborted, true);
});

test("a presenter tab cannot overwrite or clear a saved timekeeper recovery record", () => {
  const browser = storage();
  const recent = require("../dist/browser-support.js").recentSession(() => browser, null, "/timer/");
  const host = { role: "host", code: "123456", sessionId: "ab".repeat(16), hostToken: "private",
    transport: "peer", baseUrl: "", expiresAt: Date.now() + 60000 };
  recent.save(host);
  recent.save({ ...host, role: "viewer", hostToken: null });
  assert.equal(recent.read().role, "viewer");
  recent.forget(host.sessionId, "viewer");
  assert.deepEqual(recent.readHost(), host);
  recent.forget(host.sessionId, "host");
  assert.equal(recent.readHost(), null);
});

test("delayed bookmark cleanup cannot replace a newer lock or erase another session", async () => {
  const browser = storage();
  const previous = { role: "viewer", code: "123456", sessionId: "ab".repeat(16), hostToken: null,
    transport: "peer", baseUrl: "", expiresAt: Date.now() + 60000 };
  const current = { ...previous, role: "host", code: "654321", sessionId: "cd".repeat(16), hostToken: "private" };
  const active = new Set();
  let finishCleanup;
  const locks = { async request(name, options, use) {
    assert.equal(options.ifAvailable, true);
    if (name.endsWith(previous.sessionId + ":viewer")) await new Promise(resolve => { finishCleanup = resolve; });
    if (active.has(name)) return use(null);
    active.add(name);
    try { return await use({ name }); } finally { active.delete(name); }
  } };
  const recent = recentSession(() => browser, locks, "/timer/");
  recent.save(previous);
  const cleanup = recent.forgetIfAvailable(previous);
  assert.equal(await recent.claim(current), true);
  recent.save(current);
  finishCleanup();
  assert.equal(await cleanup, true);
  assert.equal(recent.owns(current), true, "cleanup must not release or replace the active session's lock");
  assert.deepEqual(recent.read(), current);
  assert.deepEqual(recent.readHost(), current);
  recent.release();
});
