import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createRelayHandler, MemoryStore, D1Store } from '../server/relay.mjs';
import Sync from '../dist/session-sync.js';

const PRESET = { id: 'standard', name: 'Standard talk', warning: 780, talkEnd: 900, sessionEnd: 1200 };
const START_TIME = 1800000000000;

function sqliteD1(t, { migrate = true } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  if (migrate) sqlite.exec(readFileSync(new URL('../drizzle/0000_simple_spyke.sql', import.meta.url), 'utf8'));
  const calls = [];
  const statement = (sql, values = []) => ({
    bind: (...bound) => statement(sql, bound),
    async first() {
      calls.push({ sql, values, method: 'first' });
      return sqlite.prepare(sql).get(...values) ?? null;
    },
    async run() {
      calls.push({ sql, values, method: 'run' });
      const result = sqlite.prepare(sql).run(...values);
      return { success: true, meta: { changes: Number(result.changes) } };
    },
  });
  return { sqlite, calls, db: { prepare: sql => statement(sql) } };
}

function setup({ store = new MemoryStore(), allowedOrigins = [] } = {}) {
  let clock = START_TIME;
  let sequence = 0;
  const handler = createRelayHandler(store, { now: () => clock, allowedOrigins });
  async function request(path, { method = 'GET', body, token, origin, raw } = {}) {
    const headers = {};
    if (body !== undefined || raw !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    if (origin) headers.Origin = origin;
    const response = await handler(new Request(`https://timer.example${path}`, {
      method,
      headers,
      ...(body !== undefined || raw !== undefined ? { body: raw ?? JSON.stringify(body) } : {})
    }));
    const data = response.status === 204 ? null : await response.json();
    return { response, data };
  }
  async function create(preset = PRESET) {
    const result = await request('/api/sessions', { method: 'POST', body: { preset } });
    assert.equal(result.response.status, 201);
    return result.data;
  }
  async function action(room, type, { revision = room.state.revision, requestId = `request-${++sequence}`, preset } = {}) {
    const result = await request(`/api/sessions/${room.state.code}/actions`, {
      method: 'POST', token: room.hostToken,
      body: { type, expectedRevision: revision, requestId, ...(preset ? { preset } : {}) }
    });
    if (result.response.ok) room.state = result.data.state;
    return result;
  }
  return { request, create, action, store, advance: ms => { clock += ms; }, setClock: value => { clock = value; }, now: () => clock };
}

test('create and read expose only viewer state, with no token/hash leakage', async () => {
  const env = setup();
  const room = await env.create();
  assert.match(room.state.code, /^[0-9]{6}$/);
  assert.match(room.state.sessionId, /^[a-f0-9]{32}$/);
  assert.match(room.hostToken, /^[a-f0-9]{64}$/);
  assert.equal(room.state.status, 'ready');
  assert.equal(room.state.revision, 0);
  assert.equal(room.presenterJoined, false);
  assert.equal(room.state.presenterJoined, undefined, 'join metadata stays outside timer state');
  assert.equal(room.state.expiresAt, START_TIME + 86400000);
  const stored = await env.store.get(room.state.code);
  assert.notEqual(stored.hostHash, room.hostToken);
  assert.match(stored.hostHash, /^[a-f0-9]{64}$/);
  assert.equal(stored.hostToken, undefined);
  const result = await env.request(`/api/sessions/${room.state.code.replace(/(.{3})/, '$1-')}`);
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.data.state, room.state);
  assert.deepEqual(Object.keys(result.data).sort(), ['presenterJoined', 'serverReceivedAt', 'serverSentAt', 'state']);
  assert.equal(result.data.presenterJoined, false);
  assert.equal(JSON.stringify(result.data).includes(room.hostToken), false);
  assert.equal(JSON.stringify(result.data).includes(stored.hostHash), false);
  assert.equal(result.response.headers.get('cache-control'), 'no-store');
});

test('six-digit codes preserve leading zeros, reject biased samples and retry collisions', async (t) => {
  const actualRandom = crypto.getRandomValues.bind(crypto);
  const samples = [0xffffffff, 12345, 12345, 654321];
  t.mock.method(crypto, 'getRandomValues', (array) => {
    if (array instanceof Uint32Array && array.length === 1) {
      assert.ok(samples.length, 'unexpected code-generation call');
      array[0] = samples.shift();
      return array;
    }
    return actualRandom(array);
  });
  const env = setup();
  const first = await env.create();
  assert.equal(first.state.code, '012345');
  const second = await env.create();
  assert.equal(second.state.code, '654321');
  assert.equal(samples.length, 0);
  assert.equal(env.store.records.size, 2);
  assert.equal((await env.request('/api/sessions/%EF%BC%90%EF%BC%91%EF%BC%92%20%EF%BC%93%EF%BC%94%EF%BC%95')).data.state.code, '012345');
  assert.match(first.hostToken, /^[a-f0-9]{64}$/);
  assert.notEqual(first.hostToken, second.hostToken);
  assert.match(first.state.sessionId, /^[a-f0-9]{32}$/);
  assert.match(second.state.sessionId, /^[a-f0-9]{32}$/);
  assert.notEqual(first.state.sessionId, second.state.sessionId);
});

test('previous eight-character sessions remain readable until expiry', async () => {
  const env = setup();
  const room = await env.create();
  const stored = await env.store.get(room.state.code);
  const legacyCode = 'ABCD2345';
  await env.store.insert({ ...stored, code: legacyCode, state: { ...stored.state, code: legacyCode } });
  const legacy = await env.request('/api/sessions/abcd-2345');
  assert.equal(legacy.response.status, 200);
  assert.equal(legacy.data.state.code, legacyCode);
});

test('a reused six-digit code always gets a new immutable session identity', async (t) => {
  const actualRandom = crypto.getRandomValues.bind(crypto);
  t.mock.method(crypto, 'getRandomValues', array => {
    if (array instanceof Uint32Array && array.length === 1) {
      array[0] = 12345;
      return array;
    }
    return actualRandom(array);
  });
  const env = setup();
  const original = await env.create();
  await env.request(`/api/sessions/${original.state.code}`, { method: 'DELETE', token: original.hostToken });
  const replacement = await env.create();
  assert.equal(replacement.state.code, original.state.code);
  assert.equal(replacement.state.revision, original.state.revision);
  assert.notEqual(replacement.state.sessionId, original.state.sessionId);
  assert.match(replacement.state.sessionId, /^[a-f0-9]{32}$/);
  assert.equal((await env.request(`/api/sessions/${original.state.code}`)).data.state.sessionId, replacement.state.sessionId);
});

test('start, pause, resume and reset retain authoritative elapsed time', async () => {
  const env = setup();
  const room = await env.create();
  const firstRun = room.state.runId;
  const sessionId = room.state.sessionId;
  env.advance(1000);
  let result = await env.action(room, 'start');
  assert.equal(result.response.status, 200);
  assert.equal(room.state.anchorServerMs, START_TIME + 1000);
  assert.equal(room.state.status, 'running');
  env.advance(12345);
  result = await env.action(room, 'pause');
  assert.equal(result.response.status, 200);
  assert.equal(room.state.elapsedAtAnchorMs, 12345);
  assert.equal(room.state.status, 'paused');
  env.advance(50000);
  await env.action(room, 'start');
  assert.equal(room.state.elapsedAtAnchorMs, 12345);
  assert.equal(room.state.anchorServerMs, env.now());
  env.advance(7655);
  await env.action(room, 'pause');
  assert.equal(room.state.elapsedAtAnchorMs, 20000);
  assert.equal(room.state.runId, firstRun);
  await env.action(room, 'reset');
  assert.equal(room.state.status, 'ready');
  assert.equal(room.state.elapsedAtAnchorMs, 0);
  assert.notEqual(room.state.runId, firstRun);
  assert.equal(room.state.revision, 5);
  assert.equal(room.state.sessionId, sessionId, 'reset changes the run, never the session identity');
});

test('viewer and invalid bearer token cannot mutate or delete a session', async () => {
  const env = setup();
  const room = await env.create();
  const path = `/api/sessions/${room.state.code}`;
  const body = { type: 'start', expectedRevision: 0, requestId: 'first' };
  for (const token of [undefined, room.state.code, '0'.repeat(64), 'not-a-token']) {
    const result = await env.request(`${path}/actions`, { method: 'POST', body, token });
    assert.equal(result.response.status, 401);
    assert.equal(result.data.state, undefined);
    const deleted = await env.request(path, { method: 'DELETE', token });
    assert.equal(deleted.response.status, 401);
  }
  assert.equal((await env.request(path)).data.state.revision, 0);
  assert.equal((await env.request(path, { method: 'DELETE', token: room.hostToken })).response.status, 200);
  assert.equal((await env.request(path)).response.status, 404);
});

test('stale revision returns current state; duplicate requests do not apply twice', async () => {
  const env = setup();
  const room = await env.create();
  await env.action(room, 'start', { requestId: 'start-once' });
  env.advance(5000);
  const duplicate = await env.action(room, 'start', { revision: 0, requestId: 'start-once' });
  assert.equal(duplicate.response.status, 200);
  assert.equal(duplicate.data.state.revision, 1);
  assert.equal(duplicate.data.state.anchorServerMs, START_TIME);
  const stale = await env.action(room, 'pause', { revision: 0, requestId: 'stale-pause' });
  assert.equal(stale.response.status, 409);
  assert.equal(stale.data.error, 'revision_conflict');
  assert.equal(stale.data.state.status, 'running');
  assert.equal(stale.data.state.revision, 1);
});

test('simultaneous commands use atomic CAS, including simultaneous retries', async () => {
  const env = setup();
  const room = await env.create();
  const path = `/api/sessions/${room.state.code}/actions`;
  const post = (requestId, type = 'start') => env.request(path, {
    method: 'POST', token: room.hostToken,
    body: { type, expectedRevision: 0, requestId }
  });
  const results = await Promise.all([post('writer-a'), post('writer-b', 'reset')]);
  assert.deepEqual(results.map(result => result.response.status).sort(), [200, 409]);
  assert.equal((await env.store.get(room.state.code)).revision, 1);

  const other = await env.create();
  const retry = () => env.request(`/api/sessions/${other.state.code}/actions`, {
    method: 'POST', token: other.hostToken,
    body: { type: 'start', expectedRevision: 0, requestId: 'same-command' }
  });
  const duplicates = await Promise.all([retry(), retry()]);
  assert.deepEqual(duplicates.map(result => result.response.status), [200, 200]);
  assert.deepEqual(duplicates[0].data.state, duplicates[1].data.state);
  assert.equal((await env.store.get(other.state.code)).revision, 1);
});

test('a command authenticated before code reassignment cannot change the new session or its owner', async () => {
  const env = setup();
  const oldRoom = await env.create();
  const newRoom = await env.create();
  const replacementRecord = await env.store.get(newRoom.state.code);
  const replacement = { ...replacementRecord, code: oldRoom.state.code,
    state: { ...replacementRecord.state, code: oldRoom.state.code } };
  await env.store.delete(newRoom.state.code, replacement.hostHash);
  const compareAndSwap = env.store.compareAndSwap.bind(env.store);
  let reassigned = false;
  env.store.compareAndSwap = async (...args) => {
    // The old command has read the room and passed authentication. Between
    // that read and the atomic update, another request reuses the short code.
    if (!reassigned) {
      reassigned = true;
      env.store.records.set(oldRoom.state.code, structuredClone(replacement));
    }
    return compareAndSwap(...args);
  };
  const result = await env.action(oldRoom, 'start');
  assert.equal(result.response.status, 401);
  assert.equal(result.data.state, undefined, 'do not install the replacement as the old host session');
  const after = await env.store.get(oldRoom.state.code);
  assert.equal(after.hostHash, replacement.hostHash);
  assert.equal(after.state.runId, replacement.state.runId);
  assert.equal(after.revision, 0);
  assert.equal(after.state.status, 'ready');
  const newOccupant = { hostToken: newRoom.hostToken, state: replacement.state };
  assert.equal((await env.action(newOccupant, 'start')).response.status, 200);
  assert.equal((await env.action(oldRoom, 'reset')).response.status, 401);
});

test('an End authenticated before code reassignment cannot delete the new session', async () => {
  const env = setup();
  const oldRoom = await env.create();
  const newRoom = await env.create();
  const newRecord = await env.store.get(newRoom.state.code);
  const replacement = { ...newRecord, code: oldRoom.state.code,
    state: { ...newRecord.state, code: oldRoom.state.code } };
  const remove = env.store.delete.bind(env.store);
  await remove(newRoom.state.code, replacement.hostHash);
  env.store.delete = async (code, hostHash) => {
    // The End request has authenticated against the old room, but its code
    // now belongs to another room when the atomic deletion takes place.
    env.store.records.set(code, structuredClone(replacement));
    return remove(code, hostHash);
  };
  const result = await env.request(`/api/sessions/${oldRoom.state.code}`, {
    method: 'DELETE', token: oldRoom.hostToken
  });
  assert.equal(result.response.status, 200, 'the old session is already gone');
  assert.deepEqual(await env.store.get(oldRoom.state.code), replacement);
  const newOccupant = { hostToken: newRoom.hostToken, state: replacement.state };
  assert.equal((await env.action(newOccupant, 'start')).response.status, 200);
});

test('preset changes atomically reset active, paused, Q&A and overtime sessions and keep retry idempotency', async () => {
  for (const scenario of [
    { name: 'running', elapsed: 3000 },
    { name: 'paused', elapsed: 790000, paused: true },
    { name: 'Q&A', elapsed: 950000 },
    { name: 'overtime', elapsed: 1230000 },
    { name: 'name-only edit', elapsed: 5000, nameOnly: true },
  ]) {
    const env = setup();
    const room = await env.create();
    await env.action(room, 'start');
    env.advance(scenario.elapsed);
    if (scenario.paused) await env.action(room, 'pause');
    const before = await env.store.get(room.state.code);
    const preset = scenario.nameOnly ? { ...PRESET, name: 'Renamed talk' }
      : { id: 'short', name: 'Short talk', warning: 480, talkEnd: 600, sessionEnd: 900 };
    const writes = [];
    const compareAndSwap = env.store.compareAndSwap.bind(env.store);
    env.store.compareAndSwap = async (...args) => {
      writes.push(structuredClone(args[2]));
      return compareAndSwap(...args);
    };
    const result = await env.action(room, 'set-preset', { preset, requestId: 'edit-once' });
    assert.equal(result.response.status, 200, scenario.name);
    assert.equal(writes.length, 1, 'reset and preset are committed by one CAS');
    assert.equal(room.state.status, 'ready');
    assert.equal(room.state.elapsedAtAnchorMs, 0);
    assert.equal(room.state.anchorServerMs, env.now());
    assert.equal(room.state.revision, before.revision + 1);
    assert.notEqual(room.state.runId, before.state.runId);
    assert.equal(room.state.sessionId, before.state.sessionId);
    assert.equal(room.state.expiresAt, before.state.expiresAt);
    assert.deepEqual(room.state.preset, preset);
    const after = await env.store.get(room.state.code);
    assert.equal(after.hostHash, before.hostHash);
    assert.deepEqual(after.state, { ...room.state, presenterJoined: false });
    assert.deepEqual(writes[0].state, room.state, 'no intermediate old-preset reset is persisted');
    const runId = room.state.runId;
    const retry = await env.action(room, 'set-preset', { preset, revision: before.revision, requestId: 'edit-once' });
    assert.equal(retry.response.status, 200);
    assert.equal(room.state.runId, runId, 'a retried save must not reset the timer a second time');
    assert.equal(writes.length, 1);
    env.advance(1000);
    await env.action(room, 'start');
    assert.equal(room.state.elapsedAtAnchorMs, 0);
    assert.equal(room.state.anchorServerMs, env.now());
  }
});

test('an invalid preset leaves the running relay timer untouched', async () => {
  const env = setup();
  const room = await env.create();
  await env.action(room, 'start');
  env.advance(5000);
  const before = await env.store.get(room.state.code);
  assert.equal((await env.action(room, 'set-preset', { preset: { ...PRESET, warning: 950 } })).response.status, 400);
  assert.deepEqual(await env.store.get(room.state.code), before);
});

test('relay preset names use the same 40-character limit as connected displays', async () => {
  const env = setup();
  const room = await env.create({ ...PRESET, name: 'A'.repeat(40) });
  assert.equal(Sync.validateState(room.state).valid, true);
  await env.action(room, 'start');
  const before = await env.store.get(room.state.code);

  for (const length of [41, 48]) {
    const preset = { ...PRESET, name: 'A'.repeat(length) };
    for (const path of ['/api/sessions', '/api/invitations']) {
      const created = await env.request(path, { method: 'POST', body: { preset } });
      assert.equal(created.response.status, 400, `${path}: a relay must not create unreadable timer state`);
      assert.match(created.data.message, /1 to 40/);
    }
    const edited = await env.action(room, 'set-preset', { preset });
    assert.equal(edited.response.status, 400);
    assert.deepEqual(await env.store.get(room.state.code), before, 'an invalid name must not reset the running timer');
  }
});

test('sessions expire exactly at 24 hours and cannot be read or changed', async () => {
  const env = setup();
  const room = await env.create();
  env.advance(86400000 - 1);
  assert.equal((await env.request(`/api/sessions/${room.state.code}`)).response.status, 200);
  env.advance(1);
  assert.equal((await env.request(`/api/sessions/${room.state.code}`)).response.status, 404);
  assert.equal((await env.action(room, 'start')).response.status, 404);
  await env.create();
  assert.equal(await env.store.get(room.state.code), null, 'creation prunes expired rooms');
});

test('invalid input and oversized streamed bodies are rejected before mutation', async () => {
  const env = setup();
  for (const preset of [null, {}, { ...PRESET, warning: 0 }, { ...PRESET, talkEnd: 1.5 }, { ...PRESET, sessionEnd: 60000 }, { ...PRESET, name: '' }, { ...PRESET, name: 'x'.repeat(49) }]) {
    const result = await env.request('/api/sessions', { method: 'POST', body: { preset } });
    assert.equal(result.response.status, 400);
  }
  for (const raw of ['{', '[]', 'null', JSON.stringify({ padding: 'x'.repeat(8193), preset: PRESET })]) {
    assert.equal((await env.request('/api/sessions', { method: 'POST', raw })).response.status, 400);
  }
  assert.equal(env.store.records.size, 0);
  const room = await env.create();
  for (const body of [
    { type: 'anything', requestId: 'bad', expectedRevision: 0 },
    { type: 'start', requestId: 'bad', expectedRevision: -1 },
    { type: 'start', requestId: '', expectedRevision: 0 },
    { type: 'start', expectedRevision: 0 }
  ]) {
    const result = await env.request(`/api/sessions/${room.state.code}/actions`, { method: 'POST', token: room.hostToken, body });
    assert.equal(result.response.status, 400);
  }
  assert.equal((await env.store.get(room.state.code)).revision, 0);
});

test('CORS permits only same-origin and explicitly configured exact origins', async () => {
  const env = setup({ allowedOrigins: 'https://example.github.io,https://another.example' });
  const allowed = await env.request('/api/health', { origin: 'https://example.github.io' });
  assert.equal(allowed.response.status, 200);
  assert.equal(allowed.response.headers.get('access-control-allow-origin'), 'https://example.github.io');
  const same = await env.request('/api/health', { origin: 'https://timer.example' });
  assert.equal(same.response.status, 200);
  const blocked = await env.request('/api/health', { origin: 'https://attacker.example' });
  assert.equal(blocked.response.status, 403);
  assert.equal(blocked.response.headers.get('access-control-allow-origin'), null);
  const preflight = await env.request('/api/sessions', { method: 'OPTIONS', origin: 'https://example.github.io' });
  assert.equal(preflight.response.status, 204);
  assert.match(preflight.response.headers.get('access-control-allow-headers'), /Authorization/);
  const closed = setup();
  assert.equal((await closed.request('/api/health', { origin: 'https://example.github.io' })).response.status, 403);
});

test('response timestamps encompass database work, and clock regression cannot reduce elapsed', async () => {
  const env = setup();
  const room = await env.create();
  await env.action(room, 'start');
  env.setClock(START_TIME - 1000);
  await env.action(room, 'pause');
  assert.equal(room.state.elapsedAtAnchorMs, 0);
  env.setClock(START_TIME + 1000);
  const originalGet = env.store.get.bind(env.store);
  env.store.get = async code => { const record = await originalGet(code); env.advance(125); return record; };
  const response = await env.request(`/api/sessions/${room.state.code}`);
  assert.equal(response.data.serverReceivedAt, START_TIME + 1000);
  assert.equal(response.data.serverSentAt, START_TIME + 1125);
});

test('D1 adapter binds CAS owner/revision/expiry in SQL and keeps credential columns private', async () => {
  const calls = [];
  const state = { code: '012345', sessionId: 'a'.repeat(32), revision: 2, runId: 'run', status: 'ready', elapsedAtAnchorMs: 0, anchorServerMs: START_TIME, preset: PRESET, expiresAt: START_TIME + 1000 };
  const record = { code: state.code, hostHash: 'h'.repeat(64), revision: 2, lastRequestId: 'request', state, expiresAt: state.expiresAt };
  const db = { prepare(sql) {
    return { bind(...values) {
      calls.push({ sql, values });
      return {
        run: async () => ({ meta: { changes: 1 } }),
        first: async () => ({ code: record.code, host_hash: record.hostHash, revision: record.revision, last_request_id: record.lastRequestId, state_json: JSON.stringify(state), expires_at: record.expiresAt })
      };
    } };
  } };
  const store = new D1Store(db);
  assert.deepEqual(await store.get(record.code), record);
  assert.equal(await store.insert(record), true);
  assert.equal(await store.compareAndSwap(record.code, 1, record, START_TIME), true);
  assert.match(calls[2].sql, /WHERE code = \? AND host_hash = \? AND revision = \? AND expires_at > \?/);
  assert.deepEqual(calls[2].values.slice(-4), [record.code, record.hostHash, 1, START_TIME]);
  assert.equal(await store.delete(record.code, record.hostHash), true);
  assert.match(calls[3].sql, /host_hash = \?/);
  await store.deleteExpired(START_TIME);
  assert.equal(calls[4].values[0], START_TIME);
});

for (const kind of ['memory', 'D1']) {
  test(`${kind} only a session-bound Presenter poll acknowledges a join, once and without changing the timer`, async (t) => {
    const database = kind === 'D1' ? sqliteD1(t) : null;
    const store = database ? new D1Store(database.db) : new MemoryStore();
    const env = setup({ store });
    const room = await env.create();
    const path = `/api/sessions/${room.state.code}`;
    const before = await store.get(room.state.code);
    const unrelatedSession = `${room.state.sessionId[0] === 'a' ? 'b' : 'a'}${room.state.sessionId.slice(1)}`;
    let attempts = 0;
    const mark = store.markPresenterJoined.bind(store);
    store.markPresenterJoined = async (...args) => { attempts++; return mark(...args); };
    for (const suffix of ['', '?presenter=', '?presenter=true', `?presenter=${'f'.repeat(31)}`, `?presenter=${unrelatedSession}`, `?presenter=${'A'.repeat(32)}`]) {
      const result = await env.request(path + suffix);
      assert.equal(result.response.status, 200);
      assert.equal(result.data.presenterJoined, false, 'host reads and malformed or unrelated markers cannot self-confirm a join');
      assert.deepEqual(result.data.state, room.state);
    }
    assert.equal(attempts, 0);
    assert.deepEqual(await store.get(room.state.code), before);
    const joined = await env.request(`${path}?presenter=${room.state.sessionId}`);
    assert.equal(joined.response.status, 200);
    assert.equal(joined.data.presenterJoined, true);
    assert.equal(attempts, 1);
    assert.deepEqual(joined.data.state, room.state, 'joining does not increment the revision, reset time, or extend expiry');
    assert.deepEqual(await store.get(room.state.code), { ...before, state: { ...before.state, presenterJoined: true } });
    assert.equal(joined.data.state.presenterJoined, undefined);
    assert.equal(JSON.stringify(joined.data).includes(room.hostToken), false);
    assert.equal(JSON.stringify(joined.data).includes(before.hostHash), false);
    if (database) database.calls.length = 0;
    for (const suffix of ['', `?presenter=${room.state.sessionId}`, '', `?presenter=${room.state.sessionId}`]) {
      const result = await env.request(path + suffix);
      assert.equal(result.data.presenterJoined, true);
      assert.deepEqual(result.data.state, room.state);
    }
    assert.equal(attempts, 1, 'later polling performs no acknowledgement writes');
    if (database) {
      assert.equal(database.calls.length, 4);
      assert(database.calls.every(call => call.method === 'first'), 'each later poll remains a single state read');
    }
  });

  test(`${kind} a Presenter acknowledgement cannot mark a reused code or an expired session`, async (t) => {
    const store = kind === 'D1' ? new D1Store(sqliteD1(t).db) : new MemoryStore();
    const env = setup({ store });
    const original = await env.create();
    const other = await env.create();
    const originalRecord = await store.get(original.state.code);
    const otherRecord = await store.get(other.state.code);
    const replacement = { ...otherRecord, code: original.state.code,
      state: { ...otherRecord.state, code: original.state.code } };
    await store.delete(other.state.code, otherRecord.hostHash);
    const mark = store.markPresenterJoined.bind(store);
    store.markPresenterJoined = async (...args) => {
      await store.delete(original.state.code, originalRecord.hostHash);
      await store.insert(replacement);
      return mark(...args);
    };
    const result = await env.request(`/api/sessions/${original.state.code}?presenter=${original.state.sessionId}`);
    assert.equal(result.response.status, 200);
    assert.equal(result.data.state.sessionId, replacement.state.sessionId, 'the client can reject the replaced identity');
    assert.equal(result.data.presenterJoined, false);
    assert.deepEqual(await store.get(original.state.code), replacement, 'the previous Presenter cannot acknowledge the replacement');
    store.markPresenterJoined = mark;
    assert.equal(await mark(original.state.code, original.state.sessionId, env.now()), false);
    const expired = await env.create();
    const expiredBefore = await store.get(expired.state.code);
    store.markPresenterJoined = async (...args) => {
      env.setClock(expired.state.expiresAt);
      return mark(args[0], args[1], env.now());
    };
    const late = await env.request(`/api/sessions/${expired.state.code}?presenter=${expired.state.sessionId}`);
    assert.equal(late.response.status, 404, 'expiry between read and atomic acknowledgement cannot revive the room');
    assert.deepEqual(await store.get(expired.state.code), expiredBefore);
    assert.equal(await mark(expired.state.code, expired.state.sessionId, expired.state.expiresAt), false);
  });

  test(`${kind} timer writes preserve a simultaneous Presenter acknowledgement without a revision conflict`, async (t) => {
    const store = kind === 'D1' ? new D1Store(sqliteD1(t).db) : new MemoryStore();
    const env = setup({ store });
    const room = await env.create();
    const path = `/api/sessions/${room.state.code}`;
    const cas = store.compareAndSwap.bind(store);
    let interleaved = false;
    store.compareAndSwap = async (...args) => {
      if (!interleaved) {
        interleaved = true;
        const joined = await env.request(`${path}?presenter=${room.state.sessionId}`);
        assert.equal(joined.data.presenterJoined, true);
        assert.equal(joined.data.state.revision, 0);
      }
      return cas(...args);
    };
    env.advance(500);
    const started = await env.action(room, 'start');
    assert.equal(started.response.status, 200);
    assert.equal(started.data.state.revision, 1);
    assert.equal(started.data.state.status, 'running');
    assert.equal(started.data.state.anchorServerMs, START_TIME + 500);
    assert.equal(started.data.state.expiresAt, START_TIME + 86400000);
    for (const type of ['pause', 'reset', 'set-preset']) {
      assert.equal((await env.request(path)).data.presenterJoined, true, `${type}: the action cannot erase the acknowledgement`);
      assert.equal((await env.action(room, type, { preset: PRESET })).response.status, 200);
    }
    const final = await env.request(path);
    assert.equal(final.data.presenterJoined, true);
    assert.equal(final.data.state.revision, 4, 'only timer actions advance the revision');
    assert.equal(final.data.state.presenterJoined, undefined);
  });
}

for (const kind of ['memory', 'D1']) {
  test(`${kind} session capacity refuses only new rooms and recovers after end or expiry`, async (t) => {
    const store = kind === 'memory'
      ? new MemoryStore({ maxSessions: 1 })
      : new D1Store(sqliteD1(t).db, { maxSessions: 1 });
    const env = setup({ store });
    const room = await env.create();
    const record = await store.get(room.state.code);
    assert.equal(await store.insert(record), false, 'an existing code still reports a collision');

    const denied = await env.request('/api/sessions', { method: 'POST', body: { preset: PRESET } });
    assert.equal(denied.response.status, 503);
    assert.equal(denied.data.error, 'session_capacity');
    assert.equal(JSON.stringify(denied.data).includes(room.hostToken), false);
    assert.equal(JSON.stringify(denied.data).includes(record.hostHash), false);
    assert.equal((await env.request(`/api/sessions/${room.state.code}`)).response.status, 200);
    assert.equal((await env.action(room, 'start')).response.status, 200);
    assert.equal((await env.action(room, 'pause')).response.status, 200);
    assert.equal((await env.request(`/api/sessions/${room.state.code}`, { method: 'DELETE', token: room.hostToken })).response.status, 200);

    const replacement = await env.create();
    env.advance(86400001);
    assert.equal((await env.request(`/api/sessions/${replacement.state.code}`)).response.status, 404);
    const fresh = await env.create();
    assert.equal(fresh.state.status, 'ready');
    assert.notEqual(fresh.state.sessionId, replacement.state.sessionId);
  });
}

test('concurrent D1 creators cannot exceed the guarded SQL capacity', async (t) => {
  const { db, sqlite } = sqliteD1(t);
  const env = setup({ store: new D1Store(db, { maxSessions: 2 }) });
  const results = await Promise.all(Array.from({ length: 12 }, () => env.request('/api/sessions', {
    method: 'POST', body: { preset: PRESET },
  })));
  const created = results.filter(result => result.response.status === 201);
  assert.equal(created.length, 2);
  assert.equal(results.filter(result => result.response.status === 503 && result.data.error === 'session_capacity').length, 10);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM timer_sessions').get().count, 2);
  for (const result of created) {
    const read = await env.request(`/api/sessions/${result.data.state.code}`);
    assert.equal(read.response.status, 200);
    assert.equal(read.data.state.sessionId, result.data.state.sessionId);
  }
});

test('D1 cleanup deletes only expired sessions, including the exact expiry boundary', async (t) => {
  const { db, sqlite } = sqliteD1(t);
  const store = new D1Store(db);
  const env = setup({ store });
  const room = await env.create();
  const record = await store.get(room.state.code);
  sqlite.exec('DELETE FROM timer_sessions');
  for (const [code, expiresAt] of [['000001', START_TIME - 1], ['000002', START_TIME], ['000003', START_TIME + 1]]) {
    await store.insert({ ...record, code, expiresAt, state: { ...record.state, code, expiresAt } });
  }
  await store.deleteExpired(START_TIME);
  assert.equal(await store.get('000001'), null);
  assert.equal(await store.get('000002'), null);
  assert.equal((await store.get('000003')).expiresAt, START_TIME + 1);
});

test('D1 health validates an empty migrated schema and polling performs only its state read', async (t) => {
  const { db, calls } = sqliteD1(t);
  const env = setup({ store: new D1Store(db) });
  const healthy = await env.request('/api/health');
  assert.equal(healthy.response.status, 200);
  assert.equal(healthy.data.ok, true);
  const room = await env.create();
  calls.length = 0;
  assert.equal((await env.request(`/api/sessions/${room.state.code}`)).response.status, 200);
  assert.equal(calls.length, 1, 'polling must not add capacity or schema queries');
  assert.match(calls[0].sql, /WHERE code = \?/);
});

test('D1 health returns a safe 503 for missing or incomplete schema', async (t) => {
  const { db, sqlite } = sqliteD1(t, { migrate: false });
  const env = setup({ store: new D1Store(db) });
  for (const incomplete of [false, true]) {
    if (incomplete) sqlite.exec('CREATE TABLE timer_sessions (code TEXT PRIMARY KEY)');
    const result = await env.request('/api/health');
    assert.equal(result.response.status, 503);
    assert.equal(result.data.error, 'service_unavailable');
    assert.doesNotMatch(JSON.stringify(result.data), /SQLITE|timer_sessions|host_hash|no such/i);
  }
});

test('health schema failures retain CORS while rejected origins and preflights skip the probe', async () => {
  let probes = 0;
  const store = new MemoryStore();
  store.health = async () => { probes += 1; throw new Error('private database failure'); };
  const env = setup({ store, allowedOrigins: ['https://example.github.io'] });
  assert.equal((await env.request('/api/health', { origin: 'https://attacker.example' })).response.status, 403);
  assert.equal((await env.request('/api/health', { method: 'OPTIONS', origin: 'https://example.github.io' })).response.status, 204);
  assert.equal((await env.request('/api/health', { method: 'POST', origin: 'https://example.github.io' })).response.status, 405);
  assert.equal(probes, 0);
  const failure = await env.request('/api/health', { origin: 'https://example.github.io' });
  assert.equal(probes, 1);
  assert.equal(failure.response.status, 503);
  assert.equal(failure.response.headers.get('access-control-allow-origin'), 'https://example.github.io');
  assert.doesNotMatch(JSON.stringify(failure.data), /private database failure/);
});

test('stores reject invalid capacity settings', () => {
  for (const maxSessions of [0, -1, 1.5, NaN, Infinity, '10', null]) {
    assert.throws(() => new MemoryStore({ maxSessions }), /maxSessions/);
    assert.throws(() => new D1Store({}, { maxSessions }), /maxSessions/);
  }
});

for (const kind of ['memory', 'D1']) {
  test(`${kind} counts distinct active displays, including concurrent arrivals and an expiring legacy heartbeat`, async t => {
    const store = kind === 'D1' ? new D1Store(sqliteD1(t).db) : new MemoryStore();
    const env = setup({ store });
    const room = await env.create();
    const base = `/api/sessions/${room.state.code}?presence=1`;
    const host = async () => (await env.request(base, { token: room.hostToken })).data;
    const display = async (id, extra = '') => (await env.request(base + '&presenter=' + room.state.sessionId
      + (id ? '&displayId=' + id : '') + extra)).data;
    const a = 'a'.repeat(32), b = 'b'.repeat(32);
    assert.equal((await host()).viewerCount, 0);
    await display(a, '&preview=1');
    assert.equal((await host()).viewerCount, 0, 'a preview of a normal room is not a display');
    const [first] = await Promise.all([display(a), display(b)]);
    assert.equal(first.viewerCount, undefined, 'only the timekeeper receives the count');
    assert.equal(JSON.stringify(first).includes(a), false, 'display IDs remain private');
    assert.equal((await host()).viewerCount, 2);
    await display(a);
    await env.action(room, 'start');
    assert.equal((await host()).viewerCount, 2, 'a repeated heartbeat or a timer action cannot change the count');
    await display(null);
    const mixed = await host();
    assert.equal(mixed.viewerCount, undefined);
    assert.equal(mixed.presenterOnline, true);
    env.advance(3000);
    await display(b);
    env.advance(2000);
    assert.equal((await host()).viewerCount, 1);
    await display(a);
    assert.equal((await host()).viewerCount, 2);
    env.advance(5000);
    assert.equal((await host()).viewerCount, 0);
    assert.equal((await host()).presenterOnline, false);
  });

  test(`${kind} retains a new display that arrives between a timer command's read and write`, async t => {
    const store = kind === 'D1' ? new D1Store(sqliteD1(t).db) : new MemoryStore();
    const env = setup({ store });
    const room = await env.create();
    const path = '/api/sessions/' + room.state.code + '?presence=1';
    const arrive = id => env.request(path + '&presenter=' + room.state.sessionId + '&displayId=' + id);
    await arrive('first-display-001');
    const swap = store.compareAndSwap.bind(store);
    store.compareAndSwap = async (...args) => {
      await arrive('second-display-002');
      return swap(...args);
    };
    assert.equal((await env.action(room, 'reset')).response.status, 200);
    const result = (await env.request(path, { token: room.hostToken })).data;
    assert.equal(result.viewerCount, 2);
    assert.equal(result.state.revision, 1);
  });

  test(`${kind} presence expires independently for each role and survives timer actions`, async (t) => {
    const store = kind === 'D1' ? new D1Store(sqliteD1(t).db) : new MemoryStore();
    const env = setup({ store });
    const room = await env.create();
    const path = `/api/sessions/${room.state.code}?presence=1`;
    const host = () => env.request(path, { token: room.hostToken });
    const viewer = () => env.request(`${path}&presenter=${room.state.sessionId}`);
    assert.equal((await env.request(path, { token: '1'.repeat(64) })).data.timekeeperOnline, null);
    assert.equal((await host()).data.presenterOnline, false);
    const joined = await viewer();
    assert.equal(joined.data.presenterOnline, true);
    assert.equal(joined.data.timekeeperOnline, true);
    env.advance(4999);
    assert.equal((await env.action(room, 'start')).response.status, 200);
    assert.equal((await viewer()).data.timekeeperOnline, true);
    env.advance(1);
    const withoutHost = await viewer();
    assert.equal(withoutHost.data.timekeeperOnline, false);
    assert.equal(withoutHost.data.presenterOnline, true);
    assert.equal(withoutHost.data.state.status, 'running');
    env.advance(4998);
    assert.equal((await host()).data.presenterOnline, true);
    env.advance(1);
    const withoutViewer = await host();
    assert.equal(withoutViewer.data.presenterOnline, false);
    assert.equal(withoutViewer.data.presenterJoined, true);
    assert.equal(withoutViewer.data.timekeeperOnline, true);
    assert.equal(withoutViewer.data.state.revision, 1);
    await viewer();
    assert.equal((await host()).data.presenterOnline, true);
  });
}

for (const adapter of ['memory', 'D1']) {
  test(`${adapter} ending the paired timer immediately retires only its Presenter invitation`, async t => {
    const env = setup({ store: adapter === 'memory' ? new MemoryStore() : new D1Store(sqliteD1(t).db) });
    const invite = () => env.request('/api/invitations', { method: 'POST', body: { preset: PRESET } });
    const { data: used } = await invite();
    const { data: unused } = await invite();
    const host = await env.create();
    const claim = target => env.request(`/api/sessions/${used.state.code}/pair`, {
      method: 'POST', body: { sessionId: used.state.sessionId, destination: { code: target.code, sessionId: target.sessionId } },
    });
    assert.equal((await claim(host.state)).response.status, 200);
    assert.equal((await env.request(`/api/sessions/${host.state.code}`, { method: 'DELETE', token: host.hostToken })).response.status, 200);
    const second = await env.create();
    assert.equal((await claim(second.state)).response.status, 404);
    assert.equal((await env.request(`/api/sessions/${unused.state.code}`)).response.status, 200);
  });

  test(`${adapter} presenter invitation accepts a single destination and retries safely`, async t => {
    const env = setup({ store: adapter === 'memory' ? new MemoryStore() : new D1Store(sqliteD1(t).db) });
    const { data: invitation } = await env.request('/api/invitations', { method: 'POST', body: { preset: PRESET } });
    const hosts = await Promise.all([env.create(), env.create()]);
    const pair = (invite, target, sessionId = invite.state.sessionId) => env.request(`/api/sessions/${invite.state.code}/pair`, {
      method: 'POST', body: { sessionId, destination: { code: target.state.code, sessionId: target.state.sessionId } },
    });
    assert.equal((await pair(hosts[0], hosts[1])).response.status, 404);
    assert.equal((await pair(invitation, hosts[0], hosts[0].state.sessionId)).response.status, 404);
    const claims = await Promise.all(hosts.map(host => pair(invitation, host)));
    const winner = claims.findIndex(r => r.response.ok);
    assert.notEqual(winner, -1);
    assert.equal(claims[1 - winner].response.status, 409);
    assert.equal((await pair(invitation, hosts[winner])).response.status, 200);
    const { data } = await env.request(`/api/sessions/${invitation.state.code}`);
    assert.deepEqual(data.state.destination, { code: hosts[winner].state.code, sessionId: hosts[winner].state.sessionId });
    assert.equal(data.state.revision, 1);
    assert.equal(JSON.stringify(data).includes(hosts[winner].hostToken), false);
    assert.equal((await env.action(invitation, 'start')).response.status, 403);
    assert.equal((await env.action(hosts[winner], 'start')).response.status, 200);
    const timer = hosts[winner].state;
    await env.request(`/api/sessions/${timer.code}?presenter=${timer.sessionId}`);
    env.advance(59999);
    assert.equal((await pair(invitation, hosts[winner])).response.status, 200);
    env.advance(1);
    assert.equal((await env.request(`/api/sessions/${invitation.state.code}`)).response.status, 404);
    assert.equal((await env.request(`/api/sessions/${timer.code}`)).data.state.status, 'running');
  });
}

for (const adapter of ['memory', 'D1']) {
  test(`${adapter} handover requires the original controller, a real presenter and the locked successor`, async t => {
    const env = setup({ store: adapter === 'memory' ? new MemoryStore() : new D1Store(sqliteD1(t).db) });
    const original = await env.create();
    const from = { code: original.state.code, sessionId: original.state.sessionId };
    const create = path => env.request(path, { method: 'POST', body: { preset: PRESET, handoverFrom: from } });
    const {data: offer} = await create('/api/invitations');
    assert.equal(offer.state.expiresAt - offer.state.anchorServerMs, 600000);
    const {data: next} = await create('/api/sessions');
    const target = { code: next.state.code, sessionId: next.state.sessionId };
    const act = (room, type, revision, dest = target) => env.request(`/api/sessions/${room.state.code}/actions`, {
      method: 'POST', token: room.hostToken, body: { type, expectedRevision: revision, requestId: type + revision, target: dest },
    });
    assert.equal((await act(next, 'accept-handover', 0)).response.status, 409);
    assert.equal((await act(next, 'start', 0)).response.status, 409);
    assert.equal((await act(original, 'prepare-handover', 0)).response.status, 200);
    assert.equal((await act(original, 'cancel-handover', 1)).response.status, 200);
    assert.equal((await act(original, 'prepare-handover', 2)).response.status, 200);
    await env.request(`/api/sessions/${target.code}?presence=1`, {token:next.hostToken});
    await env.request(`/api/sessions/${target.code}?presence=1`);
    assert.equal((await act(original, 'commit-handover', 3)).response.status, 409);
    await env.request(`/api/sessions/${target.code}?presence=1&presenter=${target.sessionId}`);
    assert.equal((await act(original, 'commit-handover', 3)).response.status, 200);
    assert.equal((await act(original, 'start', 4)).response.status, 409);
    assert.equal((await act(original, 'cancel-handover', 4)).response.status, 409);
    assert.equal((await act(next, 'accept-handover', 0)).response.status, 200);
    const accepted = await act(next, 'start', 1);
    assert.equal(accepted.data.state.status, 'running');
    assert.deepEqual(accepted.data.state.preset, original.state.preset);
  });
}

test('recovery invitations and new clocks retain the presenter state', async () => {
  const relay = setup();
  for (const path of ['/api/invitations', '/api/sessions']) {
    for (const status of ['ready', 'running', 'paused']) {
      const clock = { status, elapsedMs: status === 'ready' ? 0 : 270000 };
      const result = await relay.request(path, { method: 'POST', body: { preset: PRESET, clock } });
      assert.equal(result.response.status, 201);
      assert.equal(result.data.state.recoveredClock, true);
      assert.equal(result.data.state.status, status);
      assert.equal(result.data.state.elapsedAtAnchorMs, clock.elapsedMs);
      assert.deepEqual(result.data.state.preset, PRESET);
    }
  }
});

test("the relay enforces paused adjustment bounds and deduplicates repeats", async () => {
  const env = setup();
  const room = await env.create();
  const adjust = (seconds, requestId) => env.request(`/api/sessions/${room.state.code}/actions`, {
    method: "POST", token: room.hostToken,
    body: { type: "adjust", seconds, expectedRevision: room.state.revision, requestId }
  });
  assert.equal((await adjust(10, "ready")).response.status, 400);
  await env.action(room, "start");
  assert.equal((await adjust(10, "running")).response.status, 400);
  env.advance(1500);
  await env.action(room, "pause");
  for (const n of [null, "1", 0, 2.5, -99999]) {
    assert.equal((await adjust(n, "invalid")).response.status, 400);
  }
  const first = await adjust(10, "adjust-once");
  const repeat = await adjust(10, "adjust-once");
  assert.equal(first.response.status, 200);
  assert.equal(first.data.state.elapsedAtAnchorMs, 11500);
  assert.deepEqual(repeat.data.state, first.data.state);
});
