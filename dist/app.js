(function () {
  "use strict";

  const { DEFAULT_PRESETS, parseTime, formatTime, validatePreset, getPhase, getTimeline, Timer } = window.PresentationTimerCore;
  const { readStoredJson, detectTransport } = window.PresentationTimerBrowser;
  const STORAGE_KEY = "presentation-timer.settings.v1";
  const AUDIO_PROFILE = "recorded-desk-bell-v1";
  const $ = (id) => document.getElementById(id);
  let storageAvailable = true;
  const defaults = () => DEFAULT_PRESETS.map((preset) => ({ ...preset }));

  function readPreferences() {
    let saved = null;
    // Preserve existing browser preferences through the product rename.
    try { saved = readStoredJson(localStorage, STORAGE_KEY, ["stage-timer.settings.v1"]); }
    catch (_) { storageAvailable = false; }
    const presets = defaults();
    if (saved && Array.isArray(saved.presets) && saved.presets.length === 3) {
      saved.presets.forEach((preset, index) => {
        if (validatePreset(preset).valid) presets[index] = { ...preset, id: DEFAULT_PRESETS[index].id, name: preset.name.trim() };
      });
    }
    const savedVolume = typeof saved?.volume === "number" && Number.isFinite(saved.volume)
      ? Math.max(0, Math.min(1, saved.volume)) : 1;
    // Raise the previous default once; preserve deliberate muting and other
    // saved levels, including 65% selected after this sound update.
    const volume = saved?.audioProfile !== AUDIO_PROFILE && savedVolume === 0.65 ? 1 : savedVolume;
    return {
      presets,
      selectedIndex: Number.isInteger(saved?.selectedIndex) && saved.selectedIndex >= 0 && saved.selectedIndex < 3 ? saved.selectedIndex : 1,
      autoBells: typeof saved?.autoBells === "boolean" ? saved.autoBells : true,
      volume,
      audioProfile: AUDIO_PROFILE,
    };
  }

  const preferences = readPreferences();
  const timer = new Timer(preferences.presets[preferences.selectedIndex]);
  const bell = new window.PresentationTimerBell({ volume: preferences.volume });
  const fields = { name: $("preset-name"), warning: $("warning-input"), talkEnd: $("talk-input"), sessionEnd: $("qa-input") };
  const secondFields = { warning: $("warning-seconds"), talkEnd: $("talk-seconds"), sessionEnd: $("qa-seconds") };
  const tabs = [...document.querySelectorAll(".preset-tab")];
  const timelineDurations = [$("timeline-reminder-duration"), $("timeline-talk-duration"), $("timeline-qa-duration")];
  const LOCAL_RUN_KEY = "presentation-timer.local-run.v1";
  let localTimerStarted = false;
  let localRunSignature = "";
  let audioNeedsGesture = false;
  let localRunSuspended = false;
  let presenterSeen = false;
  let lastQrLink = "";
  let lastPhase = null;
  let lastEditingBlocked = null;
  let toastTimeout;
  let bellFlashTimeout;
  let audioWarningShown = false;
  let audioEpoch = 0;
  let deferredBellPointer = null;
  let wakeLock = null;
  let wakePending = false;
  let wakeWanted = false;
  let wakeGeneration = 0;
  let fitFrame = null;
  let layoutSignature = "";
  const RELAY_URL_KEY = "presentation-timer.relay-url.v1";
  const ACTIVE_SESSION_KEY = "presentation-timer.active-session.v1";
  const TERMINAL_SYNC_STATUSES = new Set(["expired", "unauthorized", "unavailable", "replaced"]);
  let syncClient = null;
  let syncIntent = null;
  let syncOperation = false;
  let syncCueRun = null;
  let syncCueCount = 0;
  let automaticBellHolds = 0;
  let remotePresetSignature = "";
  let viewerDisplayReady = false;
  let syncDialogAutoClose = false;
  let syncDialogCloseTimer = null;
  let syncTransport = "relay";
  let detectedTransport = null;
  let lastSyncRender = "";
  let lastSessionSnapshot = "";
  let lastPaintSignature = "";
  let lastTimelinePreset = "";
  let lastTimelinePosition = "";
  let lastTimelineLabel = "";
  let lastTimelineAvailable = null;

  const sharedView = () => syncClient?.code ? syncClient.getView() : null;
  const isViewer = () => Boolean(syncClient && syncIntent === "viewer");
  const isRunning = () => {
    const view = sharedView();
    return view ? view.running && !TERMINAL_SYNC_STATUSES.has(view.connectionStatus) : timer.running;
  };

  function restoreLocalRun() {
    try {
      const saved = readStoredJson(sessionStorage, LOCAL_RUN_KEY);
      if (!saved || JSON.stringify(saved.preset) !== JSON.stringify(timer.preset) || !Number.isFinite(saved.savedAt)) return;
      const elapsedMs = saved.elapsedMs + (saved.running ? Math.max(0, Date.now() - saved.savedAt) : 0);
      // A reload restores the current phase without replaying elapsed bells.
      timer.restore({ ...saved, elapsedMs });
      localTimerStarted = true;
      audioNeedsGesture = timer.running;
    } catch (_) { /* A missing or invalid snapshot leaves the timer ready. */ }
  }

  function rememberLocalRun(state, force = false) {
    if (localRunSuspended || sharedView()?.state) return;
    const started = localTimerStarted || state.running || state.elapsedMs > 0;
    const signature = JSON.stringify([started, state.running, state.phase, timer.preset]);
    if (!force && signature === localRunSignature) return;
    localRunSignature = signature;
    try {
      if (started) sessionStorage.setItem(LOCAL_RUN_KEY, JSON.stringify({
        elapsedMs: state.elapsedMs, running: state.running, savedAt: Date.now(), preset: timer.preset,
      }));
      else sessionStorage.removeItem(LOCAL_RUN_KEY);
    } catch (_) { /* The timer can still run when storage is disabled. */ }
  }

  function clearLocalRun() {
    timer.reset();
    localTimerStarted = false;
    localRunSignature = "";
    try { sessionStorage.removeItem(LOCAL_RUN_KEY); } catch (_) {}
  }

  function showAudioRecovery() {
    $("enable-bell-button").hidden = !audioNeedsGesture || isViewer() || !isRunning()
      || !preferences.autoBells || preferences.volume === 0;
  }

  function enableBellSound() {
    return bell.unlock().then((ready) => {
      audioNeedsGesture = !ready;
      showAudioRecovery();
      return ready;
    });
  }

  function currentState() {
    const view = sharedView();
    if (!view?.state) return timer.tick();
    const state = view.state;
    const ended = TERMINAL_SYNC_STATUSES.has(view.connectionStatus);
    const passed = [state.preset.warning, state.preset.talkEnd, state.preset.sessionEnd].filter((time) => view.elapsedMs >= time * 1000).length;
    if (syncCueRun !== state.runId) {
      syncCueRun = state.runId;
      syncCueCount = state.status === "ready" ? 0 : passed;
    }
    const bellNumber = passed > syncCueCount && view.running && !isViewer() && !ended && automaticBellHolds === 0 ? passed : null;
    syncCueCount = Math.max(syncCueCount, passed);
    return { elapsedMs: view.elapsedMs, running: view.running && !ended, ...getPhase(view.elapsedMs, state.preset), bell: bellNumber };
  }

  function controlBlocked(view = sharedView()) {
    return isViewer() || syncOperation || Boolean(view && (view.pending || !view.connected || !view.state));
  }

  function prettyCode(code) { return /^\d{6}$/.test(code || "") ? `${code.slice(0, 3)} ${code.slice(3)}` : code || ""; }

  function sessionStatus(view) {
    if (view?.pending) return "Connecting…";
    if (view?.connectionStatus === "connected" && view.role === "viewer" && view.timekeeperOnline === false) return "Timekeeper offline";
    if (view?.connectionStatus === "connected" && view.role === "host" && view.presenterOnline === false && view.presenterJoined) return "Presenter offline";
    if (view?.connectionStatus === "connected" && view.role === "host" && view.presenterOnline === true) return "Presenter connected";
    if (view?.connectionStatus === "connected") {
      if (syncTransport === "peer" && view.role === "host" && Number.isInteger(view.viewerCount)) {
        if (view.viewerCount === 0) return presenterSeen ? "Presenter offline" : "Waiting for presenter";
        return view.viewerCount === 1 ? "Presenter connected" : `${view.viewerCount} presenters connected`;
      }
      if (view.role === "host" && view.presenterJoined === false) return "Waiting for presenter";
      return "Connected";
    }
    if (view?.connectionStatus === "expired") return "Session ended";
    if (view?.connectionStatus === "replaced") return "Session changed";
    if (view?.connectionStatus === "unauthorized") return "Access unavailable";
    if (view?.connectionStatus === "unavailable") return "Connection unavailable";
    if (!view?.state) return "Connecting…";
    return "Reconnecting…";
  }

  function displayLink(view = sharedView()) {
    if (!window.PresentationTimerSync.isValidSessionId(view?.state?.sessionId)) return "";
    const url = new URL(window.location.href);
    url.search = "";
    url.hash = "";
    url.searchParams.set("room", syncClient.code);
    url.searchParams.set("session", view.state.sessionId);
    url.searchParams.set("transport", syncTransport);
    if (syncClient.baseUrl) url.searchParams.set("server", syncClient.baseUrl);
    return url.href;
  }

  function renderDisplayQr(link) {
    if (link === lastQrLink) return;
    lastQrLink = link;
    const canvas = $("display-link-qr");
    canvas.hidden = true;
    if (!link || typeof window.qrcode !== "function") return;
    try {
      const qr = window.qrcode(0, "M");
      qr.addData(link);
      qr.make();
      const modules = qr.getModuleCount();
      const scale = 4;
      canvas.width = canvas.height = (modules + 8) * scale;
      const context = canvas.getContext("2d");
      if (!context) return;
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = "#000";
      for (let row = 0; row < modules; row++) {
        for (let column = 0; column < modules; column++) {
          if (qr.isDark(row, column)) context.fillRect((column + 4) * scale, (row + 4) * scale, scale, scale);
        }
      }
      canvas.hidden = false;
    } catch (_) { /* The text link and code remain available. */ }
  }

  function renderSync(view = sharedView()) {
    if (view?.viewerCount > 0 || view?.presenterJoined === true) presenterSeen = true;
    const signature = JSON.stringify([syncClient?.code, syncClient?.baseUrl, syncTransport, syncIntent, syncOperation,
      view?.connected, view?.pending, view?.connectionStatus, view?.state?.sessionId, view?.viewerCount, view?.presenterJoined, view?.presenterOnline, view?.timekeeperOnline, isViewer()]);
    if (signature === lastSyncRender) return;
    lastSyncRender = signature;
    const active = Boolean(view);
    const terminal = TERMINAL_SYNC_STATUSES.has(view?.connectionStatus);
    $("sync-setup").hidden = active;
    $("sync-connected").hidden = !active;
    $("sync-overlay-status").hidden = !active || !view.state || terminal
      || (view.connectionStatus === "connected" && view.timekeeperOnline !== false);
    $("continue-local-button").hidden = !active || isViewer() || !view.state || !terminal && view.connected;
    $("continue-local-button").disabled = syncOperation || Boolean(view?.pending);
    const presence = $("presenter-status");
    const presenterOnline = view?.viewerCount > 0 || view?.presenterOnline === true;
    const presenceKnown = view?.role === "host" && view.connectionStatus === "connected"
      && (Number.isInteger(view.viewerCount) || typeof view.presenterOnline === "boolean");
    presence.hidden = !presenceKnown;
    presence.dataset.online = String(presenterOnline);
    text(presence, presenterOnline ? "Presenter online" : "Presenter offline");
    document.body.classList.toggle("shared-viewer", isViewer());
    text($("sync-button-label"), active ? prettyCode(syncClient.code) : "Connect");
    text($("exit-speaker-label"), isViewer() ? "Connection" : "Exit display");
    $("sync-button").dataset.connected = String(Boolean(view?.connected));
    $("sync-button").classList.toggle("reconnecting", Boolean(active && view.connectionStatus !== "connected"));
    $("sync-button").setAttribute("aria-label", active ? `Connection ${prettyCode(syncClient.code)}${presenceKnown ? `, ${presence.textContent}` : ""}` : "Connect displays");
    $("create-session-button").disabled = syncOperation;
    $("join-session-button").disabled = syncOperation;
    text($("create-session-button"), syncOperation && syncIntent === "host" ? "Connecting…" : "Create session");
    if (!active) { renderDisplayQr(""); return; }
    const status = sessionStatus(view);
    text($("connected-code"), prettyCode(syncClient.code));
    text($("connected-role-caption"), isViewer() ? "PRESENTER" : "TIMEKEEPER");
    text($("connected-state"), status);
    text($("sync-overlay-status"), view.timekeeperOnline === false ? "Timekeeper offline · last known timing" : status);
    $("host-share-panel").hidden = isViewer() || !view.state || terminal;
    text($("leave-session-button"), isViewer() ? "Leave" : terminal || (!view.state && !view.pending) ? "Disconnect" : "End session");
    $("leave-session-button").disabled = syncOperation || (!isViewer() && view.pending);
    const link = $("host-share-panel").hidden ? "" : displayLink(view);
    $("display-link-input").value = link;
    renderDisplayQr(link);
  }

  function rememberSession() {
    if (!syncClient?.code) return;
    const credentials = syncClient.exportCredentials();
    if (syncIntent === "host" && !credentials.hostToken) return;
    const snapshot = JSON.stringify({ ...credentials, role: syncIntent, transport: syncTransport });
    if (snapshot === lastSessionSnapshot) return;
    try { sessionStorage.setItem(ACTIVE_SESSION_KEY, snapshot); lastSessionSnapshot = snapshot; }
    catch (_) { /* Joining remains usable without persistent browser storage. */ }
  }

  function cancelSyncDialogClose(disarm = false) {
    if (syncDialogCloseTimer !== null) clearTimeout(syncDialogCloseTimer);
    syncDialogCloseTimer = null;
    if (disarm) syncDialogAutoClose = false;
  }

  function syncConnectionReady(view) {
    return Boolean(view?.state && view.connected && !view.pending && view.connectionStatus === "connected"
      && view.timekeeperOnline !== false
      && (syncIntent !== "host" || (syncTransport === "peer" ? view.viewerCount > 0 : (view.presenterOnline ?? view.presenterJoined) === true)));
  }

  function updateSyncDialogClose(view) {
    if (!syncDialogAutoClose) return;
    if (TERMINAL_SYNC_STATUSES.has(view?.connectionStatus)) {
      cancelSyncDialogClose(true);
      return;
    }
    if (!syncConnectionReady(view)) {
      cancelSyncDialogClose();
      return;
    }
    text($("sync-error"), "");
    const dialog = $("sync-dialog");
    if (!dialog.open) {
      cancelSyncDialogClose(true);
      return;
    }
    if (syncDialogCloseTimer !== null) return;
    const client = syncClient;
    const sessionId = view.state.sessionId;
    const timeout = setTimeout(() => {
      if (syncDialogCloseTimer !== timeout) return;
      syncDialogCloseTimer = null;
      const current = sharedView();
      if (!syncDialogAutoClose || syncClient !== client || current?.state?.sessionId !== sessionId) return;
      if (!syncConnectionReady(current)) {
        updateSyncDialogClose(current);
        return;
      }
      cancelSyncDialogClose(true);
      dialog.close();
    }, 500);
    syncDialogCloseTimer = timeout;
  }

  function onSessionChange(view) {
    if (view.state && !TERMINAL_SYNC_STATUSES.has(view.connectionStatus)) {
      if (localRunSuspended && !view.pending) {
        clearLocalRun();
        localRunSuspended = false;
        stopBells();
      }
      if (syncCueRun !== null && syncCueRun !== view.state.runId) stopBells();
      const signature = JSON.stringify(view.state.preset);
      if (signature !== remotePresetSignature) {
        remotePresetSignature = signature;
        // A Presenter renders the shared preset directly. Keep its own saved
        // presets and selection intact for when it leaves the session.
        if (!isViewer()) {
          const index = preferences.presets.findIndex((preset) => preset.id === view.state.preset.id);
          if (index >= 0) preferences.selectedIndex = index;
          preferences.presets[preferences.selectedIndex] = { ...view.state.preset };
          timer.setPreset(view.state.preset);
          localTimerStarted = false;
          populateForm();
          savePreferences();
        }
      }
      rememberSession();
      // Preserve the exact session in viewer URLs as well as tab storage.
      // Reloading an old six-digit code must never select a new session.
      if (isViewer() && !TERMINAL_SYNC_STATUSES.has(view.connectionStatus)) {
        const link = displayLink(view);
        if (link && link !== window.location.href) window.history.replaceState(null, "", link);
      } else if (syncIntent === "host" && !TERMINAL_SYNC_STATUSES.has(view.connectionStatus)) {
        // A host created from an outdated display link must reload as a host.
        const url = new URL(window.location.href);
        if (url.searchParams.has("room") || url.searchParams.has("session")) {
          for (const key of ["room", "session", "server", "transport"]) url.searchParams.delete(key);
          window.history.replaceState(null, "", url);
        }
      }
      // A first join can fail briefly and recover through polling. Enter the
      // display when valid state actually arrives, including after that retry.
      if (isViewer() && !viewerDisplayReady) {
        viewerDisplayReady = true;
        stopBells();
        text($("sync-error"), "");
        setSpeakerView(true);
      }
    }
    if (TERMINAL_SYNC_STATUSES.has(view.connectionStatus)) stopBells();
    updateWakeLock();
    paint(currentState());
  }

  function openSyncDialog() {
    const dialog = $("sync-dialog");
    const view = sharedView();
    renderSync(view);
    if (!dialog.open) {
      cancelSyncDialogClose(true);
      // A waiting dialog should close when pairing completes, including after
      // a reload or reopening. An already connected dialog stays available.
      syncDialogAutoClose = Boolean(syncIntent && !TERMINAL_SYNC_STATUSES.has(view?.connectionStatus)
        && !syncConnectionReady(view));
      dialog.showModal();
    }
  }

  async function selectTransport(baseUrl, requested) {
    if (baseUrl || requested === "relay") return "relay";
    if (requested === "peer") return "peer";
    if (detectedTransport) return detectedTransport;
    detectedTransport = await detectTransport({
      baseUrl, requested, protocol: window.location.protocol, hostname: window.location.hostname,
      href: window.location.href, fetchImpl: window.fetch.bind(window),
    });
    return detectedTransport;
  }

  function makeSyncClient(baseUrl, role, transport) {
    syncClient?.leave();
    syncIntent = role;
    syncTransport = transport;
    presenterSeen = false;
    syncCueRun = null;
    syncCueCount = 0;
    remotePresetSignature = "";
    viewerDisplayReady = false;
    const Client = transport === "peer" ? window.PresentationTimerPeer?.SessionClient : window.PresentationTimerSync.SessionClient;
    if (!Client) throw new Error("Connection service unavailable. Reload this page.");
    syncClient = new Client({ baseUrl, onChange: onSessionChange, trackPresence: true });
    if (role === "viewer") setSpeakerView(true);
  }

  async function connectSession(role, code, restored = null, requestedTransport = null, sessionId = undefined) {
    if (syncOperation) return;
    text($("sync-error"), "");
    if (!restored && role === "viewer") {
      try { code = window.PresentationTimerSync.normalizeCode(code); }
      catch (error) { text($("sync-error"), error.message); return; }
    }
    if (!restored && role === "host" && !(await applyDraft(false))) return;
    syncOperation = true;
    syncIntent = role;
    cancelSyncDialogClose(true);
    syncDialogAutoClose = !restored || role === "viewer";
    try {
      const baseUrl = restored?.baseUrl ?? $("sync-server-input").value.trim();
      renderSync();
      const transport = await selectTransport(baseUrl, restored?.transport || requestedTransport || new URL(window.location.href).searchParams.get("transport"));
      makeSyncClient(baseUrl, role, transport);
      localRunSuspended = true;
      renderSync();
      if (restored) await syncClient.restore(restored);
      else if (role === "host") await syncClient.create(preferences.presets[preferences.selectedIndex]);
      else await syncClient.join(code, { sessionId });
      rememberSession();
      if (!restored && role === "host") {
        try { localStorage.setItem(RELAY_URL_KEY, JSON.stringify(baseUrl)); } catch (_) {}
      }
    } catch (error) {
      localRunSuspended = false;
      if (!restored && !sharedView()?.state && localTimerStarted) {
        syncClient?.leave();
        syncClient = null;
        syncIntent = null;
        setSpeakerView(false);
      }
      const hint = error.code === "CONNECTION_TIMEOUT" && syncTransport === "peer"
        ? " If the code is correct, try a different network or an HTTPS relay." : "";
      text($("sync-error"), (error.message || "Could not connect. Please try again.") + hint);
      if (!syncClient?.code) {
        cancelSyncDialogClose(true);
        syncClient?.leave();
        syncClient = null;
        syncIntent = null;
        setSpeakerView(false);
      }
      openSyncDialog();
    } finally {
      syncOperation = false;
      renderSync();
      paint(currentState());
    }
  }

  function leaveSession(continueLocally = false) {
    const previous = continueLocally ? sharedView() : null;
    cancelSyncDialogClose(true);
    const old = syncClient;
    syncClient = null;
    syncIntent = null;
    old?.leave();
    syncCueRun = null;
    remotePresetSignature = "";
    viewerDisplayReady = false;
    stopBells();
    localRunSuspended = false;
    clearLocalRun();
    timer.setPreset(preferences.presets[preferences.selectedIndex]);
    if (previous?.state && previous.state.status !== "ready") {
      timer.restore({ elapsedMs: previous.elapsedMs, running: previous.state.status === "running" });
      localTimerStarted = true;
      notify("Continuing on this device. Reconnect the presenter display before sharing again.");
    }
    try { sessionStorage.removeItem(ACTIVE_SESSION_KEY); } catch (_) {}
    lastSessionSnapshot = "";
    const url = new URL(window.location.href);
    url.searchParams.delete("room");
    url.searchParams.delete("session");
    url.searchParams.delete("server");
    url.searchParams.delete("transport");
    window.history.replaceState(null, "", url);
    $("sync-dialog").close();
    text($("sync-error"), "");
    setSpeakerView(false);
    populateForm();
    renderSync();
    paint(currentState());
  }

  async function bootstrapSession() {
    const url = new URL(window.location.href);
    const code = url.searchParams.get("room");
    const defaultRelay = document.querySelector('meta[name="presentation-timer-relay"]')?.getAttribute("content")?.trim() || "";
    let savedRelay;
    try { savedRelay = readStoredJson(localStorage, RELAY_URL_KEY); } catch (_) {}
    $("sync-server-input").value = typeof savedRelay === "string" ? savedRelay : defaultRelay || $("sync-server-input").value;
    if (code) {
      $("sync-server-input").value = url.searchParams.get("server") || "";
      const sessionId = url.searchParams.get("session");
      if (!window.PresentationTimerSync.isValidSessionId(sessionId)) {
        text($("sync-error"), "This display link is incomplete or from an older version. Ask the timekeeper for a new link, or enter the current six-digit code.");
        openSyncDialog();
        return;
      }
      $("join-code-input").value = code;
      await connectSession("viewer", code, null, url.searchParams.get("transport"), sessionId);
      return;
    }
    let saved;
    try { saved = readStoredJson(sessionStorage, ACTIVE_SESSION_KEY, ["stage-timer.active-session.v1"]); } catch (_) {}
    if (saved?.code && typeof saved.baseUrl === "string") {
      $("sync-server-input").value = saved.baseUrl;
      if (saved.hostToken) audioNeedsGesture = true;
      await connectSession(saved.hostToken ? "host" : "viewer", saved.code, saved);
    }
  }

  function fitTimelineLabels() {
    // Measure hidden labels too, so they return when their segment is wider.
    const fits = timelineDurations.map((label) =>
      label.getBoundingClientRect().width + 12 <= label.parentElement.getBoundingClientRect().width);
    timelineDurations.forEach((label, index) => label.classList.toggle("timeline-duration-hidden", !fits[index]));
  }

  // Fit the actual text to the available display, including long times.
  function fitDisplay() {
    fitFrame = null;
    fitTimelineLabels();
    const face = $("timer-face");
    const width = face.clientWidth;
    const height = face.clientHeight;
    if (!width || !height) return;
    const faceStyle = getComputedStyle(face);
    const innerHeight = height - parseFloat(faceStyle.paddingTop) - parseFloat(faceStyle.paddingBottom);
    const heading = $("phase-heading");
    let stageSize = Math.max(22, Math.min(width * 0.085, innerHeight * 0.18, 150));
    heading.style.fontSize = `${Math.floor(stageSize)}px`;
    const headingWidth = heading.getBoundingClientRect().width;
    if (headingWidth > width - 12) {
      stageSize *= (width - 12) / headingWidth;
      heading.style.fontSize = `${Math.floor(stageSize)}px`;
    }
    // Reserve this row in every state: Pause must never move or shrink the clock.
    face.style.setProperty("--pause-size", `${Math.max(22, Math.min(48, Math.round(stageSize * 0.4)))}px`);
    face.style.setProperty("--pause-gap", `${Math.max(6, Math.min(10, Math.round(stageSize * 0.08)))}px`);
    const display = $("countdown");
    display.style.fontSize = "100px";
    const referenceWidth = display.getBoundingClientRect().width;
    const referenceHeight = display.getBoundingClientRect().height;
    const displayStyle = getComputedStyle(display);
    const margins = parseFloat(displayStyle.marginTop) + parseFloat(displayStyle.marginBottom);
    const availableHeight = innerHeight - heading.parentElement.getBoundingClientRect().height - margins - 8;
    const size = Math.floor(Math.min((width - 8) / referenceWidth * 100, availableHeight / referenceHeight * 100));
    display.style.fontSize = `${Math.max(32, size)}px`;
  }

  function scheduleDisplayFit() {
    if (fitFrame === null) fitFrame = requestAnimationFrame(fitDisplay);
  }

  function text(element, value) {
    if (element.textContent !== value) element.textContent = value;
  }

  function notify(message) {
    clearTimeout(toastTimeout);
    const dialog = [...document.querySelectorAll("dialog[open]")].at(-1);
    (dialog || document.body).append($("toast"));
    text($("toast"), message);
    $("toast").hidden = false;
    if (dialog) $("toast").scrollIntoView({ block: "nearest" });
    toastTimeout = setTimeout(() => { $("toast").hidden = true; }, 3800);
  }

  function savePreferences() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
      storageAvailable = true;
    } catch (_) {
      storageAvailable = false;
    }

  }

  function durationLabel(seconds) {
    const minutes = Math.floor(seconds / 60);
    const remainder = seconds % 60;
    return remainder ? `${minutes}m ${remainder}s` : `${minutes} min`;
  }

  function tabDuration(preset) {
    const qa = preset.sessionEnd - preset.talkEnd;
    return preset.talkEnd % 60 === 0 && qa % 60 === 0
      ? `${preset.talkEnd / 60} + ${qa / 60} min`
      : `${formatTime(preset.talkEnd)} + ${formatTime(qa)}`;
  }

  function inputSeconds(key) {
    const minutes = fields[key].value.trim();
    const seconds = secondFields[key].value.trim();
    if (!/^\d{1,3}$/.test(minutes) || !/^\d{1,2}$/.test(seconds)) return null;
    return parseTime(`${minutes}:${seconds.padStart(2, "0")}`);
  }

  function draft() {
    return {
      id: preferences.presets[preferences.selectedIndex].id,
      name: fields.name.value.trim(),
      warning: inputSeconds("warning"),
      talkEnd: inputSeconds("talkEnd"),
      sessionEnd: inputSeconds("sessionEnd"),
    };
  }

  function isDirty() {
    const current = preferences.presets[preferences.selectedIndex];
    const edited = draft();
    return Object.keys(fields).some((key) => current[key] !== edited[key]);
  }

  function showErrors(errors = {}) {
    Object.entries(fields).forEach(([key, field]) => {
      const error = errors[key] || "";
      text($(`${key}-error`), error);
      field.setAttribute("aria-invalid", error ? "true" : "false");
      secondFields[key]?.setAttribute("aria-invalid", error ? "true" : "false");
    });
  }

  function updateDraftSummary() {
    $("save-preset-button").disabled = !isDirty();
  }

  function renderPresets() {
    preferences.presets.forEach((preset, index) => {
      const tab = tabs[index];
      const selected = index === preferences.selectedIndex;
      tab.classList.toggle("selected", selected);
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      tab.title = `${preset.name}: ${durationLabel(preset.talkEnd)} talk, ${durationLabel(preset.sessionEnd - preset.talkEnd)} Q&A`;
      text(tab.querySelector(".preset-tab-name"), preset.name);
      text(tab.querySelector(".preset-tab-duration"), tabDuration(preset));
    });
    $("preset-editor").setAttribute("aria-label", preferences.presets[preferences.selectedIndex].name);
  }

  function populateForm() {
    const preset = preferences.presets[preferences.selectedIndex];
    fields.name.value = preset.name;
    Object.keys(secondFields).forEach((key) => {
      fields[key].value = String(Math.floor(preset[key] / 60)).padStart(2, "0");
      secondFields[key].value = String(preset[key] % 60).padStart(2, "0");
    });
    showErrors();
    updateDraftSummary();
    renderPresets();
  }

  async function applyDraft(showMessage = false) {
    if (controlBlocked()) return false;
    const edited = draft();
    const validation = validatePreset(edited);
    const errors = { ...validation.errors };
    for (const key of ["warning", "talkEnd", "sessionEnd"]) {
      if (edited[key] === null) errors[key] = "Enter valid minutes and seconds.";
    }
    showErrors(errors);
    if (Object.keys(errors).length) {
      const key = Object.keys(errors)[0];
      const seconds = secondFields[key];
      const minutesValid = /^\d{1,3}$/.test(fields[key].value.trim());
      const secondsInvalid = seconds && (!/^\d{1,2}$/.test(seconds.value.trim()) || Number(seconds.value) > 59);
      (minutesValid && secondsInvalid ? seconds : fields[key]).focus();
      return false;
    }
    const shared = sharedView();
    const current = shared?.state?.preset || preferences.presets[preferences.selectedIndex];
    const changed = Object.keys(fields).some((key) => current[key] !== edited[key]);
    if (changed) {
      if (shared) {
        try { await withQuietBells(() => syncClient.command("set-preset", { preset: edited })); }
        catch (error) { notify(error.message); return false; }
      }
      timer.setPreset(edited);
      localTimerStarted = false;
      stopBells();
      updateWakeLock();
    }
    preferences.presets[preferences.selectedIndex] = edited;
    savePreferences();
    populateForm();
    paint(currentState());
    if (showMessage && !storageAvailable) notify("Settings cannot be saved in this browser.");
    return true;
  }

  async function choosePreset(index) {
    const state = sharedView();
    if (controlBlocked()) return;
    if (index === preferences.selectedIndex) return;
    if (isDirty() && !(await applyDraft(false))) return;
    if (state) {
      try { await withQuietBells(() => syncClient.command("set-preset", { preset: preferences.presets[index] })); }
      catch (error) { notify(error.message); return; }
    }
    preferences.selectedIndex = index;
    timer.setPreset(preferences.presets[index]);
    localTimerStarted = false;
    stopBells();
    updateWakeLock();
    savePreferences();
    populateForm();
    paint(currentState());
  }

  function soundBells(count = 1, automatic = false) {
    if (isViewer()) return;
    const epoch = audioEpoch;
    clearTimeout(bellFlashTimeout);
    $("bell-button").classList.add("ringing");
    bellFlashTimeout = setTimeout(() => $("bell-button").classList.remove("ringing"), 180 + (count - 1) * window.PresentationTimerBell.STRIKE_INTERVAL_SECONDS * 1000);
    bell.ring(count, { automatic }).then((played) => {
      if (!played && epoch === audioEpoch && automatic) {
        audioNeedsGesture = true;
        showAudioRecovery();
      }
      if (played && epoch === audioEpoch && !automatic) {
        audioNeedsGesture = false;
        showAudioRecovery();
      }
      if (!played && epoch === audioEpoch && !audioWarningShown) {
        audioWarningShown = true;
        notify("Sound is unavailable. Check your browser’s audio settings.");
      }
    });
  }

  function stopBells() {
    audioEpoch += 1;
    deferredBellPointer = null;
    bell.stop();
    clearTimeout(bellFlashTimeout);
    $("bell-button").classList.remove("ringing");
  }

  async function withQuietBells(action) {
    // A command first publishes its pending state. Consume any crossed
    // milestones silently while a pause, reset, edit, or end is in flight.
    automaticBellHolds += 1;
    stopBells();
    try { return await action(); }
    finally { automaticBellHolds -= 1; }
  }

  function shouldKeepScreenAwake() {
    if (document.visibilityState !== "visible") return false;
    const view = sharedView();
    // A pending or ended shared session must not fall back to Display mode.
    if (syncClient) return Boolean(view?.state && !TERMINAL_SYNC_STATUSES.has(view.connectionStatus));
    return timer.running || document.body.classList.contains("speaker-mode");
  }

  function updateWakeLock(retry = false) {
    const wanted = shouldKeepScreenAwake();
    if (!wanted) {
      if (wakeWanted || wakeLock || wakePending) releaseWakeLock();
      return;
    }
    const newlyWanted = !wakeWanted;
    wakeWanted = true;
    // Heartbeats must not repeatedly retry a lock denied or released by the
    // browser. A foreground transition or explicit interaction may retry it.
    if (newlyWanted || retry) requestWakeLock();
  }

  async function requestWakeLock() {
    if (!("wakeLock" in navigator) || !wakeWanted || !shouldKeepScreenAwake() || wakeLock || wakePending) return;
    const generation = wakeGeneration;
    wakePending = true;
    try {
      const lock = await navigator.wakeLock.request("screen");
      if (generation !== wakeGeneration || !wakeWanted || !shouldKeepScreenAwake()) {
        await lock.release();
      } else if (!lock.released) {
        wakeLock = lock;
        lock.addEventListener("release", () => {
          if (wakeLock === lock) wakeLock = null;
        });
      }
    } catch (_) { /* Wake lock is an enhancement; the timer remains usable. */ }
    finally {
      wakePending = false;
      // The page may have hidden and returned while acquisition was pending.
      if (generation !== wakeGeneration && wakeWanted && shouldKeepScreenAwake()) requestWakeLock();
    }
  }

  function releaseWakeLock() {
    wakeWanted = false;
    wakeGeneration += 1;
    const lock = wakeLock;
    wakeLock = null;
    if (lock) lock.release().catch(() => {});
  }

  function paintTimeline(state, shared) {
    const timeline = $("timeline");
    const available = !shared || Boolean(shared.state && !TERMINAL_SYNC_STATUSES.has(shared.connectionStatus));
    if (available !== lastTimelineAvailable) {
      lastTimelineAvailable = available;
      timeline.classList.toggle("timeline-unavailable", !available);
      timeline.setAttribute("aria-hidden", String(!available));
    }
    if (!available) return;
    const preset = shared?.state?.preset || timer.preset;
    const geometry = getTimeline(state.elapsedMs, preset);
    const presetSignature = `${preset.warning}:${preset.talkEnd}:${preset.sessionEnd}`;
    const percent = (fraction) => `${(fraction * 100).toFixed(6)}%`;
    if (presetSignature !== lastTimelinePreset) {
      lastTimelinePreset = presetSignature;
      timeline.style.setProperty("--reminder-stop", percent(geometry.reminderFraction));
      timeline.style.setProperty("--talk-stop", percent(geometry.talkEndFraction));
      timeline.style.setProperty("--qa-stop", percent(geometry.sessionEndFraction));
      timeline.style.setProperty("--fade-start", percent(geometry.fadeStartFraction));
      const durations = [preset.warning, preset.talkEnd - preset.warning, preset.sessionEnd - preset.talkEnd];
      durations.forEach((seconds, index) => {
        text(timelineDurations[index], `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`);
      });
      scheduleDisplayFit();
    }
    const position = percent(geometry.positionFraction);
    if (position !== lastTimelinePosition) {
      lastTimelinePosition = position;
      timeline.style.setProperty("--position", position);
    }
    const label = `Timeline: ${formatTime(state.elapsedMs / 1000)} elapsed; reminder at ${formatTime(preset.warning)}; talk ends at ${formatTime(preset.talkEnd)}; Q&A ends at ${formatTime(preset.sessionEnd)}.`;
    if (label !== lastTimelineLabel) {
      lastTimelineLabel = label;
      timeline.setAttribute("aria-label", label);
    }
  }

  function paint(state) {
    const shared = sharedView();
    // A paused timer has started, even if it was paused within its first
    // millisecond. Shared sessions already expose this distinction as status.
    const activeTime = shared?.state ? shared.state.status !== "ready"
      : localTimerStarted || state.running || state.elapsedMs > 0;
    const blocked = controlBlocked(shared);
    const runState = state.running ? "running" : activeTime ? "paused" : "ready";
    const showPhase = activeTime || Boolean(shared && (!shared.state || TERMINAL_SYNC_STATUSES.has(shared.connectionStatus)));
    rememberLocalRun(state);
    showAudioRecovery();
    if (state.bell && state.running && preferences.autoBells && !isViewer()) soundBells(state.bell, true);
    renderSync(shared);
    updateSyncDialogClose(shared);
    // The marker follows the timestamp on every paint, including subsecond
    // updates. The much larger timer text only needs changing once per second.
    paintTimeline(state, shared);
    const paintSignature = JSON.stringify([state.phase, state.displaySeconds, runState, blocked,
      shared?.pending, shared?.connectionStatus, Boolean(shared?.state), isViewer()]);
    if (paintSignature === lastPaintSignature) return;
    lastPaintSignature = paintSignature;
    document.body.dataset.phase = state.phase;
    document.body.dataset.state = runState;
    text($("time-digits"), formatTime(state.displaySeconds));
    $("countdown").setAttribute("aria-label", `${formatTime(state.displaySeconds)} ${state.phase === "overtime" ? "over time" : "remaining"}`);
    text($("phase-heading"), state.label);
    $("phase-heading").classList.toggle("phase-hidden", !showPhase);
    $("phase-heading").setAttribute("aria-hidden", String(!showPhase));
    $("pause-indicator").hidden = !(activeTime && !state.running);
    text($("start-label"), shared?.pending ? "Syncing…" : state.running ? "Pause" : activeTime ? "Resume" : "Start");
    $("start-icon").querySelector("use").setAttribute("href", state.running ? "#i-pause" : "#i-play");
    $("start-button").setAttribute("aria-label", state.running ? "Pause timer" : activeTime ? "Resume timer" : "Start timer");
    $("start-button").disabled = blocked;
    $("reset-button").disabled = !activeTime || blocked;
    $("bell-button").disabled = isViewer();
    if (blocked !== lastEditingBlocked) {
      $("preset-editor").disabled = blocked;
      tabs.forEach((tab) => { tab.disabled = blocked; });
      lastEditingBlocked = blocked;
    }
    if (!activeTime) {
      text($("phase-announcement"), "");
      lastPhase = null;
    } else if (state.phase !== lastPhase) {
      text($("phase-announcement"), state.phase === "warning" ? "Reminder." : state.phase === "qa" ? "Q and A." : state.phase === "overtime" ? "Overtime." : "Presentation.");
      lastPhase = state.phase;
    }
    if (shared && TERMINAL_SYNC_STATUSES.has(shared.connectionStatus)) {
      const message = shared.connectionStatus === "expired" ? "SESSION ENDED"
        : shared.connectionStatus === "replaced" ? "SESSION CHANGED" : "DISCONNECTED";
      text($("phase-heading"), message);
      text($("time-digits"), "--:--");
      $("countdown").setAttribute("aria-label", message.toLowerCase());
      text($("phase-announcement"), `${message.toLowerCase()}.`);
      $("pause-indicator").hidden = true;
    } else if (shared && !shared.state) {
      text($("phase-heading"), "CONNECTING");
      text($("time-digits"), "--:--");
      $("countdown").setAttribute("aria-label", "Connecting");
      $("pause-indicator").hidden = true;
    }
    const signature = `${$("phase-heading").textContent}:${formatTime(state.displaySeconds).length}:${runState}:${shared?.connectionStatus || "local"}`;
    if (signature !== layoutSignature) {
      layoutSignature = signature;
      scheduleDisplayFit();
    }
  }

  async function toggleTimer() {
    if (controlBlocked()) return;
    enableBellSound();
    const shared = sharedView();
    if (shared) {
      if (shared.elapsedMs === 0 && !(await applyDraft(false))) return;
      try {
        if (shared.running) await withQuietBells(() => syncClient.command("pause"));
        else await syncClient.command("start");
        if (shared.running) stopBells();
        updateWakeLock(true);
      } catch (error) { notify(error.message); }
      paint(currentState());
      return;
    }
    if (timer.running) {
      timer.pause();
      stopBells();
      updateWakeLock(true);
      paint(currentState());
    } else {
      if (timer.getElapsedMs() === 0 && !(await applyDraft(false))) return;
      timer.start();
      localTimerStarted = true;
      paint(currentState());
      updateWakeLock(true);
    }
  }

  async function resetTimer() {
    const view = sharedView();
    if (controlBlocked(view)) return;
    const activeTime = view?.state ? view.state.status !== "ready"
      : localTimerStarted || timer.running || timer.getElapsedMs() > 0;
    if (!activeTime) return;
    if (view) {
      try { await withQuietBells(() => syncClient.command("reset")); }
      catch (error) { notify(error.message); return; }
    }
    clearLocalRun();
    stopBells();
    updateWakeLock(true);
    paint(currentState());
    (document.body.classList.contains("speaker-mode") ? $("timer-panel") : $("start-button")).focus({ preventScroll: true });
  }

  function setSpeakerView(enabled) {
    if (!enabled && isViewer()) { openSyncDialog(); return; }
    document.body.classList.toggle("speaker-mode", enabled);
    updateWakeLock(true);
    $("speaker-button").setAttribute("aria-pressed", String(enabled));
    (enabled ? $("timer-panel") : $("speaker-button")).focus({ preventScroll: true });
    scheduleDisplayFit();
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen();
      else throw new Error("Fullscreen is not supported");
    } catch (_) {
      notify("Full screen is unavailable in this browser.");
    }
  }

  $("enable-bell-button").addEventListener("click", async () => {
    if (await enableBellSound()) $("timer-panel").focus({ preventScroll: true });
    else notify("Sound is unavailable. Check your browser’s audio settings.");
  });
  $("continue-local-button").addEventListener("click", () => {
    const view = sharedView();
    if (!isViewer() && view?.state && !view.connected && !view.pending && !syncOperation) leaveSession(true);
  });
  window.addEventListener("pagehide", () => {
    if (!sharedView()?.state) rememberLocalRun(currentState(), true);
  });
  $("settings-button").addEventListener("click", () => $("settings-dialog").showModal());
  $("close-settings").addEventListener("click", () => $("settings-dialog").close());
  $("settings-dialog").addEventListener("close", populateForm);
  document.querySelectorAll("dialog").forEach((dialog) => {
    dialog.addEventListener("close", () => {
      if (dialog.contains($("toast"))) {
        const visibleDialog = [...document.querySelectorAll("dialog[open]")].at(-1);
        (visibleDialog || document.body).append($("toast"));
      }
    });
  });
  document.querySelectorAll("[data-help]").forEach((button) => {
    button.addEventListener("click", () => {
      const frame = $("help-frame");
      const section = button.dataset.help;
      if (!frame.getAttribute("src")) frame.src = `./guide.html${section ? `#${section}` : ""}`;
      else if (section) {
        try { frame.contentWindow.location.hash = section; }
        catch (_) { frame.src = `./guide.html#${section}`; }
      }
      $("help-dialog").showModal();
    });
  });
  $("close-help").addEventListener("click", () => $("help-dialog").close());
  window.addEventListener("message", (event) => {
    if (event.source === $("help-frame").contentWindow && event.data?.type === "presentation-timer:close-help" && $("help-dialog").open) $("help-dialog").close();
  });
  $("preset-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (await applyDraft(true)) $("settings-dialog").close();
  });
  Object.entries(fields).forEach(([key, field]) => {
    [field, secondFields[key]].filter(Boolean).forEach((part) => {
      part.addEventListener("input", () => {
        if (key !== "name") part.value = part.value.replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0));
        fields[key].setAttribute("aria-invalid", "false");
        secondFields[key]?.setAttribute("aria-invalid", "false");
        text($(`${key}-error`), "");
        updateDraftSummary();
      });
      if (key !== "name") part.addEventListener("blur", () => {
        if (/^\d{1,3}$/.test(part.value)) part.value = part.value.padStart(2, "0");
      });
      part.addEventListener("focus", () => part.select());
    });
  });
  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => choosePreset(index));
    tab.addEventListener("keydown", async (event) => {
      let next;
      if (event.key === "ArrowRight") next = (index + 1) % 3;
      if (event.key === "ArrowLeft") next = (index + 2) % 3;
      if (event.key === "Home") next = 0;
      if (event.key === "End") next = 2;
      if (next !== undefined) {
        event.preventDefault();
        await choosePreset(next);
        tabs[preferences.selectedIndex].focus();
      }
    });
  });
  $("start-button").addEventListener("click", toggleTimer);
  $("reset-button").addEventListener("click", resetTimer);
  // Strike on press, not release. Keep a click path for assistive technology,
  // while suppressing the following pointer click so one press is one bell.
  $("bell-button").addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.isPrimary === false || isViewer()) return;
    event.preventDefault();
    $("bell-button").focus({ preventScroll: true });
    if (event.pointerType !== "mouse" && preferences.volume > 0 && bell.context?.state !== "running") {
      // Touch/pen may unlock browser audio only on release. Prepare the
      // recording now; subsequent presses use the immediate path below.
      deferredBellPointer = event.pointerId;
      bell.unlock();
    } else {
      deferredBellPointer = null;
      soundBells(1);
    }
  });
  $("bell-button").addEventListener("pointerup", (event) => {
    if (deferredBellPointer !== event.pointerId) return;
    deferredBellPointer = null;
    soundBells(1);
  });
  $("bell-button").addEventListener("pointercancel", (event) => {
    if (deferredBellPointer === event.pointerId) deferredBellPointer = null;
  });
  $("bell-button").addEventListener("keydown", (event) => {
    if (event.key !== " " && event.key !== "Enter") return;
    event.preventDefault();
    if (!event.repeat) soundBells(1);
  });
  $("bell-button").addEventListener("click", (event) => {
    if ((!event.pointerType && event.detail === 0) || !window.PointerEvent) soundBells(1);
  });
  $("auto-bells").checked = preferences.autoBells;
  $("auto-bells").addEventListener("change", (event) => {
    preferences.autoBells = event.target.checked;
    if (!preferences.autoBells) stopBells();
    savePreferences();

    paint(currentState());
  });
  $("volume-input").value = String(Math.round(preferences.volume * 100));
  text($("volume-output"), `${Math.round(preferences.volume * 100)}%`);
  $("volume-input").addEventListener("input", (event) => {
    const value = Number(event.target.value);
    preferences.volume = value / 100;
    bell.setVolume(preferences.volume);
    text($("volume-output"), `${value}%`);
    savePreferences();
  });
  $("speaker-button").addEventListener("click", () => setSpeakerView(!document.body.classList.contains("speaker-mode")));
  $("exit-speaker-button").addEventListener("click", () => setSpeakerView(false));
  $("fullscreen-button").addEventListener("click", toggleFullscreen);
  $("display-fullscreen-button").addEventListener("click", toggleFullscreen);
  document.addEventListener("fullscreenchange", () => {
    const active = Boolean(document.fullscreenElement);
    $("fullscreen-button").setAttribute("aria-label", active ? "Exit full screen" : "Full screen");
    $("display-fullscreen-button").setAttribute("aria-label", active ? "Exit full screen" : "Full screen");
    $("fullscreen-button").setAttribute("aria-pressed", String(active));
  });

  $("sync-button").addEventListener("click", openSyncDialog);

  $("close-sync").addEventListener("click", () => $("sync-dialog").close());
  $("sync-dialog").addEventListener("close", () => {
    // Native close events are queued; an older event must not cancel a dialog
    // that has already been reopened for another connection attempt.
    if (!$("sync-dialog").open) cancelSyncDialogClose(true);
  });
  $("create-session-button").addEventListener("click", () => connectSession("host"));
  $("join-code-input").addEventListener("input", (event) => {
    event.target.value = event.target.value.replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0)).replace(/\D/g, "").slice(0, 6);
  });
  $("join-session-form").addEventListener("submit", (event) => {
    event.preventDefault();
    connectSession("viewer", $("join-code-input").value);
  });
  $("copy-display-link").addEventListener("click", async () => {
    const link = $("display-link-input").value;
    try {
      await navigator.clipboard.writeText(link);
      text($("copy-display-link"), "Copied");
      setTimeout(() => text($("copy-display-link"), "Copy link"), 2000);
    } catch (_) {
      $("display-link-input").focus();
      $("display-link-input").select();
      notify("Copy the selected link, then open it on the presenter device.");
    }
  });
  $("leave-session-button").addEventListener("click", async () => {
    if (syncOperation) return;
    const view = sharedView();
    if (isViewer() || !view?.state || TERMINAL_SYNC_STATUSES.has(view.connectionStatus)) {
      leaveSession();
      return;
    }
    if (view.pending) return;
    syncOperation = true;
    renderSync();
    try { await withQuietBells(() => syncClient.end()); leaveSession(); }
    catch (error) { text($("sync-error"), error.message); }
    finally { syncOperation = false; renderSync(); paint(currentState()); }
  });
  window.addEventListener("focus", () => {
    updateWakeLock(true);
    syncClient?.refresh().catch(() => {});
  });
  window.addEventListener("online", () => syncClient?.refresh().catch(() => {}));
  document.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.isComposing) return;
    if (document.querySelector("dialog[open]")) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.matches("input, textarea, select") || target.isContentEditable)) return;
    const key = event.key.toLowerCase();
    if (isViewer() && !["f", "s", "escape"].includes(key)) return;
    if (key === " ") {
      if (target instanceof HTMLElement && target.closest("button,a")) return;
      event.preventDefault();
      toggleTimer();
    } else if (key === "b") { event.preventDefault(); soundBells(1); }
    else if (key === "r") { event.preventDefault(); resetTimer(); }
    else if (key === "f") { event.preventDefault(); toggleFullscreen(); }
    else if (key === "s") { event.preventDefault(); setSpeakerView(!document.body.classList.contains("speaker-mode")); }
    else if (key === "escape" && document.body.classList.contains("speaker-mode")) setSpeakerView(false);
    else if (["1", "2", "3"].includes(key)) choosePreset(Number(key) - 1);
  });
  document.addEventListener("visibilitychange", () => {
    paint(currentState());
    if (document.visibilityState === "visible" && isRunning()) {
      if (!isViewer() && preferences.autoBells && preferences.volume > 0 && bell.context?.state !== "running") {
        audioNeedsGesture = true;
        showAudioRecovery();
      }
    }
    updateWakeLock(true);
    if (document.visibilityState === "visible") syncClient?.refresh().catch(() => {});
  });
  window.addEventListener("resize", scheduleDisplayFit);
  if (typeof ResizeObserver !== "undefined") {
    const displayObserver = new ResizeObserver(scheduleDisplayFit);
    displayObserver.observe($("timer-face"));
    displayObserver.observe(document.querySelector(".timeline-track"));
  }

  restoreLocalRun();
  populateForm();

  paint(currentState());
  setInterval(() => paint(currentState()), 100);
  bootstrapSession();
})();
