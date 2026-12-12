/* Presentation Timer shared sessions. Browser global + CommonJS; no dependencies. */
(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.PresentationTimerSync = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const Transfer = typeof require === "function" ? require("./handover-state.js") : root.PresentationTimerHandover;
  const defaultNow = () => root.performance ? root.performance.now() : Date.now();
  const finite = (value) => typeof value === "number" && Number.isFinite(value);
  const terminalStatuses = new Set(["expired", "unauthorized", "unavailable", "replaced"]);
  // Previously issued eight-character sessions remain usable until expiry.
  const validRoomCode = /^(?:[0-9]{6}|[A-HJ-NP-Z2-9]{8})$/;

  class SyncError extends Error {
    constructor(message, code, status = 0, payload = null) {
      super(message);
      this.name = "SyncError";
      this.code = code;
      this.status = status;
      this.payload = payload;
    }
  }

  function normalizeCode(value) {
    const code = typeof value === "string"
      ? value.replace(/[０-９]/g, (digit) => String(digit.charCodeAt(0) - 0xff10)).replace(/[\s-]+/g, "").toUpperCase()
      : "";
    if (!validRoomCode.test(code)) {
      throw new SyncError("Enter the six-digit room code.", "INVALID_CODE");
    }
    return code;
  }

  function isValidSessionId(value) {
    return typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
  }

  function normalizeBaseUrl(value) {
    if (typeof value !== "string") throw new SyncError("Enter a valid synchronization server address.", "INVALID_URL");
    const url = value.trim().replace(/\/+$/, "");
    if (/[?#]/.test(url) || (url && !/^https?:\/\/[^\s]+$/i.test(url))) {
      throw new SyncError("Use an http:// or https:// server address without a query or fragment.", "INVALID_URL");
    }
    return url;
  }

  function validPreset(preset) {
    return Boolean(preset && typeof preset === "object" && !Array.isArray(preset)
      && typeof preset.id === "string" && preset.id.length > 0 && preset.id.length <= 80
      && typeof preset.name === "string" && preset.name.trim().length > 0 && preset.name.trim().length <= 40
      && [preset.warning, preset.talkEnd, preset.sessionEnd].every((v) => Number.isInteger(v) && v > 0 && v <= 59999)
      && preset.warning < preset.talkEnd && preset.talkEnd < preset.sessionEnd);
  }

  function validDestination(target, sourceCode) {
    return Boolean(target && /^\d{6}$/.test(target.code) && typeof target.code === "string"
      && target.code !== sourceCode && isValidSessionId(target.sessionId));
  }

  function invitationFields(state) {
    if (!state.invitation) return {};
    const dest = state.destination;
    return { invitation: true, destination: dest ? Object.freeze({ code: dest.code, sessionId: dest.sessionId }) : null };
  }

  function validateState(state) {
    const errors = [];
    if (!state || typeof state !== "object" || Array.isArray(state)) return { valid: false, errors: ["state"] };
    if (!Transfer.validate(state)) errors.push("handover");
    if (typeof state.code !== "string" || !validRoomCode.test(state.code)) errors.push("code");
    if (!isValidSessionId(state.sessionId)) errors.push("sessionId");
    if (!Number.isSafeInteger(state.revision) || state.revision < 0) errors.push("revision");
    if (typeof state.runId !== "string" || !state.runId || state.runId.length > 128) errors.push("runId");
    if (!["ready", "running", "paused"].includes(state.status)) errors.push("status");
    if (!finite(state.elapsedAtAnchorMs) || state.elapsedAtAnchorMs < 0) errors.push("elapsedAtAnchorMs");
    if (!finite(state.anchorServerMs) || state.anchorServerMs < 0) errors.push("anchorServerMs");
    if (state.invitation && ((state.status !== "ready" && !state.recoveredClock) || (state.destination != null && !validDestination(state.destination, state.code)))) errors.push("invitation");
    if (state.handoverPresets !== undefined && (!state.invitation || (!state.handoverFrom && !state.recoveredClock)
      || !Transfer.validPresets(state.handoverPresets, state.preset, validPreset))) errors.push("handoverPresets");
    if (state.presets !== undefined && (state.invitation || !Transfer.validPresets(state.presets, state.preset, validPreset))) errors.push("presets");
    if (!validPreset(state.preset)) errors.push("preset");
    if (!(finite(state.expiresAt) && state.expiresAt > 0)
      && !(typeof state.expiresAt === "string" && state.expiresAt && Number.isFinite(Date.parse(state.expiresAt)))) errors.push("expiresAt");
    return { valid: errors.length === 0, errors };
  }

  function cloneState(state) {
    return Object.freeze({
      code: state.code,
      sessionId: state.sessionId,
      revision: state.revision,
      runId: state.runId,
      status: state.status,
      elapsedAtAnchorMs: state.elapsedAtAnchorMs,
      anchorServerMs: state.anchorServerMs,
      preset: Object.freeze({
        id: state.preset.id,
        name: state.preset.name,
        warning: state.preset.warning,
        talkEnd: state.preset.talkEnd,
        sessionEnd: state.preset.sessionEnd,
      }),
      expiresAt: state.expiresAt, ...invitationFields(state), ...Transfer.fields(state),
    });
  }

  /** Map client monotonic milliseconds to server epoch milliseconds. */
  class ClockEstimator {
    constructor(now = defaultNow) {
      this._now = now;
      this.reset();
    }

    reset() {
      this.samples = [];
      this.best = null;
    }

    observe({ clientSentAt, clientReceivedAt, serverReceivedAt, serverSentAt }) {
      const times = [clientSentAt, clientReceivedAt, serverReceivedAt, serverSentAt];
      if (!times.every(finite) || clientReceivedAt < clientSentAt || serverSentAt < serverReceivedAt) {
        throw new SyncError("The session server returned invalid clock data.", "INVALID_RESPONSE");
      }
      const roundTripMs = clientReceivedAt - clientSentAt;
      const processingMs = serverSentAt - serverReceivedAt;
      const networkRttMs = Math.max(0, roundTripMs - processingMs);
      const sample = {
        clientReceivedAt,
        serverAtReceipt: serverSentAt + networkRttMs / 2,
        networkRttMs,
      };
      if (this.best) {
        const predicted = this.serverNow(clientReceivedAt);
        const tolerance = this.uncertaintyMs + 100;
        // A fresh server timestamp is a lower bound even on an asymmetric
        // connection. If it is ahead, the local clock may have slept.
        if (serverSentAt > predicted + tolerance) this.reset();
        // A reply delayed across sleep can have a huge RTT. Its midpoint
        // must not push a correctly advancing timer far ahead of the host.
        else if (networkRttMs > 2000 && predicted >= serverSentAt - tolerance
          && predicted <= serverSentAt + networkRttMs + tolerance) return predicted;
      }
      this.samples = this.samples.filter((item) => item.clientReceivedAt >= clientReceivedAt - 30000);
      this.samples.push(sample);
      this.samples = this.samples.slice(-20);
      this.best = this.samples.reduce((best, item) => !best || item.networkRttMs <= best.networkRttMs ? item : best, null);
      return this.serverNow(clientReceivedAt);
    }

    serverNow(clientNow = this._now()) {
      if (!this.best) return null;
      return this.best.serverAtReceipt + clientNow - this.best.clientReceivedAt;
    }

    get uncertaintyMs() { return this.best ? this.best.networkRttMs / 2 : null; }
  }

  function requestId() {
    if (root.crypto && typeof root.crypto.randomUUID === "function") return root.crypto.randomUUID();
    if (root.crypto && typeof root.crypto.getRandomValues === "function") {
      return Array.from(root.crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(16).padStart(8, "0")).join("");
    }
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  }

  function responseError(status, payload) {
    const messages = {
      401: "The timekeeper key was rejected. Reopen the original timekeeper session.",
      403: "This synchronization server does not allow access from this browser.",
      404: "This session has ended or expired. Check the code or create a new session.",
      409: "The session changed on another screen. The latest state has been loaded; try again.",
      429: "Too many requests. Reconnecting shortly.",
    };
    // The relay's `error` is a machine code; `message` explains the action the
    // user can take. Older backends may still put readable text in `error`.
    const supplied = payload?.message || payload?.error?.message || payload?.error;
    const safeMessage = typeof supplied === "string" && !/[<>]/.test(supplied) ? supplied.slice(0, 240) : "";
    const message = messages[status] || (status >= 500 ? "The session service is temporarily unavailable. The last confirmed timer keeps running." : safeMessage || "The session request was rejected.");
    return new SyncError(message, status === 409 ? "CONFLICT" : status === 404 ? "EXPIRED" : status === 401 ? "UNAUTHORIZED" : "HTTP_ERROR", status, payload);
  }

  class SessionClient {
    constructor({ baseUrl = "", onChange = () => {}, fetchImpl, now = defaultNow, pollIntervalMs = 2000, requestTimeoutMs = 3500, trackPresence = false, observer = false, preview = false } = {}) {
      if (![pollIntervalMs, requestTimeoutMs].every(value => Number.isSafeInteger(value) && value > 0)
        || pollIntervalMs + requestTimeoutMs >= 2147483647) {
        throw new RangeError("Polling and request timeout intervals must be positive, supported timer durations.");
      }
      this.baseUrl = normalizeBaseUrl(baseUrl);
      this.onChange = typeof onChange === "function" ? onChange : () => {};
      this._fetch = fetchImpl || (typeof root.fetch === "function" ? root.fetch.bind(root) : null);
      if (!this._fetch) throw new SyncError("This browser does not support network sessions.", "UNSUPPORTED");
      this._now = now;
      this._clock = new ClockEstimator(now);
      this._pollIntervalMs = pollIntervalMs;
      this._trackPresence = trackPresence;
      this._observer = observer;
      this._preview = preview;
      this._requestTimeoutMs = requestTimeoutMs;
      // Displays advance from the calibrated clock between requests. Allow a
      // full polling interval and response timeout before declaring it stale.
      this._staleAfterMs = pollIntervalMs + requestTimeoutMs;
      this._epoch = 0;
      this._controllers = new Set();
      this._pollTimer = null;
      this._healthTimer = null;
      this._pollInFlight = null;
      this._clearState();
    }

    get code() { return this._code; }
    get sessionId() { return this._sessionId; }
    get displayId() { return this._displayId; }
    get role() { return this._hostToken ? "host" : "viewer"; }
    get pending() { return this._pending; }
    confirmDisplay() { this._preview = false; this.refresh().catch(() => {}); }

    _clearState() {
      this._checkpoint = null;
      this._checkpointOrigin = 0;
      this._state = null;
      this._code = "";
      this._sessionId = null;
      this._hostToken = null;
      this._presenterJoined = null;
      this._presenterOnline = null;
      this._viewerCount = null;
      this._displayId = null;
      this._timekeeperOnline = null;
      this._presenceObservedAt = -Infinity;
      this._pending = false;
      this._status = "idle";
      this._lastSuccessAt = null;
      this._lastError = null;
      this._failures = 0;
      this._elapsedKey = "";
      this._lastElapsedMs = 0;
      this._clock.reset();
    }

    _clearTransport() {
      this._epoch += 1;
      clearTimeout(this._pollTimer);
      clearTimeout(this._healthTimer);
      this._pollTimer = null;
      this._healthTimer = null;
      for (const controller of this._controllers) controller.abort();
      this._controllers.clear();
      this._pollInFlight = null;
    }

    _begin(code = "", hostToken = null, sessionId = null) {
      this._clearTransport();
      this._clearState();
      this._code = code;
      this._hostToken = hostToken;
      this._sessionId = sessionId;
      this._status = "connecting";
      this._pending = true;
      this._emit();
      return this._epoch;
    }

    _assertCurrent(epoch) {
      if (epoch !== this._epoch) throw new SyncError("The session request was canceled.", "CANCELLED");
    }

    _emit() {
      try { this.onChange(this.getView()); }
      catch (error) { if (root.console && root.console.error) root.console.error("Session display update failed.", error); }
    }

    _elapsedMs() {
      if (!this._state) return 0;
      const state = this._state;
      const estimatedNow = this._clock.serverNow() ?? state.anchorServerMs;
      let elapsed = state.elapsedAtAnchorMs + (state.status === "running" ? Math.max(0, estimatedNow - state.anchorServerMs) : 0);
      const key = `${state.runId}:${state.revision}`;
      if (state.status === "running" && key === this._elapsedKey) elapsed = Math.max(elapsed, this._lastElapsedMs);
      this._elapsedKey = key;
      this._lastElapsedMs = elapsed;
      return elapsed;
    }

    _sessionExpired() {
      if (!this._state || !this._clock.best) return false;
      const expiry = typeof this._state.expiresAt === "number" ? this._state.expiresAt : Date.parse(this._state.expiresAt);
      return this._clock.serverNow() >= expiry;
    }

    _expireIfNeeded() {
      if (terminalStatuses.has(this._status) || !this._sessionExpired()) return;
      this._handleError(new SyncError("This session has ended or expired. Create a new session.", "EXPIRED", 404));
      this._pending = false;
      this._emit();
    }

    getView() {
      let connectionStatus = this._status;
      // The last calibrated server clock remains usable while offline. Do not
      // display or extend an expired session while waiting for a server 404.
      if (!terminalStatuses.has(connectionStatus) && this._sessionExpired()) connectionStatus = "expired";
      if (connectionStatus === "connected" && (this._lastSuccessAt === null || this._now() - this._lastSuccessAt > this._staleAfterMs)) connectionStatus = "reconnecting";
      let state = this._state;
      let elapsedMs = this._elapsedMs();
      // A cached clock is display-only. A fresh server response always wins,
      // even if the device clock changed while the page was closed.
      if (!state && this._checkpoint && !terminalStatuses.has(connectionStatus)) {
        const serverNow = this._checkpointOrigin + this._now();
        const saved = this._checkpoint.state;
        const expiry = typeof saved.expiresAt === "number" ? saved.expiresAt : Date.parse(saved.expiresAt);
        if (serverNow < expiry) {
          state = saved;
          elapsedMs = saved.elapsedAtAnchorMs + (saved.status === "running" ? Math.max(0, serverNow - saved.anchorServerMs) : 0);
        }
      }
      const expired = connectionStatus === "expired";
      return {
        state: expired ? null : state,
        elapsedMs: expired ? 0 : elapsedMs,
        running: !terminalStatuses.has(connectionStatus) && state?.status === "running",
        role: this.role,
        connected: connectionStatus === "connected",
        pending: expired ? false : this._pending,
        connectionStatus,
        presenterJoined: this._presenterJoined,
        presenterOnline: this._presenterOnline,
        viewerCount: this._viewerCount,
        timekeeperOnline: this._timekeeperOnline,
        error: expired ? "This session has ended or expired. Create a new session." : this._lastError?.message || null,
      };
    }

    exportCredentials() {
      return { code: this._code, sessionId: this._sessionId, hostToken: this._hostToken, baseUrl: this.baseUrl,
        ...(this._hostToken && this._checkpoint ? { checkpoint: this._checkpoint } : {}) };
    }

    async _request(path, { method = "GET", body, host = false, allowEmpty = false } = {}) {
      const controller = new AbortController();
      this._controllers.add(controller);
      const sent = this._now();
      let timedOut = false;
      let timeout;
      let abortHandler;
      const aborted = new Promise((_, reject) => {
        abortHandler = () => reject(new SyncError(timedOut ? "Connection timed out. The last confirmed timer keeps running." : "The session request was canceled.", timedOut ? "TIMEOUT" : "CANCELLED"));
        controller.signal.addEventListener("abort", abortHandler, { once: true });
        timeout = setTimeout(() => { timedOut = true; controller.abort(); }, this._requestTimeoutMs);
      });
      const operation = async () => {
        const headers = { Accept: "application/json" };
        if (body !== undefined) headers["Content-Type"] = "application/json";
        if (host) headers.Authorization = `Bearer ${this._hostToken}`;
        const response = await this._fetch(`${this.baseUrl}${path}`, {
          method, headers, body: body === undefined ? undefined : JSON.stringify(body),
          cache: "no-store", credentials: "same-origin", signal: controller.signal,
        });
        const raw = await response.text();
        const received = this._now();
        let payload;
        try {
          if (allowEmpty && response.ok && !raw.trim()) payload = {};
          else payload = JSON.parse(raw);
        } catch (_) {
          // Gateways can return HTML or an empty body before the relay handles the request.
          if (response.status === 429 || response.status >= 500) throw responseError(response.status, null);
          throw new SyncError("Synchronization is unavailable at this address. Open the hosted timer or configure a running session backend.", "BACKEND_UNAVAILABLE", response.status);
        }
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
          if (response.status === 429 || response.status >= 500) throw responseError(response.status, null);
          throw new SyncError("The synchronization server returned an invalid response.", "INVALID_RESPONSE", response.status);
        }
        const timing = { clientSentAt: sent, clientReceivedAt: received, serverReceivedAt: payload.serverReceivedAt, serverSentAt: payload.serverSentAt };
        if (!response.ok) {
          const error = responseError(response.status, payload);
          error.timing = timing;
          throw error;
        }
        return { payload, timing };
      };
      try {
        return await Promise.race([operation(), aborted]);
      } catch (error) {
        if (error instanceof SyncError) throw error;
        throw new SyncError("Cannot reach the session server. Check the connection; the last confirmed timer keeps running.", "NETWORK_ERROR");
      } finally {
        clearTimeout(timeout);
        controller.signal.removeEventListener("abort", abortHandler);
        this._controllers.delete(controller);
      }
    }

    _accept(payload, timing) {
      this._expireIfNeeded();
      if (terminalStatuses.has(this._status)) return false;
      if (!validateState(payload.state).valid || (this._code && payload.state.code !== this._code)) {
        throw new SyncError("The synchronization server returned invalid session data.", "INVALID_RESPONSE");
      }
      const incoming = payload.state;
      // Room codes can be reused. Check the immutable identity before any
      // clock sample or revision, including an equal/older replacement state.
      if (this._sessionId && incoming.sessionId !== this._sessionId) {
        throw new SyncError("This room code now belongs to a different session. Join again using the timekeeper's current link or code.", "SESSION_CHANGED");
      }
      this._sessionId = incoming.sessionId;
      this._clock.observe(timing);
      if (!this._state || incoming.revision > this._state.revision) {
        this._state = cloneState(incoming);
        this._checkpoint = incoming.invitation ? null : {
          state: this._state, serverMs: this._clock.serverNow(), savedAt: Date.now(),
        };
      }
      // This records a completed first join, not ongoing Presenter presence.
      // Keep it separate from timer revisions, and never undo it with an older
      // response. An omitted flag keeps older relays compatible.
      if (typeof payload.presenterJoined === "boolean") {
        this._presenterJoined = this._presenterJoined === true || payload.presenterJoined;
      }
      if (timing.serverSentAt >= this._presenceObservedAt && Object.prototype.hasOwnProperty.call(payload, "presenterOnline")) {
        this._presenceObservedAt = timing.serverSentAt;
        this._presenterOnline = typeof payload.presenterOnline === "boolean" ? payload.presenterOnline : null;
        this._timekeeperOnline = payload.timekeeperOnline ?? null;
        this._viewerCount = Number.isSafeInteger(payload.viewerCount) && payload.viewerCount >= 0 ? payload.viewerCount : null;
      }
      // A delayed older response is still evidence of connectivity, but must
      // never roll the room state back or change a confirmed run identifier.
      this._code = this._state.code;
      this._lastSuccessAt = timing.clientReceivedAt;
      this._lastError = null;
      this._status = "connected";
      this._failures = 0;
      clearTimeout(this._healthTimer);
      const epoch = this._epoch;
      this._healthTimer = setTimeout(() => { if (epoch === this._epoch) this._emit(); }, this._staleAfterMs + 1);
      if (this._healthTimer?.unref) this._healthTimer.unref();
      return true;
    }

    _handleError(error) {
      // A command and its older poll can settle in either order. Once this
      // lifecycle has ended, a late network error must not restart polling.
      if (error.code === "CANCELLED" || terminalStatuses.has(this._status)) return;
      this._lastError = error;
      this._failures += 1;
      if (error.code === "SESSION_CHANGED") this._status = "replaced";
      else if (error.status === 404) this._status = "expired";
      else if (error.status === 401 || error.status === 403) this._status = "unauthorized";
      else if (["BACKEND_UNAVAILABLE", "INVALID_RESPONSE"].includes(error.code)) this._status = "unavailable";
      else this._status = "reconnecting";
      if (terminalStatuses.has(this._status)) {
        this._checkpoint = null;
        clearTimeout(this._pollTimer);
        clearTimeout(this._healthTimer);
        this._pollTimer = null;
        this._healthTimer = null;
      }
    }

    _schedulePoll(interval = this._pollIntervalMs) {
      clearTimeout(this._pollTimer);
      this._pollTimer = null;
      this._expireIfNeeded();
      if (!this._code || terminalStatuses.has(this._status)) return;
      let delay = interval;
      if (this._failures) {
        const limited = this._lastError?.status === 429;
        const firstRetry = limited ? 4000 : 500;
        const maxRetry = limited ? 30000 : 4000;
        delay = Math.min(maxRetry, firstRetry * 2 ** Math.min(this._failures - 1, 3));
      }
      this._pollTimer = setTimeout(() => { this.refresh().catch(() => {}); }, delay);
      if (this._pollTimer?.unref) this._pollTimer.unref();
    }

    async create(preset, { presets, clock, invitation = false, handoverFrom, expectedPresenters, handoverPresets, handoverSound } = {}) {
      if (clock && !Transfer.validClock(clock)) throw new SyncError("Invalid recovery clock.", "INVALID_PRESET");
      if (!validPreset(preset)) throw new SyncError("Use a valid preset with increasing bell times.", "INVALID_PRESET");
      const epoch = this._begin();
      try {
        const { payload, timing } = await this._request(invitation ? "/api/invitations" : "/api/sessions", { method: "POST", body: { preset, presets, clock, handoverFrom, expectedPresenters, handoverPresets, handoverSound } });
        this._assertCurrent(epoch);
        if (typeof payload.hostToken !== "string" || payload.hostToken.length < 16 || payload.hostToken.length > 512) {
          throw new SyncError("The session server did not return a valid timekeeper key.", "INVALID_RESPONSE");
        }
        if (clock && !payload.state?.recoveredClock) throw new SyncError("Update the relay to recover the timer.", "BACKEND_UNAVAILABLE");
        this._accept(payload, timing);
        this._hostToken = payload.hostToken;
        this._emit();
        // Preserve the created room and its key if this verification request
        // fails; creating a second room would lose the first host's session.
        try { await this.refresh(); }
        catch (error) {
          if (error.code === "SESSION_CHANGED") throw error;
          // Transient connection loss retries through normal polling.
        }
        this._assertCurrent(epoch);
      } catch (error) {
        if (epoch === this._epoch) this._handleError(error);
        throw error;
      } finally {
        if (epoch === this._epoch) {
          this._pending = false;
          this._emit();
          this._schedulePoll();
        }
      }
      return this.getView();
    }

    async pair(target) {
      if (!this._state?.invitation || !validDestination(target, this._code)) throw new SyncError("Invalid pairing invitation.", "INVALID_INVITATION");
      const epoch = this._epoch;
      const { payload, timing } = await this._request(`/api/sessions/${this._code}/pair`, {
        method: "POST", body: { sessionId: this._sessionId, destination: { code: target.code, sessionId: target.sessionId } },
      });
      this._assertCurrent(epoch);
      this._accept(payload, timing);
      this._emit();
    }

    async join(code, { sessionId } = {}) {
      if (sessionId !== undefined && !isValidSessionId(sessionId)) {
        throw new SyncError("This display link has an invalid session identity. Ask the timekeeper for a new link.", "INVALID_SESSION_ID");
      }
      return this._connectSession({ code, sessionId: sessionId ?? null });
    }

    async restore({ code, hostToken = null, baseUrl, sessionId, checkpoint, displayId } = {}) {
      if (!isValidSessionId(sessionId)) {
        throw new SyncError("This saved session has no valid identity. Join the current session again or create a new one.", "INVALID_RESTORE");
      }
      return this._connectSession({ code, hostToken, baseUrl, sessionId, checkpoint, displayId });
    }

    async _connectSession({ code, hostToken = null, baseUrl, sessionId = null, checkpoint, displayId }) {
      const normalized = normalizeCode(code);
      if (hostToken !== null && (typeof hostToken !== "string" || !hostToken || hostToken.length > 512)) {
        throw new SyncError("The saved timekeeper key is invalid.", "UNAUTHORIZED");
      }
      if (baseUrl !== undefined) this.baseUrl = normalizeBaseUrl(baseUrl);
      const epoch = this._begin(normalized, hostToken, sessionId);
      if (!hostToken && this._trackPresence && !this._observer) {
        this._displayId = /^[a-z0-9-]{16,64}$/i.test(displayId || "") ? displayId : requestId();
      }
      if (hostToken && checkpoint && validateState(checkpoint.state).valid && !checkpoint.state.invitation
        && checkpoint.state.code === normalized && checkpoint.state.sessionId === sessionId
        && finite(checkpoint.serverMs) && finite(checkpoint.savedAt)) {
        this._checkpoint = { state: cloneState(checkpoint.state), serverMs: checkpoint.serverMs, savedAt: checkpoint.savedAt };
        this._checkpointOrigin = checkpoint.serverMs + Math.max(0, Date.now() - checkpoint.savedAt) - this._now();
        this._emit();
      }
      try {
        await this.refresh();
        this._assertCurrent(epoch);
      } finally {
        if (epoch === this._epoch) {
          this._pending = false;
          this._emit();
          // A real display can acknowledge its accepted room immediately.
          // Invitations and handover previews must not announce a Presenter.
          const announce = this._trackPresence && !hostToken && !this._observer && !this._preview
            && this._state && !this._state.invitation && !this._state.awaitingHandover;
          this._schedulePoll(announce ? 0 : this._pollIntervalMs);
        }
      }
      return this.getView();
    }

    refresh() {
      this._expireIfNeeded();
      if (!this._code || terminalStatuses.has(this._status)) return Promise.resolve(this.getView());
      if (this._pollInFlight) return this._pollInFlight;
      clearTimeout(this._pollTimer);
      this._pollTimer = null;
      const epoch = this._epoch;
      const stateAtRequest = this._state;
      const poll = (async () => {
        try {
          // Acknowledge only a state this Presenter has already accepted. The
          // first presence report carries the accepted identity without a host key.
          const query = new URLSearchParams();
          if (this._trackPresence) query.set("presence", "1");
          if (this._preview) query.set("preview", "1");
          if (!this._observer && this.role === "viewer" && this._state && this._sessionId) {
            query.set("presenter", this._sessionId);
            if (this._displayId && !this._state.invitation) query.set("displayId", this._displayId);
          }
          const suffix = query.size ? `?${query}` : "";
          const { payload, timing } = await this._request(`/api/sessions/${encodeURIComponent(this._code)}${suffix}`, {
            host: this._trackPresence && this.role === "host",
          });
          this._assertCurrent(epoch);
          this._accept(payload, timing);
          this._emit();
          return this.getView();
        } catch (error) {
          // A newer command can confirm the room while an earlier poll is in flight.
          const transient = error.code === "NETWORK_ERROR" || error.code === "TIMEOUT" || error.status >= 500;
          const superseded = this._state !== stateAtRequest && this._status === "connected";
          if (epoch === this._epoch && !(superseded && transient)) {
            this._handleError(error);
            this._emit();
          }
          throw error;
        } finally {
          if (epoch === this._epoch) { this._pollInFlight = null; this._schedulePoll(); }
        }
      })();
      this._pollInFlight = poll;
      return poll;
    }

    async command(type, extra = {}) {
      if (!["start", "pause", "reset", "adjust", "set-preset", ...Transfer.actions].includes(type)) throw new SyncError("Unknown session action.", "INVALID_ACTION");
      this._expireIfNeeded();
      if (!this._hostToken || !this._state) throw new SyncError("Only the timekeeper can control this session.", "READ_ONLY");
      if (this._pending) throw new SyncError("Wait for the current command to finish.", "BUSY");
      if (terminalStatuses.has(this._status)) throw this._lastError || new SyncError("This session is no longer available.", "UNAVAILABLE");
      if (type === "adjust") {
        if (this._state.status !== "paused") throw new SyncError("Pause before adjusting the timer.", "INVALID_ACTION");
        Transfer.adjustedElapsed(this._state.elapsedAtAnchorMs, extra.seconds);
      }
      if (type === "set-preset" && !validPreset(extra.preset)) throw new SyncError("Use a valid preset with increasing bell times.", "INVALID_PRESET");
      const epoch = this._epoch;
      const body = { type, expectedRevision: this._state.revision, requestId: requestId() };
      if (type === "set-preset") {
        body.preset = extra.preset;
        body.presets = extra.presets;
      }
      if (type === "adjust") body.seconds = extra.seconds;
      if (extra.target) body.target = Transfer.ref(extra.target);
      this._pending = true;
      this._emit();
      try {
        const { payload, timing } = await this._request(`/api/sessions/${encodeURIComponent(this._code)}/actions`, { method: "POST", body, host: true });
        this._assertCurrent(epoch);
        this._accept(payload, timing);
      } catch (error) {
        if (epoch === this._epoch) {
          if (error.status === 409 && error.payload?.state) {
            try { this._accept(error.payload, error.timing); }
            catch (stateError) { this._handleError(stateError); throw stateError; }
          } else this._handleError(error);
        }
        throw error;
      } finally {
        if (epoch === this._epoch) { this._pending = false; this._emit(); this._schedulePoll(); }
      }
      return this.getView();
    }

    async end() {
      this._expireIfNeeded();
      if (!this._hostToken || !this._code) throw new SyncError("Only the timekeeper can end this session.", "READ_ONLY");
      if (this._pending) throw new SyncError("Wait for the current command to finish.", "BUSY");
      if (terminalStatuses.has(this._status)) throw this._lastError || new SyncError("This session is no longer available.", "UNAVAILABLE");
      const epoch = this._epoch;
      this._pending = true;
      this._emit();
      try {
        await this._request(`/api/sessions/${encodeURIComponent(this._code)}`, { method: "DELETE", host: true, allowEmpty: true });
        this._assertCurrent(epoch);
        this.leave();
        return this.getView();
      } catch (error) {
        if (epoch === this._epoch) this._handleError(error);
        throw error;
      } finally {
        if (epoch === this._epoch) { this._pending = false; this._emit(); this._schedulePoll(); }
      }
    }

    leave() {
      this._clearTransport();
      this._clearState();
      this._emit();
      return this.getView();
    }
  }

  return Object.freeze({ SessionClient, ClockEstimator, SyncError, normalizeCode, validateState, isValidSessionId, validDestination, invitationFields });
});
