"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { SessionClient, ClockEstimator, normalizeCode, validateState, isValidSessionId } = require("../dist/session-sync.js");

const EPOCH = 1700000000000;
const TOKEN = "0123456789abcdef0123456789abcdef";
const SESSION_ID = "12ab".repeat(8);
const REPLACEMENT_ID = "34cd".repeat(8);
const PRESET = { id: "short", name: "Short talk", warning: 480, talkEnd: 600, sessionEnd: 900 };
const state = (extra = {}) => ({ code: "012345", sessionId: SESSION_ID, revision: 0, runId: "run-1", status: "ready", elapsedAtAnchorMs: 0, anchorServerMs: EPOCH, preset: { ...PRESET }, expiresAt: EPOCH + 86400000, ...extra });

function fixture(t, handler, options = {}) {
  let now = 0;
  const calls = [];
  const changes = [];
  const answer = (payload, status = 200, roundTrip = 20, serverOffset = 0) => {
    const received = EPOCH + now + roundTrip / 2 + serverOffset;
    now += roundTrip;
    return new Response(JSON.stringify({ ...payload, serverReceivedAt: received, serverSentAt: received }), {
      status, headers: { "Content-Type": "application/json" },
    });
  };
  const client = new SessionClient({
    baseUrl: "https://timer.example",
    now: () => now,
    pollIntervalMs: 100000,
    onChange: (view) => changes.push(view),
    fetchImpl: (url, request) => {
      calls.push({ url, request });
      return handler({ url, request, answer, now, calls });
    },
    ...options,
  });
  t.after(() => client.leave());
  return { client, calls, changes, advance: (ms) => { now += ms; }, answer };
}

async function tick(t, f, ms) {
  f.advance(ms);
  t.mock.timers.tick(ms);
  // Flush response parsing, Promise.race, and the next scheduled poll without
  // waiting for wall-clock timers.
  await new Promise(setImmediate);
}

test("normalizes human room codes and rejects malformed state", () => {
  assert.equal(normalizeCode(" 012-345 "), "012345");
  assert.equal(normalizeCode("０１２ ３４５"), "012345");
  assert.equal(normalizeCode("000000"), "000000");
  assert.equal(normalizeCode(" abcd-2345 "), "ABCD2345", "old sessions remain usable");
  assert.throws(() => normalizeCode("short"), { code: "INVALID_CODE" });
  assert.throws(() => normalizeCode("../abcde"), { code: "INVALID_CODE" });
  for (const code of ["12345", "1234567", "12345678", "ABC123", 123456, "O1234567"]) {
    assert.throws(() => normalizeCode(code), { code: "INVALID_CODE" });
  }
  assert.equal(validateState(state()).valid, true);
  assert.equal(isValidSessionId(SESSION_ID), true);
  for (const sessionId of [undefined, null, "", "a".repeat(31), "a".repeat(33), "g".repeat(32), SESSION_ID.toUpperCase(), 123]) {
    assert.equal(isValidSessionId(sessionId), false);
    assert.equal(validateState(state({ sessionId })).valid, false);
  }
  assert.equal(validateState(state({ code: "ABCD2345" })).valid, true);
  for (const code of ["012-345", "０１２３４５", "12345", "1234567", 123456]) {
    assert.equal(validateState(state({ code })).valid, false, "state codes must already be canonical");
  }
  assert.equal(validateState(state({ expiresAt: new Date(EPOCH + 1000).toISOString() })).valid, true);
  for (const value of [null, [], state({ revision: -1 }), state({ status: "stopped" }), state({ elapsedAtAnchorMs: NaN }), state({ anchorServerMs: -1 }), state({ preset: { ...PRESET, warning: 900 } })]) {
    assert.equal(validateState(value).valid, false);
  }
});

test("clock estimate is independent of device wall clock and excludes server processing", () => {
  let clientNow = 240;
  const clock = new ClockEstimator(() => clientNow);
  assert.equal(clock.serverNow(), null);
  clock.observe({ clientSentAt: 100, clientReceivedAt: 240, serverReceivedAt: EPOCH + 20, serverSentAt: EPOCH + 120 });
  assert.equal(clock.serverNow(), EPOCH + 140);
  assert.equal(clock.uncertaintyMs, 20);
  clientNow += 500;
  assert.equal(clock.serverNow(), EPOCH + 640);
  assert.throws(() => clock.observe({ clientSentAt: 2, clientReceivedAt: 1, serverReceivedAt: EPOCH, serverSentAt: EPOCH }), { code: "INVALID_RESPONSE" });
});

test("clock uses recent low-RTT samples instead of a noisy newest sample", () => {
  const clock = new ClockEstimator(() => 400);
  clock.observe({ clientSentAt: 0, clientReceivedAt: 20, serverReceivedAt: EPOCH + 10, serverSentAt: EPOCH + 10 });
  clock.observe({ clientSentAt: 100, clientReceivedAt: 300, serverReceivedAt: EPOCH + 120, serverSentAt: EPOCH + 120 });
  assert.equal(clock.serverNow(400), EPOCH + 400);
  clock.observe({ clientSentAt: 31000, clientReceivedAt: 31010, serverReceivedAt: EPOCH + 32005, serverSentAt: EPOCH + 32005 });
  assert.equal(clock.serverNow(31100), EPOCH + 32100);
  clock.reset();
  assert.equal(clock.serverNow(), null);
});

test("create preserves host credentials, verifies immediately, and finishes pending state", async (t) => {
  const f = fixture(t, ({ request, answer }) => answer({ state: state(), ...(request.method === "POST" ? { hostToken: TOKEN } : {}) }));
  const view = await f.client.create(PRESET);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].request.method, "POST");
  assert.equal(f.calls[1].request.method, "GET");
  assert.equal(view.role, "host");
  assert.equal(view.pending, false);
  assert.equal(view.connected, true);
  const { checkpoint, ...credentials } = f.client.exportCredentials();
  assert.deepEqual(credentials, { code: "012345", sessionId: SESSION_ID, hostToken: TOKEN, baseUrl: "https://timer.example" });
  assert.deepEqual(checkpoint.state, view.state);
  assert.ok(Number.isFinite(checkpoint.serverMs) && Number.isFinite(checkpoint.savedAt));
  assert.ok(f.changes.filter(change => change.state).every(change => change.state.sessionId === SESSION_ID));
  assert.equal(f.calls.some(({ url }) => url.includes(TOKEN)), false);
  assert.equal(f.calls[1].request.headers.Authorization, undefined);
});

test("a lost verification response retains the already-created room and key", async (t) => {
  const f = fixture(t, ({ request, answer }) => {
    if (request.method === "POST") return answer({ state: state(), hostToken: TOKEN });
    throw new Error("offline");
  });
  const view = await f.client.create(PRESET);
  assert.equal(view.connectionStatus, "reconnecting");
  assert.equal(view.state.code, "012345");
  assert.equal(f.client.exportCredentials().hostToken, TOKEN);
});

test("relay rejections display the readable explanation before a machine error code", async t => {
  const message = "Preset names must contain 1 to 40 characters.";
  const f = fixture(t, ({ answer }) => answer({ error: "invalid_preset", message }, 400));
  await assert.rejects(f.client.create(PRESET), { code: "HTTP_ERROR", message });
  assert.equal(f.client.getView().error, message);
});

test("relay error explanations cannot expose HTML or override service-failure guidance", async t => {
  const unsafe = fixture(t, ({ answer }) => answer({ message: "<script>private</script>" }, 400));
  await assert.rejects(unsafe.client.create(PRESET), { message: "The session request was rejected." });
  const unavailable = fixture(t, ({ answer }) => answer({ error: "server_error", message: "private database details" }, 500));
  await assert.rejects(unavailable.client.create(PRESET), {
    message: "The session service is temporarily unavailable. The last confirmed timer keeps running.",
  });
});

test("Presenter join acknowledgement rides the next normal poll after an accepted state", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const entry of ["code", "link", "restore"]) {
    const f = fixture(t, ({ url, answer }) => answer({ state: state(),
      presenterJoined: new URL(url).searchParams.get("presenter") === SESSION_ID }, 200, 0), {
      pollIntervalMs: undefined,
    });
    if (entry === "restore") await f.client.restore({ code: "012345", sessionId: SESSION_ID });
    else await f.client.join("012345", entry === "link" ? { sessionId: SESSION_ID } : undefined);
    assert.equal(f.calls.length, 1, `${entry}: joining sends no extra acknowledgement request`);
    assert.equal(new URL(f.calls[0].url).search, "", `${entry}: a first response must be accepted before acknowledging`);
    assert.equal(f.client.getView().presenterJoined, false);
    await tick(t, f, 1999);
    assert.equal(f.calls.length, 1);
    await tick(t, f, 1);
    assert.equal(f.calls.length, 2, "the existing two-second poll carries acknowledgement");
    assert.equal(new URL(f.calls[1].url).searchParams.get("presenter"), SESSION_ID);
    assert.equal(f.calls[1].request.headers.Authorization, undefined);
    assert.equal(f.client.getView().presenterJoined, true);
    assert.equal(f.client.getView().state.revision, 0);
    f.client.leave();
  }
});

test("a display reports relay presence immediately after joining and then every two seconds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t, ({ answer }) => answer({ state: state() }, 200, 0), {
    trackPresence: true, pollIntervalMs: 2000,
  });
  await f.client.join("012345");
  assert.equal(new URL(f.calls[0].url).searchParams.has("presenter"), false);
  await tick(t, f, 0);
  assert.equal(f.calls.length, 2);
  assert.equal(new URL(f.calls[1].url).searchParams.get("presenter"), SESSION_ID);
  await tick(t, f, 1999);
  assert.equal(f.calls.length, 2);
  await tick(t, f, 1);
  assert.equal(f.calls.length, 3);
});

test("a saved closing display can resume the same heartbeat, while independently opened displays get separate IDs", async (t) => {
  const viewer = () => fixture(t, ({ answer }) => answer({ state: state() }, 200, 0), { trackPresence: true });
  const first = viewer();
  await first.client.join("012345");
  await first.client.refresh();
  const id = new URL(first.calls.at(-1).url).searchParams.get("displayId");
  assert.ok(id);
  assert.equal(first.client.displayId, id);
  const saved = first.client.exportCredentials();
  assert.equal(saved.displayId, undefined, "normal bookmarks and live tab copies do not reuse a display ID");
  const duplicate = viewer();
  await duplicate.client.restore(saved);
  assert.notEqual(duplicate.client.displayId, id);
  first.client.leave();
  const reloaded = viewer();
  await reloaded.client.restore({ ...saved, displayId: id });
  await reloaded.client.refresh();
  assert.equal(new URL(reloaded.calls.at(-1).url).searchParams.get("displayId"), id);
});

test("Timekeeper verification, restoration and later polling never acknowledge a Presenter", async (t) => {
  for (const entry of ["create", "restore"]) {
    const f = fixture(t, ({ request, answer }) => answer({ state: state(), presenterJoined: false,
      ...(request.method === "POST" ? { hostToken: TOKEN } : {}) }));
    if (entry === "create") await f.client.create(PRESET);
    else await f.client.restore({ code: "012345", sessionId: SESSION_ID, hostToken: TOKEN });
    await f.client.refresh();
    assert.equal(f.client.getView().presenterJoined, false);
    for (const { url, request } of f.calls) {
      assert.equal(new URL(url).search, "");
      assert.equal(url.includes(TOKEN), false);
      assert.equal(request.headers.Authorization, undefined, "ordinary reads do not transmit the host key");
    }
    f.client.leave();
  }
});

test("join acknowledgement is independent of timer revisions and survives delayed older responses", async (t) => {
  let payload = { state: state({ revision: 2, status: "running" }), presenterJoined: false };
  const f = fixture(t, ({ answer }) => answer(payload));
  await f.client.restore({ code: "012345", sessionId: SESSION_ID, hostToken: TOKEN });
  const confirmed = f.client.getView().state;
  assert.equal(f.client.getView().presenterJoined, false);
  payload = { state: state({ revision: 2, status: "running" }), presenterJoined: true };
  await f.client.refresh();
  assert.equal(f.client.getView().state, confirmed, "acknowledgement needs no timer revision or state replacement");
  assert.equal(f.client.getView().presenterJoined, true);
  payload = { state: state({ revision: 1 }), presenterJoined: false };
  await f.client.refresh();
  assert.equal(f.client.getView().presenterJoined, true, "an older response cannot undo a completed join");
  assert.equal(f.client.getView().state, confirmed);
  payload = { state: state({ revision: 2, status: "running" }) };
  await f.client.refresh();
  assert.equal(f.client.getView().presenterJoined, true, "omitted metadata does not erase a confirmed join");
  assert.equal(Object.hasOwn(confirmed, "presenterJoined"), false, "join metadata stays outside timer state");
});

test("unaccepted or mismatched sessions cannot acknowledge or transfer Presenter joins", async (t) => {
  let fail = true;
  let payload = { state: state(), presenterJoined: false };
  const f = fixture(t, ({ answer }) => {
    if (fail) throw new Error("lost first response");
    return answer(payload);
  });
  await assert.rejects(f.client.join("012345", { sessionId: SESSION_ID }), { code: "NETWORK_ERROR" });
  assert.equal(f.client.getView().presenterJoined, null);
  fail = false;
  await f.client.refresh();
  assert.ok(f.calls.every(({ url }) => !new URL(url).search), "even a pinned ID alone is not a completed join");
  payload = { state: state({ sessionId: REPLACEMENT_ID }), presenterJoined: true };
  await assert.rejects(f.client.refresh(), { code: "SESSION_CHANGED" });
  assert.equal(new URL(f.calls.at(-1).url).searchParams.get("presenter"), SESSION_ID, "acknowledgement stays pinned to the accepted session");
  assert.equal(f.client.getView().presenterJoined, false, "a replacement session cannot transfer its join status");
  assert.equal(f.client.getView().state.sessionId, SESSION_ID);
});

test("fresh sessions clear join metadata and older relays remain compatible", async (t) => {
  let metadata = { presenterJoined: true };
  const f = fixture(t, ({ answer }) => answer({ state: state(), ...metadata }));
  await f.client.join("012345");
  assert.equal(f.client.getView().presenterJoined, true);
  f.client.leave();
  assert.equal(f.client.getView().presenterJoined, null);
  metadata = {};
  await f.client.join("012345");
  await f.client.refresh();
  assert.equal(f.client.getView().presenterJoined, null, "a relay without the optional field stays unknown");
  assert.equal(f.client.getView().connected, true);
  metadata = { presenterJoined: "true" };
  await f.client.refresh();
  assert.equal(f.client.getView().presenterJoined, null, "only a Boolean can confirm a join");
  metadata = { presenterJoined: false };
  await f.client.restore({ code: "012345", sessionId: SESSION_ID, hostToken: TOKEN });
  assert.equal(f.client.getView().presenterJoined, false);
});

test("real relay and clients confirm a Presenter join without changing timer revisions or controls", async (t) => {
  const { createRelayHandler, MemoryStore } = await import("../server/relay.mjs");
  let now = 0;
  const store = new MemoryStore();
  const relay = createRelayHandler(store, { now: () => EPOCH + now });
  const requests = [];
  const makeClient = (role) => new SessionClient({
    baseUrl: "https://timer.example", now: () => now, pollIntervalMs: 100000,
    fetchImpl: (url, options) => {
      requests.push({ role, url, method: options.method });
      return relay(new Request(url, options));
    },
  });
  const host = makeClient("host");
  const viewer = makeClient("viewer");
  t.after(() => { host.leave(); viewer.leave(); });

  const created = await host.create(PRESET);
  const initial = created.state;
  assert.equal(created.presenterJoined, false);
  assert.equal(requests.length, 2, "Create and its existing verification read do not self-confirm a Presenter");
  const joined = await viewer.join(initial.code);
  assert.equal(joined.presenterJoined, false);
  assert.equal(new URL(requests.at(-1).url).search, "", "the first viewer response is accepted before acknowledgement");
  await host.refresh();
  assert.equal(host.getView().presenterJoined, false);

  await viewer.refresh();
  assert.equal(new URL(requests.at(-1).url).searchParams.get("presenter"), initial.sessionId);
  assert.equal(viewer.getView().presenterJoined, true);
  await host.refresh();
  assert.equal(host.getView().presenterJoined, true);
  assert.deepEqual(host.getView().state, initial, "the completed join changes no timer state, revision, clock or expiry");

  now += 1000;
  await host.command("start");
  await viewer.refresh();
  assert.equal(viewer.getView().state.status, "running");
  assert.equal(viewer.getView().state.revision, 1);
  now += 1500;
  await host.command("pause");
  await viewer.refresh();
  assert.equal(viewer.getView().state.status, "paused");
  assert.equal(viewer.getView().elapsedMs, 1500);
  await host.command("reset");
  await viewer.refresh();
  await host.refresh();
  assert.equal(viewer.getView().state.status, "ready");
  assert.equal(viewer.getView().state.revision, 3);
  assert.equal(viewer.getView().elapsedMs, 0);
  assert.equal(host.getView().presenterJoined, true);
  assert.equal(viewer.getView().presenterJoined, true);
  assert.equal((await store.get(initial.code)).state.presenterJoined, true, "host actions preserve the acknowledgement in storage");
  assert.ok(requests.filter(({ role }) => role === "host").every(({ url }) => !new URL(url).search));
  const token = host.exportCredentials().hostToken;
  assert.ok(requests.every(({ url }) => !url.includes(token)));
});

for (const status of ["running", "paused"]) {
  test(`both relay tabs reload offline and recover the same ${status} session automatically`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { createRelayHandler, MemoryStore } = await import("../server/relay.mjs");
    let now = 0, offline = false;
    const relay = createRelayHandler(new MemoryStore(), { now: () => EPOCH + now });
    const device = () => {
      const client = new SessionClient({
        baseUrl: "https://timer.example", now: () => now, trackPresence: true,
        fetchImpl: (url, options) => {
          if (offline) throw Error("offline");
          return relay(new Request(url, options));
        },
      });
      t.after(() => client.leave());
      return client;
    };
    const first = device(), screen = device();
    await first.create(PRESET); await screen.join(first.code);
    await first.command("start"); now += 3000;
    if (status === "paused") await first.command("pause");
    await screen.refresh();
    const hostAddress = first.exportCredentials(), screenAddress = screen.exportCredentials();
    const original = first.getView().state;
    first.leave(); screen.leave();
    const host = device(), viewer = device();
    offline = true;
    await Promise.all([assert.rejects(viewer.restore(screenAddress)), assert.rejects(host.restore(hostAddress))]);
    assert.equal(host.getView().connected, false);
    assert.equal(viewer.getView().connected, false);
    offline = false; now += 5000;
    t.mock.timers.tick(500);
    // refresh shares the in-flight automatic retry (including the host's key check).
    await Promise.all([host.refresh(), viewer.refresh()]);
    for (const client of [host, viewer]) {
      const view = client.getView();
      assert.equal(view.connected, true);
      assert.equal(view.state.sessionId, original.sessionId);
      assert.equal(view.state.runId, original.runId);
      assert.equal(view.state.revision, original.revision);
      assert.equal(view.state.status, status);
      assert.equal(view.elapsedMs, status === "running" ? 8000 : 3000);
    }
    await assert.rejects(viewer.command("reset"), { code: "READ_ONLY" });
  });
}

for (const hostToken of [null, TOKEN]) {
  test(`default ${hostToken ? "timekeeper" : "presenter"} polls every two seconds while its clock keeps moving`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fixture(t, ({ answer }) => answer({ state: state({ status: "running", revision: 1 }) }, 200, 0), {
      pollIntervalMs: undefined,
    });
    await f.client.restore({ code: "012345", hostToken, sessionId: SESSION_ID });
    await tick(t, f, 1000);
    assert.equal(f.client.getView().connected, true, "a healthy slow poll is not a disconnection");
    assert.equal(f.client.getView().elapsedMs, 1000);
    await tick(t, f, 999);
    assert.equal(f.calls.length, 1, "no repeat request before two seconds");
    assert.equal(f.client.getView().elapsedMs, 1999, "display time advances between responses");
    await tick(t, f, 1);
    assert.equal(f.calls.length, 2);
    await tick(t, f, 2000);
    assert.equal(f.calls.length, 3);
    assert.equal(f.client.getView().elapsedMs, 4000);
    assert.ok(f.changes.filter(change => change.state).every(change => change.connected));
  });
}

test("a slow scheduled response stays connected for the polling interval plus request timeout", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let finish;
  const f = fixture(t, ({ answer, calls }) => calls.length === 1
    ? answer({ state: state({ status: "running", revision: 1 }) }, 200, 0)
    : new Promise(resolve => { finish = () => resolve(answer({ state: state({ status: "running", revision: 1 }) }, 200, 0)); }), {
    pollIntervalMs: undefined,
  });
  await f.client.join("012345");
  await tick(t, f, 2000);
  assert.equal(f.calls.length, 2);
  await tick(t, f, 3000);
  assert.equal(f.client.getView().connected, true);
  assert.equal(f.client.getView().elapsedMs, 5000);
  const pending = f.client.refresh();
  finish();
  await pending;
  assert.equal(f.client.getView().connected, true);
  assert.ok(f.changes.filter(change => change.state).every(change => change.connected), "no false reconnect event");
});

test("after a timeout retries start at half a second, cap at four seconds, and recover the normal interval", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t, ({ answer, calls }) => {
    if (calls.length === 2) return new Promise(() => {});
    if (calls.length >= 3 && calls.length <= 6) throw new Error("offline");
    return answer({ state: state({ status: "running", revision: 1 }) }, 200, 0);
  }, { pollIntervalMs: undefined });
  await f.client.join("012345");
  await tick(t, f, 2000);
  await tick(t, f, 3499);
  assert.equal(f.client.getView().connected, true);
  await tick(t, f, 1);
  assert.equal(f.client.getView().connectionStatus, "reconnecting");
  assert.match(f.client.getView().error, /timed out/);
  assert.equal(f.client.getView().elapsedMs, 5500);
  for (const [delay, requests] of [[500, 3], [1000, 4], [2000, 5], [4000, 6], [4000, 7]]) {
    await tick(t, f, delay - 1);
    assert.equal(f.calls.length, requests - 1, "no duplicate request before the retry deadline");
    await tick(t, f, 1);
    assert.equal(f.calls.length, requests);
  }
  assert.equal(f.client.getView().connected, true);
  await tick(t, f, 1999);
  assert.equal(f.calls.length, 7);
  await tick(t, f, 1);
  assert.equal(f.calls.length, 8, "successful requests restore the two-second interval");
});

test("a rate-limited relay does not receive rapid retries", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(t, ({ answer, calls }) => calls.length === 2
    ? answer({}, 429, 0) : answer({ state: state() }, 200, 0), { pollIntervalMs: 2000 });
  await f.client.join("012345");
  await tick(t, f, 2000);
  await tick(t, f, 3999);
  assert.equal(f.calls.length, 2);
  await tick(t, f, 1);
  assert.equal(f.client.getView().connected, true);
});

for (const [status, body, retryMs] of [[503, "<html>Unavailable</html>", 500], [429, "", 4000]]) {
  test(`a ${status} gateway page preserves the running relay session and retries`, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fixture(t, ({ answer, calls }) => calls.length === 2
      ? new Response(body, { status, headers: { "Content-Type": "text/html" } })
      : answer({ state: state({ status: "running" }) }, 200, 0), { pollIntervalMs: 2000 });
    await f.client.join("012345");
    await tick(t, f, 2000);
    assert.equal(f.client.getView().connectionStatus, "reconnecting");
    assert.equal(f.client.getView().elapsedMs, 2000);
    await tick(t, f, retryMs - 1);
    assert.equal(f.calls.length, 2);
    await tick(t, f, 1);
    assert.equal(f.client.getView().connected, true);
    assert.equal(f.client.getView().state.sessionId, SESSION_ID);
  });
}

test("invalid timer intervals cannot create a request loop or overflow browser timers", () => {
  for (const options of [
    { pollIntervalMs: 0 }, { pollIntervalMs: -1 }, { pollIntervalMs: NaN },
    { pollIntervalMs: Infinity }, { requestTimeoutMs: 0 },
    { pollIntervalMs: 2147483646, requestTimeoutMs: 1 },
  ]) {
    assert.throws(() => new SessionClient({ fetchImpl: async () => {}, ...options }), RangeError);
  }
});

test("creation verification cannot replace the new room before create returns", async (t) => {
  const f = fixture(t, ({ request, answer }) => request.method === "POST"
    ? answer({ state: state(), hostToken: TOKEN })
    : answer({ state: state({ sessionId: REPLACEMENT_ID, revision: 1 }) }));
  await assert.rejects(f.client.create(PRESET), { code: "SESSION_CHANGED" });
  assert.equal(f.client.getView().connectionStatus, "replaced");
  assert.equal(f.client.getView().state.sessionId, SESSION_ID);
  assert.equal(f.client.exportCredentials().sessionId, SESSION_ID);
  assert.equal(f.client.exportCredentials().hostToken, TOKEN);
  assert.ok(f.changes.filter(change => change.state).every(change => change.state.sessionId === SESSION_ID));
  assert.equal(f.client._pollTimer, null);
});

test("viewer joins read-only and extrapolates continuously through connection loss", async (t) => {
  let fail = false;
  const f = fixture(t, ({ answer }) => {
    if (fail) throw new Error("offline");
    return answer({ state: state({ status: "running", revision: 1 }) });
  });
  const joined = await f.client.join("012-345");
  assert.equal(joined.pending, false);
  assert.equal(joined.role, "viewer");
  assert.equal(joined.elapsedMs, 20);
  await assert.rejects(f.client.command("pause"), { code: "READ_ONLY" });
  f.advance(1000);
  assert.equal(f.client.getView().elapsedMs, 1020);
  fail = true;
  await assert.rejects(f.client.refresh(), { code: "NETWORK_ERROR" });
  f.advance(2000);
  assert.equal(f.client.getView().elapsedMs, 3020);
  assert.equal(f.client.getView().connectionStatus, "reconnecting");
  assert.equal(f.client.getView().running, true);
});

test("a display-link identity is pinned before the first pending notification or snapshot", async (t) => {
  let finish;
  const exported = [];
  const f = fixture(t, ({ answer }) => new Promise(resolve => {
    finish = () => resolve(answer({ state: state() }));
  }), { onChange() { exported.push(f.client.exportCredentials()); } });
  const joining = f.client.join("012345", { sessionId: SESSION_ID });
  assert.equal(f.client.exportCredentials().sessionId, SESSION_ID);
  assert.equal(exported[0].sessionId, SESSION_ID);
  finish();
  const joined = await joining;
  assert.equal(joined.state.sessionId, SESSION_ID);
  assert.ok(exported.every(credentials => credentials.sessionId === SESSION_ID));
});

test("a mismatched pinned link rejects the first snapshot and can only rebind through an explicit fresh join", async (t) => {
  const f = fixture(t, ({ answer }) => answer({ state: state({ sessionId: REPLACEMENT_ID }) }));
  await assert.rejects(f.client.join("012345", { sessionId: SESSION_ID }), { code: "SESSION_CHANGED" });
  assert.equal(f.client.getView().connectionStatus, "replaced");
  assert.equal(f.client.getView().state, null);
  assert.equal(f.client.exportCredentials().sessionId, SESSION_ID);
  assert.equal(f.client._clock.best, null, "a different session cannot calibrate the saved session clock");
  assert.equal(f.client._pollTimer, null);
  await f.client.refresh();
  assert.equal(f.calls.length, 1);
  const joined = await f.client.join("012345");
  assert.equal(joined.state.sessionId, REPLACEMENT_ID);
  assert.equal(f.client.exportCredentials().sessionId, REPLACEMENT_ID);
  assert.equal(joined.connected, true);
});

test("legacy or malformed saved identities fail closed without a network request", async (t) => {
  const f = fixture(t, ({ answer }) => answer({ state: state() }));
  for (const sessionId of [undefined, null, "", "a".repeat(31), SESSION_ID.toUpperCase()]) {
    await assert.rejects(f.client.restore({ code: "012345", hostToken: TOKEN, sessionId }), { code: "INVALID_RESTORE" });
  }
  for (const sessionId of [null, "", "a".repeat(31), SESSION_ID.toUpperCase()]) {
    await assert.rejects(f.client.join("012345", { sessionId }), { code: "INVALID_SESSION_ID" });
  }
  assert.equal(f.calls.length, 0);
  assert.equal(f.client.getView().connectionStatus, "idle");
  const joined = await f.client.join("012345");
  assert.equal(joined.state.sessionId, SESSION_ID, "a deliberate first join may learn the current identity");
});

for (const hostToken of [null, TOKEN]) {
  test(`saved ${hostToken ? "timekeeper" : "presenter"} credentials cannot restore into a reused code`, async (t) => {
    const f = fixture(t, ({ answer }) => answer({ state: state({ sessionId: REPLACEMENT_ID, revision: 0 }) }));
    await assert.rejects(f.client.restore({ code: "012345", sessionId: SESSION_ID, hostToken }), { code: "SESSION_CHANGED" });
    assert.equal(f.client.getView().connectionStatus, "replaced");
    assert.equal(f.client.getView().state, null);
    assert.equal(f.client.getView().connected, false);
    assert.equal(f.client.exportCredentials().sessionId, SESSION_ID);
    assert.equal(f.client._pollTimer, null);
  });
}

for (const replacementRevision of [0, 5, 6]) {
  test(`a missed End and code reuse cannot install replacement revision ${replacementRevision} or change the clock`, async (t) => {
    let current = state({ revision: 5, status: "running" });
    let offline = false;
    let offset = 0;
    const f = fixture(t, ({ answer }) => {
      if (offline) throw new Error("the display missed the End and temporary 404");
      return answer({ state: current }, 200, 20, offset);
    });
    await f.client.join("012345");
    const confirmed = f.client.getView().state;
    const clockSamples = structuredClone(f.client._clock.samples);
    offline = true;
    await assert.rejects(f.client.refresh(), { code: "NETWORK_ERROR" });
    f.advance(1000);
    offline = false;
    offset = 600000;
    current = state({ sessionId: REPLACEMENT_ID, revision: replacementRevision, runId: "new-session-run" });
    await assert.rejects(f.client.refresh(), { code: "SESSION_CHANGED" });
    assert.equal(f.client.getView().connectionStatus, "replaced");
    assert.equal(f.client.getView().state, confirmed);
    assert.equal(f.client.exportCredentials().sessionId, SESSION_ID);
    assert.deepEqual(f.client._clock.samples, clockSamples);
    assert.equal(f.client._pollTimer, null);
    const requestCount = f.calls.length;
    await f.client.refresh();
    assert.equal(f.calls.length, requestCount, "replacement is terminal until a deliberate join/create");
  });
}

test("unanswered polls become stale and lower revisions cannot replace confirmed state", async (t) => {
  let current = state({ revision: 2, status: "running" });
  const f = fixture(t, ({ answer }) => answer({ state: current }), { pollIntervalMs: 2000 });
  await f.client.join("012345");
  f.advance(6000);
  assert.equal(f.client.getView().connected, false);
  assert.equal(f.client.getView().connectionStatus, "reconnecting");
  current = state({ revision: 1, status: "paused", elapsedAtAnchorMs: 5 });
  await f.client.refresh();
  assert.equal(f.client.getView().state.revision, 2);
  assert.equal(f.client.getView().running, true);
  assert.equal(f.client.getView().connected, true);
  current = state({ revision: 3, status: "paused", elapsedAtAnchorMs: 1350 });
  await f.client.refresh();
  f.advance(5000);
  assert.equal(f.client.getView().elapsedMs, 1350);
  current = state({ revision: 4, runId: "run-2" });
  await f.client.refresh();
  assert.equal(f.client.getView().elapsedMs, 0);
  assert.equal(f.client.getView().state.runId, "run-2");
});

for (const role of ["host", "viewer"]) {
  test(`relay ${role} catches up on its first poll after its monotonic clock slept`, async (t) => {
    let suspended = false;
    let offline = false;
    const f = fixture(t, ({ answer }) => {
      if (offline) throw new Error("offline");
      return answer({ state: state({ status: "running", revision: 1 }) },
        200, suspended ? 40 : 2, suspended ? 60000 : 0);
    });
    await f.client.restore({ code: "012345", sessionId: SESSION_ID, ...(role === "host" ? { hostToken: TOKEN } : {}) });
    offline = true;
    await assert.rejects(f.client.refresh());
    suspended = true;
    offline = false;
    const view = await f.client.refresh();
    assert.equal(view.connected, true);
    assert.equal(view.elapsedMs, 60042);
    f.advance(1000);
    assert.equal(f.client.getView().elapsedMs, 61042);
  });
}

test("a delayed pre-sleep heartbeat cannot jump a running clock ahead", () => {
  const clock = new ClockEstimator(() => 0);
  clock.observe({ clientSentAt: 0, clientReceivedAt: 10, serverReceivedAt: EPOCH + 5, serverSentAt: EPOCH + 5 });
  const estimate = clock.observe({ clientSentAt: 10, clientReceivedAt: 60010,
    serverReceivedAt: EPOCH + 60000, serverSentAt: EPOCH + 60000 });
  assert.equal(estimate, EPOCH + 60010);
});

test("a revised clock estimate cannot make elapsed time go backward within a running revision", async (t) => {
  let offset = 0;
  let rtt = 20;
  const f = fixture(t, ({ answer }) => answer({ state: state({ revision: 1, status: "running" }) }, 200, rtt, offset));
  await f.client.join("012345");
  f.advance(1000);
  const before = f.client.getView().elapsedMs;
  offset = -800;
  rtt = 2;
  await f.client.refresh();
  assert.equal(f.client.getView().elapsedMs, before);
  f.advance(1000);
  assert.ok(f.client.getView().elapsedMs > before);
});

test("commands wait for acknowledgement, reject concurrent actions, and never put credentials in URLs", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let finish;
  const f = fixture(t, ({ request, answer }) => request.method === "POST"
    ? new Promise((resolve) => { finish = () => resolve(answer({ state: state({ revision: 1, status: "running" }) })); })
    : answer({ state: state() }), { pollIntervalMs: undefined });
  await f.client.restore({ code: "012345", hostToken: TOKEN, sessionId: SESSION_ID });
  await tick(t, f, 1000);
  assert.equal(f.calls.length, 1);
  const starting = f.client.command("start");
  assert.equal(f.calls.length, 2, "control POST is sent immediately, before the next poll");
  assert.equal(f.client.getView().pending, true);
  assert.equal(f.client.getView().running, false);
  await assert.rejects(f.client.command("pause"), { code: "BUSY" });
  finish();
  const result = await starting;
  assert.equal(result.running, true);
  assert.equal(result.pending, false);
  const call = f.calls.at(-1);
  assert.equal(call.request.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(call.url.includes(TOKEN), false);
  assert.deepEqual(Object.keys(JSON.parse(call.request.body)).sort(), ["expectedRevision", "requestId", "type"]);
  assert.equal(JSON.parse(call.request.body).expectedRevision, 0);
});

test("preset changes use one POST and replace the active timer only after the atomic reset-and-apply acknowledgement", async (t) => {
  const preset = { ...PRESET, name: "Next talk", warning: 120, talkEnd: 180, sessionEnd: 240 };
  const running = state({ revision: 4, status: "running", elapsedAtAnchorMs: 920000 });
  let finish;
  const f = fixture(t, ({ request, answer }) => request.method === "POST"
    ? new Promise(resolve => { finish = () => resolve(answer({ state: state({ revision: 5, runId: "next-run", preset }) })); })
    : answer({ state: running }));
  await f.client.restore({ code: "012345", hostToken: TOKEN, sessionId: SESSION_ID });
  const before = f.client.getView().state;
  const changing = f.client.command("set-preset", { preset });
  assert.equal(f.client.getView().state, before, "the old confirmed timer is retained while waiting");
  assert.equal(f.client.getView().running, true);
  assert.equal(f.client.getView().pending, true);
  const posts = f.calls.filter(call => call.request.method === "POST");
  assert.equal(posts.length, 1);
  assert.deepEqual(JSON.parse(posts[0].request.body), {
    type: "set-preset", preset, expectedRevision: 4, requestId: JSON.parse(posts[0].request.body).requestId,
  });
  finish();
  const after = await changing;
  assert.equal(after.state.status, "ready");
  assert.equal(after.elapsedMs, 0);
  assert.equal(after.running, false);
  assert.equal(after.pending, false);
  assert.notEqual(after.state.runId, before.runId);
  assert.equal(after.state.sessionId, before.sessionId);
  assert.deepEqual(after.state.preset, preset);
  const accepted = f.changes.filter(view => view.state?.revision === 5);
  assert.equal(accepted.length, 1);
  assert.deepEqual(accepted[0].state, after.state);
});

test("an invalid preset cannot send a reset or stop a running shared timer", async (t) => {
  const f = fixture(t, ({ answer }) => answer({ state: state({ revision: 1, status: "running" }) }));
  await f.client.restore({ code: "012345", hostToken: TOKEN, sessionId: SESSION_ID });
  const before = f.client.getView().state;
  const requests = f.calls.length;
  await assert.rejects(f.client.command("set-preset", { preset: { ...PRESET, warning: 700 } }), { code: "INVALID_PRESET" });
  assert.equal(f.calls.length, requests);
  assert.equal(f.client.getView().state, before);
  assert.equal(f.client.getView().running, true);
});

test("failed commands preserve authoritative running state and host credentials", async (t) => {
  const f = fixture(t, ({ request, answer }) => {
    if (request.method === "POST" || request.method === "DELETE") throw new Error("network lost");
    return answer({ state: state({ revision: 1, status: "running" }) });
  });
  await f.client.restore({ code: "012345", hostToken: TOKEN, sessionId: SESSION_ID });
  await assert.rejects(f.client.command("pause"), { code: "NETWORK_ERROR" });
  await assert.rejects(f.client.command("set-preset", { preset: { ...PRESET, name: "Another talk" } }), { code: "NETWORK_ERROR" });
  assert.equal(f.client.getView().running, true);
  assert.equal(f.client.getView().state.revision, 1);
  assert.equal(f.client.getView().pending, false);
  await assert.rejects(f.client.end(), { code: "NETWORK_ERROR" });
  assert.equal(f.client.exportCredentials().hostToken, TOKEN);
  assert.equal(f.client.code, "012345");
});

for (const terminal of [
  { status: 401, expected: "unauthorized" },
  { status: 404, expected: "expired" },
  { status: 200, expected: "unavailable", html: true },
  { status: 200, expected: "replaced", replacement: true },
]) {
  test(`a late failed poll cannot revive terminal ${terminal.expected} state`, async (t) => {
    let deferPoll = false;
    let rejectPoll;
    const f = fixture(t, ({ request, answer }) => {
      if (request.method === "POST") return terminal.html
        ? new Response("<html>Backend unavailable</html>")
        : answer(terminal.replacement ? { state: state({ sessionId: REPLACEMENT_ID }) } : { error: "terminal" }, terminal.status);
      if (deferPoll) return new Promise((_, reject) => { rejectPoll = reject; });
      return answer({ state: state({ status: "running", revision: 1 }) });
    });
    await f.client.restore({ code: "012345", hostToken: TOKEN, sessionId: SESSION_ID });
    deferPoll = true;
    const poll = f.client.refresh();
    await assert.rejects(f.client.command("pause"));
    assert.equal(f.client.getView().connectionStatus, terminal.expected);
    rejectPoll(new Error("an older request failed after the terminal response"));
    await assert.rejects(poll, { code: "NETWORK_ERROR" });
    assert.equal(f.client.getView().connectionStatus, terminal.expected);
    assert.equal(f.client.getView().connected, false);
    assert.equal(f.client._pollTimer, null, "terminal rooms must not start polling again");
  });
}

test("a failed older poll cannot disconnect a host after a confirmed pause", async (t) => {
  let rejectPoll;
  const f = fixture(t, ({ request, answer }) => {
    if (request.method === "POST") return answer({ state: state({ revision: 2, status: "paused" }) });
    if (f.client.getView().state) return new Promise((_, reject) => { rejectPoll = reject; });
    return answer({ state: state({ revision: 1, status: "running" }) });
  });
  await f.client.restore({ code: "012345", hostToken: TOKEN, sessionId: SESSION_ID });
  const older = f.client.refresh();
  await f.client.command("pause");
  rejectPoll(new Error("Old request timed out"));
  await assert.rejects(older, { code: "NETWORK_ERROR" });
  assert.equal(f.client.getView().connectionStatus, "connected");
  assert.equal(f.client.getView().state.status, "paused");

  const fresh = f.client.refresh();
  rejectPoll(new Error("Connection lost"));
  await assert.rejects(fresh, { code: "NETWORK_ERROR" });
  assert.equal(f.client.getView().connectionStatus, "reconnecting");
});

test("conflict responses install the latest state and ask the caller to retry", async (t) => {
  const f = fixture(t, ({ request, answer }) => request.method === "POST"
    ? answer({ state: state({ revision: 3, status: "paused", elapsedAtAnchorMs: 1234 }) }, 409)
    : answer({ state: state({ revision: 1, status: "running" }) }));
  await f.client.restore({ code: "012345", hostToken: TOKEN, sessionId: SESSION_ID });
  await assert.rejects(f.client.command("pause"), { status: 409, code: "CONFLICT" });
  assert.equal(f.client.getView().state.revision, 3);
  assert.equal(f.client.getView().elapsedMs, 1234);
  assert.equal(f.client.getView().connected, true);
  assert.equal(f.client.getView().pending, false);
});

for (const responseStatus of [200, 409]) {
  test(`an action response with status ${responseStatus} cannot adopt another session identity`, async (t) => {
    const f = fixture(t, ({ request, answer }) => answer({ state: request.method === "POST"
      ? state({ sessionId: REPLACEMENT_ID, revision: 4, status: "running" }) : state() }, request.method === "POST" ? responseStatus : 200));
    await f.client.restore({ code: "012345", sessionId: SESSION_ID, hostToken: TOKEN });
    const confirmed = f.client.getView().state;
    const samples = structuredClone(f.client._clock.samples);
    await assert.rejects(f.client.command("start"), { code: "SESSION_CHANGED" });
    assert.equal(f.client.getView().connectionStatus, "replaced");
    assert.equal(f.client.getView().state, confirmed);
    assert.equal(f.client.getView().pending, false);
    assert.deepEqual(f.client._clock.samples, samples);
    const requests = f.calls.length;
    await assert.rejects(f.client.command("start"), { code: "SESSION_CHANGED" });
    await assert.rejects(f.client.end(), { code: "SESSION_CHANGED" });
    assert.equal(f.calls.length, requests, "no further controls are sent after identity replacement");
  });
}

test("refresh is single-flight even when called repeatedly", async (t) => {
  let delayed = false;
  let finish;
  const f = fixture(t, ({ answer }) => delayed
    ? new Promise((resolve) => { finish = () => resolve(answer({ state: state() })); })
    : answer({ state: state() }));
  await f.client.join("012345");
  delayed = true;
  const one = f.client.refresh();
  const two = f.client.refresh();
  assert.equal(one, two);
  assert.equal(f.calls.length, 2);
  finish();
  await one;
});

test("expired sessions stop polling and successful End clears only after acknowledgement", async (t) => {
  let expired = false;
  const f = fixture(t, ({ request, answer }) => {
    if (request.method === "DELETE") return new Response(null, { status: 204 });
    return expired ? answer({ error: "gone" }, 404) : answer({ state: state() });
  });
  await f.client.restore({ code: "012345", hostToken: TOKEN, sessionId: SESSION_ID });
  expired = true;
  await assert.rejects(f.client.refresh(), { status: 404 });
  assert.equal(f.client.getView().connectionStatus, "expired");
  const count = f.calls.length;
  await f.client.refresh();
  assert.equal(f.calls.length, count);
  expired = false;
  await f.client.restore({ code: "012345", hostToken: TOKEN, sessionId: SESSION_ID });
  await f.client.end();
  assert.equal(f.client.getView().connectionStatus, "idle");
  assert.equal(f.client.getView().state, null);
  assert.equal(f.client.exportCredentials().hostToken, null);
});

for (const status of ["running", "paused"]) {
  test(`a disconnected ${status} relay timer expires using calibrated server time and sends no further requests`, async (t) => {
    const serverOffset = 500000;
    let offline = false;
    const f = fixture(t, ({ answer }) => {
      if (offline) throw new Error("offline through the session deadline");
      return answer({ state: state({ status, revision: 1, elapsedAtAnchorMs: 123,
        anchorServerMs: EPOCH + serverOffset, expiresAt: EPOCH + serverOffset + 1000 }) }, 200, 20, serverOffset);
    });
    await f.client.restore({ code: "012345", hostToken: TOKEN, sessionId: SESSION_ID });
    offline = true;
    await assert.rejects(f.client.refresh(), { code: "NETWORK_ERROR" });
    f.advance(979);
    assert.equal(f.client.getView().connectionStatus, "reconnecting", "do not expire before the calibrated deadline");
    assert.equal(f.client.getView().elapsedMs, status === "running" ? 1122 : 123);
    f.advance(1);
    const expired = f.client.getView();
    assert.equal(expired.connectionStatus, "expired");
    assert.equal(expired.running, false);
    assert.equal(expired.pending, false);
    assert.equal(expired.state, null);
    assert.equal(expired.elapsedMs, 0);
    const count = f.calls.length;
    await f.client.refresh();
    await f.client.refresh();
    await assert.rejects(f.client.command("reset"), { code: "EXPIRED" });
    await assert.rejects(f.client.end(), { code: "EXPIRED" });
    assert.equal(f.calls.length, count, "expired clients must not poll or send controls");
    assert.equal(f.client._pollTimer, null);
    assert.equal(f.client._healthTimer, null);
    assert.equal(f.changes.at(-1).connectionStatus, "expired");
    f.advance(10000);
    assert.equal(f.client.getView().elapsedMs, 0);
  });
}

test("late successful polls cannot revive a relay timer after its local deadline", async (t) => {
  let delayed = false;
  let finish;
  const f = fixture(t, ({ answer }) => delayed
    ? new Promise(resolve => { finish = () => resolve(answer({ state: state({ status: "running", revision: 99, expiresAt: EPOCH + 100000 }) })); })
    : answer({ state: state({ status: "running", revision: 1, expiresAt: EPOCH + 1000 }) }));
  await f.client.join("012345");
  const confirmed = f.client.getView().state;
  const samples = structuredClone(f.client._clock.samples);
  delayed = true;
  const poll = f.client.refresh();
  f.advance(1000);
  finish();
  const expired = await poll;
  assert.equal(expired.connectionStatus, "expired");
  assert.equal(expired.state, null);
  assert.equal(expired.running, false);
  assert.equal(f.client._state, confirmed, "a late snapshot cannot extend the expired session");
  assert.deepEqual(f.client._clock.samples, samples);
  await f.client.refresh();
  assert.equal(f.calls.length, 2);
  assert.equal(f.client._pollTimer, null);
});

test("relay controls enforce the local deadline before sending even without a display read", async (t) => {
  const f = fixture(t, ({ answer }) => answer({ state: state({ status: "running", revision: 1, expiresAt: EPOCH + 1000 }) }));
  await f.client.restore({ code: "012345", hostToken: TOKEN, sessionId: SESSION_ID });
  f.advance(1000);
  await assert.rejects(f.client.command("pause"), { code: "EXPIRED" });
  await assert.rejects(f.client.end(), { code: "EXPIRED" });
  assert.equal(f.calls.length, 1);
  assert.equal(f.client.getView().connectionStatus, "expired");
});

test("standalone HTML is reported as a missing backend, not accepted as a session", async (t) => {
  const f = fixture(t, () => new Response("<!doctype html><title>Presentation Timer</title>", { headers: { "Content-Type": "text/html" } }));
  await assert.rejects(f.client.join("012345"), { code: "BACKEND_UNAVAILABLE" });
  assert.equal(f.client.getView().connectionStatus, "unavailable");
  assert.match(f.client.getView().error, /hosted timer|backend/);
});

test("timeouts work even if fetch ignores AbortSignal", async (t) => {
  const f = fixture(t, () => new Promise(() => {}), { requestTimeoutMs: 25 });
  await assert.rejects(f.client.join("012345"), { code: "TIMEOUT" });
  assert.equal(f.client.getView().pending, false);
  assert.equal(f.client.getView().connectionStatus, "reconnecting");
});

test("leaving aborts in-flight work and prevents late responses from reviving a session", async (t) => {
  let finish;
  const f = fixture(t, ({ answer }) => new Promise((resolve) => { finish = () => resolve(answer({ state: state() })); }));
  const joining = f.client.join("012345");
  f.client.leave();
  await assert.rejects(joining, { code: "CANCELLED" });
  finish();
  await Promise.resolve();
  assert.equal(f.client.getView().state, null);
  assert.equal(f.client.getView().connectionStatus, "idle");
});

for (const status of ["running", "paused"]) {
  test(`an offline reload retains a ${status} clock for local use and later accepts server state`, async t => {
    let offline = true;
    const saved = state({ status, elapsedAtAnchorMs: 4000, revision: 4 });
    const credentials = { code: saved.code, sessionId: saved.sessionId, hostToken: TOKEN,
      checkpoint: { state: saved, serverMs: EPOCH, savedAt: Date.now() - 1000 } };
    const f = fixture(t, ({ answer }) => {
      if (offline) throw new Error("offline");
      return answer({ state: state({ status: "paused", revision: 5, elapsedAtAnchorMs: 2500 }) });
    });
    await assert.rejects(f.client.restore(credentials), { code: "NETWORK_ERROR" });
    const prior = f.client.getView();
    assert.equal(prior.connected, false);
    assert.equal(prior.state.status, status);
    if (status === "running") assert.ok(prior.elapsedMs >= 5000);
    else assert.equal(prior.elapsedMs, 4000);
    f.advance(1000);
    assert.equal(f.client.getView().elapsedMs, prior.elapsedMs + (status === "running" ? 1000 : 0));
    await assert.rejects(f.client.command("reset"), { code: "READ_ONLY" });
    offline = false;
    await f.client.refresh();
    assert.equal(f.client.getView().elapsedMs, 2500);
    assert.equal(f.client.getView().state.status, "paused");
  });
}

test("an expired, mismatched or view-only snapshot cannot supply an offline host clock", async t => {
  const s = state();
  for (const [token, snapshot] of [[null, s], [TOKEN, { ...s, expiresAt: EPOCH - 1 }], [TOKEN, { ...s, sessionId: REPLACEMENT_ID }]]) {
    const f = fixture(t, () => { throw Error("offline"); });
    await assert.rejects(f.client.restore({ code: s.code, sessionId: s.sessionId, hostToken: token,
      checkpoint: { state: snapshot, serverMs: EPOCH, savedAt: Date.now() } }));
    assert.equal(f.client.getView().state, null);
  }
});
