/* Small browser helpers shared by the app and deterministic regression tests. */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.PresentationTimerBrowser = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function readStoredJson(storage, key, previousKeys = []) {
    for (const candidate of [key, ...previousKeys]) {
      let raw, value;
      try {
        raw = storage.getItem(candidate);
        if (raw === null) continue;
        value = JSON.parse(raw);
      } catch (_) { continue; }
      if (candidate !== key) {
        try {
          storage.setItem(key, raw);
          storage.removeItem(candidate);
        } catch (_) { /* Keep the previous value if persistence is unavailable. */ }
      }
      return value;
    }
    return null;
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

  return Object.freeze({ readStoredJson, detectTransport });
});
