/* Small browser helpers shared by the app and deterministic regression tests. */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.PresentationTimerBrowser = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function readStoredJson(storage, key) {
    try {
      const raw = storage.getItem(key);
      return raw === null ? null : JSON.parse(raw);
    } catch (_) { return null; }
  }

  // Tab storage handles reloads. This bookmark can also survive a closed tab.
  // A browser lock prevents a second tab from restoring a live timekeeper.
  function recentSession(storage, locks, scope) {
    const key = "presentation-timer.recent-session.v1:" + scope;
    let held = null;
    function release() {
      held?.release();
      held = null;
    }
    function nameFor(saved) { return key + ":" + saved.sessionId + ":" + saved.role; }
    function owns(saved) { return held?.acquired === true && held.name === nameFor(saved); }
    function claim(saved) {
      if (!locks) return Promise.resolve(true);
      const name = nameFor(saved);
      if (held?.name === name) return held.ready;
      release();
      const entry = { name, acquired: false, release: null, ready: null };
      const lifetime = new Promise(resolve => { entry.release = resolve; });
      held = entry;
      entry.ready = new Promise(resolve => {
        locks.request(name, { ifAvailable: true }, lock => {
          const acquired = Boolean(lock) && held === entry;
          entry.acquired = acquired;
          resolve(acquired);
          return acquired ? lifetime : undefined;
        }).catch(() => resolve(false));
      });
      return entry.ready;
    }
    function read(storageKey = key) {
      try {
        const saved = readStoredJson(storage(), storageKey);
        if (saved?.expiresAt > Date.now() && /^[0-9]{6}$/.test(saved.code) && /^[a-f0-9]{32}$/.test(saved.sessionId)
            && typeof saved.baseUrl === "string" && ["peer", "relay"].includes(saved.transport)
            && ((saved.role === "host" && typeof saved.hostToken === "string" && saved.hostToken)
                || (saved.role === "viewer" && !saved.hostToken))) return saved;
        if (saved) storage().removeItem(storageKey);
      } catch (_) { /* Browser storage can be disabled. */ }
      return null;
    }
    function save(saved) {
      try {
        const value = JSON.stringify(saved);
        if (saved.role === "host") storage().setItem(key + ":host", value);
        storage().setItem(key, value);
      } catch (_) {}
    }
    function forget(sessionId, role) {
      try {
        for (const storageKey of [key, key + ":host"]) {
          const saved = read(storageKey);
          if (saved?.sessionId === sessionId && saved.role === role) storage().removeItem(storageKey);
        }
      } catch (_) {}
    }
    async function forgetIfAvailable(saved) {
      const { sessionId, role } = saved;
      if (!locks || owns(saved)) { forget(sessionId, role); return true; }
      try {
        // A denied claim can outlive the tab that held the lock. Recheck with
        // a short cleanup lock without changing this manager's current claim.
        return await locks.request(nameFor(saved), { ifAvailable: true }, lock => {
          if (!lock) return false;
          forget(sessionId, role);
          return true;
        });
      } catch (_) { return false; }
    }
    return { read, readHost: () => read(key + ":host"), claim, owns, release, save, forget, forgetIfAvailable };
  }

  async function detectTransport({ baseUrl = "", requested, protocol, hostname, href, fetchImpl, timeoutMs = 2500 }) {
    if (baseUrl || requested === "relay") return "relay";
    if (requested === "peer" || protocol === "file:" || /(?:^|\.)github\.io$/.test(hostname)) return "peer";
    const controller = new AbortController();
    let timeout;
    try {
      const operation = async () => {
        const response = await fetchImpl(new URL("./api/health", href), { cache: "no-store", signal: controller.signal });
        if ([404, 405].includes(response.status)) return "peer";
        if (!response.ok) throw new Error("Connection service unavailable.");
        if (/text\/html/i.test(response.headers.get("Content-Type") || "")) return "peer";
        const health = await response.json();
        if (health?.ok === true && Number.isFinite(health.serverSentAt)) return "relay";
        throw new Error("Invalid connection service response.");
      };
      return await Promise.race([
        operation(),
        new Promise((_, reject) => {
          timeout = setTimeout(() => {
            controller.abort();
            reject(new Error("Connection check timed out."));
          }, timeoutMs);
        }),
      ]);
    } catch (_) {
      // A temporary outage must not split two devices between relay and peer.
      throw new Error("Could not check the connection. Check the network and try again.");
    } finally {
      clearTimeout(timeout);
    }
  }

  // Keep the recovery invitation separate from the live display. Ignore any
  // late completion from an abandoned attempt or a superseded session.
  function recoveryInvitations({ current, isOpen, redraw, followTimekeeper }) {
    let inviteClient = null;
    let ownerClient = null;
    let retryTimer = null;
    let retryDelay = 2000;

    function discard() {
      clearTimeout(retryTimer);
      retryTimer = null;
      retryDelay = 2000;
      const invite = inviteClient;
      ownerClient = inviteClient = null;
      if (invite) {
        invite.onChange = () => {};
        if (invite.getView().state) invite.end().catch(() => {}).finally(() => invite.leave());
        else invite.leave();
      }
    }

    function retry() {
      if (retryTimer === null) return;
      clearTimeout(retryTimer);
      retryTimer = null;
      ownerClient = null;
      redraw();
    }

    function prepare() {
      const display = current()?.getView();
      if (!display?.state || ownerClient === current()) return;
      const owner = current();
      const invite = new owner.constructor({ baseUrl: owner.baseUrl, trackPresence: true });
      ownerClient = owner;
      inviteClient = invite;
      invite.onChange = view => {
        if (owner !== current() || invite !== inviteClient) return;
        if (view.state?.destination) {
          const target = view.state.destination;
          ownerClient = inviteClient = null;
          retryDelay = 2000;
          invite.onChange = () => {};
          // Do not drop the pairing acknowledgement.
          followTimekeeper(target).finally(() => invite.leave());
        } else {
          redraw();
        }
      };
      invite.create(display.state.preset, { invitation: true,
        handoverPresets: display.state.presets,
        clock: { status: display.state.status, elapsedMs: display.elapsedMs } })
        .catch(error => {
          if (owner !== current() || invite !== inviteClient) return;
          inviteClient = null;
          invite.onChange = () => {};
          invite.leave();
          if (!isOpen()) {
            discard();
            return;
          }
          const temporary = ["NETWORK_ERROR", "TIMEOUT", "CONNECTION_TIMEOUT", "SIGNALING_UNAVAILABLE", "CODE_IN_USE"].includes(error.code)
            || error.status === 408 || error.status === 429 || error.status >= 500;
          if (temporary) {
            const delay = error.status === 429 ? Math.max(4000, retryDelay) : retryDelay;
            retryDelay = Math.min(30000, delay * 2);
            retryTimer = setTimeout(retry, delay);
          }
          redraw();
        });
    }

    return {
      prepare, retry, discard,
      get invite() { return inviteClient; },
      get owner() { return ownerClient; },
      get retrying() { return retryTimer !== null; },
    };
  }

  return Object.freeze({ readStoredJson, detectTransport, recentSession, recoveryInvitations });
});
