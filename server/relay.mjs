import Transfer from '../dist/handover-state.js';
/**
 * Portable, dependency-free session relay for Cloudflare Workers and Node 22+.
 *
 * createRelayHandler(store, { now, allowedOrigins }) returns a Request handler.
 * Store contract (all async): get(code), insert(record),
 * compareAndSwap(code, revision, nextRecord, validAt), delete(code, hostHash),
 * markPresenterJoined(code, sessionId, validAt), touchPresence(code, sessionId, field, observedAt),
 * touchPresenter(code, sessionId, id, observedAt), retireInvitations(destinationId, deadline), optional deleteExpired(now)
 * and health(). Records are private; viewer responses use explicit allowlists.
 * The host token itself is never retained by the store.
 */

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 1000;
const PAIRED_INVITATION_GRACE_MS = 60000;
// Coalesce rapid reports from the same display. Allow one missed poll before declaring loss.
const PRESENCE_WRITE_MS = 1000;
const PRESENCE_TIMEOUT_MS = 5000;
const MAX_BODY_BYTES = 8192;
const VALID_ROOM_CODE = /^(?:[0-9]{6}|[A-HJ-NP-Z2-9]{8})$/;
const encoder = new TextEncoder();

function randomHex(bytes) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), value => value.toString(16).padStart(2, '0')).join('');
}

function randomCode() {
  // Rejection sampling makes all one million six-digit codes equally likely.
  // The string representation deliberately preserves leading zeros.
  const value = new Uint32Array(1);
  const limit = 0x100000000 - (0x100000000 % 1000000);
  do { crypto.getRandomValues(value); } while (value[0] >= limit);
  return String(value[0] % 1000000).padStart(6, '0');
}

function normalizedRoomCode(value) {
  return value.replace(/[０-９]/g, digit => String(digit.charCodeAt(0) - 0xff10)).replace(/[\s-]+/g, '').toUpperCase();
}

async function hashToken(token) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(token));
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
}

function equalHash(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validatedPreset(value) {
  if (!isObject(value)) throw new ClientError('invalid_preset', 'A preset is required.');
  const { id, name, warning, talkEnd, sessionEnd } = value;
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,48}$/.test(id)) {
    throw new ClientError('invalid_preset', 'The preset ID is invalid.');
  }
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 40 || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new ClientError('invalid_preset', 'Preset names must contain 1 to 40 characters.');
  }
  if (![warning, talkEnd, sessionEnd].every(time => Number.isInteger(time) && time > 0 && time <= 59999)
      || !(warning < talkEnd && talkEnd < sessionEnd)) {
    throw new ClientError('invalid_preset', 'Bell times must increase from warning to talk end to Q&A end.');
  }
  return { id, name: name.trim(), warning, talkEnd, sessionEnd };
}

class ClientError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function sessionLimit(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw new TypeError('maxSessions must be a positive safe integer.');
  return value;
}

function capacityError() {
  return new ClientError('session_capacity', 'The timer service has reached its session limit. Please try again later.', 503);
}

async function readJson(request) {
  const declaredLength = Number(request.headers.get('content-length'));
  if (declaredLength > MAX_BODY_BYTES) throw new ClientError('body_too_large', 'The request body exceeds 8 KB.');
  if (!request.body) throw new ClientError('invalid_json', 'A JSON object is required.');
  const reader = request.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new ClientError('body_too_large', 'The request body exceeds 8 KB.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  let data;
  try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch (_) { throw new ClientError('invalid_json', 'A valid JSON object is required.'); }
  if (!isObject(data)) throw new ClientError('invalid_json', 'A JSON object is required.');
  return data;
}

function presenceIsFresh(lastSeen, at) {
  return typeof lastSeen === 'number' && lastSeen > at - PRESENCE_TIMEOUT_MS;
}

function presenterPresence(state, at) {
  const count = Object.values(state.presenters || {}).filter(lastSeen => presenceIsFresh(lastSeen, at)).length;
  // Older displays share one heartbeat. Presence is known, but their number is not.
  if (presenceIsFresh(state.presenterSeenAt, at)) return { online: true, count: null };
  if (state.presenterJoined && state.presenterSeenAt == null && !state.presenters) return { online: null, count: null };
  return { online: count > 0, count };
}

function publicState(record) {
  const state = record.state;
  // An explicit allowlist prevents accidental credential disclosure if a
  // future storage adapter adds private fields to its record or state.
  return {
    code: state.code,
    sessionId: state.sessionId,
    revision: state.revision,
    runId: state.runId,
    status: state.status,
    elapsedAtAnchorMs: state.elapsedAtAnchorMs,
    anchorServerMs: state.anchorServerMs,
    preset: {
      id: state.preset.id,
      name: state.preset.name,
      warning: state.preset.warning,
      talkEnd: state.preset.talkEnd,
      sessionEnd: state.preset.sessionEnd
    },
    expiresAt: state.expiresAt,
    ...Transfer.fields(state),
    ...(state.invitation ? { invitation: true, destination: state.destination || null } : {})
  };
}

function normalizedOrigins(origins) {
  const values = Array.isArray(origins) ? origins : String(origins || '').split(',');
  return new Set(values.map(value => String(value).trim()).filter(value => {
    try { const url = new URL(value); return /^https?:$/.test(url.protocol) && url.origin === value; }
    catch (_) { return false; }
  }));
}

/** Create an API handler. `now` is injectable for deterministic tests. */
export function createRelayHandler(store, { now = Date.now, allowedOrigins = [] } = {}) {
  const origins = normalizedOrigins(allowedOrigins);

  return async function handleRelayRequest(request) {
    const receivedAt = now();
    const url = new URL(request.url);
    const origin = request.headers.get('origin');
    const originAllowed = !origin || origin === url.origin || origins.has(origin);
    const headers = new Headers({
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Vary': 'Origin'
    });
    if (origin && originAllowed) headers.set('Access-Control-Allow-Origin', origin);
    const respond = (data, status = 200) => new Response(JSON.stringify({
      ...data,
      serverReceivedAt: receivedAt,
      serverSentAt: now()
    }), { status, headers });
    const notFound = () => respond({ error: 'not_found', message: 'This session does not exist or has expired.' }, 404);
    const liveRecord = record => record && record.expiresAt > now();

    if (!originAllowed) return respond({ error: 'origin_not_allowed', message: 'This origin is not allowed.' }, 403);
    if (request.method === 'OPTIONS') {
      headers.set('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      headers.set('Access-Control-Max-Age', '3600');
      headers.delete('Content-Type');
      return new Response(null, { status: 204, headers });
    }

    const path = url.pathname.replace(/\/+$/, '') || '/';
    try {
      if (path === '/api/health') {
        if (request.method !== 'GET') return respond({ error: 'method_not_allowed' }, 405);
        try {
          if (store.health) await store.health();
        } catch {
          return respond({ error: 'service_unavailable', message: 'The timer service is temporarily unavailable.' }, 503);
        }
        return respond({ ok: true });
      }

      if (path === '/api/sessions' || path === '/api/invitations') {
        if (request.method !== 'POST') return respond({ error: 'method_not_allowed' }, 405);
        const body = await readJson(request);
        const preset = validatedPreset(body.preset);
        const source = body.handoverFrom;
        const clock = body.clock;
        if (clock && !Transfer.validClock(clock)) throw new ClientError("invalid_clock", "Invalid recovery clock.");
        if (source && !Transfer.address(source)) throw new ClientError("invalid_source", "Invalid handover session.");
        const sound = body.handoverSound;
        if (sound !== undefined && (!source || path !== "/api/invitations" || !Transfer.validSound(sound))) {
          throw new ClientError("invalid_sound", "Invalid handover sound settings.");
        }
        if (body.presets !== undefined && (path !== "/api/sessions" || !Transfer.validPresets(body.presets, preset, validatedPreset))) {
          throw new ClientError("invalid_preset", "Invalid session presets.");
        }
        const bank = body.handoverPresets;
        if (bank !== undefined && ((!source && !clock) || path !== "/api/invitations"
          || !Transfer.validPresets(bank, preset, validatedPreset))) throw new ClientError("invalid_preset", "Invalid handover presets.");
        const hostToken = randomHex(32);
        const hostHash = await hashToken(hostToken);
        if (store.deleteExpired) await store.deleteExpired(now());
        for (let attempt = 0; attempt < 8; attempt += 1) {
          const createdAt = now();
          const code = randomCode();
          const state = {
            code,
            sessionId: randomHex(16),
            revision: 0,
            runId: randomHex(16),
            status: clock?.status || 'ready',
            elapsedAtAnchorMs: clock?.elapsedMs || 0,
            ...(clock ? { recoveredClock: true } : {}),
            anchorServerMs: createdAt,
            preset,
            expiresAt: createdAt + (source && path === "/api/invitations" ? Transfer.inviteTtl : SESSION_TTL_MS),
            ...(source && Transfer.validCount(body.expectedPresenters) ? { expectedPresenters: body.expectedPresenters } : {}),
            ...(sound ? { handoverSound: { volume: sound.volume, autoBells: sound.autoBells } } : {}),
            ...(body.presets ? { presets: body.presets.map(validatedPreset) } : {}),
            ...(bank ? { handoverPresets: bank.map(validatedPreset) } : {}),
            ...(source ? { handoverFrom: Transfer.ref(source), awaitingHandover: path !== "/api/invitations" } : {}),
            ...(path === '/api/invitations' ? { invitation: true, destination: null } : {}),
            presenterJoined: false
          };
          const record = { code, hostHash, revision: 0, lastRequestId: null, state, expiresAt: state.expiresAt };
          if (await store.insert(record)) return respond({ state: publicState(record), presenterJoined: false, hostToken }, 201);
        }
        return respond({ error: 'session_unavailable', message: 'Could not allocate a session. Please try again.' }, 503);
      }

      const match = /^\/api\/sessions\/([^/]+)(\/actions|\/pair)?$/.exec(path);
      if (!match) return respond({ error: 'not_found' }, 404);
      const code = normalizedRoomCode(decodeURIComponent(match[1]));
      if (!VALID_ROOM_CODE.test(code)) return notFound();
      const isAction = Boolean(match[2]);
      if ((!isAction && !['GET', 'DELETE'].includes(request.method)) || (isAction && request.method !== 'POST')) {
        return respond({ error: 'method_not_allowed' }, 405);
      }
      let record = await store.get(code);
      if (!liveRecord(record)) return notFound();
      if (match[2] === '/pair') {
        const { sessionId, destination } = await readJson(request);
        if (!record.state.invitation || record.state.sessionId !== sessionId) return notFound();
        if (!destination || typeof destination.code !== 'string' || !/^\d{6}$/.test(destination.code)
            || destination.code === code || !/^[a-f0-9]{32}$/.test(destination.sessionId || '')) {
          throw new ClientError('invalid_destination', 'Invalid timekeeper session.');
        }
        let target = await store.get(destination.code);
        if (!liveRecord(target) || target.state.invitation || target.state.sessionId !== destination.sessionId) return notFound();
        if (record.state.handoverFrom && (!Transfer.same(target.state.handoverFrom, record.state.handoverFrom)
            || !target.state.awaitingHandover || JSON.stringify(target.state.preset) !== JSON.stringify(record.state.preset))) {
          throw new ClientError('invalid_destination', 'Use the handover screen on the next timekeeper.', 409);
        }
        if (!record.state.destination) {
          const state = { ...record.state, revision: record.revision + 1, destination: { code: destination.code, sessionId: destination.sessionId } };
          await store.compareAndSwap(code, record.revision, { ...record, revision: state.revision, state }, now());
          record = await store.get(code);
          // A display can acknowledge, or the host can end, while the claim is being stored.
          target = await store.get(destination.code);
          if (!liveRecord(target) || target.state.sessionId !== destination.sessionId) {
            await store.retireInvitations(destination.sessionId, now());
            return notFound();
          }
        }
        if (!liveRecord(record) || record.state.sessionId !== sessionId) return notFound();
        if (record.state.destination?.sessionId !== destination.sessionId || record.state.destination?.code !== destination.code) {
          return respond({ error: 'invitation_used', message: 'Another timekeeper has already paired with this presenter.' }, 409);
        }
        // The target may already have acknowledged a display before this claim.
        if (target.state.presenterJoined) await store.retireInvitations(target.state.sessionId, now() + PAIRED_INVITATION_GRACE_MS);
        return respond({ state: publicState(record) });
      }
      if (request.method === 'GET') {
        const presenterSession = url.searchParams.get('presenter');
        if (url.searchParams.get('preview') !== '1' && !record.state.awaitingHandover && record.state.presenterJoined !== true && /^[a-f0-9]{32}$/.test(presenterSession || '')
            && presenterSession === record.state.sessionId) {
          // Piggyback the first confirmed join on the Presenter's normal poll.
          // A host read cannot acknowledge itself, and reused codes stay pinned
          // to the immutable session identity. No later poll needs a write.
          if (await store.markPresenterJoined(code, presenterSession, now())) {
            record.state.presenterJoined = true;
            if (!record.state.invitation) await store.retireInvitations(presenterSession, now() + PAIRED_INVITATION_GRACE_MS);
          } else {
            record = await store.get(code);
            if (!liveRecord(record)) return notFound();
          }
        }
        if (url.searchParams.get('presence') !== '1') {
          return respond({ state: publicState(record), presenterJoined: record.state.presenterJoined === true });
        }
        const observedAt = now();
        const roomId = record.state.sessionId;
        const hostMatch = /^Bearer ([a-fA-F0-9]{64})$/.exec(request.headers.get('authorization') || '');
        const isHost = hostMatch && equalHash(await hashToken(hostMatch[1]), record.hostHash);
        const isPresenter = !isHost && presenterSession === roomId && !record.state.invitation
          && (url.searchParams.get('preview') !== '1' || record.state.awaitingHandover);
        const id = url.searchParams.get('displayId');
        const identified = isPresenter && /^[a-z0-9-]{16,64}$/i.test(id || '');
        const field = isHost ? 'hostSeenAt' : isPresenter ? 'presenterSeenAt' : null;
        const lastSeen = identified ? record.state.presenters?.[id] : record.state[field];
        if (field && (lastSeen == null || observedAt - lastSeen >= PRESENCE_WRITE_MS)) {
          if (identified) await store.touchPresenter(code, roomId, id, observedAt);
          else await store.touchPresence(code, roomId, field, observedAt);
          record = await store.get(code);
          if (!liveRecord(record) || record.state.sessionId !== roomId) return notFound();
        }
        const presence = presenterPresence(record.state, observedAt);
        return respond({
          state: publicState(record),
          presenterJoined: record.state.presenterJoined === true,
          presenterOnline: presence.online,
          ...(isHost && presence.count !== null ? { viewerCount: presence.count } : {}),
          timekeeperOnline: record.state.hostSeenAt == null ? null : presenceIsFresh(record.state.hostSeenAt, observedAt)
        });
      }

      const authorization = request.headers.get('authorization') || '';
      const tokenMatch = /^Bearer ([a-fA-F0-9]{64})$/.exec(authorization);
      if (!tokenMatch || !equalHash(await hashToken(tokenMatch[1]), record.hostHash)) {
        return respond({ error: 'unauthorized', message: 'Only the session host can control this timer.' }, 401);
      }
      if (request.method === 'DELETE') {
        await store.delete(code, record.hostHash);
        if (!record.state.invitation) await store.retireInvitations(record.state.sessionId, now());
        return respond({ ok: true });
      }

      const body = await readJson(request);
      if (record.state.invitation) throw new ClientError('read_only', 'A pairing invitation cannot control a timer.', 403);
      const { type, expectedRevision, requestId } = body;
      if (!['start', 'pause', 'reset', 'adjust', 'set-preset', ...Transfer.actions].includes(type)) {
        throw new ClientError('invalid_action', 'This timer action is not supported.');
      }
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
        throw new ClientError('invalid_revision', 'expectedRevision must be a non-negative integer.');
      }
      if (typeof requestId !== 'string' || !/^[a-zA-Z0-9._:-]{1,128}$/.test(requestId)) {
        throw new ClientError('invalid_request_id', 'A unique requestId of up to 128 characters is required.');
      }
      const preset = type === 'set-preset' ? validatedPreset(body.preset) : null;
      if (preset && body.presets !== undefined && !Transfer.validPresets(body.presets, preset, validatedPreset)) {
        throw new ClientError("invalid_preset", "Invalid session presets.");
      }
      if (record.lastRequestId === requestId) return respond({ state: publicState(record) });
      if (record.revision !== expectedRevision) {
        return respond({ error: 'revision_conflict', state: publicState(record) }, 409);
      }

      if (type === 'prepare-handover' || type === 'commit-handover') {
        const other = Transfer.address(body.target) && await store.get(body.target.code);
        if (!liveRecord(other) || !Transfer.same(other.state, body.target) || !other.state.awaitingHandover
            || !Transfer.same(other.state.handoverFrom, record.state)
            || JSON.stringify(other.state.preset) !== JSON.stringify(record.state.preset)) {
          throw new ClientError('handover_changed', 'The next timekeeper is no longer waiting for this timer.', 409);
        }
        if (type === 'commit-handover') {
          const at = now();
          if (!presenterPresence(other.state, at).online || !presenceIsFresh(other.state.hostSeenAt, at)) {
            throw new ClientError('handover_pending', 'Waiting for the presenter and the next timekeeper.', 409);
          }
        }
      }
      if (type === 'accept-handover') {
        const from = record.state.handoverFrom;
        const original = from && await store.get(from.code);
        if (!liveRecord(original) || !Transfer.same(original.state, from) || !original.state.handoverCommitted
            || !Transfer.same(original.state.handoverTo, record.state)) {
          throw new ClientError('handover_pending', 'The current timekeeper still controls the timer.', 409);
        }
      }
      const actionAt = now();
      if (record.expiresAt <= actionAt) return notFound();
      const state = publicState(record);
      try { Transfer.apply(state, type, body.target); }
      catch (error) { throw new ClientError("handover_changed", error.message, 409); }
      if (type === 'start') {
        if (state.status === 'running') throw new ClientError('invalid_transition', 'The timer is already running.');
        state.status = 'running';
        state.anchorServerMs = actionAt;
      } else if (type === 'pause') {
        if (state.status !== 'running') throw new ClientError('invalid_transition', 'Only a running timer can be paused.');
        state.elapsedAtAnchorMs += Math.max(0, actionAt - state.anchorServerMs);
        state.anchorServerMs = actionAt;
        state.status = 'paused';
      } else if (type === 'adjust') {
        if (state.status !== 'paused') throw new ClientError('invalid_transition', 'Pause before adjusting the timer.');
        try { state.elapsedAtAnchorMs = Transfer.adjustedElapsed(state.elapsedAtAnchorMs, body.seconds); }
        catch (error) { throw new ClientError('invalid_adjustment', error.message); }
        state.anchorServerMs = actionAt;
        state.runId = randomHex(16);
      } else if (type === 'reset' || type === 'set-preset') {
        // Reset and preset edits share one atomic revision. A display cannot
        // observe a reset with the previous preset between two requests.
        state.status = 'ready';
        state.elapsedAtAnchorMs = 0;
        state.anchorServerMs = actionAt;
        state.runId = randomHex(16);
        if (type === 'set-preset') {
          state.preset = preset;
          const presets = body.presets?.map(validatedPreset) ?? Transfer.withActivePreset(state.presets, preset);
          if (presets) state.presets = presets;
          else delete state.presets;
        }
      }
      state.revision += 1;
      const nextRecord = { ...record, state, revision: state.revision, lastRequestId: requestId };
      const changed = await store.compareAndSwap(code, expectedRevision, nextRecord, actionAt);
      if (changed) return respond({ state: publicState(nextRecord) });
      const latest = await store.get(code);
      if (!liveRecord(latest)) return notFound();
      // A short code can be reassigned after the authenticated read. Keep the
      // old host out of the replacement even if its revision/requestId match.
      if (!equalHash(latest.hostHash, record.hostHash)) {
        return respond({ error: 'unauthorized', message: 'Only the session host can control this timer.' }, 401);
      }
      if (latest.lastRequestId === requestId) return respond({ state: publicState(latest) });
      return respond({ error: 'revision_conflict', state: publicState(latest) }, 409);
    } catch (error) {
      if (error instanceof ClientError) return respond({ error: error.code, message: error.message }, error.status);
      if (error instanceof URIError) return respond({ error: 'invalid_path', message: 'The session path is invalid.' }, 400);
      // Never serialize database errors, request headers, tokens, or stack traces.
      return respond({ error: 'server_error', message: 'The timer service is temporarily unavailable.' }, 500);
    }
  };
}

/** Simple single-process store for local/LAN use and deterministic tests. */
export class MemoryStore {
  constructor({ maxSessions = MAX_SESSIONS } = {}) {
    this.maxSessions = sessionLimit(maxSessions);
    this.records = new Map();
  }
  async get(code) { const value = this.records.get(code); return value ? structuredClone(value) : null; }
  async insert(record) {
    if (this.records.has(record.code)) return false;
    if (this.records.size >= this.maxSessions) throw capacityError();
    this.records.set(record.code, structuredClone(record));
    return true;
  }
  async compareAndSwap(code, revision, record, validAt = 0) {
    const existing = this.records.get(code);
    if (!existing || existing.hostHash !== record.hostHash || existing.revision !== revision || existing.expiresAt <= validAt) return false;
    const next = structuredClone(record);
    // The join acknowledgement is independent of timer revisions. Preserve a
    // join that arrived after the action's read instead of overwriting it.
    next.state.presenterJoined = existing.state.presenterJoined === true;
    if (existing.state.presenterSeenAt != null) next.state.presenterSeenAt = existing.state.presenterSeenAt;
    if (existing.state.presenters) next.state.presenters = structuredClone(existing.state.presenters);
    if (existing.state.hostSeenAt != null) next.state.hostSeenAt = existing.state.hostSeenAt;
    this.records.set(code, next);
    return true;
  }
  async markPresenterJoined(code, sessionId, validAt) {
    const record = this.records.get(code);
    if (!record || record.state.sessionId !== sessionId || record.expiresAt <= validAt
        || record.state.presenterJoined === true) return false;
    record.state.presenterJoined = true;
    return true;
  }
  async touchPresence(code, sessionId, field, observedAt) {
    const record = this.records.get(code);
    if (!record || record.state.sessionId !== sessionId || record.expiresAt <= observedAt) return;
    const lastSeen = record.state[field];
    if (lastSeen == null || observedAt - lastSeen >= PRESENCE_WRITE_MS) record.state[field] = observedAt;
  }
  async touchPresenter(code, sessionId, id, observedAt) {
    const record = this.records.get(code);
    if (!record || record.state.sessionId !== sessionId || record.expiresAt <= observedAt) return;
    const presenters = record.state.presenters ??= {};
    if (presenters[id] != null && observedAt - presenters[id] < PRESENCE_WRITE_MS) return;
    for (const [key, at] of Object.entries(presenters)) {
      if (at <= observedAt - PRESENCE_TIMEOUT_MS) delete presenters[key];
    }
    presenters[id] = observedAt;
  }
  async delete(code, hostHash) {
    const existing = this.records.get(code);
    if (!existing || existing.hostHash !== hostHash) return false;
    return this.records.delete(code);
  }
  async retireInvitations(destinationId, deadline) {
    for (const record of this.records.values()) {
      if (record.state.destination?.sessionId === destinationId && record.expiresAt > deadline) {
        record.expiresAt = record.state.expiresAt = deadline;
      }
    }
  }
  async deleteExpired(now) {
    for (const [code, record] of this.records) if (record.expiresAt <= now) this.records.delete(code);
  }
}

/** D1 schema: timer_sessions(code,host_hash,revision,last_request_id,state_json,expires_at). */
export class D1Store {
  constructor(db, { maxSessions = MAX_SESSIONS } = {}) {
    this.db = db;
    this.maxSessions = sessionLimit(maxSessions);
  }
  async health() {
    // Verify every required column without reading or exposing session records.
    await this.db.prepare('SELECT code, host_hash, revision, last_request_id, state_json, expires_at FROM timer_sessions LIMIT 0').first();
  }
  async get(code) {
    const row = await this.db.prepare('SELECT code, host_hash, revision, last_request_id, state_json, expires_at FROM timer_sessions WHERE code = ?').bind(code).first();
    if (!row) return null;
    return {
      code: row.code,
      hostHash: row.host_hash,
      revision: row.revision,
      lastRequestId: row.last_request_id,
      state: JSON.parse(row.state_json),
      expiresAt: row.expires_at
    };
  }
  async insert(record) {
    // The limit and insertion are one statement, so concurrent creators cannot
    // both claim the last slot after separate capacity checks.
    const result = await this.db.prepare('INSERT OR IGNORE INTO timer_sessions (code, host_hash, revision, last_request_id, state_json, expires_at) SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM timer_sessions) < ?')
      .bind(record.code, record.hostHash, record.revision, record.lastRequestId, JSON.stringify(record.state), record.expiresAt, this.maxSessions).run();
    if (Number(result.meta?.changes || 0) > 0) return true;
    // Diagnose a refused insertion only. Normal creates and viewer polling do
    // not need this additional read. A slot released meanwhile can be retried.
    const status = await this.db.prepare('SELECT (SELECT COUNT(*) FROM timer_sessions) AS session_count, EXISTS(SELECT 1 FROM timer_sessions WHERE code = ?) AS code_exists')
      .bind(record.code).first();
    if (Number(status?.code_exists) === 1) return false;
    if (Number(status?.session_count) >= this.maxSessions) throw capacityError();
    return false;
  }
  async compareAndSwap(code, revision, record, validAt = 0) {
    const result = await this.db.prepare("UPDATE timer_sessions SET revision = ?, last_request_id = ?, state_json = json_set(?, '$.presenterJoined', json(CASE WHEN json_extract(state_json, '$.presenterJoined') = 1 THEN 'true' ELSE 'false' END), '$.hostSeenAt', json_extract(state_json, '$.hostSeenAt'), '$.presenterSeenAt', json_extract(state_json, '$.presenterSeenAt'), '$.presenters', json_extract(state_json, '$.presenters')), expires_at = ? WHERE code = ? AND host_hash = ? AND revision = ? AND expires_at > ?")
      .bind(record.revision, record.lastRequestId, JSON.stringify(record.state), record.expiresAt, code, record.hostHash, revision, validAt).run();
    return Number(result.meta?.changes || 0) > 0;
  }
  async markPresenterJoined(code, sessionId, validAt) {
    const result = await this.db.prepare("UPDATE timer_sessions SET state_json = json_set(state_json, '$.presenterJoined', json('true')) WHERE code = ? AND json_extract(state_json, '$.sessionId') = ? AND expires_at > ? AND COALESCE(json_extract(state_json, '$.presenterJoined'), 0) != 1")
      .bind(code, sessionId, validAt).run();
    return Number(result.meta?.changes || 0) > 0;
  }
  async touchPresence(code, sessionId, field, observedAt) {
    const jsonPath = '$.' + field;
    await this.db.prepare("UPDATE timer_sessions SET state_json = json_set(state_json, ?, ?) WHERE code = ? AND json_extract(state_json, '$.sessionId') = ? AND expires_at > ? AND (json_extract(state_json, ?) IS NULL OR json_extract(state_json, ?) <= ?)")
      .bind(jsonPath, observedAt, code, sessionId, observedAt, jsonPath, jsonPath, observedAt - PRESENCE_WRITE_MS).run();
  }
  async touchPresenter(code, sessionId, id, observedAt) {
    // Merge into the current row so simultaneous polls and timer commands preserve other displays.
    await this.db.prepare(`UPDATE timer_sessions SET state_json = json_set(state_json, '$.presenters', json_set(
      (SELECT json_group_object(key, value) FROM json_each(state_json, '$.presenters') WHERE value > ?), ?, ?))
      WHERE code = ? AND json_extract(state_json, '$.sessionId') = ? AND expires_at > ?
      AND COALESCE(json_extract(state_json, ?), ?) <= ?`)
      .bind(observedAt - PRESENCE_TIMEOUT_MS, '$.' + id, observedAt, code, sessionId, observedAt,
        '$.presenters.' + id, observedAt - PRESENCE_WRITE_MS, observedAt - PRESENCE_WRITE_MS).run();
  }
  async delete(code, hostHash) {
    const result = await this.db.prepare('DELETE FROM timer_sessions WHERE code = ? AND host_hash = ?').bind(code, hostHash).run();
    return Number(result.meta?.changes || 0) > 0;
  }
  async retireInvitations(destinationId, deadline) {
    await this.db.prepare("UPDATE timer_sessions SET expires_at = ?, state_json = json_set(state_json, '$.expiresAt', ?) WHERE json_extract(state_json, '$.destination.sessionId') = ? AND expires_at > ?")
      .bind(deadline, deadline, destinationId, deadline).run();
  }
  async deleteExpired(now) {
    await this.db.prepare('DELETE FROM timer_sessions WHERE expires_at <= ?').bind(now).run();
  }
}
