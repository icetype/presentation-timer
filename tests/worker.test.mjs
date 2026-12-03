import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.mjs';

test('scheduled cleanup awaits the D1 deletion and uses the current expiry boundary', async (t) => {
  const now = 1800000000000;
  t.mock.method(Date, 'now', () => now);
  const calls = [];
  let finish;
  const deletion = new Promise(resolve => { finish = resolve; });
  const DB = { prepare(sql) {
    return { bind(...values) {
      calls.push({ sql, values });
      return { run: () => deletion };
    } };
  } };
  let completed = false;
  const scheduled = worker.scheduled({}, { DB }).then(() => { completed = true; });
  await Promise.resolve();
  assert.equal(completed, false, 'cleanup must finish before the scheduled handler resolves');
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /^DELETE FROM timer_sessions WHERE expires_at <= \?$/);
  assert.deepEqual(calls[0].values, [now]);
  finish({ success: true, meta: { changes: 3 } });
  await scheduled;
  assert.equal(completed, true);
});

test('scheduled cleanup reports missing bindings and database failures', async () => {
  await assert.rejects(worker.scheduled({}), /DB binding is required/);
  const DB = { prepare() { throw new Error('database unavailable'); } };
  await assert.rejects(worker.scheduled({}, { DB }), /database unavailable/);
});

test('Worker health rejects a missing DB binding or unavailable schema without exposing details', async () => {
  const request = new Request('https://timer.example/api/health');
  const missing = await worker.fetch(request);
  assert.equal(missing.status, 503);
  assert.doesNotMatch(await missing.text(), /stack|SQLITE|prepare/);
  const DB = { prepare() { throw new Error('SQLITE_ERROR: no such table: timer_sessions'); } };
  const schema = await worker.fetch(request, { DB });
  assert.equal(schema.status, 503);
  assert.doesNotMatch(await schema.text(), /SQLITE|timer_sessions|no such/);
});

test('Worker health probes its configured D1 and preserves allowed-origin responses', async () => {
  let probes = 0;
  const DB = { prepare(sql) {
    assert.match(sql, /FROM timer_sessions LIMIT 0$/);
    return { async first() { probes += 1; return null; } };
  } };
  const request = new Request('https://timer.example/api/health', { headers: { Origin: 'https://example.github.io' } });
  const result = await worker.fetch(request, { DB, ALLOWED_ORIGINS: 'https://example.github.io' });
  assert.equal(result.status, 200);
  assert.equal((await result.json()).ok, true);
  assert.equal(result.headers.get('access-control-allow-origin'), 'https://example.github.io');
  assert.equal(probes, 1);
});
