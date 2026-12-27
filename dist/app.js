(function () {
  "use strict";

  const { DEFAULT_PRESETS, parseTime, formatTime, validatePreset, getTimeline, Timer } = window.PresentationTimerCore;
  const { readStoredJson, detectTransport } = window.PresentationTimerBrowser;
  const STORAGE_KEY = "presentation-timer.settings.v1";
  const LOCAL_RUN_KEY = "presentation-timer.local-run.v1";
  const previousTimings = {
    short: [480, 600, 900],
    standard: [780, 900, 1200],
  };
  function isPreviousDefault(preset, index) {
    const factory = DEFAULT_PRESETS[index];
    const times = previousTimings[factory.id];
    return times && preset?.id === factory.id && preset.name === factory.name
      && preset.warning === times[0] && preset.talkEnd === times[1] && preset.sessionEnd === times[2];
  }

  const AUDIO_PROFILE = "recorded-desk-bell-v1";
  const $ = (id) => document.getElementById(id);
  let storageAvailable = true;
  const defaults = () => DEFAULT_PRESETS.map((preset) => ({ ...preset }));

  function readPreferences() {
    let saved = null;
    try { saved = readStoredJson(localStorage, STORAGE_KEY); }
    catch (_) { storageAvailable = false; }
    const presets = defaults();
    const selectedIndex = Number.isInteger(saved?.selectedIndex) && saved.selectedIndex >= 0 && saved.selectedIndex < 3 ? saved.selectedIndex : 1;
    const defaultsVersion = 2;
    if (saved && Array.isArray(saved.presets) && saved.presets.length === 3) {
      saved.presets.forEach((preset, index) => {
        if (!validatePreset(preset).valid) return;
        if (!saved.defaultsVersion && isPreviousDefault(preset, index)) return;
        presets[index] = { ...preset, id: DEFAULT_PRESETS[index].id, name: preset.name.trim() };
      });
    }
    const savedVolume = typeof saved?.volume === "number" && Number.isFinite(saved.volume)
      ? Math.max(0, Math.min(1, saved.volume)) : 1;
    // Raise the previous default once; preserve deliberate muting and other
    // saved levels, including 65% selected after this sound update.
    const volume = saved?.audioProfile !== AUDIO_PROFILE && savedVolume === 0.65 ? 1 : savedVolume;
    return {
      presets,
      selectedIndex,
      defaultsVersion,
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
  let localTimerStarted = false;
  let localRunSignature = "";
  let recoveryPending = false;
  let recoveryBusy = false;
  let bootstrapping = true;
  let startupDialogRequested = false;
  let restoringHost = false;
  let localRunSuspended = false;
  let presenterSeen = false;
  let lastQrLink = "";
  let lastEditingBlocked = null;
  let toastTimeout;
  let deferredBellPointer = null;
  let wakeLock = null;
  let wakePending = false;
  let wakeWanted = false;
  let wakeGeneration = 0;
  let fitFrame = null;
  let layoutSignature = "";
  const RELAY_URL_KEY = "presentation-timer.relay-url.v1";
  const recent = window.PresentationTimerBrowser.recentSession(
    () => localStorage, navigator.locks, new URL(".", window.location.href).pathname);
  let recentRecord = null;
  let restoringSession = null;
  const ACTIVE_SESSION_KEY = "presentation-timer.active-session.v1";
  const TERMINAL_SYNC_STATUSES = new Set(["expired", "unauthorized", "unavailable", "replaced"]);
  const ENDED_SYNC_STATUSES = new Set(["expired", "unauthorized", "replaced"]);
  let syncClient = null;
  let timerCommand = null;
  let syncIntent = null;
  let pendingInvitation = null;
  const Transfer = window.PresentationTimerHandover;
  let offerClient = null;
  let restoringOffer = null;
  let handoverProbe = null;
  let handoverProbeId = "";
  let handoverProbeRetryAt = 0;
  let handoverBusy = false;
  let handoverStarting = false;
  let handoverResult = "";
  let handoverCompleteTimeout;
  let handoverClaimSeen = false;
  let incomingPresets = null;
  let incomingSound = null;
  let handoverOfferId = null;
  let lastHandoverQr = "";
  let handoverRetryAfter = 0;
  let joinMayPair = false;
  let syncOperation = false;
  let endRequest = null;
  const Run = window.PresentationTimerRun;
  const sharedCues = new Run.SharedCues();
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
  let lastTimelineAvailable = null;

  const sharedView = () => syncClient?.code ? syncClient.getView() : null;
  const isViewer = () => Boolean(syncClient && (syncIntent === "viewer" || syncIntent === "inviter"));
  const isRunning = () => {
    const view = sharedView();
    return view ? view.running && !TERMINAL_SYNC_STATUSES.has(view.connectionStatus) : timer.running;
  };
  const audio = window.PresentationTimerSound({
    bell, button: $("bell-button"), resumeButton: $("resume-sound-button"),
    canAnnounceRecovery: () => document.visibilityState === "visible"
      && !document.documentElement.classList.contains("invite-opening") && !document.querySelector("dialog[open]"),
    announceRecovery: (needed) => text($("resume-announcement"), needed ? "Bell audio interrupted. Select Resume sound." : ""),
    canResume: () => !recoveryPending && !isViewer() && isRunning() && preferences.autoBells && preferences.volume > 0,
    canRing: () => {
      const state = sharedView()?.state;
      return preferences.volume > 0 && !isViewer() && !state?.awaitingHandover && !state?.handoverCommitted;
    },
    cancelPointer: () => { deferredBellPointer = null; },
    notify,
  });
  const { showAudioRecovery, enableBellSound, soundBells, stopBells, withQuietBells } = audio;

  function restoreLocalRun() {
    try {
      const snapshot = Run.localSnapshot(readStoredJson(sessionStorage, LOCAL_RUN_KEY), Date.now());
      if (!snapshot) return;
      preferences.selectedIndex = snapshot.index;
      preferences.presets[snapshot.index] = snapshot.preset;
      timer.setPreset(snapshot.preset).restore(snapshot);
      localTimerStarted = true;
      recoveryPending = true;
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

  function currentState() {
    const view = sharedView();
    if (!view?.state) return timer.tick();
    const state = view.state;
    const ended = TERMINAL_SYNC_STATUSES.has(view.connectionStatus);
    const holding = view.pending && timerCommand?.client === syncClient
      && timerCommand.revision === state.revision && timerCommand.holdElapsedMs != null;
    return sharedCues.read(view, {
      hold: holding ? timerCommand.holdElapsedMs : null,
      quiet: audio.quiet, viewer: isViewer(), ended,
    });
  }

  function controlBlocked(view = sharedView(), pending = view?.pending) {
    return isViewer() || syncOperation || handoverStarting || Boolean(offerClient || view?.state?.awaitingHandover || view?.state?.handoverTo || handoverOfferId) || Boolean(pendingInvitation) || Boolean(view && (pending || !view.connected || !view.state));
  }

  function prettyCode(code) { return /^\d{6}$/.test(code || "") ? `${code.slice(0, 3)} ${code.slice(3)}` : code || ""; }

  function presenterIsOnline(view) {
    if (Number.isInteger(view?.viewerCount)) return view.viewerCount > 0;
    return view?.presenterOnline ?? null;
  }

  function sessionStatus(view) {
    if (view?.pending) return view.connected && view.state && !view.state.invitation ? "Syncing…" : "Connecting…";
    if (view?.connectionStatus === "connected") {
      if (view.state?.invitation) {
        if (view.state.destination) return "Connecting to timekeeper…";
        return syncIntent === "inviter" ? "Waiting for timekeeper" : "Pairing…";
      }
      if (view.role === "viewer") return view.timekeeperOnline === false ? "Timekeeper offline" : "Connected";
      const online = presenterIsOnline(view);
      if (online) {
        if (view.viewerCount == null) return "Presenter connected";
        return view.viewerCount === 1 ? "1 presenter connected" : `${view.viewerCount} presenters connected`;
      }
      if (online === false && presenterSeen) return "Presenter offline";
      if (online === false || view.presenterJoined === false) return "Waiting for presenter";
      return "Connected";
    }
    if (view?.connectionStatus === "expired") return "Session ended";
    if (view?.connectionStatus === "replaced") return "Session changed";
    if (view?.connectionStatus === "unauthorized") return "Access unavailable";
    if (view?.connectionStatus === "unavailable") return "Connection unavailable";
    if (!view?.state) return "Connecting…";
    return "Reconnecting…";
  }

  // File paths and loopback addresses only work on the device that created
  // them. Keep the local reload URL separate from what we offer other devices.
  function shareablePage() {
    const host = location.hostname.toLowerCase().replace(/\.$/, "");
    return /^https?:$/.test(location.protocol)
      && !/(^|\.)localhost$|^127\.|^0\.0\.0\.0$|^\[::1?\]$/.test(host);
  }

  function displayLink(view = sharedView(), client = syncClient, reconnect = false) {
    const sessionId = view?.state?.sessionId || (reconnect && client?.sessionId);
    if (!window.PresentationTimerSync.isValidSessionId(sessionId)) return "";
    const url = new URL(window.location.href);
    url.search = "";
    url.hash = "";
    const version = document.querySelector('meta[name="presentation-timer-version"]')?.content;
    if (version) url.searchParams.set("v", version);
    url.searchParams.set("room", client.code);
    url.searchParams.set("session", sessionId);
    if (reconnect) url.searchParams.set("reconnect", "1");
    url.searchParams.set("transport", syncTransport);
    if (view.state?.invitation) url.searchParams.set("pair", "1");
    if (client.baseUrl) url.searchParams.set("server", client.baseUrl);
    return url.href;
  }

  function renderDisplayQr(link) {
    if (link === lastQrLink) return;
    lastQrLink = link;
    drawQr($("display-link-qr"), link);
    if (link && $("sync-dialog").open) $("sync-dialog").scrollTop = 0;
  }

  function drawQr(tile, link) {
    tile.hidden = true;
    const svg = tile.querySelector("svg");
    const path = svg.querySelector("path");
    path.setAttribute("d", "");
    if (!link || typeof window.qrcode !== "function") return;
    try {
      const qr = window.qrcode(0, "M");
      qr.addData(link);
      qr.make();
      // Paint a single path on the tile's white background. Five blank
      // modules per side keep the four-module quiet zone clear of the corners.
      const size = qr.getModuleCount();
      const margin = 5;
      const side = size + 2 * margin;
      const runs = [];
      for (let row = 0; row < size; row++) {
        let col = 0;
        while (col < size) {
          if (!qr.isDark(row, col)) { col++; continue; }
          const start = col++;
          while (col < size && qr.isDark(row, col)) col++;
          runs.push(`M${start + margin} ${row + margin}h${col - start}v1H${start + margin}Z`);
        }
      }
      svg.setAttribute("viewBox", `0 0 ${side} ${side}`);
      path.setAttribute("d", runs.join(""));
      tile.hidden = false;
    } catch (_) { /* The text link and code remain available. */ }
  }

  const recovery = window.PresentationTimerBrowser.recoveryInvitations({
    current: () => syncClient,
    isOpen: () => $("sync-dialog").open,
    redraw: () => { lastSyncRender = ""; renderSync(); },
    followTimekeeper,
  });

  let presenterSession = null;
  let expectedDisplays = 0;

  function renderConnectionDetails(view) {
    const label = $("transport-label");
    const transport = view ? syncTransport : $("sync-server-input").value.trim() ? "relay"
      : detectedTransport || (location.protocol === "file:" || /(?:^|\.)github\.io$/.test(location.hostname) ? "peer" : "");
    text(label, transport === "peer" ? "Direct connection" : transport === "relay" ? "Relay server" : "Automatic connection");
    $("connect-warning").hidden = Boolean(view) || !localTimerStarted;
    const warning = $("display-warning");
    const detail = $("display-detail");
    const state = view?.state;
    if (syncIntent !== "host" || !state || state.invitation || state.handoverTo || state.awaitingHandover
        || TERMINAL_SYNC_STATUSES.has(view.connectionStatus)) {
      warning.hidden = detail.hidden = true;
      if (!view) presenterSession = null;
      return;
    }
    if (presenterSession !== state.sessionId) {
      presenterSession = state.sessionId;
      expectedDisplays = state.expectedPresenters || 0;
    }
    const n = view.viewerCount;
    if (!Number.isInteger(n) || !view.connected) {
      warning.hidden = detail.hidden = true;
      return;
    }
    expectedDisplays = Math.max(expectedDisplays, n);
    const missing = n < expectedDisplays && !handoverOfferId && !offerClient;
    // Reconnect already covers a complete outage. Keep the in-page warning
    // for a partial loss or an incomplete handover, where it adds information.
    detail.hidden = !missing;
    warning.hidden = !missing || (n === 0 && presenterSeen);
    if (!missing) return;
    const message = n + " of " + expectedDisplays + (expectedDisplays === 1 ? " presenter connected" : " presenters connected");
    text(warning, message);
    warning.setAttribute("aria-label", message + ". Check connections");
    text(detail, message + ". Open this invitation on any missing display.");
  }

  $("display-warning").addEventListener("click", openSyncDialog);
  $("sync-server-input").addEventListener("input", () => renderConnectionDetails(sharedView()));

  function renderSync(view = sharedView()) {
    const handoverMode = renderHandover(view);
    if (view?.viewerCount > 0 || view?.presenterJoined === true) presenterSeen = true;
    const signature = JSON.stringify([localTimerStarted, view?.state?.runId, detectedTransport, syncClient?.code, syncClient?.baseUrl, syncTransport, syncIntent, syncOperation, bootstrapping, Boolean(pendingInvitation), handoverMode, view?.state?.status,
      view?.connected, view?.pending, view?.connectionStatus, view?.state?.sessionId, syncClient?.sessionId, view?.state?.invitation, view?.state?.destination?.code,
      Boolean(view?.state?.handoverTo), Boolean(view?.state?.handoverCommitted), Boolean(view?.state?.awaitingHandover),
      view?.viewerCount, view?.presenterJoined, view?.presenterOnline, view?.timekeeperOnline, isViewer()]);
    if (signature === lastSyncRender) return;
    lastSyncRender = signature;
    renderConnectionDetails(view);
    const active = Boolean(view);
    const terminal = TERMINAL_SYNC_STATUSES.has(view?.connectionStatus);
    const connectionPending = view?.pending && timerCommand?.client !== syncClient;
    const waiting = !terminal && !handoverMode && (syncOperation || (active && !syncConnectionReady(view, connectionPending)));
    const handoverPending = !terminal && !["sent", "received"].includes(handoverMode)
      && Boolean(handoverMode || view?.state?.handoverTo || view?.state?.handoverCommitted || view?.state?.awaitingHandover);
    $("sync-title").classList.toggle("wait-indicator", (waiting && !active) || handoverMode === "offering");
    $("connected-state").classList.toggle("wait-indicator", waiting);
    $("sync-button").classList.toggle("wait-indicator", waiting || handoverPending);
    $("exit-speaker-button").classList.toggle("wait-indicator", (waiting || handoverPending) && isViewer());
    $("sync-setup").hidden = active || Boolean(handoverMode);
    $("sync-connected").hidden = !active || Boolean(handoverMode);
    $("handover-open").disabled = Boolean(syncOperation || view?.pending);
    $("handover-open").hidden = !active || syncIntent !== "host" || terminal || Boolean(pendingInvitation) || !view?.connected;
    if (endRequest && !sameEndTarget(view)) cancelEndSession();
    const confirmation = $("handover-reset-dialog");
    if (confirmation.open && ($("handover-open").hidden || confirmation.dataset.run !== view?.state?.runId)) confirmation.close();
    $("sync-overlay-status").hidden = !active || !view.state || terminal
      || (view.connectionStatus === "connected" && view.timekeeperOnline !== false);
    $("continue-local-button").hidden = !active || Boolean(pendingInvitation) || isViewer() || !view.state || !terminal && view.connected;
    $("continue-local-button").disabled = syncOperation || Boolean(view?.pending);
    // Both buttons describe the usable session, not an invitation or a
    // temporary connection to either side of a handover.
    const normalSession = active && !bootstrapping && !terminal && !handoverMode && !pendingInvitation
      && !view.state?.invitation && !view.state?.handoverTo && !view.state?.handoverCommitted && !view.state?.awaitingHandover;
    const sessionConnected = normalSession && !syncOperation && syncConnectionReady(view, connectionPending);
    const hostConnected = syncIntent === "host" && sessionConnected;
    const count = $("presenter-count");
    count.hidden = !hostConnected || !Number.isInteger(view.viewerCount) || view.viewerCount < 1;
    text(count, count.hidden ? "" : String(view.viewerCount));
    $("sync-button").setAttribute("aria-description", count.hidden ? "" : sessionStatus(view));
    const viewerConnected = syncIntent === "viewer" && sessionConnected;
    const reconnect = normalSession && syncIntent === "viewer"
      && (view.connectionStatus === "reconnecting" || view.timekeeperOnline === false);
    const presenterOffline = normalSession && syncIntent === "host" && view.connectionStatus === "connected"
      && presenterSeen && presenterIsOnline(view) === false;
    const hostReconnecting = normalSession && syncIntent === "host" && view.connectionStatus === "reconnecting"
      && Boolean(view.state || syncClient.sessionId);
    const hostOffline = presenterOffline || hostReconnecting;
    const timekeeperOffline = reconnect && Boolean(view.state || syncClient.sessionId);
    const message = presenterOffline ? "Presenter offline" : timekeeperOffline ? "Timekeeper offline" : hostReconnecting ? "Connection interrupted" : "";
    const help = $("sync-help");
    const troubleshooting = reconnect || hostOffline || terminal || view?.connectionStatus === "reconnecting";
    help.hidden = Boolean(handoverMode) && handoverMode !== "offering";
    help.dataset.help = handoverMode === "offering" ? "handover" : troubleshooting ? "connections" : "two-screens";
    text($("connection-announcement"), message);
    if (timekeeperOffline) $("sync-overlay-status").hidden = true;
    document.body.classList.toggle("shared-viewer", isViewer());
    text($("sync-button-label"), hostOffline ? "Reconnect" : hostConnected ? "Connected" : active ? "Connection" : "Connect");
    $("sync-button").classList.toggle("reconnect-action", hostOffline);
    $("exit-speaker-button").classList.toggle("reconnect-action", timekeeperOffline);
    $("display-connection-status").hidden = !isViewer();
    $("exit-speaker-button").dataset.connected = String(viewerConnected);
    text($("exit-speaker-label"), timekeeperOffline ? "Reconnect" : viewerConnected ? "Connected" : isViewer() ? "Connection" : "Exit display");
    const displayDescription = timekeeperOffline ? "Timekeeper offline. Reconnect"
      : viewerConnected ? "Connected to timekeeper" : isViewer() ? "Connection" : "Exit display";
    $("exit-speaker-button").setAttribute("aria-label", displayDescription);
    $("exit-speaker-button").setAttribute("title", displayDescription);
    $("exit-speaker-glyph").setAttribute("href", isViewer() ? "#i-link" : "#i-close");
    $("sync-button").dataset.connected = String(hostConnected);
    const hostDescription = hostOffline ? `${message}. Reconnect` : hostConnected ? "Connected to presenter" : active ? "Connection" : "Connect displays";
    $("sync-button").setAttribute("title", hostDescription);
    $("sync-button").setAttribute("aria-label", hostDescription);
    $("create-session-button").disabled = syncOperation;
    $("create-presenter-button").disabled = syncOperation;
    updateJoinButton();
    if (!active && recovery.owner) recovery.discard();
    if (!active) {
      if (!handoverMode) text($("sync-title"), "Connect displays");
      renderDisplayQr("");
      return;
    }
    const status = sessionStatus(view);
    text($("connected-code"), prettyCode(syncClient.code));
    text($("sync-overlay-status"), view.timekeeperOnline === false ? "Timekeeper offline · last known timing" : status);
    const inviting = syncIntent === "inviter";

    if (recovery.owner && (!reconnect || recovery.owner !== syncClient)) recovery.discard();
    if (reconnect && shareablePage() && $("sync-dialog").open && !recovery.owner) recovery.prepare();
    const canInvite = (!isViewer() || inviting) && view.state && !terminal && !view.state.destination;
    if (!handoverMode) {
      const title = inviting ? "Invite a timekeeper" : "Invite presenters";
      text($("sync-title"), reconnect ? "Reconnect timekeeper" : presenterOffline ? "Reconnect presenter" : canInvite ? title : isViewer() ? "Presenter connection" : "Timekeeper connection");
    }
    $("display-link-qr").setAttribute("aria-label", reconnect ? "Scan to reconnect as timekeeper" : inviting ? "Scan to join as timekeeper" : "Scan to open the presenter display");
    $("leave-session-button").setAttribute("aria-haspopup", canEndSession(view) ? "dialog" : "false");
    text($("leave-session-button"), inviting ? "Cancel invitation" : pendingInvitation ? "Cancel pairing" : isViewer() ? "Leave" : terminal || (!view.connected && !view.pending) ? "Disconnect" : "End session");
    $("leave-session-button").disabled = syncOperation || (!isViewer() && view.pending);
    const recoveryState = recovery.invite?.getView().state;
    let link = shareablePage() && (canInvite || (reconnect && recoveryState?.invitation))
      ? displayLink(view, syncClient, reconnect) : "";
    if (link && reconnect) {
      const url = new URL(link);
      url.searchParams.set("inviteRoom", recovery.invite.code);
      url.searchParams.set("inviteSession", recoveryState.sessionId);
      link = url.href;
    }
    setInviteLink("display-link-input", "copy-display-link", link);
    renderDisplayQr(link);
    $("connection-state-line").dataset.connected = String(hostConnected || viewerConnected);
    let instruction = status;
    if (reconnect) {
      const preparing = !link && Boolean(recovery.invite || recovery.retrying);
      $("connected-state").classList.toggle("wait-indicator", preparing);
      if (preparing) instruction = "Preparing reconnect QR…";
      else if (link) instruction = $("display-link-qr").hidden ? "Share the link with the timekeeper." : "Scan to reconnect as timekeeper";
      else if (timekeeperOffline) instruction = "Enter this code in the original timekeeper browser.";
    } else if (canInvite && !shareablePage() && !sessionConnected && view.connected && !view.pending) {
      instruction = syncTransport === "relay" && !syncClient.baseUrl
        ? "Open the LAN address on the other device and enter this code."
        : "Enter this code on the other device.";
    } else if (!$("display-link-qr").hidden) {
      if (status === "Waiting for timekeeper") instruction = "Scan with the timekeeper device";
      if (status === "Waiting for presenter") instruction = "Scan with the presenter device";
    }
    text($("connected-state"), instruction);
  }

  function clearRecentSession() {
    // A restored tab can fail before receiving state and creating recentRecord.
    const saved = recentRecord || restoringSession;
    if (saved) recent.forgetIfAvailable(saved);
    recent.release();
    recentRecord = null;
    restoringSession = null;
  }

  function clearTabSession() {
    try { sessionStorage.removeItem(ACTIVE_SESSION_KEY); } catch (_) {}
    lastSessionSnapshot = "";
    clearDisplayAddress();
  }

  function forgetEndedSession() {
    clearHandover();
    clearRecentSession();
    clearTabSession();
  }

  function updateRecentSession(credentials, view) {
    if (!view?.state || !credentials.sessionId || !["host", "viewer"].includes(syncIntent)) return;
    if (view.state.invitation || view.state.handoverTo || view.state.handoverCommitted
        || view.state.awaitingHandover || pendingInvitation || offerClient || handoverOfferId) {
      if (recentRecord) clearRecentSession();
      return;
    }
    const expiry = view.state.expiresAt;
    recentRecord = { ...credentials, role: syncIntent, transport: syncTransport,
      expiresAt: typeof expiry === "number" ? expiry : Date.parse(expiry) };
    if (!navigator.locks) {
      recent.forget(recentRecord.sessionId, recentRecord.role);
      return;
    }
    if (recent.owns(recentRecord)) {
      recent.save(recentRecord);
    } else {
      const client = syncClient;
      recent.claim(recentRecord).then(owned => {
        if (owned && client === syncClient && recentRecord && recent.owns(recentRecord)) {
          recent.save(recentRecord);
        }
      });
    }
  }

  function rememberSession(refresh = false, closing = false) {
    const view = sharedView();
    if (!syncClient?.code || ENDED_SYNC_STATUSES.has(view?.connectionStatus)) return;
    const credentials = syncClient.exportCredentials();
    if ((syncIntent === "host" || syncIntent === "inviter") && !credentials.hostToken) return;
    if (syncIntent === "viewer" && view?.state?.handoverCommitted && view.state.handoverTo) {
      credentials.committedTarget = Transfer.ref(view.state.handoverTo);
    }
    if (syncIntent === "host" && pendingInvitation) credentials.pendingInvitation = pendingInvitation;
    if (syncIntent === "host") {
      if (offerClient?.getView().state && !TERMINAL_SYNC_STATUSES.has(offerClient.getView().connectionStatus)) {
        credentials.handoverOffer = offerClient.exportCredentials();
        restoringOffer = null;
      } else if (restoringOffer) {
        // The main session may finish restoring before its invitation does.
        credentials.handoverOffer = restoringOffer;
      }
    }
    if (incomingSound && syncIntent === "host") credentials.incomingSound = incomingSound;
    if (incomingPresets && syncIntent === "host") credentials.incomingPresets = incomingPresets;
    if (handoverOfferId && syncIntent === "host") credentials.handoverOfferId = handoverOfferId;
    if (TERMINAL_SYNC_STATUSES.has(sharedView()?.connectionStatus)) delete credentials.checkpoint;
    // Only the closing tab saves its display identity. A live tab can be duplicated
    // without copying it, and a reload can resume its existing heartbeat.
    const snapshot = JSON.stringify({ ...credentials, role: syncIntent, transport: syncTransport,
      ...(closing && syncIntent === "viewer" && syncClient.displayId ? { displayId: syncClient.displayId } : {}) });
    if (!refresh && snapshot === lastSessionSnapshot) return;
    if (!TERMINAL_SYNC_STATUSES.has(view?.connectionStatus)) updateRecentSession(credentials, view);
    try { sessionStorage.setItem(ACTIVE_SESSION_KEY, snapshot); lastSessionSnapshot = snapshot; }
    catch (_) { /* Joining remains usable without persistent browser storage. */ }
  }

  function cancelSyncDialogClose(disarm = false) {
    if (syncDialogCloseTimer !== null) clearTimeout(syncDialogCloseTimer);
    syncDialogCloseTimer = null;
    if (disarm) syncDialogAutoClose = false;
  }

  function syncConnectionReady(view, pending = view?.pending) {
    return Boolean(view?.state && !view.state.invitation && view.connected && !pending && view.connectionStatus === "connected"
      && view.timekeeperOnline !== false
      && (syncIntent !== "host" || (presenterIsOnline(view) ?? view.presenterJoined) === true));
  }

  function updateSyncDialogClose(view) {
    if (bootstrapping || !syncDialogAutoClose || handoverModeFor(view)) return;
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
    if (syncIntent === "host" && view.state.status === "ready") {
      cancelSyncDialogClose(true);
      closeSyncToTimer();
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
      closeSyncToTimer();
    }, 500);
    syncDialogCloseTimer = timeout;
  }

  function onSessionChange(view) {
    if (ENDED_SYNC_STATUSES.has(view.connectionStatus)) forgetEndedSession();
    if (view.state?.invitation && !TERMINAL_SYNC_STATUSES.has(view.connectionStatus)) {
      if (syncIntent === "inviter") {
        if (!view.pending && localRunSuspended) {
          clearLocalRun();
          stopBells();
          localRunSuspended = false;
        }
        rememberSession();
        if (view.state.destination && !syncOperation) {
          followTimekeeper(view.state.destination);
          return;
        }
      }
      if (syncIntent === "viewer" && !syncOperation && view.connected && !view.pending) {
        finishDelayedPairing();
        return;
      }
      updateWakeLock();
      paint(currentState());
      return;
    }
    // Keep the standalone clock intact while the provisional host competes for
    // the invitation, including across a reload or a lost claim response.
    if (pendingInvitation && syncIntent === "host" && view.state) {
      if (!syncOperation && syncConnectionReady(view)) {
        pendingInvitation = null;
        text($("sync-error"), "");
        syncDialogAutoClose = true;
      }
      else {
        rememberSession();
        clearDisplayAddress();
        paint(currentState());
        return;
      }
    }
    if (syncIntent === "host" && view.state?.awaitingHandover && !TERMINAL_SYNC_STATUSES.has(view.connectionStatus)) {
      // The outgoing timer still owns the lectern. Keep this device's local
      // run intact and pin its provisional host key before a tab reload.
      rememberSession();
      clearDisplayAddress();
      paint(currentState());
      return;
    }
    if (restoringHost && view.state && view.connected && !view.pending) {
      restoringHost = false;
      recoveryPending = view.state.status !== "ready";
    }
    if (view.state && !TERMINAL_SYNC_STATUSES.has(view.connectionStatus)) {
      if (localRunSuspended && !view.pending) {
        clearLocalRun();
        localRunSuspended = false;
        stopBells();
      }
      if (sharedCues.runId !== null && sharedCues.runId !== view.state.runId) stopBells();
      const signature = JSON.stringify([view.state.preset, isViewer() ? null : view.state.presets]);
      if (incomingPresets && syncIntent === "host" && (view.state.handoverFrom || view.state.recoveredClock)) {
        if (Transfer.validPresets(incomingPresets, view.state.preset, p => validatePreset(p).valid)) {
          if (Transfer.validSound(incomingSound)) {
            preferences.volume = incomingSound.volume;
            preferences.autoBells = incomingSound.autoBells;
            bell.setVolume(preferences.volume);
            $("auto-bells").checked = preferences.autoBells;
            const percent = Math.round(preferences.volume * 100);
            $("volume-input").value = String(percent);
            text($("volume-output"), percent + "%");
          }
          preferences.presets = incomingPresets.map(p => ({ ...p }));
          remotePresetSignature = "";
        }
        incomingPresets = null;
        incomingSound = null;
      }
      if (signature !== remotePresetSignature) {
        remotePresetSignature = signature;
        // A Presenter renders the shared preset directly. Keep its own saved
        // presets and selection intact for when it leaves the session.
        if (!isViewer()) {
          if (view.state.presets) preferences.presets = view.state.presets.map(p => ({ ...p }));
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
        if (link && link !== window.location.href) updateDisplayAddress(link);
      } else if (syncIntent === "host" && !TERMINAL_SYNC_STATUSES.has(view.connectionStatus)) {
        // A host created from an outdated display link must reload as a host.
        clearDisplayAddress();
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
    if (TERMINAL_SYNC_STATUSES.has(view.connectionStatus)) {
      stopBells();
      if (syncTransport === "relay" && syncIntent === "host") rememberSession();
    }
    updateWakeLock();
    paint(currentState());
  }

  function updateDisplayAddress(url) {
    // Some browsers reject query changes on file: pages. Session storage
    // still holds the pinned session and the display must continue to run.
    try { window.history.replaceState(null, "", url); }
    catch (error) { if (error.name !== "SecurityError") throw error; }
  }

  function clearDisplayAddress() {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("room") && !url.searchParams.has("session")) return;
    for (const key of ["room", "session", "server", "transport", "pair", "reconnect", "usePresenterClock", "inviteRoom", "inviteSession"]) url.searchParams.delete(key);
    updateDisplayAddress(url);
  }

  function dropProbe() {
    handoverProbe?.leave();
    handoverProbe = null;
    handoverProbeId = "";
  }

  function clearHandover() {
    dropProbe();
    offerClient?.leave();
    offerClient = null;
    restoringOffer = null;
    handoverOfferId = null;
    handoverClaimSeen = false;
    handoverStarting = false;
    incomingPresets = null;
    incomingSound = null;
    handoverResult = "";
    clearTimeout(handoverCompleteTimeout);
    handoverRetryAfter = 0;
  }

  function newSideClient(observer = false, preview = false) {
    return new syncClient.constructor({ baseUrl: syncClient.baseUrl, trackPresence: true, observer, preview });
  }

  function restoreHandoverOffer(saved) {
    const view = sharedView();
    if (ENDED_SYNC_STATUSES.has(view?.connectionStatus) || view?.state?.handoverCommitted) { restoringOffer = null; return; }
    if (offerClient || !syncClient) return;
    const invitation = offerClient = newSideClient();
    invitation.restore(saved).catch(() => {});
  }

  function handoverModeFor(view) {
    if (ENDED_SYNC_STATUSES.has(view?.connectionStatus)) return "";
    if (handoverResult) return handoverResult;
    if (handoverStarting) return "creating";
    const state = view?.state;
    if (state?.invitation && state.handoverFrom && syncIntent === "viewer") return "receiving";
    if (syncIntent !== "host") return "";
    if (state?.awaitingHandover || handoverOfferId && state?.handoverFrom) return "receiving";
    if (state?.handoverCommitted) return "finishing";
    if (state?.handoverTo || offerClient?.getView().state?.destination) return "checking";
    if (offerClient) return "offering";
    return "";
  }

  function renderHandover(view) {
    const mode = handoverModeFor(view);
    const panel = $("handover-panel");
    if (!mode && panel.hidden) return "";
    const changed = panel.dataset.mode !== mode;
    panel.dataset.mode = mode;
    $("sync-footer").hidden = Boolean(mode);
    panel.hidden = !mode;
    $("close-sync").hidden = Boolean(mode);
    $("handover-spinner").hidden = !["creating", "checking", "finishing", "receiving"].includes(mode);
    const titles = {
      creating: "Creating invitation…",
      offering: "Invite next timekeeper",
      checking: "Handing over…",
      finishing: "Handing over…",
      receiving: "Handing over…",
      sent: "Handover complete",
      received: "Handover complete",
    };
    text($("sync-title"), titles[mode] || "Connect displays");
    if (!mode) return "";
    const offer = offerClient?.getView();
    const offering = mode === "offering" && Boolean(offer?.state);
    const url = offering && shareablePage() ? displayLink(offer, offerClient) : "";
    $("handover-share").hidden = !offering;
    setInviteLink("handover-link-input", "handover-copy", url);
    if (offering) text($("handover-code"), prettyCode(offerClient.code));
    if (url !== lastHandoverQr) { lastHandoverQr = url; drawQr($("handover-qr"), url); }
    $("handover-back").hidden = !["offering", "checking"].includes(mode);
    $("handover-back").disabled = handoverBusy || syncOperation;
    if (changed && mode === "offering" && $("sync-dialog").open) $("sync-dialog").scrollTop = 0;
    return mode;
  }

  async function beginHandover(confirmedRun = null) {
    const view = sharedView();
    if (syncIntent !== "host" || !view?.connected || controlBlocked()) return;
    const needsReset = view.state.status !== "ready";
    if (confirmedRun !== null && confirmedRun !== view.state.runId) return;
    hideToast();
    if (needsReset && confirmedRun === null) {
      const confirmation = $("handover-reset-dialog");
      cancelSyncDialogClose(true);
      confirmation.dataset.run = view.state.runId;
      confirmation.showModal();
      return;
    }
    const original = syncClient;
    text($("sync-error"), "");
    cancelSyncDialogClose(true);
    handoverStarting = true;
    const invitation = offerClient = newSideClient();
    paint(currentState());
    try {
      if (needsReset) {
        await withQuietBells(() => original.command("reset"));
        if (syncClient !== original || offerClient !== invitation) return;
        clearLocalRun();
        updateWakeLock(true);
      }
      await invitation.create(view.state.preset, { invitation: true, handoverFrom: Transfer.ref(view.state),
        expectedPresenters: view.viewerCount || undefined, handoverPresets: preferences.presets,
        handoverSound: { volume: preferences.volume, autoBells: preferences.autoBells } });
      if (offerClient !== invitation || syncClient !== original) return;
      if (!invitation.getView().state?.handoverSound || !invitation.getView().state?.handoverPresets || !Transfer.same(invitation.getView().state?.handoverFrom, view.state)) throw Error("Update the relay to use Hand over.");
      rememberSession();
    } catch (error) {
      if (offerClient === invitation) {
        offerClient = null;
        if (invitation.getView().state) await invitation.end().catch(() => {});
        invitation.leave();
        text($("sync-error"), error.message);
      }
    } finally {
      // Leaving an ended session can start a new invitation while this
      // request is still in flight. Only finish this invitation's state.
      if (syncClient === original && (!offerClient || offerClient === invitation)) handoverStarting = false;
      paint(currentState());
    }
  }

  function attachProbe(target, observer) {
    if (handoverProbeId === target.sessionId && handoverProbe) {
      const status = handoverProbe.getView().connectionStatus;
      if (status !== "unavailable" || Date.now() < handoverProbeRetryAt) return handoverProbe;
    }
    // A P2P room can briefly disappear while its owner reloads. Retry only
    // the pinned identity, without changing the lectern's live connection.
    handoverProbeRetryAt = Date.now() + 5000;
    dropProbe();
    const probe = handoverProbe = newSideClient(observer, !observer);
    handoverProbeId = target.sessionId;
    probe.join(target.code, { sessionId: target.sessionId }).catch(() => {});
    return probe;
  }

  function presenterReady(view) {
    return view.connected && !view.pending && presenterIsOnline(view) === true;
  }

  async function withdrawHandover() {
    const state = sharedView()?.state;
    if (state?.handoverCommitted || handoverBusy) return;
    handoverBusy = true;
    try {
      if (state?.handoverTo) await syncClient.command("cancel-handover", { target: state.handoverTo });
      const invitation = offerClient;
      offerClient = null;
      restoringOffer = null;
      if (invitation) {
        try { await invitation.end(); } catch (_) { /* A withdrawn offer cannot move the original timer. */ }
        invitation.leave();
      }
      dropProbe();
      rememberSession();
      text($("sync-error"), "");
    } catch (error) { text($("sync-error"), error.message); }
    finally { handoverBusy = false; paint(currentState()); }
  }

  function promotePresenter(probe) {
    const previous = syncClient;
    previous.onChange = () => {};
    handoverProbe = null;
    handoverProbeId = "";
    syncClient = probe;
    probe.onChange = onSessionChange;
    onSessionChange(probe.getView());
    probe.confirmDisplay();
    previous.leave();
  }

  async function advanceHandover() {
    if (handoverBusy || handoverStarting || syncOperation || Date.now() < handoverRetryAfter || !syncClient) return;
    const main = syncClient;
    const view = sharedView();
    const state = view?.state;
    if (!offerClient && !handoverOfferId && !handoverProbe && !state?.handoverTo && !state?.awaitingHandover) return;
    // A foreground presenter can lose the old peer just after the successor
    // accepts. Its already verified second connection remains usable.
    if (syncIntent === "viewer" && handoverProbe) {
      const next = handoverProbe.getView();
      if (next.connected && !next.pending && !next.state?.awaitingHandover && Transfer.same(next.state?.handoverFrom, main)
          && (!view?.connected || Transfer.same(state?.handoverTo, next.state))) {
        promotePresenter(handoverProbe);
        return;
      }
    }
    // A background display may receive the destination, then miss
    // every polling tick until the previous timekeeper has already left.
    if (syncIntent === "viewer" && !view?.connected && state?.handoverTo
        && !TERMINAL_SYNC_STATUSES.has(view.connectionStatus)) {
      attachProbe(state.handoverTo, false);
      return;
    }
    if (!state || !view.connected || view.pending || handoverResult) return;
    handoverBusy = true;
    try {
      if (syncIntent === "viewer" && !state.invitation && state.handoverTo) {
        attachProbe(state.handoverTo, false);
      } else if (syncIntent === "host" && state.awaitingHandover) {
        const original = attachProbe(state.handoverFrom, true).getView();
        if (original.connectionStatus === "expired" || original.connectionStatus === "replaced") {
          await abandonIncoming("The original session has ended. Create a new session to reconnect the presenter.");
        } else if (original.connected && Transfer.same(original.state?.handoverTo, state)) {
          handoverClaimSeen = true;
          if (pendingInvitation) {
            pendingInvitation = null;
            rememberSession();
          }
          if (original.state.handoverCommitted) await main.command("accept-handover");
        } else if (original.connected && (original.state?.handoverCommitted || handoverClaimSeen && !Transfer.same(original.state?.handoverTo, state))) {
          await abandonIncoming("The previous timekeeper cancelled the handover. They still control the presenter.");
        } else if (original.connected && pendingInvitation) {
          await retryHandoverClaim(main, state);
        } else if (original.connected && handoverOfferId && !original.state?.handoverTo) {
          await checkOfferStillOpen(main);
        }
      } else if (syncIntent === "host" && handoverOfferId && !state.awaitingHandover && view.presenterJoined === true) {
        cancelSyncDialogClose(true);
        handoverOfferId = null;
        dropProbe();
        rememberSession();
        showHandoverComplete("received");
      } else if (syncIntent === "host" && !state.awaitingHandover && (offerClient || state.handoverTo)) {
        const invite = offerClient?.getView();
        const target = state.handoverTo || invite?.state?.destination;
        if (!target && TERMINAL_SYNC_STATUSES.has(invite?.connectionStatus)) {
          clearHandover();
          rememberSession();
          text($("sync-error"), "The handover code expired. You still control the timer. Select Hand over to get a new code.");
          return;
        }
        if (!target) return;
        const next = attachProbe(target, true).getView();
        if (!next.connected || !next.state || !Transfer.same(next.state.handoverFrom, state)) return;
        if (state.handoverCommitted && !next.state.awaitingHandover && next.presenterJoined === true) {
          if (offerClient) { const invitation = offerClient; offerClient = null; invitation.end().catch(() => {}).finally(() => invitation.leave()); }
          dropProbe();
          rememberSession();
          showHandoverComplete("sent");
        } else if (!state.handoverTo && next.state.awaitingHandover) {
          await main.command("prepare-handover", { target });
        } else if (!state.handoverCommitted && next.state.awaitingHandover && presenterReady(next) && next.timekeeperOnline !== false) {
          await main.command("commit-handover", { target });
        }
      } else if (handoverProbe) dropProbe();
    } catch (error) {
      if (main === syncClient) {
        handoverRetryAfter = Date.now() + 2000;
        if (syncIntent === "host") text($("sync-error"), error.message);
      }
    } finally { handoverBusy = false; renderSync(); }
  }

  async function retryHandoverClaim(main, state) {
    const invite = newSideClient(true);
    try {
      const current = await invite.join(pendingInvitation.code, { sessionId: pendingInvitation.sessionId });
      if (main !== syncClient) return;
      if (Transfer.same(current.state?.destination, state)) {
        pendingInvitation = null;
        rememberSession();
      } else await publishTimekeeper(invite);
    } catch (error) {
      const status = invite.getView().connectionStatus;
      if (main === syncClient && (status === "expired" || status === "replaced")) {
        await abandonIncoming("The handover code was cancelled or expired. Ask the current timekeeper for a new code.");
      } else throw error;
    } finally { invite.leave(); }
  }

  let lastOfferCheck = 0;
  async function checkOfferStillOpen(main) {
    if (Date.now() - lastOfferCheck < 5000) return;
    lastOfferCheck = Date.now();
    const check = newSideClient(true);
    try { await check.join(handoverOfferId.code, { sessionId: handoverOfferId.sessionId }); }
    catch (error) {
      if (error.status === 404 && main === syncClient && !handoverProbe?.getView().state?.handoverTo) {
        await abandonIncoming("The handover code was cancelled or expired. Ask the current timekeeper for a new code.");
      }
    } finally { check.leave(); }
  }

  async function abandonIncoming(message) {
    const provisional = syncClient;
    try { await provisional.end(); } catch (_) { /* A locked successor cannot control the source. */ }
    if (syncClient !== provisional) return;
    leaveSession(false, true);
    openSyncDialog();
    text($("sync-error"), message);
  }

  $("handover-open").addEventListener("click", () => beginHandover());
  $("handover-reset-cancel").addEventListener("click", () => $("handover-reset-dialog").close());
  $("handover-reset-confirm").addEventListener("click", () => {
    const confirmation = $("handover-reset-dialog");
    if (!confirmation.open) return;
    confirmation.close();
    return beginHandover(confirmation.dataset.run);
  });
  $("handover-back").addEventListener("click", withdrawHandover);
  function showHandoverComplete(result) {
    hideToast();
    handoverResult = result;
    text($("sync-error"), "");
    openSyncDialog();
    handoverCompleteTimeout = setTimeout(dismissConnection, 800);
  }

  function dismissConnection() {
    startupDialogRequested = false;
    if (handoverResult === "sent") {
      leaveSession();
      $("timer-panel").focus({ preventScroll: true });
    } else if (handoverResult === "received") {
      clearHandover();
      paint(currentState());
      closeSyncToTimer();
    } else {
      $("sync-dialog").close();
    }
  }
  $("sync-dialog").addEventListener("close", scheduleDisplayFit);
  $("sync-dialog").addEventListener("cancel", event => {
    if (handoverModeFor(sharedView())) {
      event.preventDefault();
      if (handoverResult) dismissConnection();
    }
  });

  function closeSyncToTimer() {
    startupDialogRequested = false;
    hideToast();
    fitDisplay();
    $("sync-dialog").close();
    $("timer-panel").focus({ preventScroll: true });
  }

  function openSyncDialog() {
    if (bootstrapping) { startupDialogRequested = true; return; }
    const dialog = $("sync-dialog");
    const view = sharedView();
    renderConnectionDetails(view);
    renderSync(view);
    if (!dialog.open) {
      cancelSyncDialogClose(true);
      // A waiting dialog should close when pairing completes, including after
      // a reload or reopening. An already connected dialog stays available.
      syncDialogAutoClose = Boolean(syncIntent && !TERMINAL_SYNC_STATUSES.has(view?.connectionStatus)
        && !syncConnectionReady(view));
      dialog.showModal();
      dialog.scrollTop = 0;
      lastSyncRender = "";
      renderSync();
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
    if (syncClient) { syncClient.onChange = () => {}; syncClient.leave(); }
    syncIntent = role;
    syncTransport = transport;
    presenterSeen = false;
    sharedCues.reset();
    remotePresetSignature = "";
    viewerDisplayReady = false;
    const Client = transport === "peer" ? window.PresentationTimerPeer?.SessionClient : window.PresentationTimerSync.SessionClient;
    if (!Client) throw new Error("Connection service unavailable. Reload this page.");
    syncClient = new Client({ baseUrl, onChange: onSessionChange, trackPresence: true });
    if (role === "inviter" || (role === "viewer" && !new URL(window.location.href).searchParams.has("pair"))) setSpeakerView(true);
  }

  async function loadPeerLibrary() {
    if (window.Peer || window.peerjs?.Peer) return;
    const script = document.createElement("script");
    script.src = $("peer-library").dataset.src;
    let timeout;
    try {
      await new Promise((resolve, reject) => {
        const fail = () => reject(new Error("Could not load the display connection. Please try again."));
        script.onload = resolve;
        script.onerror = fail;
        timeout = setTimeout(fail, 10000);
        document.head.append(script);
      });
    } finally {
      clearTimeout(timeout);
      script.remove();
    }
  }

  function followTimekeeper(target) {
    const invitation = syncClient;
    const baseUrl = invitation.baseUrl;
    const transport = syncTransport;
    // Pin the destination before releasing the temporary room. A reload at any
    // point during the handoff reopens the actual display.
    const address = { code: target.code, sessionId: target.sessionId, baseUrl, transport, role: "viewer" };
    try { sessionStorage.setItem(ACTIVE_SESSION_KEY, JSON.stringify(address)); } catch (_) {}
    invitation.onChange = () => {};
    syncClient = null;
    return connectSession("viewer", target.code, address, transport, target.sessionId)
      .finally(() => invitation.leave());
  }

  async function finishDelayedPairing() {
    syncOperation = true;
    try { await becomeTimekeeper(syncClient); }
    catch (error) {
      if (syncIntent === "viewer") leaveSession(false, true);
      text($("sync-error"), error.message);
      openSyncDialog();
    } finally {
      syncOperation = false;
      renderSync();
      paint(currentState());
    }
  }

  async function becomeTimekeeper(invitation) {
    if (!joinMayPair) throw new Error("This display link cannot pair a timekeeper. Scan the presenter’s invitation or enter its code.");
    const takingOver = Boolean(invitation.getView().state.handoverFrom);
    if (invitation.getView().state.destination) {
      throw new Error(takingOver ? "Another timekeeper has already accepted this handover." : "This invitation has already been used. Ask the current timekeeper to select Hand over.");
    }
    const address = { code: invitation.code, sessionId: invitation.getView().state.sessionId };
    const Client = invitation.constructor;
    const host = new Client({ baseUrl: invitation.baseUrl, trackPresence: true });
    try {
      const snapshot = invitation.getView();
      const invite = snapshot.state;
      if (takingOver) openSyncDialog();
      if (new URL(window.location.href).searchParams.has("usePresenterClock") && !invite.recoveredClock) {
        throw new Error("Select Reconnect on the updated presenter and scan its QR to continue this timer.");
      }
      if (invite.recoveredClock) {
        await host.create(invite.preset, {
          clock: { status: invite.status, elapsedMs: snapshot.elapsedMs },
          presets: invite.handoverPresets ?? Transfer.withActivePreset(preferences.presets, invite.preset),
        });
        incomingPresets = invite.handoverPresets || null;
        // A recovered running timer bypasses Start and its user gesture.
        if (invite.status === "running") audio.checkContext();
      } else {
        const preset = takingOver ? invite.preset : preferences.presets[preferences.selectedIndex];
        const options = takingOver ? { handoverFrom: invite.handoverFrom, expectedPresenters: invite.expectedPresenters, presets: invite.handoverPresets } : { presets: preferences.presets };
        await host.create(preset, options);
      }
      if (takingOver && !host.getView().state?.awaitingHandover) throw new Error("Update the relay before handing over.");
      if (takingOver) {
        handoverOfferId = Transfer.ref(invite);
        incomingPresets = invite.handoverPresets || null;
        incomingSound = invite.handoverSound || null;
      }
    } catch (error) { host.leave(); throw error; }
    invitation.onChange = () => {};
    syncIntent = "host";
    syncClient = host;
    pendingInvitation = address;
    host.onChange = onSessionChange;
    setSpeakerView(false, "timer-panel");
    onSessionChange(host.getView());
    try { await publishTimekeeper(invitation); }
    finally { invitation.leave(); }
  }

  async function publishTimekeeper(invitation) {
    const host = syncClient;
    const target = host.getView().state;
    try {
      await invitation.pair({ code: target.code, sessionId: target.sessionId });
      pendingInvitation = null;
      onSessionChange(host.getView());
    } catch (error) {
      if (error.code === "INVITATION_USED" || error.status === 409 || error.status === 404) {
        try { await host.end(); } catch (_) { /* The unpublished host expires on the relay. */ }
        leaveSession(false, true);
        if (error.status === 404) throw new Error("This invitation has expired.");
        throw new Error(target.awaitingHandover ? "Another timekeeper has already accepted this handover." : "Another timekeeper has already paired with this presenter.");
      }
      // An acknowledgement can be lost after the Presenter has received the address.
      // Keep the actual host and its key so it can be shared or retried on reload.
      if (!target.awaitingHandover && host === syncClient && syncConnectionReady(host.getView())) {
        pendingInvitation = null;
        text($("sync-error"), "");
        onSessionChange(host.getView());
        return;
      }
      if (target.awaitingHandover) throw new Error("Waiting for the previous timekeeper. Keep both tabs open while the connection is retried.");
      throw new Error("Pairing was not confirmed. Use this timekeeper’s code on the presenter to reconnect.");
    } finally { rememberSession(); }
  }

  async function connectSession(role, code, restored = null, requestedTransport = null, sessionId = undefined) {
    if (syncOperation) return;
    hideToast();
    joinMayPair = role === "viewer" && !restored && (sessionId === undefined || new URL(window.location.href).searchParams.get("pair") === "1");
    text($("sync-error"), "");
    if (!restored && role === "viewer") {
      try { code = window.PresentationTimerSync.normalizeCode(code); }
      catch (error) { text($("sync-error"), error.message); return; }
    }
    if (!restored && role === "host" && controlBlocked()) return;
    syncOperation = true;
    window.inviteStartup?.connecting();
    renderSync();
    restoringHost = Boolean(restored && role === "host");
    restoringSession = restored ? { sessionId: restored.sessionId, role } : null;
    syncIntent = role;
    cancelSyncDialogClose(true);
    syncDialogAutoClose = !restored || role === "viewer";
    try {
      if (restoringSession && navigator.locks) {
        // Presenter tabs may coexist, but only the bookmark's owner may erase it.
        const owned = await recent.claim(restoringSession);
        if (!owned && role === "host") {
          recent.release();
          throw new Error("This timer is open in another tab. Return to that tab to reconnect.");
        }
      }
      const baseUrl = restored?.baseUrl ?? $("sync-server-input").value.trim();
      renderSync();
      const transport = await selectTransport(baseUrl, restored?.transport || requestedTransport || new URL(window.location.href).searchParams.get("transport"));
      if (transport === "peer") await loadPeerLibrary();
      makeSyncClient(baseUrl, role, transport);
      localRunSuspended = true;
      renderSync();
      if (restored) {
        restoringOffer = role === "host" ? restored.handoverOffer || null : null;
        pendingInvitation = restored.pendingInvitation || null;
        handoverOfferId = restored.handoverOfferId || null;
        incomingPresets = restored.incomingPresets || null;
        incomingSound = handoverOfferId ? restored.incomingSound || null : null;
        if (role === "viewer" && Transfer.address(restored.committedTarget)) {
          attachProbe(restored.committedTarget, false);
        }
        try { await syncClient.restore(restored); }
        finally {
          if (restored.handoverOffer && role === "host") restoreHandoverOffer(restored.handoverOffer);
          if (handoverModeFor(sharedView())) openSyncDialog();
        }
        if (pendingInvitation && role === "host" && syncConnectionReady(sharedView())) {
          pendingInvitation = null;
          onSessionChange(sharedView());
        }
        if (pendingInvitation && role === "host") {
          const Client = syncClient.constructor;
          const invitation = new Client({ baseUrl });
          try {
            await invitation.join(pendingInvitation.code, { sessionId: pendingInvitation.sessionId });
            await publishTimekeeper(invitation);
          } finally { invitation.leave(); }
        }
      } else if (role === "host" || role === "inviter") {
        try { await syncClient.create(preferences.presets[preferences.selectedIndex], role === "inviter" ? { invitation: true } : { presets: preferences.presets }); }
        catch (error) {
          if (role === "inviter" && transport === "relay" && error.status === 404) {
            throw new Error("Update the relay to create a session from the presenter, or create it from the timekeeper.");
          }
          throw error;
        }
      } else {
        await syncClient.join(code, { sessionId });
        if (sharedView()?.state?.invitation) {
          await becomeTimekeeper(syncClient);
        }
      }
      rememberSession();
      if (!restored && role === "host") {
        try { localStorage.setItem(RELAY_URL_KEY, JSON.stringify(baseUrl)); } catch (_) {}
      }
    } catch (error) {
      localRunSuspended = Boolean(pendingInvitation);
      const failedView = sharedView();
      const rejectedJoin = !restored && role === "viewer" && !failedView?.state
        && TERMINAL_SYNC_STATUSES.has(failedView?.connectionStatus);
      if (rejectedJoin) clearDisplayAddress();
      // A known room can be temporarily unreachable while both tabs reload.
      // Let the transport retry in place; terminal failures still open the dialog.
      if (restored && sharedView()?.connectionStatus === "reconnecting") return;
      const hint = error.code === "CONNECTION_TIMEOUT" && syncTransport === "peer"
        ? " If the code is correct, try a different network or an HTTPS relay." : "";
      text($("sync-error"), (error.message || "Could not connect. Please try again.") + hint);
      if (!syncClient?.code || rejectedJoin || (!restored && !failedView?.state && localTimerStarted)
          || (syncIntent === "viewer" && failedView?.state?.invitation)
          || (syncIntent === "inviter" && !restored && !failedView?.state)) {
        restoringHost = false;
        cancelSyncDialogClose(true);
        if (syncClient) {
          syncClient.onChange = () => {};
          syncClient.leave();
        }
        syncClient = null;
        syncIntent = null;
        setSpeakerView(false);
      }
      openSyncDialog();
      if (rejectedJoin) {
        $("join-code-input").focus();
        $("join-code-input").select();
      }
    } finally {
      syncOperation = false;
      if (syncIntent === "inviter" && sharedView()?.state) {
        openSyncDialog();
        if (sharedView().state.destination) followTimekeeper(sharedView().state.destination);
      }
      renderSync();
      paint(currentState());
    }
  }

  function leaveSession(continueLocally = false, preserveLocal = Boolean(pendingInvitation)) {
    startupDialogRequested = false;
    hideToast();
    clearRecentSession();
    clearHandover();
    pendingInvitation = null;
    const previous = continueLocally ? sharedView() : null;
    const needsRecovery = recoveryPending || restoringHost;
    restoringHost = false;
    recoveryPending = false;
    cancelSyncDialogClose(true);
    const old = syncClient;
    syncClient = null;
    syncIntent = null;
    old?.leave();
    sharedCues.reset();
    remotePresetSignature = "";
    viewerDisplayReady = false;
    stopBells();
    localRunSuspended = false;
    if (!preserveLocal) {
      clearLocalRun();
      timer.setPreset(preferences.presets[preferences.selectedIndex]);
    }
    if (previous?.state && previous.state.status !== "ready") {
      timer.restore({ elapsedMs: previous.elapsedMs, running: previous.state.status === "running" });
      localTimerStarted = true;
      recoveryPending = needsRecovery;
      notify("Continuing on this device. Reconnect the presenter display before sharing again.");
    }
    clearTabSession();
    $("sync-dialog").close();
    text($("sync-error"), "");
    setSpeakerView(false);
    updateWakeLock(true);
    populateForm();
    renderSync();
    paint(currentState());
    fitDisplay();
  }

  async function reopenRecent(saved, explicit = false) {
    if (!saved || syncClient || syncOperation) return false;
    syncOperation = true;
    let owned;
    try { owned = await recent.claim(saved); }
    finally { syncOperation = false; }
    if (!owned) {
      recent.release();
      if (explicit) {
        openSyncDialog();
        text($("sync-error"), "This timer is open in another tab. Return to that tab to reconnect.");
      }
      return explicit;
    }
    const current = saved.role === "host" ? recent.readHost() || recent.read() : recent.read();
    if (current?.sessionId !== saved.sessionId || current.role !== saved.role) { recent.release(); return false; }
    saved = current;
    recentRecord = saved;
    // On browsers without locks only a closed tab publishes a bookmark.
    // Consume it now to avoid restoring it in another tab.
    if (!navigator.locks) recent.forget(saved.sessionId, saved.role);
    $("sync-server-input").value = saved.baseUrl;
    await connectSession(saved.role, saved.code, saved);
    return true;
  }

  async function bootstrapSession() {
    const url = new URL(window.location.href);
    const code = url.searchParams.get("room");
    const defaultRelay = document.querySelector('meta[name="presentation-timer-relay"]')?.getAttribute("content")?.trim() || "";
    let savedRelay;
    try { savedRelay = readStoredJson(localStorage, RELAY_URL_KEY); } catch (_) {}
    $("sync-server-input").value = typeof savedRelay === "string" ? savedRelay : defaultRelay || $("sync-server-input").value;
    let saved;
    try { saved = readStoredJson(sessionStorage, ACTIVE_SESSION_KEY); } catch (_) {}
    if (code) {
      $("sync-server-input").value = url.searchParams.get("server") || "";
      const sessionId = url.searchParams.get("session");
      if (!window.PresentationTimerSync.isValidSessionId(sessionId)) {
        text($("sync-error"), "This display link is incomplete or from an older version. Ask the timekeeper for a new link, or enter the current six-digit code.");
        openSyncDialog();
        return;
      }
      $("join-code-input").value = code;
      updateJoinButton();
      const transport = url.searchParams.get("transport");
      const invitation = url.searchParams.has("pair");
      const recoveryLink = !invitation && url.searchParams.get("reconnect") === "1";
      const matchesLink = record => record?.code === code && record.sessionId === sessionId
        && record.transport === transport && record.baseUrl === $("sync-server-input").value;
      const hostBookmark = recoveryLink && recent.readHost();
      const previous = matchesLink(hostBookmark) ? hostBookmark : recent.read();
      if (!invitation && matchesLink(previous) && (recoveryLink ? previous.role === "host" : !saved && previous.role === "viewer")
          && await reopenRecent(previous, recoveryLink)) return;
      if (recoveryLink) {
        const target = Run.recoveryTarget(url, matchesLink, saved);
        if (target?.saved) {
          await connectSession("host", code, target.saved);
        } else if (target) {
          updateDisplayAddress(target.url);
          await connectSession("viewer", target.code, null, transport, target.sessionId);
        } else {
          openSyncDialog();
          text($("sync-error"), "On the original timekeeper device, reload the timer tab. If you closed it, open this link in the browser you used before. For a different browser, select Reconnect on the presenter and scan the refreshed QR.");
        }
        return;
      }
      const sameDisplay = !invitation && matchesLink(saved) && saved.role === "viewer" && !saved.hostToken;
      await connectSession("viewer", code, sameDisplay ? saved : null, transport, sessionId);
      return;
    }
    if (saved?.code && typeof saved.baseUrl === "string") {
      $("sync-server-input").value = saved.baseUrl;
      await connectSession(saved.role === "inviter" ? "inviter" : saved.hostToken ? "host" : "viewer", saved.code, saved);
    } else if (!localTimerStarted) {
      await reopenRecent(recent.read());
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
    if (face.classList.contains("connection-pending")) return;
    const width = face.clientWidth;
    const height = face.clientHeight;
    if (!width || !height) return;
    const faceStyle = getComputedStyle(face);
    const innerHeight = height - parseFloat(faceStyle.paddingTop) - parseFloat(faceStyle.paddingBottom);
    const heading = $("phase-heading").parentElement;
    let stageSize = Math.max(22, Math.min(width * 0.085, innerHeight * 0.18, 150));
    heading.style.fontSize = `${Math.floor(stageSize)}px`;
    const headingWidth = heading.getBoundingClientRect().width;
    if (headingWidth > width - 12) {
      stageSize *= (width - 12) / headingWidth;
      heading.style.fontSize = `${Math.floor(stageSize)}px`;
    }
    // Reserve this row in every state: Pause must never move or shrink the clock.
    face.style.setProperty("--pause-size", `${Math.max(innerHeight < 160 ? 16 : 22, Math.min(56, Math.round(stageSize * 0.56), Math.floor(innerHeight * 0.13)))}px`);
    face.style.setProperty("--pause-gap", `${Math.max(2, Math.min(12, Math.round(stageSize * 0.12)))}px`);
    const display = $("countdown");
    display.style.fontSize = "100px";
    const referenceWidth = display.getBoundingClientRect().width;
    const referenceHeight = display.getBoundingClientRect().height;
    const displayStyle = getComputedStyle(display);
    const margins = parseFloat(displayStyle.marginTop) + parseFloat(displayStyle.marginBottom);
    const availableHeight = innerHeight - heading.getBoundingClientRect().height
      - $("pause-slot").getBoundingClientRect().height - margins - 6;
    const size = Math.floor(Math.min((width - 8) / referenceWidth * 100, availableHeight / referenceHeight * 100));
    display.style.fontSize = `${Math.max(32, size)}px`;
  }

  function scheduleDisplayFit() {
    if (fitFrame === null) fitFrame = requestAnimationFrame(fitDisplay);
  }

  function text(element, value) {
    if (element.textContent !== value) element.textContent = value;
  }

  function hideToast() {
    clearTimeout(toastTimeout);
    $("toast").hidden = true;
    text($("toast"), "");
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
    const preset = draft();
    // The name can be edited independently of otherwise valid timings.
    const valid = validatePreset({ ...preset, name: "Preview" }).valid;
    text($("preset-summary-duration"), valid
      ? `${durationLabel(preset.talkEnd)} talk + ${durationLabel(preset.sessionEnd - preset.talkEnd)} Q&A` : "");
    text($("preset-summary-reminder"), valid
      ? `Reminder: ${durationLabel(preset.talkEnd - preset.warning)} before talk ends` : "");
  }

  function updatePresetTabStop(focused) {
    const stop = tabs.includes(focused) ? focused : tabs[preferences.selectedIndex];
    for (const tab of tabs) tab.tabIndex = tab === stop ? 0 : -1;
  }

  function renderPresets() {
    updatePresetTabStop(document.activeElement);
    preferences.presets.forEach((preset, index) => {
      const tab = tabs[index];
      const selected = index === preferences.selectedIndex;
      tab.classList.toggle("selected", selected);
      tab.setAttribute("aria-selected", String(selected));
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

  function hasActiveTalk(view = sharedView()) {
    return view ? Boolean(view.state && view.state.status !== "ready") : localTimerStarted || timer.running;
  }

  // The dialog never pauses a talk. A late confirmation cannot reset a
  // different talk or act on a replacement connection.
  let pendingChange = null;
  function askToReset(note, label, apply) {
    if (pendingChange) return;
    pendingChange = { client: syncClient, runId: sharedView()?.state?.runId, running: isRunning(), apply };
    text($("change-note"), note);
    text($("change-confirm"), label);
    $("change-dialog").showModal();
  }

  function cancelChange() {
    pendingChange = null;
    $("change-dialog").close();
  }
  $("change-dialog").addEventListener("cancel", () => { pendingChange = null; });
  $("change-cancel").addEventListener("click", cancelChange);
  $("change-confirm").addEventListener("click", async () => {
    const choice = pendingChange;
    cancelChange();
    if (!choice || choice.client !== syncClient || choice.runId !== sharedView()?.state?.runId
        || controlBlocked() || !hasActiveTalk() || choice.running !== isRunning()) return;
    await choice.apply();
  });

  // Only an explicit Save reads the form. A queued native close event must
  // never allow a discarded edit to change the next talk or a new session.
  async function applyDraft(confirmed = false) {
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
      if (hasActiveTalk() && !confirmed) {
        askToReset("Saving this preset will reset the current timer.", "Save & reset", async () => {
          if (await applyDraft(true)) $("settings-dialog").close();
        });
        return false;
      }
      if (shared) {
        try { await withQuietBells(() => sendTimerCommand("set-preset", $("save-preset-button"), { preset: edited, presets: Transfer.withActivePreset(preferences.presets, edited) })); }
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
    if (!storageAvailable) notify("Settings cannot be saved in this browser.");
    return true;
  }

  async function choosePreset(index, confirmed = false) {
    const state = sharedView();
    if (controlBlocked()) return;
    if (index === preferences.selectedIndex) return;
    if (hasActiveTalk(state) && !confirmed) {
      askToReset("Switching to “" + preferences.presets[index].name + "” will reset the current timer.",
        "Switch & reset", () => choosePreset(index, true));
      return;
    }
    if (state) {
      try { await withQuietBells(() => sendTimerCommand("set-preset", tabs[index], { preset: preferences.presets[index], presets: preferences.presets })); }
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

  function shouldKeepScreenAwake() {
    if (document.visibilityState !== "visible") return false;
    const view = sharedView();
    // A pending or ended shared session must not fall back to Display mode.
    if (syncClient) return Boolean(view?.state && !TERMINAL_SYNC_STATUSES.has(view.connectionStatus));
    return localTimerStarted || timer.running || document.body.classList.contains("speaker-mode");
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
      timeline.setAttribute("aria-label", `Reminder at ${formatTime(preset.warning)}. Talk ends at ${formatTime(preset.talkEnd)}. Q&A ends at ${formatTime(preset.sessionEnd)}.`);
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
  }

  function renderRecovery(state, visible, blocked) {
    const dialog = $("recovery-dialog");
    document.body.classList.toggle("recovery-open", visible);
    if (!visible) {
      if (dialog.open) dialog.close();
      $("recovery-failure").hidden = true;
      return;
    }
    const action = state.running ? "Continue" : "Resume";
    const bellsWanted = preferences.autoBells && preferences.volume > 0;
    const status = state.running ? "The timer is still running." : "The timer is paused.";
    text($("recovery-message"), status + (bellsWanted ? " Press " + action + " to enable bells." : " Automatic bells are muted."));
    text($("recovery-phase"), state.label);
    text($("recovery-time"), formatTime(state.displaySeconds));
    text($("recovery-action-label"), action);
    $("recovery-message").classList.toggle("wait-indicator", recoveryBusy || Boolean(sharedView()?.pending));
    $("recovery-reset").disabled = blocked || recoveryBusy;
    $("recovery-continue").disabled = blocked || recoveryBusy;
    $("recovery-silent").disabled = blocked || recoveryBusy;
    if (!dialog.open) dialog.showModal();
  }

  function renderTimerOptions(state, unavailable) {
    const mute = $("mute-state");
    mute.hidden = isViewer() || (preferences.volume > 0 && preferences.autoBells);
    if (!mute.hidden) text(mute, preferences.volume === 0 ? "Bells muted" : "Auto bells off");
    text($("sound-announcement"), mute.hidden ? "" : mute.textContent);
    for (const id of ["settings-clock", "sync-clock"]) {
      const clock = $(id);
      clock.hidden = Boolean(unavailable || isViewer() || recoveryPending || !state.running);
      if (!clock.hidden) text(clock, state.label + " · " + formatTime(state.displaySeconds));
    }
  }

  function paint(state) {
    const shared = sharedView();
    // A paused timer has started, even if it was paused within its first
    // millisecond. Shared sessions already expose this distinction as status.
    const activeTime = shared?.state ? shared.state.status !== "ready"
      : localTimerStarted || state.running || state.elapsedMs > 0;
    const sending = shared?.pending && timerCommand?.client === syncClient && shared.connected;
    const slowCommand = sending && shared.state?.revision === timerCommand.revision && performance.now() - timerCommand.startedAt >= 600;
    // Action handlers still reject duplicate commands immediately. Keep the controls
    // visually steady while a connected timekeeper waits for an acknowledgement.
    const blocked = controlBlocked(shared, shared?.pending && !sending);
    const runState = state.running ? "running" : activeTime ? "paused" : "ready";
    if (pendingChange && (!activeTime || pendingChange.running !== state.running || pendingChange.client !== syncClient
        || pendingChange.runId !== shared?.state?.runId)) cancelChange();
    rememberLocalRun(state);
    if (isViewer() || shared?.state?.status === "ready" || TERMINAL_SYNC_STATUSES.has(shared?.connectionStatus)
      || (!shared && !activeTime)) recoveryPending = false;
    const recovering = recoveryPending && activeTime && !isViewer();
    showAudioRecovery();
    if (!recovering && !restoringHost && state.bell && state.running && preferences.autoBells && !isViewer()) soundBells(state.bell, true);
    renderSync(shared);
    updateSyncDialogClose(shared);
    // The marker follows the timestamp on every paint, including subsecond
    // updates. The much larger timer text only needs changing once per second.
    paintTimeline(state, shared);
    const paintSignature = JSON.stringify([lastTimelinePreset, runState === "paused" ? state.elapsedMs : null, state.phase, state.displaySeconds, runState, blocked,
      recovering, recoveryBusy, bootstrapping, $("sync-dialog").open, syncOperation, shared?.state?.invitation, Boolean(shared?.state?.recoveredClock),
      preferences.autoBells, preferences.volume, shared?.pending, shared?.connectionStatus, Boolean(shared?.state), isViewer(), slowCommand]);
    if (paintSignature === lastPaintSignature) return;
    lastPaintSignature = paintSignature;
    // Leave connection recovery accessible until the shared clock can accept commands.
    renderRecovery(state, recovering && !bootstrapping && !$("sync-dialog").open && (!shared || shared.connected) && !syncOperation, blocked);
    document.body.dataset.state = runState;
    renderClockFace(state, shared, activeTime);
    const pauseAction = state.running;
    const actionLabel = state.running ? "Pause" : activeTime ? "Resume" : "Start";
    const startWaiting = Boolean(shared?.pending && !sending);
    if (timerCommand) timerCommand.button.classList.toggle("command-pending", Boolean(slowCommand));
    $("start-button").classList.toggle("wait-indicator", startWaiting);
    $("save-preset-button").classList.toggle("wait-indicator", Boolean(shared?.pending && !sending));
    text($("start-label"), startWaiting ? "Syncing…" : actionLabel);
    $("start-icon").querySelector("use").setAttribute("href", pauseAction ? "#i-pause" : "#i-play");
    $("start-button").setAttribute("aria-label", startWaiting ? "Syncing timer" : actionLabel + " timer");
    $("start-button").title = actionLabel + " (Space)";
    $("start-button").disabled = blocked;
    $("reset-button").disabled = !activeTime || blocked;
    $("bell-button").disabled = preferences.volume === 0 || isViewer() || Boolean(shared?.state?.awaitingHandover || shared?.state?.handoverCommitted);
    $("test-bell").disabled = $("bell-button").disabled;
    $("preset-editor").disabled = blocked || Boolean(sending && timerCommand.type === "set-preset");
    if (blocked !== lastEditingBlocked) {
      tabs.forEach((tab) => { tab.disabled = blocked; });
      lastEditingBlocked = blocked;
    }
  }

  // Resolve the visible state once. A connection message must not inherit
  // the previous talk's color, heading, pause indicator or live announcement.
  function renderClockFace(state, shared, activeTime) {
    const terminal = TERMINAL_SYNC_STATUSES.has(shared?.connectionStatus);
    const connecting = Boolean(shared && !terminal
      && (!shared.state || (shared.state.invitation && !shared.state.recoveredClock)));
    const unavailable = connecting || terminal;
    const showPhase = activeTime || unavailable;
    const wrapUp = !unavailable && activeTime && state.phase === "warning";
    const digits = terminal ? "--:--" : formatTime(state.displaySeconds);
    let heading = state.label;
    let announcement = "";
    if (terminal) {
      heading = shared.connectionStatus === "expired" ? "SESSION ENDED"
        : shared.connectionStatus === "replaced" ? "SESSION CHANGED" : "DISCONNECTED";
      announcement = heading.toLowerCase() + ".";
    } else if (connecting) {
      heading = syncIntent === "inviter" ? "Waiting for timekeeper" : "Connecting…";
    } else if (activeTime) {
      announcement = wrapUp ? "Wrap up." : state.phase === "qa" ? "Q and A."
        : state.phase === "overtime" ? "Overtime." : "Presentation.";
    }
    document.body.dataset.phase = unavailable ? "connection" : state.phase;
    $("timer-face").classList.toggle("connection-pending", connecting);
    text($("phase-heading"), heading);
    $("phase-heading").classList.toggle("phase-hidden", !showPhase);
    $("phase-heading").setAttribute("aria-hidden", String(!showPhase));
    $("pause-indicator").hidden = unavailable || !activeTime || state.running;
    text($("time-digits"), digits);
    $("countdown").setAttribute("aria-hidden", String(connecting));
    $("countdown").setAttribute("aria-label", unavailable ? heading.toLowerCase()
      : `${wrapUp ? "Wrap up. " : ""}${digits} ${state.phase === "overtime" ? "over time" : "remaining"}`);
    text($("phase-announcement"), announcement);
    renderTimerOptions(state, unavailable);
    const signature = `${heading}:${digits.length}:${connecting}`;
    if (signature !== layoutSignature) {
      layoutSignature = signature;
      scheduleDisplayFit();
    }
  }

  async function recoverTimer(withoutSound = false) {
    if (recoveryBusy || !recoveryPending || controlBlocked()) return;
    recoveryBusy = true;
    paint(currentState());
    const client = syncClient;
    const runId = sharedView()?.state?.runId;
    try {
      // Start audio in the original user gesture. Keep the prompt visible on failure.
      const sound = withoutSound ? false : await enableBellSound();
      if (!recoveryPending || client !== syncClient || runId !== sharedView()?.state?.runId || controlBlocked()) return;
      if (!sound && !withoutSound && preferences.autoBells && preferences.volume > 0) {
        $("recovery-failure").hidden = false;
        return;
      }
      if (!isRunning()) {
        if (client) await client.command("start");
        else timer.start();
      }
      currentState(); // Consume any milestones crossed before the choice.
      recoveryPending = false;
      updateWakeLock(true);
    } catch (error) {
      notify(error.message);
    } finally {
      recoveryBusy = false;
      paint(currentState());
    }
  }

  async function sendTimerCommand(type, button, extra) {
    const view = sharedView();
    const command = { client: syncClient, type, button, revision: view.state.revision, startedAt: performance.now(),
      holdElapsedMs: view.running && type !== "start" ? view.elapsedMs : null };
    timerCommand = command;
    button.setAttribute("aria-busy", "true");
    try { await command.client.command(type, extra); }
    finally {
      button.setAttribute("aria-busy", "false");
      button.classList.remove("command-pending");
      if (timerCommand === command) timerCommand = null;
    }
  }

  async function toggleTimer() {
    if (controlBlocked() || recoveryPending) return;
    const shared = sharedView();
    if (preferences.volume > 0 && !(shared ? shared.running : timer.running)) enableBellSound();
    if (shared) {
      try {
        if (shared.running) await withQuietBells(() => sendTimerCommand("pause", $("start-button")));
        else await sendTimerCommand("start", $("start-button"));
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
      // Starting a standalone timer supersedes copied room credentials in this tab.
      clearTabSession();
      timer.start();
      recoveryPending = false;
      localTimerStarted = true;
      paint(currentState());
      updateWakeLock(true);
    }
  }

  async function resetTimer(confirmed = false) {
    const view = sharedView();
    if (controlBlocked(view)) return;
    const activeTime = view?.state ? view.state.status !== "ready"
      : localTimerStarted || timer.running || timer.getElapsedMs() > 0;
    if (!activeTime) return;
    if (!confirmed && !recoveryPending && isRunning()) {
      askToReset(view ? "The timer will reset on all displays." : "The current elapsed time will be lost.",
        "Reset", () => resetTimer(true));
      return;
    }
    const previousFocus = document.activeElement;
    if (view) {
      try {
        await withQuietBells(() => recoveryPending ? syncClient.command("reset") : sendTimerCommand("reset", $("reset-button")));
      }
      catch (error) { notify(error.message); return; }
    }
    clearLocalRun();
    stopBells();
    updateWakeLock(true);
    paint(currentState());
    if (!document.querySelector("dialog[open]") && (document.activeElement === previousFocus || document.activeElement === document.body)) {
      (document.body.classList.contains("speaker-mode") ? $("timer-panel") : $("start-button")).focus({ preventScroll: true });
    }
  }

  function setSpeakerView(enabled, focusTarget = enabled ? "timer-panel" : "speaker-button") {
    if (!enabled && isViewer()) { openSyncDialog(); return; }
    document.body.classList.toggle("speaker-mode", enabled);
    updateWakeLock(true);
    $("speaker-button").setAttribute("aria-pressed", String(enabled));
    if (!document.querySelector("dialog[open]")) $(focusTarget).focus({ preventScroll: true });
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

  $("recovery-dialog").addEventListener("cancel", (event) => event.preventDefault());
  $("recovery-reset").addEventListener("click", () => { if (!recoveryBusy) return resetTimer(); });
  $("recovery-continue").addEventListener("click", () => recoverTimer());
  $("recovery-silent").addEventListener("click", () => recoverTimer(true));
  $("resume-sound-button").addEventListener("click", async () => {
    if (await enableBellSound()) $("timer-panel").focus({ preventScroll: true });
    else notify("Sound is unavailable. Check your browser’s audio settings.");
  });
  $("continue-local-button").addEventListener("click", () => {
    const view = sharedView();
    if (!isViewer() && view?.state && !view.connected && !view.pending && !syncOperation) leaveSession(true);
  });
  window.addEventListener("pagehide", (event) => {
    const view = sharedView();
    const closing = !event.persisted;
    // During a reconnect, retain the last confirmed snapshot.
    if (ENDED_SYNC_STATUSES.has(view?.connectionStatus)) forgetEndedSession();
    else if (view?.state && !syncOperation && !view.pending && view.connected) rememberSession(true, closing);
    else if (!view?.state) rememberLocalRun(currentState(), true);
    if (closing) {
      if (recentRecord && (!navigator.locks || recent.owns(recentRecord))) recent.save(recentRecord);
      recent.release();
    }
    if (!view?.state || syncOperation || view.pending || !view.connected) return;
    if (!event.persisted && syncTransport === "peer" && !handoverModeFor(view) && !pendingInvitation) {
      // Release this tab's signaling ID without ending the shared session.
      syncClient.onChange = () => {};
      syncClient.leave();
    }
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) syncClient?.refresh().catch(() => {});
  });
  function openSettings(soundOnly = false) {
    if (isViewer()) return;
    const dialog = $("settings-dialog");
    if (!dialog.open) populateForm();
    text($("settings-title"), soundOnly ? "Bell settings" : "Settings");
    $("preset-form").hidden = soundOnly;
    $("quick-done").hidden = !soundOnly;
    dialog.showModal();
    dialog.scrollTop = 0;
  }
  $("settings-button").addEventListener("click", () => openSettings());
  $("mute-state").addEventListener("click", () => openSettings(true));
  $("quick-done").addEventListener("click", () => $("settings-dialog").close());
  $("close-settings").addEventListener("click", () => $("settings-dialog").close());
  $("settings-dialog").addEventListener("close", () => {
    if (!$("settings-dialog").open) populateForm();
  });
  document.querySelectorAll("dialog").forEach((dialog) => {
    dialog.addEventListener("close", () => {
      if (dialog.contains($("toast"))) {
        const visibleDialog = [...document.querySelectorAll("dialog[open]")].at(-1);
        (visibleDialog || document.body).append($("toast"));
      }
    });
  });
  const helpFrame = $("help-frame");
  const helpOrigin = window.location.protocol === "file:" ? "*" : window.location.origin;
  let helpRequest = null;
  let helpRequestId = 0;
  function revealHelpSection() {
    // An iframe hidden by a closed dialog cannot reliably scroll. Wait until
    // the dialog is visible, and keep the request until the guide receives it.
    requestAnimationFrame(() => {
      if ($("help-dialog").open && helpRequest) helpFrame.contentWindow?.postMessage(helpRequest, helpOrigin);
    });
  }
  helpFrame.addEventListener("load", revealHelpSection);
  document.querySelectorAll("[data-help]").forEach((button) => {
    button.addEventListener("click", () => {
      const section = button.dataset.help;
      const guide = /^ja(?:-|$)/i.test(navigator.language) ? "./guide.ja.html" : "./guide.html";
      helpRequest = section ? { type: "presentation-timer:show-help-section", requestId: ++helpRequestId, hash: `#${section}` } : null;
      if (!helpFrame.getAttribute("src")) helpFrame.src = guide + (section ? `#${section}` : "");
      $("help-dialog").showModal();
      if (helpRequest) revealHelpSection();
    });
  });
  $("close-help").addEventListener("click", () => $("help-dialog").close());
  window.addEventListener("message", (event) => {
    if (event.source !== helpFrame.contentWindow || event.origin !== window.location.origin) return;
    if (event.data?.type === "presentation-timer:close-help" && $("help-dialog").open) $("help-dialog").close();
    // Do not retain a contextual target across the reader's own language or
    // anchor navigation. A late acknowledgement cannot cancel a newer request.
    if (event.data?.type === "presentation-timer:help-section-shown" && event.data.requestId === helpRequest?.requestId) helpRequest = null;
  });
  $("preset-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (await applyDraft()) $("settings-dialog").close();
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
  // Browse without changing a talk. Enter and Space activate the focused
  // button through its native click, and Tab returns to the selected preset.
  $("preset-tabs").addEventListener("focusin", event => updatePresetTabStop(event.target));
  $("preset-tabs").addEventListener("focusout", event => updatePresetTabStop(event.relatedTarget));
  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => choosePreset(index));
    tab.addEventListener("keydown", (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing) return;
      let next;
      if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
      if (event.key === "ArrowLeft") next = (index + tabs.length - 1) % tabs.length;
      if (event.key === "Home") next = 0;
      if (event.key === "End") next = tabs.length - 1;
      if (next !== undefined) {
        event.preventDefault();
        tabs[next].focus({ preventScroll: true });
      }
    });
  });
  $("start-button").addEventListener("click", toggleTimer);
  $("reset-button").addEventListener("click", () => resetTimer());
  // Strike on press, not release. Keep a click path for assistive technology,
  // while suppressing the following pointer click so one press is one bell.
  $("bell-button").addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.isPrimary === false || $("bell-button").disabled) return;
    event.preventDefault();
    $("bell-button").focus({ preventScroll: true });
    if (event.pointerType !== "mouse" && bell.context?.state !== "running") {
      // Touch/pen may unlock browser audio only on release. Prepare the
      // recording now; subsequent presses use the immediate path below.
      deferredBellPointer = event.pointerId;
      enableBellSound();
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
  $("test-bell").addEventListener("click", () => soundBells(1));
  $("auto-bells").checked = preferences.autoBells;
  $("auto-bells").addEventListener("change", (event) => {
    preferences.autoBells = event.target.checked;
    if (!preferences.autoBells) stopBells();
    else if (isRunning() && preferences.volume > 0 && bell.context?.state !== "running") enableBellSound();
    savePreferences();
    paint(currentState());
  });
  $("volume-input").value = String(Math.round(preferences.volume * 100));
  text($("volume-output"), `${Math.round(preferences.volume * 100)}%`);
  $("volume-input").addEventListener("input", (event) => {
    const value = Number(event.target.value);
    const wasMuted = preferences.volume === 0;
    preferences.volume = value / 100;
    if (value === 0) stopBells();
    bell.setVolume(preferences.volume);
    if (wasMuted && value > 0 && isRunning() && bell.context?.state !== "running") enableBellSound();
    text($("volume-output"), `${value}%`);
    savePreferences();
    paint(currentState());
  });
  $("speaker-button").addEventListener("click", () => setSpeakerView(!document.body.classList.contains("speaker-mode")));
  $("exit-speaker-button").addEventListener("click", () => setSpeakerView(false));
  if (!document.documentElement.requestFullscreen || document.fullscreenEnabled === false) {
    $("fullscreen-button").hidden = true;
    $("display-fullscreen-button").hidden = true;
  }
  $("fullscreen-button").addEventListener("click", toggleFullscreen);
  $("display-fullscreen-button").addEventListener("click", toggleFullscreen);
  document.addEventListener("fullscreenchange", () => {
    const active = Boolean(document.fullscreenElement);
    const label = active ? "Exit full screen" : "Full screen";
    text($("fullscreen-label"), active ? "Exit" : label);
    for (const id of ["fullscreen-button", "display-fullscreen-button"]) {
      $(id).querySelector("use").setAttribute("href", active ? "#i-collapse" : "#i-expand");
    }
    $("fullscreen-button").setAttribute("aria-label", label);
    $("fullscreen-button").setAttribute("title", `${label} (F)`);
    $("display-fullscreen-button").setAttribute("aria-label", label);
    $("display-fullscreen-button").setAttribute("title", label);
    $("fullscreen-button").setAttribute("aria-pressed", String(active));
    $("display-fullscreen-button").setAttribute("aria-pressed", String(active));
  });

  $("sync-button").addEventListener("click", openSyncDialog);

  $("close-sync").addEventListener("click", dismissConnection);
  $("sync-dialog").addEventListener("close", () => {
    // Native close events are queued; an older event must not cancel a dialog
    // that has already been reopened for another connection attempt.
    if (!$("sync-dialog").open) {
      if (recovery.owner && !recovery.invite?.getView().state?.invitation) recovery.discard();
      cancelSyncDialogClose(true);
    }
  });
  $("create-session-button").addEventListener("click", () => connectSession("host"));
  $("create-presenter-button").addEventListener("click", () => connectSession("inviter"));
  function updateJoinButton() {
    $("join-session-button").disabled = syncOperation || !/^\d{6}$/.test($("join-code-input").value);
  }
  $("join-code-input").addEventListener("input", (event) => {
    const field = event.target;
    field.value = field.value.replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0))
      .replace(/[\s-]/g, "");
    const invalid = /\D/.test(field.value) || field.value.length > 6;
    field.setAttribute("aria-invalid", String(invalid));
    text($("sync-error"), invalid ? "Enter exactly six digits." : "");
    updateJoinButton();
  });
  $("join-session-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = $("join-code-input").value;
    if (!/^\d{6}$/.test(input)) return;
    const server = $("sync-server-input").value.trim().replace(/\/+$/, "");
    let code;
    try { code = window.PresentationTimerSync.normalizeCode(input); } catch (_) {}
    const previous = [recent.readHost(), recent.read()].find(record =>
      record && record.code === code && (!server || record.baseUrl === server));
    if (previous && await reopenRecent(previous, true)) return;
    connectSession("viewer", input);
  });
  function setInviteLink(inputId, buttonId, url) {
    const input = $(inputId);
    $(buttonId).hidden = !url;
    if (input.value !== url) {
      input.value = url;
      input.hidden = true;
      text($(buttonId), "Copy link");
    }
  }

  function bindCopyLink(buttonId, inputId) {
    const button = $(buttonId);
    const input = $(inputId);
    let timeout;
    button.addEventListener("click", async () => {
      const link = input.value;
      if (!link) return;
      try {
        await navigator.clipboard.writeText(link);
        if (input.value !== link) return;
        text(button, "Copied");
        clearTimeout(timeout);
        timeout = setTimeout(() => text(button, "Copy link"), 2000);
      } catch (_) {
        if (input.value !== link) return;
        input.hidden = false;
        input.focus();
        input.select();
        notify("Copy the selected link.");
      }
    });
  }

  bindCopyLink("copy-display-link", "display-link-input");
  bindCopyLink("handover-copy", "handover-link-input");
  // Leave and Disconnect only affect this device. End session affects every
  // display. Bind confirmation to this client, room and talk, even on retries.
  function canEndSession(view) {
    return syncIntent === "host" && !syncOperation && !pendingInvitation && view?.connected
      && view.state && !view.pending && !TERMINAL_SYNC_STATUSES.has(view.connectionStatus)
      && !handoverModeFor(view);
  }
  function sameEndTarget(view) {
    return endRequest && canEndSession(view) && syncClient === endRequest.client
      && view.state.sessionId === endRequest.sessionId && view.state.runId === endRequest.runId;
  }
  function cancelEndSession() {
    const resumeWaiting = endRequest?.autoClose && sameEndTarget(sharedView());
    endRequest = null;
    $("end-session-dialog").close();
    if (resumeWaiting) {
      syncDialogAutoClose = true;
      updateSyncDialogClose(sharedView());
    }
  }
  $("end-session-cancel").addEventListener("click", cancelEndSession);
  $("end-session-dialog").addEventListener("cancel", cancelEndSession);
  $("end-session-confirm").addEventListener("click", () => {
    const valid = $("end-session-dialog").open && sameEndTarget(sharedView());
    if (valid) endRequest.autoClose = false;
    cancelEndSession();
    if (valid) return leaveOrEndSession(true);
  });
  $("leave-session-button").addEventListener("click", () => leaveOrEndSession(false));
  async function leaveOrEndSession(confirmed) {
    if (syncOperation) return;
    const view = sharedView();
    const cancelInvitation = syncIntent === "inviter";
    const cancelPairing = Boolean(pendingInvitation);
    const disconnect = syncIntent === "host" && !cancelPairing && !handoverModeFor(view) && !view?.connected && !view?.pending;
    if ((isViewer() && syncIntent !== "inviter") || !view?.state || TERMINAL_SYNC_STATUSES.has(view.connectionStatus) || disconnect) {
      leaveSession();
      if (cancelInvitation || cancelPairing) openSyncDialog();
      return;
    }
    if (view.pending) return;
    if (!cancelInvitation && !cancelPairing) {
      if (!canEndSession(view)) return;
      if (!confirmed) {
        endRequest = { client: syncClient, sessionId: view.state.sessionId, runId: view.state.runId,
          autoClose: syncDialogAutoClose };
        cancelSyncDialogClose(true);
        $("end-session-dialog").showModal();
        return;
      }
    }
    syncOperation = true;
    renderSync();
    try {
      await withQuietBells(() => syncClient.end());
      leaveSession(false, cancelPairing);
      if (cancelInvitation || cancelPairing) openSyncDialog();
    } catch (error) {
      if (cancelInvitation || cancelPairing) {
        leaveSession(false, cancelPairing);
        openSyncDialog();
        text($("sync-error"), "Disconnected on this device. Server cancellation could not be confirmed.");
      } else text($("sync-error"), error.message);
    }
    finally { syncOperation = false; renderSync(); paint(currentState()); }
  }
  window.addEventListener("focus", () => {
    updateWakeLock(true);
    syncClient?.refresh().catch(() => {});
  });
  window.addEventListener("online", () => {
    syncClient?.refresh().catch(() => {});
    recovery.retry();
  });
  document.addEventListener("keydown", (event) => {
    if (bootstrapping || event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.isComposing) return;
    if (document.querySelector("dialog[open]")) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.matches("input, textarea, select") || target.isContentEditable)) return;
    const key = event.key.toLowerCase();
    if (isViewer() && !["f", "s", "escape"].includes(key)) return;
    if (key === " ") {
      if (target instanceof HTMLElement && target.closest("button,a")) return;
      event.preventDefault();
      toggleTimer();
    } else if (key === "b") { event.preventDefault(); if (!recoveryPending) soundBells(1); }
    else if (key === "r") { event.preventDefault(); resetTimer(); }
    else if (key === "f") { event.preventDefault(); toggleFullscreen(); }
    else if (key === "s") { event.preventDefault(); setSpeakerView(!document.body.classList.contains("speaker-mode")); }
    else if (key === "escape" && document.body.classList.contains("speaker-mode")) setSpeakerView(false);
    else if (["1", "2", "3"].includes(key)) choosePreset(Number(key) - 1);
  });
  document.addEventListener("visibilitychange", () => {
    paint(currentState());
    if (document.visibilityState === "visible" && isRunning()) {
      if (!isViewer() && preferences.autoBells && preferences.volume > 0) {
        audio.checkContext();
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
  setInterval(advanceHandover, 500);
  function finishStartup() {
    bootstrapping = false;
    if (startupDialogRequested) {
      startupDialogRequested = false;
      openSyncDialog();
    }
    paint(currentState());
    // Resolve the final role, clock and CSS dimensions before revealing the UI.
    fitDisplay();
  }
  bootstrapSession().then(() => {
    if (window.inviteStartup) window.inviteStartup.ready(finishStartup);
    else finishStartup();
  }, error => {
    window.inviteStartup?.failed();
    console.error("Could not open the timer session.", error);
  });
})();
