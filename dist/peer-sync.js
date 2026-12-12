/* Presentation Timer peer sessions: static hosting, PeerJS signaling, WebRTC data. */
(function (root, factory) {
  "use strict";
  const dependency = typeof module === "object" && module.exports ? require("./session-sync.js") : root.PresentationTimerSync;
  const api = factory(root, dependency);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.PresentationTimerPeer = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root, Sync) {
  "use strict";

  const Transfer = typeof require === "function" ? require("./handover-state.js") : root.PresentationTimerHandover;
  const PROTOCOL = "presentation-timer-v3";
  const PREFIX = `${PROTOCOL}-`;
  const TTL_MS = 24 * 60 * 60 * 1000;
  const TERMINAL = new Set(["idle", "expired", "unauthorized", "unavailable", "replaced"]);
  const { ClockEstimator, validateState, normalizeCode, isValidSessionId, SyncError } = Sync;
  const defaultNow = () => root.performance ? root.performance.now() : Date.now();

  function frozenState(state) {
    return Object.freeze({
      code: state.code, sessionId: state.sessionId, revision: state.revision, runId: state.runId, status: state.status,
      elapsedAtAnchorMs: state.elapsedAtAnchorMs, anchorServerMs: state.anchorServerMs,
      preset: Object.freeze({ ...state.preset }), expiresAt: state.expiresAt, ...Sync.invitationFields(state), ...Transfer.fields(state),
    });
  }

  function peerError(error) {
    if (error instanceof SyncError) return error;
    const type = error?.type;
    if (type === "unavailable-id") return new SyncError("This code is still in use by another timekeeper. Close the original tab, then try restoring again.", "CODE_IN_USE", 409);
    if (type === "peer-unavailable") return new SyncError("No timekeeper was found for this code. Check the six digits and keep the timekeeper tab open.", "ROOM_NOT_FOUND", 404);
    if (type === "browser-incompatible") return new SyncError("This browser cannot connect displays. Use a current browser with WebRTC support.", "UNSUPPORTED");
    if (type === "invalid-id") return new SyncError("The room code is invalid.", "INVALID_CODE");
    return new SyncError("The connection service is unavailable. Check the internet connection and try again.", "SIGNALING_UNAVAILABLE");
  }

  class SessionClient {
    constructor({ PeerClass, now = defaultNow, wallNow = () => Date.now(), cryptoImpl = root.crypto, onChange = () => {},
      pollIntervalMs = 2000, requestTimeoutMs = 3500, openTimeoutMs = 12000, reconnectDelayMs = 500,
      restoreRetryDelaysMs = [400, 800, 1600, 2500, 4000], endDelayMs = 120, sessionTtlMs = TTL_MS, diagnostics = true, observer = false, preview = false } = {}) {
      this.baseUrl = "";
      this._Peer = PeerClass || root.Peer || root.peerjs?.Peer;
      if (!this._Peer) throw new SyncError("The display connection library is unavailable. Reload this page and try again.", "UNSUPPORTED");
      if (!cryptoImpl || typeof cryptoImpl.getRandomValues !== "function") throw new SyncError("This browser cannot create secure room codes.", "UNSUPPORTED");
      this._crypto = cryptoImpl;
      this._now = now;
      this._wallNow = wallNow;
      this.onChange = typeof onChange === "function" ? onChange : () => {};
      this._pollIntervalMs = pollIntervalMs;
      this._requestTimeoutMs = requestTimeoutMs;
      // Heartbeats wait after the previous response. Allow the next interval
      // and its response timeout; host actions still push state immediately.
      this._staleAfterMs = pollIntervalMs + requestTimeoutMs;
      this._openTimeoutMs = openTimeoutMs;
      this._reconnectDelayMs = reconnectDelayMs;
      this._restoreRetryDelaysMs = restoreRetryDelaysMs;
      this._endDelayMs = endDelayMs;
      this._sessionTtlMs = sessionTtlMs;
      this._diagnostics = diagnostics;
      this._observer = observer;
      this._preview = preview;
      this._clock = new ClockEstimator(now);
      this._epoch = 0;
      this._timers = new Set();
      this._cancelers = new Set();
      this._channels = new Set();
      this._peer = null;
      this._connection = null;
      this._resetState();
    }

    get code() { return this._code; }
    get sessionId() { return this._sessionId; }
    get role() { return this._role; }
    get pending() { return this._pending; }
    confirmDisplay() { this._preview = false; this.refresh().catch(() => {}); }

    _randomHex(bytes = 16) {
      return Array.from(this._crypto.getRandomValues(new Uint8Array(bytes)), (value) => value.toString(16).padStart(2, "0")).join("");
    }

    _randomCode() {
      const ceiling = Math.floor(4294967296 / 1000000) * 1000000;
      let value;
      do { value = this._crypto.getRandomValues(new Uint32Array(1))[0]; } while (value >= ceiling);
      return String(value % 1000000).padStart(6, "0");
    }

    _hostNow() {
      const mono = this._now();
      const wall = this._wallNow();
      // Some mobile browsers suspend performance.now() when the device sleeps.
      // Add only the missing interval. Normal wall-clock jitter is ignored.
      const missing = (wall - this._lastHostWall) - (mono - this._lastHostMono);
      if (missing > 250) this._hostOriginMs += missing;
      this._lastHostMono = mono;
      this._lastHostWall = wall;
      return this._hostOriginMs + mono;
    }

    _resetState() {
      this._code = "";
      this._sessionId = null;
      this._role = "viewer";
      this._hostToken = null;
      this._hostReady = false;
      this._hostRestore = null;
      this._viewerRestoreDeadline = null;
      this._state = null;
      this._pending = false;
      this._status = "idle";
      this._error = null;
      this._signalingConnected = false;
      this._peerOpening = false;
      this._signalingReconnect = null;
      this._resettingSignaling = false;
      this._lastSuccessAt = null;
      this._clock.reset();
      this._lastHostMono = this._now();
      this._lastHostWall = this._wallNow();
      this._hostOriginMs = this._lastHostWall - this._lastHostMono;
      this._elapsedKey = "";
      this._lastElapsed = 0;
      this._ping = null;
      this._pairAck = null;
      this._connectionAttempt = null;
      this._pollTimer = null;
      this._healthTimer = null;
      this._retryTimer = null;
      this._expiryTimer = null;
      this._retries = 0;
      this._diagnosticConnections = new WeakSet();
      this._viewerHeartbeats = new WeakMap();
      this._reportedViewerCount = null;
      this._presenterArrived = false;
    }

    _later(callback, delay, keepAlive = false) {
      const timer = setTimeout(() => { this._timers.delete(timer); callback(); }, Math.max(0, delay));
      this._timers.add(timer);
      if (!keepAlive && timer?.unref) timer.unref();
      return timer;
    }

    _cancelTimer(timer) {
      if (timer !== null && timer !== undefined) { clearTimeout(timer); this._timers.delete(timer); }
    }

    _operation(timeoutMs, timeoutError) {
      let resolvePromise, rejectPromise, timer;
      const operation = { settled: false };
      operation.promise = new Promise((resolve, reject) => { resolvePromise = resolve; rejectPromise = reject; });
      const finish = (succeed, value) => {
        if (operation.settled) return;
        operation.settled = true;
        this._cancelTimer(timer);
        this._cancelers.delete(operation.reject);
        (succeed ? resolvePromise : rejectPromise)(value);
      };
      operation.resolve = (value) => finish(true, value);
      operation.reject = (error) => finish(false, error);
      this._cancelers.add(operation.reject);
      if (timeoutMs !== undefined) timer = this._later(() => operation.reject(timeoutError), timeoutMs, true);
      return operation;
    }

    async _delay(ms) {
      const operation = this._operation();
      const timer = this._later(() => operation.resolve(), ms, true);
      try { await operation.promise; } finally { this._cancelTimer(timer); }
    }

    _disposePeer() {
      const peer = this._peer;
      this._peer = null;
      this._peerOpening = false;
      if (this._signalingReconnect) this._signalingReconnect.operation.reject(new SyncError("The connection request was canceled.", "CANCELLED"));
      this._signalingReconnect = null;
      this._signalingConnected = false;
      const connection = this._connection;
      this._connection = null;
      if (connection) { try { connection.close(); } catch (_) {} }
      const channels = [...this._channels];
      this._channels.clear();
      for (const channel of channels) { try { channel.close(); } catch (_) {} }
      if (peer) { try { peer.destroy(); } catch (_) {} }
    }

    _clear() {
      this._epoch += 1;
      const canceled = new SyncError("The connection request was canceled.", "CANCELLED");
      for (const cancel of [...this._cancelers]) cancel(canceled);
      this._cancelers.clear();
      for (const timer of this._timers) clearTimeout(timer);
      this._timers.clear();
      this._disposePeer();
      this._resetState();
    }

    _begin(role, code = "", token = null, sessionId = null) {
      this._clear();
      this._role = role;
      this._code = code;
      this._sessionId = sessionId;
      this._hostToken = token;
      this._status = "connecting";
      this._pending = true;
      this._emit();
      return this._epoch;
    }

    _assertCurrent(epoch) {
      if (epoch !== this._epoch) throw new SyncError("The connection request was canceled.", "CANCELLED");
    }

    _emit() {
      try { this.onChange(this.getView()); }
      catch (error) { if (root.console?.error) root.console.error("Peer session display update failed.", error); }
    }

    _elapsed() {
      if (!this._state) return 0;
      const state = this._state;
      const clock = this._role === "host" ? this._hostNow() : (this._clock.serverNow() ?? state.anchorServerMs);
      let elapsed = state.elapsedAtAnchorMs + (state.status === "running" ? Math.max(0, clock - state.anchorServerMs) : 0);
      const key = `${state.sessionId}:${state.runId}:${state.revision}`;
      if (state.status === "running" && this._elapsedKey === key) elapsed = Math.max(elapsed, this._lastElapsed);
      this._elapsedKey = key;
      this._lastElapsed = elapsed;
      return elapsed;
    }

    getView() {
      let connectionStatus = this._status;
      // Rendering can resume before a throttled expiry callback. A pure clock
      // check keeps reads terminal without emitting recursively from getView.
      const expired = connectionStatus === "expired" || this._hostExpired() || this._viewerExpired();
      if (expired) connectionStatus = "expired";
      if (this._role === "viewer" && connectionStatus === "connected"
        && (this._lastSuccessAt === null || this._now() - this._lastSuccessAt > this._staleAfterMs)) connectionStatus = "reconnecting";
      const hostUsable = this._role === "host" && this._hostReady && this._state && !TERMINAL.has(connectionStatus);
      return {
        state: expired ? null : this._state, elapsedMs: expired ? 0 : this._elapsed(), running: !expired && this._state?.status === "running",
        role: this._role, connected: Boolean(hostUsable || connectionStatus === "connected"),
        pending: this._pending, connectionStatus, error: expired ? "This session has expired." : this._error?.message || null,
        ...(this._state?.handoverFrom && !this._state.invitation ? { presenterJoined: this._presenterArrived } : {}),
        transport: "peer", signalingConnected: this._signalingConnected,
        viewerCount: this._role === "host" ? [...this._channels].filter((channel) => channel.open
          && this._now() - (this._viewerHeartbeats.get(channel) ?? -Infinity) <= this._staleAfterMs).length : this._reportedViewerCount,
      };
    }

    exportCredentials() {
      const credentials = { code: this._code, sessionId: this._sessionId, hostToken: this._hostToken, baseUrl: "", transport: "peer" };
      if (this._role === "host" && this._state && this._hostToken) {
        credentials.state = this._state;
        credentials.savedAtHostMs = this._hostNow();
        credentials.savedAtWallMs = this._wallNow();
      }
      if (this._role === "viewer" && this._state && this._clock.best) {
        const expiry = typeof this._state.expiresAt === "number" ? this._state.expiresAt : Date.parse(this._state.expiresAt);
        credentials.restoreUntil = this._wallNow() + Math.max(0, expiry - this._clock.serverNow());
      }
      return credentials;
    }

    _presetValid(preset) {
      return validateState({ code: "000000", sessionId: "0".repeat(32), revision: 0, runId: "validation", status: "ready", elapsedAtAnchorMs: 0,
        anchorServerMs: this._hostNow(), preset, expiresAt: this._hostNow() + TTL_MS }).valid;
    }

    _viewerExpired() {
      if (this._viewerRestoreDeadline !== null && !this._state) return this._wallNow() >= this._viewerRestoreDeadline;
      if (this._role !== "viewer" || !this._state || !this._clock.best) return false;
      const expiry = typeof this._state.expiresAt === "number" ? this._state.expiresAt : Date.parse(this._state.expiresAt);
      return this._clock.serverNow() >= expiry;
    }

    _hostExpired() {
      if (this._role !== "host" || !this._state) return false;
      const expiry = typeof this._state.expiresAt === "number" ? this._state.expiresAt : Date.parse(this._state.expiresAt);
      return this._hostNow() >= expiry;
    }

    _expireHostIfNeeded() {
      if (!this._hostExpired()) return false;
      this._expireGracefully().catch(() => {});
      return true;
    }

    _connectionDiagnostics(connection) {
      const pc = connection?.peerConnection;
      return {
        role: this._role,
        signalingOpen: Boolean(this._peer?.open),
        dataChannelOpen: Boolean(connection?.open),
        protocolMatches: connection?.metadata?.protocol === PROTOCOL,
        connectionState: pc?.connectionState || "unavailable",
        iceConnectionState: pc?.iceConnectionState || "unavailable",
        iceGatheringState: pc?.iceGatheringState || "unavailable",
        signalingState: pc?.signalingState || "unavailable",
        localDescriptionCandidates: (pc?.localDescription?.sdp?.match(/^a=candidate:/gm) || []).length,
        remoteDescriptionCandidates: (pc?.remoteDescription?.sdp?.match(/^a=candidate:/gm) || []).length,
      };
    }

    _reportDiagnostics(reason, connection) {
      if (!this._diagnostics || !root.console?.info) return;
      // Deliberately exclude peer IDs, room codes, tokens, SDP, addresses, and
      // individual candidates. Only transport states and aggregate counts log.
      root.console.info(`Presentation Timer peer: ${reason} ${JSON.stringify(this._connectionDiagnostics(connection))}`);
      if (reason.includes("timeout") && connection?.peerConnection?.getStats) {
        try {
          connection.peerConnection.getStats().then((stats) => {
            let localCandidateCount = 0, remoteCandidateCount = 0;
            stats.forEach((entry) => {
              if (entry.type === "local-candidate") localCandidateCount += 1;
              if (entry.type === "remote-candidate") remoteCandidateCount += 1;
            });
            root.console.info(`Presentation Timer peer: timeout candidate counts ${JSON.stringify({ localCandidateCount, remoteCandidateCount })}`);
          }).catch(() => {});
        } catch (_) { /* Diagnostics must never affect the connection lifecycle. */ }
      }
    }

    _watchDiagnostics(connection) {
      if (!this._diagnostics || !connection?.peerConnection?.addEventListener || this._diagnosticConnections.has(connection)) return;
      this._diagnosticConnections.add(connection);
      const pc = connection.peerConnection;
      const report = () => this._reportDiagnostics("ICE state changed", connection);
      pc.addEventListener("iceconnectionstatechange", report);
      pc.addEventListener("icegatheringstatechange", report);
      connection.on("close", () => {
        pc.removeEventListener("iceconnectionstatechange", report);
        pc.removeEventListener("icegatheringstatechange", report);
      });
    }

    async _openPeer(id) {
      this._disposePeer();
      const epoch = this._epoch;
      const operation = this._operation(this._openTimeoutMs,
        new SyncError("The connection service did not respond. Check the internet connection and try again.", "SIGNALING_UNAVAILABLE"));
      let peer;
      try {
        // Preserve PeerJS's bundled STUN/TURN defaults. No custom account or
        // signaling-server configuration is required for the static app.
        peer = new this._Peer(id || undefined, { secure: true, debug: 0 });
        this._peer = peer;
        this._peerOpening = true;
        const current = () => epoch === this._epoch && peer === this._peer;
        peer.on("open", () => {
          if (!current()) return;
          this._signalingConnected = true;
          this._peerOpening = false;
          this._retries = 0;
          operation.resolve(peer);
          if (this._signalingReconnect?.peer === peer) this._signalingReconnect.operation.resolve(peer);
          if (this._hostReady) { this._status = "connected"; this._error = null; this._emit(); }
          else if (this._role === "viewer" && this._state && !this._connection?.open) this._connectViewer().catch(() => {});
        });
        peer.on("connection", (connection) => {
          if (!current() || this._role !== "host") { try { connection.close(); } catch (_) {} return; }
          this._acceptViewer(connection, epoch);
        });
        const lostSignaling = () => {
          if (!current()) return;
          this._signalingConnected = false;
          if (this._resettingSignaling) return;
          if (!operation.settled) {
            operation.reject(new SyncError("The connection service disconnected. Please try again.", "SIGNALING_UNAVAILABLE"));
            return;
          }
          if (this._signalingReconnect?.peer === peer) {
            this._signalingReconnect.operation.reject(new SyncError("Signaling reconnection was interrupted.", "SIGNALING_UNAVAILABLE"));
          }
          if (this._role === "host" || !this._connection?.open) this._status = "reconnecting";
          this._error = new SyncError("Reconnecting to the connection service. Existing display links can keep running.", "SIGNALING_UNAVAILABLE");
          this._emit();
          this._scheduleReconnect();
        };
        peer.on("disconnected", lostSignaling);
        peer.on("close", lostSignaling);
        peer.on("error", (raw) => {
          if (!current()) return;
          const error = peerError(raw);
          if (!operation.settled) { operation.reject(error); return; }
          if (this._signalingReconnect?.peer === peer) this._signalingReconnect.operation.reject(error);
          if (error.code === "ROOM_NOT_FOUND" && this._role === "viewer") {
            if (this._connection?.open && !this._connectionAttempt) return;
            this._failViewer(error);
            return;
          }
          this._error = error;
          if (this._role === "host" || !this._connection?.open) this._status = "reconnecting";
          this._emit();
          this._scheduleReconnect();
        });
        return await operation.promise;
      } catch (error) {
        operation.reject(peerError(error));
        // A constructor can fail before the operation is awaited.
        await operation.promise.catch(() => {});
        if (epoch === this._epoch && peer === this._peer) this._disposePeer();
        throw peerError(error);
      } finally {
        if (epoch === this._epoch && peer === this._peer) this._peerOpening = false;
      }
    }

    _acceptViewer(connection, epoch) {
      if (connection.metadata?.protocol !== PROTOCOL || this._channels.size >= 32) {
        this._reportDiagnostics("incoming connection rejected", connection);
        try { connection.close(); } catch (_) {}
        return;
      }
      this._reportDiagnostics("incoming connection accepted", connection);
      this._watchDiagnostics(connection);
      this._channels.add(connection);
      const current = () => epoch === this._epoch && this._channels.has(connection);
      connection.on("open", () => {
        if (current()) { this._watchDiagnostics(connection); this._reportDiagnostics("host data channel opened", connection); this._emit(); }
      });
      connection.on("data", (message) => {
        if (!current() || !this._hostReady || !this._state || !connection.open) return;
        // A waiting Presenter accepts one public display address. No controller key
        // or timer command crosses this channel.
        if (this._state.invitation && message?.protocol === PROTOCOL && message.type === "pair"
          && (!this._state.handoverFrom || Transfer.same(message.handoverFrom, this._state.handoverFrom))
          && message.sessionId === this._sessionId && Sync.validDestination(message.destination, this._code)
          && !this._expireHostIfNeeded()) {
          if (!this._state.destination) {
            this._state = frozenState({ ...this._state, revision: this._state.revision + 1, destination: message.destination });
          }
          this._sendState(connection);
          this._emit();
          return;
        }
        if (!message || message.protocol !== PROTOCOL || message.type !== "ping"
          || typeof message.requestId !== "string" || message.requestId.length > 128) return;
        const received = this._hostNow();
        if (!message.observer) {
          this._viewerHeartbeats.set(connection, this._now());
          if (!message.preview && this._state.handoverFrom && !this._state.awaitingHandover) this._presenterArrived = true;
        }
        this._sendState(connection, message.requestId, received, message.observer === true);
        this._emit();
      });
      const remove = () => {
        if (!current()) return;
        this._channels.delete(connection);
        this._emit();
      };
      connection.on("close", remove);
      connection.on("error", () => { remove(); try { connection.close(); } catch (_) {} });
    }

    _sendState(connection, requestId = null, received = this._hostNow(), observer = false) {
      if (this._expireHostIfNeeded() || !connection.open || !this._state) return;
      try {
        connection.send({ protocol: PROTOCOL, type: "state", requestId, state: this._state, ...(observer ? { viewerCount: this.getView().viewerCount, presenterJoined: this._presenterArrived } : {}),
          serverReceivedAt: received, serverSentAt: this._hostNow() });
      } catch (_) { try { connection.close(); } catch (_) {} }
    }

    _broadcastState() {
      for (const channel of this._channels) this._sendState(channel);
    }

    async _reconnectPeer(peer) {
      if (this._signalingReconnect?.peer === peer) return this._signalingReconnect.operation.promise;
      const epoch = this._epoch;
      this._peerOpening = true;
      // A timed-out socket can have disconnected=false/open=false. Reset only
      // signaling, which PeerJS documents as preserving existing data channels.
      if (!peer.disconnected) {
        this._resettingSignaling = true;
        try { peer.disconnect(); }
        finally { this._resettingSignaling = false; }
      }
      const operation = this._operation(this._openTimeoutMs,
        new SyncError("The connection service is still unavailable. Existing display links can keep running.", "SIGNALING_UNAVAILABLE"));
      const attempt = { peer, operation };
      this._signalingReconnect = attempt;
      try {
        peer.reconnect();
        return await operation.promise;
      } catch (error) {
        operation.reject(peerError(error));
        await operation.promise.catch(() => {});
        throw peerError(error);
      } finally {
        if (epoch === this._epoch && this._signalingReconnect === attempt) {
          this._signalingReconnect = null;
          this._peerOpening = false;
        }
      }
    }

    _scheduleReconnect() {
      if (!this._code || TERMINAL.has(this._status) || this._retryTimer !== null || this._peerOpening) return;
      const epoch = this._epoch;
      const delay = Math.min(4000, this._reconnectDelayMs * Math.pow(2, Math.min(this._retries++, 3)));
      this._retryTimer = this._later(async () => {
        this._retryTimer = null;
        if (epoch !== this._epoch || TERMINAL.has(this._status)) return;
        if (this._hostRestore) {
          await this._reclaimHost(epoch).catch(() => {});
          return;
        }
        if (this._viewerExpired()) { this._receiveEnded(); return; }
        try {
          if (!this._peer || this._peer.destroyed) {
            await this._openPeer(this._role === "host" ? PREFIX + this._code : undefined);
          } else if (this._peer.disconnected) {
            await this._reconnectPeer(this._peer);
          } else if (!this._peer.open && !this._peerOpening) {
            await this._reconnectPeer(this._peer);
          }
          if (this._role === "viewer" && this._peer?.open && !this._connection?.open) await this._connectViewer();
        } catch (error) {
          // Ending/expiry disposes the peer and rejects in-flight signaling.
          // Its late rejection must not resurrect a terminated session.
          if (epoch !== this._epoch || TERMINAL.has(this._status) || error.code === "CANCELLED") return;
          this._status = this._role === "viewer" ? this._viewerFailureStatus(error) : "reconnecting";
          this._error = peerError(error);
          this._emit();
        } finally {
          if (epoch === this._epoch && !TERMINAL.has(this._status)
            && (!this._peer?.open || (this._role === "viewer" && !this._connection?.open && !this._connectionAttempt))) this._scheduleReconnect();
        }
      }, delay);
    }

    _viewerFailureStatus(error) {
      if (error.code === "SESSION_CHANGED") return "replaced";
      if (error.code === "EXPIRED") return "expired";
      if (!this._state && ["INVALID_RESPONSE", "UNSUPPORTED"].includes(error.code)) return "unavailable";
      const firstJoin = !this._state && this._viewerRestoreDeadline === null;
      if (firstJoin && ["ROOM_NOT_FOUND", "CONNECTION_TIMEOUT"].includes(error.code)) return "unavailable";
      return "reconnecting";
    }

    _failViewer(error) {
      if (TERMINAL.has(this._status)) return;
      if (error.code === "SESSION_CHANGED") {
        this._terminateSession("replaced", error);
        return;
      }
      const connection = this._connection;
      this._connection = null;
      if (connection) { try { connection.close(); } catch (_) {} }
      if (this._ping) { this._ping.operation.reject(error); this._ping = null; }
      if (this._connectionAttempt) this._connectionAttempt.reject(error);
      this._cancelTimer(this._pollTimer);
      this._pollTimer = null;
      this._cancelTimer(this._healthTimer);
      this._healthTimer = null;
      this._status = this._viewerFailureStatus(error);
      this._error = this._state && error.code === "ROOM_NOT_FOUND"
        ? new SyncError("The timekeeper is offline. Keeping the last timing while reconnecting.", "TIMEKEEPER_OFFLINE") : error;
      if (this._status === "unavailable") this._disposePeer();
      this._emit();
      this._scheduleReconnect();
    }

    _connectViewer() {
      if (this._connectionAttempt) return this._connectionAttempt.promise;
      if (this._connection?.open) return this.refresh();
      if (!this._peer?.open || this._peer.disconnected || this._peer.destroyed) {
        this._scheduleReconnect();
        return Promise.reject(new SyncError("Reconnecting to the connection service.", "SIGNALING_UNAVAILABLE"));
      }
      const epoch = this._epoch;
      const operation = this._operation(this._openTimeoutMs,
        new SyncError("The timekeeper could not be reached. Check the code, keep its tab open, and check both network connections.", "CONNECTION_TIMEOUT"));
      this._connectionAttempt = operation;
      let connection;
      try {
        connection = this._peer.connect(PREFIX + this._code, { reliable: true, serialization: "json", metadata: { protocol: PROTOCOL } });
        this._connection = connection;
        this._watchDiagnostics(connection);
        const current = () => epoch === this._epoch && this._connection === connection;
        connection.on("open", () => {
          if (!current()) return;
          this._watchDiagnostics(connection);
          this._reportDiagnostics("viewer data channel opened", connection);
          this.refresh().then((view) => operation.resolve(view), (error) => operation.reject(error));
        });
        connection.on("data", (message) => {
          if (!current() || !message || message.protocol !== PROTOCOL) return;
          if (message.type === "ended") {
            try {
              if (message.code !== this._code || !isValidSessionId(message.sessionId)) {
                throw new SyncError("The timekeeper returned invalid session data.", "INVALID_RESPONSE");
              }
              this._checkSessionId(message.sessionId);
              this._receiveEnded();
            } catch (error) { this._failViewer(error); }
            return;
          }
          if (message.type !== "state") return;
          try {
            this._acceptState(message);
            if (this._state && this._clock.best) operation.resolve(this.getView());
          } catch (error) { this._failViewer(error); }
        });
        connection.on("close", () => {
          if (current()) this._failViewer(new SyncError("The timekeeper disconnected. Keeping the last timing while reconnecting.", "CONNECTION_LOST"));
        });
        connection.on("error", () => {
          if (current()) this._failViewer(new SyncError("The display connection was interrupted. Reconnecting…", "CONNECTION_LOST"));
        });
      } catch (error) {
        operation.reject(peerError(error));
      }
      // Attach cleanup immediately so a failed PeerJS connection cannot leave
      // an unhandled rejection or a stale single-flight attempt behind.
      const result = operation.promise.then((view) => view, (error) => {
        if (error.code === "CONNECTION_TIMEOUT") this._reportDiagnostics("data channel connection timeout", connection);
        if (epoch === this._epoch && !TERMINAL.has(this._status)) this._failViewer(error);
        throw error;
      }).finally(() => {
        if (this._connectionAttempt === operation) this._connectionAttempt = null;
        if (epoch === this._epoch && !this._connection?.open) this._scheduleReconnect();
      });
      operation.promise = result;
      return result;
    }

    _checkSessionId(sessionId) {
      if (this._sessionId && this._sessionId !== sessionId) {
        throw new SyncError("This code now belongs to a different session. Leave this display and join again only if you intend to switch sessions.", "SESSION_CHANGED", 409);
      }
    }

    _acceptState(message) {
      if (TERMINAL.has(this._status)) return;
      if (!validateState(message.state).valid || message.state.code !== this._code) {
        throw new SyncError("The timekeeper returned invalid session data.", "INVALID_RESPONSE");
      }
      // A short code can be reused. Check its immutable instance identity
      // before touching clock samples or comparing revision numbers.
      this._checkSessionId(message.state.sessionId);
      if (!this._sessionId) this._sessionId = message.state.sessionId;
      const ping = message.requestId && this._ping?.id === message.requestId ? this._ping : null;
      if (ping) {
        this._clock.observe({ clientSentAt: ping.sentAt, clientReceivedAt: this._now(),
          serverReceivedAt: message.serverReceivedAt, serverSentAt: message.serverSentAt });
      }
      if (!this._state || message.state.revision > this._state.revision) this._state = frozenState(message.state);
      if (this._observer && Number.isInteger(message.viewerCount)) {
        this._reportedViewerCount = message.viewerCount;
        this._presenterArrived = message.presenterJoined === true;
      }
      if (this._pairAck && this._state.invitation && this._state.destination) this._pairAck.resolve(this._state.destination);
      if (!this._clock.best) return; // Initial joining waits for a measured clock exchange.
      if (this._viewerExpired()) { this._receiveEnded(); return; }
      this._lastSuccessAt = this._now();
      this._status = "connected";
      this._error = null;
      this._retries = 0;
      this._cancelTimer(this._healthTimer);
      const epoch = this._epoch;
      this._healthTimer = this._later(() => { if (epoch === this._epoch) this._emit(); }, this._staleAfterMs + 1);
      if (ping) { this._ping = null; ping.operation.resolve(); }
      this._emit();
    }

    _schedulePoll() {
      this._cancelTimer(this._pollTimer);
      this._pollTimer = null;
      if (this._role !== "viewer" || !this._connection?.open || TERMINAL.has(this._status)) return;
      this._pollTimer = this._later(() => { this._pollTimer = null; this.refresh().catch(() => {}); }, this._pollIntervalMs);
    }

    refresh() {
      if (this._role === "host") {
        if (this._expireHostIfNeeded()) return Promise.resolve(this.getView());
        if (this._hostReady && !this._signalingConnected) this._scheduleReconnect();
        this._emit();
        return Promise.resolve(this.getView());
      }
      if (this._viewerExpired()) { this._receiveEnded(); return Promise.resolve(this.getView()); }
      if (!this._code || TERMINAL.has(this._status)) return Promise.resolve(this.getView());
      if (this._ping) return this._ping.promise;
      if (!this._connection?.open) return this._connectViewer();
      this._cancelTimer(this._pollTimer);
      this._pollTimer = null;
      const epoch = this._epoch;
      const operation = this._operation(this._requestTimeoutMs,
        new SyncError("The timekeeper is not responding. Keeping the last timing while reconnecting.", "TIMEOUT"));
      const ping = { id: this._randomHex(12), sentAt: this._now(), operation, promise: null };
      this._ping = ping;
      ping.promise = operation.promise.then(() => this.getView(), (error) => {
        if (error.code === "TIMEOUT") this._reportDiagnostics("state heartbeat timeout", this._connection);
        if (epoch === this._epoch && !TERMINAL.has(this._status)) this._failViewer(error);
        throw error;
      }).finally(() => {
        if (this._ping === ping) this._ping = null;
        if (epoch === this._epoch) this._schedulePoll();
      });
      try { this._connection.send({ protocol: PROTOCOL, type: "ping", requestId: ping.id, ...(this._observer ? { observer: true } : {}), ...(this._preview ? { preview: true } : {}) }); }
      catch (_) { operation.reject(new SyncError("The display connection was interrupted.", "CONNECTION_LOST")); }
      return ping.promise;
    }

    _setExpiry() {
      this._cancelTimer(this._expiryTimer);
      if (!this._state || this._role !== "host") return;
      const expiry = typeof this._state.expiresAt === "number" ? this._state.expiresAt : Date.parse(this._state.expiresAt);
      this._expiryTimer = this._later(() => { this._expireGracefully().catch(() => {}); }, Math.max(0, expiry - this._hostNow()));
    }

    async _expireGracefully() {
      if (!this._hostReady || !this._state) return;
      const epoch = this._epoch;
      // Claim expiry synchronously. Late pings/commands and signaling events
      // cannot restart it or queue duplicate notices during the flush interval.
      this._hostReady = false;
      this._cancelTimer(this._expiryTimer);
      this._expiryTimer = null;
      this._pending = true;
      this._status = "expired";
      this._broadcastEnded();
      this._emit();
      try { await this._delay(this._endDelayMs); }
      finally {
        if (epoch === this._epoch) { this._pending = false; this._receiveEnded(); }
      }
    }

    _broadcastEnded() {
      for (const connection of this._channels) {
        if (connection.open) { try { connection.send({ protocol: PROTOCOL, type: "ended", code: this._code, sessionId: this._sessionId }); } catch (_) {} }
      }
    }

    _receiveEnded() {
      const ended = new SyncError("The timekeeper ended this session.", "EXPIRED", 404);
      this._terminateSession("expired", ended);
    }

    _terminateSession(status, error) {
      this._status = status;
      this._error = error;
      this._pending = false;
      this._hostReady = false;
      this._state = null;
      this._hostToken = null;
      for (const cancel of [...this._cancelers]) cancel(error);
      this._cancelers.clear();
      this._ping = null;
      this._pairAck = null;
      this._connectionAttempt = null;
      for (const timer of this._timers) clearTimeout(timer);
      this._timers.clear();
      this._pollTimer = this._healthTimer = this._retryTimer = this._expiryTimer = null;
      this._disposePeer();
      this._emit();
    }

    async create(preset, { presets, clock, invitation = false, handoverFrom, expectedPresenters, handoverPresets, handoverSound } = {}) {
      if (clock && !Transfer.validClock(clock)) throw new SyncError("Invalid recovery clock.", "INVALID_PRESET");
      if (!this._presetValid(preset)) throw new SyncError("Use a valid preset with increasing bell times.", "INVALID_PRESET");
      if (presets !== undefined && (invitation || !Transfer.validPresets(presets, preset, p => this._presetValid(p)))) throw new SyncError("Invalid session presets.", "INVALID_PRESET");
      if (handoverSound !== undefined && (!invitation || !handoverFrom || !Transfer.validSound(handoverSound))) throw new SyncError("Invalid handover sound settings.", "INVALID_PRESET");
      if (handoverPresets !== undefined && (!invitation || (!handoverFrom && !clock)
        || !Transfer.validPresets(handoverPresets, preset, p => this._presetValid(p)))) throw new SyncError("Invalid handover presets.", "INVALID_PRESET");
      const started = this._now();
      const epoch = this._begin("host", "", this._randomHex(24), this._randomHex(16));
      try {
        let opened = false;
        for (let attempt = 0; attempt < 8; attempt += 1) {
          this._code = this._randomCode();
          this._emit();
          try { await this._openPeer(PREFIX + this._code); opened = true; break; }
          catch (error) { this._assertCurrent(epoch); if (error.code !== "CODE_IN_USE") throw error; }
        }
        this._assertCurrent(epoch);
        if (!opened) throw new SyncError("Could not reserve a room code. Please try creating the session again.", "CODE_IN_USE");
        const now = this._hostNow();
        this._state = frozenState({ code: this._code, sessionId: this._sessionId, revision: 0, runId: this._randomHex(), status: clock?.status || "ready",
          ...(handoverFrom && Transfer.validCount(expectedPresenters) ? { expectedPresenters } : {}),
          ...(presets ? { presets } : {}),
          ...(clock ? { recoveredClock: true } : {}),
          ...(invitation ? { invitation: true, handoverPresets, handoverSound } : {}), ...(handoverFrom ? { handoverFrom, awaitingHandover: !invitation } : {}),
          elapsedAtAnchorMs: (clock?.elapsedMs || 0) + (clock?.status === "running" ? this._now() - started : 0), anchorServerMs: now, preset, expiresAt: now + (invitation && handoverFrom ? Math.min(Transfer.inviteTtl, this._sessionTtlMs) : this._sessionTtlMs) });
        this._hostReady = true;
        this._status = "connected";
        this._error = null;
        this._setExpiry();
      } catch (error) {
        if (epoch === this._epoch) { this._status = "unavailable"; this._error = peerError(error); this._disposePeer(); }
        throw error;
      } finally {
        if (epoch === this._epoch) { this._pending = false; this._emit(); }
      }
      return this.getView();
    }

    async pair(target) {
      if (!this._state?.invitation || !this._connection?.open || !Sync.validDestination(target, this._code)) throw new SyncError("Invalid pairing invitation.", "INVALID_INVITATION");
      const ack = this._operation(this._requestTimeoutMs, new SyncError("Pairing was not confirmed. Check the presenter display.", "TIMEOUT"));
      this._pairAck = ack;
      try {
        try {
          this._connection.send({ protocol: PROTOCOL, type: "pair", sessionId: this._sessionId, ...(this._state.handoverFrom ? { handoverFrom: this._state.handoverFrom } : {}),
            destination: { code: target.code, sessionId: target.sessionId } });
        } catch (error) { ack.reject(peerError(error)); }
        const result = await ack.promise;
        if (result.code !== target.code || result.sessionId !== target.sessionId) {
          throw new SyncError("Another timekeeper has already paired with this presenter.", "INVITATION_USED", 409);
        }
      } finally { if (this._pairAck === ack) this._pairAck = null; }
    }

    async join(code, { sessionId, restoreUntil = null } = {}) {
      const normalized = normalizeCode(code);
      if (sessionId !== undefined && !isValidSessionId(sessionId)) {
        throw new SyncError("This display link has an invalid session identity. Ask the timekeeper for a new link.", "INVALID_SESSION_ID");
      }
      const epoch = this._begin("viewer", normalized, null, sessionId || null);
      this._viewerRestoreDeadline = restoreUntil;
      try {
        if (this._viewerExpired()) throw new SyncError("This saved session has expired.", "EXPIRED", 404);
        await this._openPeer();
        this._assertCurrent(epoch);
        await this._connectViewer();
        this._assertCurrent(epoch);
      } catch (error) {
        if (epoch === this._epoch) {
          this._status = this._viewerFailureStatus(error);
          this._error = peerError(error);
          this._scheduleReconnect();
        }
        throw error;
      } finally {
        if (epoch === this._epoch) { this._pending = false; this._emit(); }
      }
      return this.getView();
    }

    async restore(credentials = {}) {
      if (!credentials || typeof credentials !== "object" || !isValidSessionId(credentials.sessionId)) {
        throw new SyncError("This saved session has no valid session identity. Leave it and join using a new code or display link.", "INVALID_RESTORE");
      }
      if (!credentials.hostToken) {
        const restoreUntil = Number.isFinite(credentials.restoreUntil) ? credentials.restoreUntil : this._wallNow() + TTL_MS;
        return this.join(credentials.code, { sessionId: credentials.sessionId, restoreUntil });
      }
      const code = normalizeCode(credentials.code);
      if (typeof credentials.hostToken !== "string" || credentials.hostToken.length < 16 || credentials.hostToken.length > 512
        || !validateState(credentials.state).valid || credentials.state.code !== code
        || credentials.state.sessionId !== credentials.sessionId
        || !Number.isFinite(credentials.savedAtHostMs) || !Number.isFinite(credentials.savedAtWallMs)) {
        throw new SyncError("This saved timekeeper session cannot be restored. Create a new session.", "INVALID_RESTORE");
      }
      const epoch = this._begin("host", code, credentials.hostToken, credentials.sessionId);
      this._hostRestore = credentials;
      try { await this._reclaimHost(epoch); }
      finally {
        if (epoch === this._epoch) { this._pending = false; this._emit(); }
      }
      return this.getView();
    }

    async _reclaimHost(epoch) {
      const credentials = this._hostRestore;
      const previous = credentials.state;
      const expiry = typeof previous.expiresAt === "number" ? previous.expiresAt : Date.parse(previous.expiresAt);
      try {
        for (let attempt = 0; ; attempt += 1) {
          if (this._wallNow() >= expiry) throw new SyncError("This saved session has expired.", "EXPIRED", 404);
          try { await this._openPeer(PREFIX + credentials.code); break; }
          catch (error) {
            this._assertCurrent(epoch);
            if (error.code !== "CODE_IN_USE" || attempt >= this._restoreRetryDelaysMs.length) throw error;
            await this._delay(this._restoreRetryDelaysMs[attempt]);
          }
        }
        this._assertCurrent(epoch);
        if (this._wallNow() >= expiry) throw new SyncError("This saved session has expired. Create a new session.", "EXPIRED", 404);
        const running = previous.status === "running";
        const atSave = previous.elapsedAtAnchorMs + (running ? Math.max(0, credentials.savedAtHostMs - previous.anchorServerMs) : 0);
        const duringReload = running ? Math.max(0, this._wallNow() - credentials.savedAtWallMs) : 0;
        this._state = frozenState({ ...previous, revision: previous.revision + 1,
          elapsedAtAnchorMs: atSave + duringReload, anchorServerMs: this._hostNow() });
        this._hostReady = true;
        this._status = "connected";
        this._error = null;
        this._hostRestore = null;
        this._setExpiry();
        this._emit();
      } catch (error) {
        if (epoch === this._epoch) {
          this._disposePeer();
          this._error = peerError(error);
          if (this._error.code === "SIGNALING_UNAVAILABLE") {
            this._status = "reconnecting";
            this._scheduleReconnect();
          } else {
            this._hostRestore = null;
            this._status = error.code === "EXPIRED" ? "expired" : "unavailable";
          }
          this._emit();
        }
        throw error;
      }
    }

    async command(type, extra = {}) {
      if (this._expireHostIfNeeded()) throw new SyncError("This session has expired. Create a new session.", "EXPIRED", 404);
      if (this._role !== "host" || !this._hostToken || !this._hostReady || !this._state) throw new SyncError("Only the timekeeper can control this session.", "READ_ONLY");
      if (this._pending) throw new SyncError("Wait for the current operation to finish.", "BUSY");
      if (this._state.invitation) throw new SyncError("A pairing invitation cannot control a timer.", "READ_ONLY");
      if (!["start", "pause", "reset", "adjust", "set-preset", ...Transfer.actions].includes(type)) throw new SyncError("Unknown session action.", "INVALID_ACTION");
      if (type === "start" && this._state.status === "running") throw new SyncError("The timer is already running.", "INVALID_ACTION");
      if (type === "pause" && this._state.status !== "running") throw new SyncError("Only a running timer can be paused.", "INVALID_ACTION");
      if (type === "adjust") {
        if (this._state.status !== "paused") throw new SyncError("Pause before adjusting the timer.", "INVALID_ACTION");
        Transfer.adjustedElapsed(this._state.elapsedAtAnchorMs, extra.seconds);
      }
      if (type === "set-preset" && !this._presetValid(extra.preset)) throw new SyncError("Use a valid preset with increasing bell times.", "INVALID_PRESET");
      if (type === "set-preset" && extra.presets !== undefined && !Transfer.validPresets(extra.presets, extra.preset, p => this._presetValid(p))) throw new SyncError("Invalid session presets.", "INVALID_PRESET");
      this._pending = true;
      this._emit();
      try {
        const next = { ...this._state, revision: this._state.revision + 1 };
        Transfer.apply(next, type, extra.target);
        const now = this._hostNow();
        if (type === "start") { next.status = "running"; next.anchorServerMs = now; }
        if (type === "pause") { next.elapsedAtAnchorMs = this._elapsed(); next.anchorServerMs = now; next.status = "paused"; }
        if (type === "adjust") {
          next.elapsedAtAnchorMs = Transfer.adjustedElapsed(next.elapsedAtAnchorMs, extra.seconds);
          next.anchorServerMs = now;
          next.runId = this._randomHex();
        }
        if (type === "reset" || type === "set-preset") {
          // Publish the new preset and its reset together in one revision.
          next.status = "ready"; next.elapsedAtAnchorMs = 0; next.anchorServerMs = now; next.runId = this._randomHex();
          if (type === "set-preset") {
            next.preset = extra.preset;
            next.presets = extra.presets ?? Transfer.withActivePreset(next.presets, next.preset);
          }
        }
        this._state = frozenState(next);
        this._broadcastState();
      } finally { this._pending = false; this._emit(); }
      return this.getView();
    }

    async end() {
      if (this._expireHostIfNeeded()) throw new SyncError("This session has expired. Create a new session.", "EXPIRED", 404);
      if (this._role !== "host" || !this._hostReady) throw new SyncError("Only the timekeeper can end this session.", "READ_ONLY");
      if (this._pending) throw new SyncError("Wait for the current operation to finish.", "BUSY");
      const epoch = this._epoch;
      this._pending = true;
      this._emit();
      this._broadcastEnded();
      try {
        // Let WebRTC enqueue/deliver the terminal notice before destroy closes
        // the channels; a disconnected viewer cannot receive an end notice.
        await this._delay(this._endDelayMs);
        this._assertCurrent(epoch);
        this.leave();
      } finally { if (epoch === this._epoch) { this._pending = false; this._emit(); } }
      return this.getView();
    }

    leave() {
      this._clear();
      this._emit();
      return this.getView();
    }
  }

  return Object.freeze({ SessionClient, PROTOCOL, PEER_ID_PREFIX: PREFIX });
});
