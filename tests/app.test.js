"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const DIST = join(__dirname, "../dist");
const inviteBootstrap = readFileSync(join(DIST, "index.html"), "utf8").match(/<script id="invite-bootstrap">([\s\S]*?)<\/script>/)[1];
const SETTINGS_KEY = "presentation-timer.settings.v1";
const SESSION_KEY = "presentation-timer.active-session.v1";
const RECENT_KEY = "presentation-timer.recent-session.v1:/presentation-timer/";
const SESSION_ID = "ab".repeat(16);
const LOCAL = {
  presets: [
    { id: "short", name: "My short talk", warning: 90, talkEnd: 120, sessionEnd: 180 },
    { id: "standard", name: "My standard talk", warning: 240, talkEnd: 300, sessionEnd: 420 },
    { id: "long", name: "My long talk", warning: 420, talkEnd: 480, sessionEnd: 600 },
  ],
  selectedIndex: 0, volume: 1, autoBells: true, audioProfile: "recorded-desk-bell-v1",
};
const REMOTE = { id: "short", name: "Shared talk", warning: 480, talkEnd: 600, sessionEnd: 780 };
const copy = (value) => JSON.parse(JSON.stringify(value));
const flush = () => new Promise(setImmediate);

// Only the DOM operations used by app.js are modeled. The real HTML supplies
// elements, attributes and parent/child relationships; these are lifecycle and
// state regression tests, not browser rendering or CSS-layout tests.
class Target {
  constructor() { this.listeners = new Map(); }
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(listener);
  }
  removeEventListener(type, listener) {
    this.listeners.set(type, (this.listeners.get(type) || []).filter((item) => item !== listener));
  }
  emit(type, extra = {}) {
    const event = { target: this, preventDefault() {}, ...extra };
    return Promise.all((this.listeners.get(type) || []).map((listener) => listener(event)));
  }
}

class Element extends Target {
  constructor(tagName, attributes = {}) {
    super();
    this.tagName = tagName.toLowerCase();
    this.attributes = { ...attributes };
    this.id = attributes.id || "";
    this.children = [];
    this.parentElement = null;
    this.textContent = "";
    this.value = attributes.value || "";
    this.hidden = "hidden" in attributes;
    this.disabled = "disabled" in attributes;
    this.checked = "checked" in attributes;
    this.open = false;
    this.dataset = Object.fromEntries(Object.entries(attributes).filter(([key]) => key.startsWith("data-"))
      .map(([key, value]) => [key.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()), value]));
    const classes = new Set((attributes.class || "").split(/\s+/).filter(Boolean));
    this.classList = {
      contains: (name) => classes.has(name),
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      toggle: (name, force = !classes.has(name)) => { force ? classes.add(name) : classes.delete(name); return force; },
    };
    this.style = { setProperty(name, value) { this[name] = value; } };
    this.clientWidth = 0;
    this.clientHeight = 0;
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  matches(selector) {
    return selector.split(",").some((part) => {
      const match = part.trim().match(/^([\w-]+)?(?:\.([\w-]+))?(?:\[([\w-]+)\])?$/);
      return Boolean(match && (!match[1] || this.tagName === match[1])
        && (!match[2] || this.classList.contains(match[2]))
        && (!match[3] || (match[3] === "open" ? this.open : match[3] in this.attributes)));
    });
  }
  querySelectorAll(selector) {
    return this.children.flatMap((child) => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  append(child) {
    if (child.parentElement) child.parentElement.children = child.parentElement.children.filter((item) => item !== child);
    child.parentElement = this;
    this.children.push(child);
  }
  contains(child) { return this === child || this.children.some((item) => item.contains(child)); }
  closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) || null; }
  showModal() { this.open = true; }
  close() { if (this.open) { this.open = false; this.emit("close"); } }
  focus() {}
  select() {}
  scrollIntoView() {}
  getBoundingClientRect() { return { width: 100, height: 30 }; }
}

function documentFromHtml() {
  const document = new Element("document");
  const stack = [document];
  const ids = new Map();
  const html = readFileSync(join(DIST, "index.html"), "utf8");
  for (const match of html.matchAll(/<\/?([a-z][\w:-]*)\b([^>]*)>/gi)) {
    const tagName = match[1].toLowerCase();
    if (match[0].startsWith("</")) {
      while (stack.length > 1 && stack.pop().tagName !== tagName) {}
      continue;
    }
    const attributes = Object.fromEntries([...match[2].matchAll(/([^\s=/'"]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g)]
      .map((attribute) => [attribute[1], attribute[2] ?? attribute[3] ?? ""]));
    const element = new Element(tagName, attributes);
    stack.at(-1).append(element);
    if (element.id) { assert(!ids.has(element.id), `Duplicate HTML id: ${element.id}`); ids.set(element.id, element); }
    if (!match[0].endsWith("/>") && !["meta", "link", "input", "br", "hr", "img"].includes(tagName)) stack.push(element);
  }
  document.body = document.querySelector("body");
  document.documentElement = document.querySelector("html");
  document.visibilityState = "visible";
  document.getElementById = (id) => { assert(ids.has(id), `Missing HTML element: ${id}`); return ids.get(id); };
  return document;
}

function storage(initial = {}) {
  const values = new Map(Object.entries(initial).map(([key, value]) => [key, JSON.stringify(value)]));
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), removeItem: (key) => values.delete(key) };
}

function sessionState(preset, extra = {}) {
  return { code: "012345", sessionId: SESSION_ID, revision: 0, runId: "run-1", status: "ready",
    elapsedAtAnchorMs: 0, anchorServerMs: 1700000000000, expiresAt: 1700086400000, preset: copy(preset), ...extra };
}

async function appFixture({ peerNetwork, useBellAudio = false, initialSettings = LOCAL, transport = "peer", activeSession, savedRun, failCreate = false, deferJoin = false, claimedInvite = false, failEnd = false, restoreFailure = null, relayFetch, wake = "resolve",
  url = "https://icetype.github.io/presentation-timer/", fetchImpl, browserStorage, tabStorage, browserLocks, renderQr = false, pendingStyles = false, createInvitation } = {}) {
  const document = documentFromHtml();
  const localStorage = browserStorage || storage({ [SETTINGS_KEY]: initialSettings });
  const sessionStorage = tabStorage || storage({
    ...(activeSession ? { [SESSION_KEY]: activeSession } : {}),
    ...(savedRun ? { "presentation-timer.local-run.v1": savedRun } : {}),
  });
  const clients = [];
  const locks = [];
  const wakeRequests = [];
  const intervals = [];
  const timeouts = new Map();
  const animationFrames = [];
  let now = 0;
  const wallOrigin = Date.now();
  let timerId = 0;
  const windowEvents = new Target();
  const context = vm.createContext({ document, localStorage, sessionStorage, URL, URLSearchParams, AbortController, HTMLElement: Element, console,
    Date: class extends Date { static now() { return wallOrigin + now; } },
    performance: { now: () => now }, location: new URL(url),
    addEventListener: windowEvents.addEventListener.bind(windowEvents),
    setTimeout(callback, delay = 0) {
      const id = ++timerId;
      timeouts.set(id, { callback, at: now + Math.max(0, Number(delay) || 0) });
      return id;
    },
    clearTimeout: (id) => timeouts.delete(id),
    setInterval: (callback) => { intervals.push(callback); return ++timerId; }, clearInterval() {},
    requestAnimationFrame(callback) { animationFrames.push(callback); return ++timerId; },
    getComputedStyle: () => ({ paddingTop: "0", paddingBottom: "0", marginTop: "0", marginBottom: "0" }),
    fetch: fetchImpl || (async () => { throw new Error("Unexpected network request in app regression test"); }),
  });
  context.window = context;
  context.history = { replaceState(_state, _unused, url) { context.location = new URL(url, context.location); } };
  context.navigator = { wakeLock: { request(type) {
    assert.equal(type, "screen");
    const lock = new Target();
    lock.released = false;
    lock.releaseCalls = 0;
    lock.release = async () => { lock.releaseCalls++; lock.released = true; await lock.emit("release"); };
    locks.push(lock);
    const request = { lock };
    wakeRequests.push(request);
    if (wake === "reject") return Promise.reject(new Error("Screen wake lock denied"));
    if (wake === "defer") return new Promise((resolve) => { request.resolve = () => resolve(lock); });
    return Promise.resolve(lock);
  } } };
  const audio = { unlocks: 0, strikes: [], available: true, deferUnlock: false, pendingUnlocks: [] };
  class Bell {
    constructor() { this.context = null; audio.bell = this; }
    unlock() {
      audio.unlocks++;
      if (!this.context || this.context.state === "closed") audio.setState("suspended");
      const complete = () => {
        if (audio.available) audio.setState("running");
        return audio.available;
      };
      return audio.deferUnlock
        ? new Promise(resolve => audio.pendingUnlocks.push(() => resolve(complete())))
        : Promise.resolve(complete());
    }
    ring(count) { audio.strikes.push(count); return Promise.resolve(true); }
    stop() {}
    setVolume() {}
  }
  audio.setState = (state) => {
    audio.bell.context ||= {};
    audio.bell.context.state = state;
    audio.bell.onStateChange?.(state);
  };
  Bell.STRIKE_INTERVAL_SECONDS = 0.22;
  context.PresentationTimerBell = useBellAudio ? class extends require("../dist/bell-audio.js") {
    constructor(options) { super(options); audio.bell = this; }
    async ring(count, options) {
      const played = await super.ring(count, options);
      if (played) audio.strikes.push(count);
      else audio.failed = (audio.failed || 0) + 1;
      return played;
    }
  } : Bell;
  for (const name of ["timer-core.js", "run-state.js", "bell-controller.js", "browser-support.js", "handover-state.js", "session-sync.js"]) {
    vm.runInContext(readFileSync(join(DIST, name), "utf8"), context, { filename: name });
  }
  const clientClass = (kind) => class {
    constructor({ baseUrl, onChange }) {
      this.baseUrl = baseUrl || ""; this.onChange = onChange || (() => {}); this.code = ""; this.role = "viewer";
      this.view = { state: null, elapsedMs: 0, connected: false, pending: false, connectionStatus: "idle", transport: kind };
      clients.push(this);
    }
    getView() { return { ...this.view, role: this.role, running: this.view.state?.status === "running" }; }
    publish(change = {}) {
      Object.assign(this.view, change);
      if (change.connectionStatus) this.view.connected = change.connectionStatus === "connected";
      this.onChange(this.getView());
      return this.getView();
    }
    activate(role, state) {
      this.code = state.code; this.role = role;
      return this.publish({ state: copy(state), elapsedMs: state.elapsedAtAnchorMs, pending: false, connectionStatus: "connected",
        viewerCount: kind === "peer" && role === "host" ? 0 : null,
        presenterJoined: kind === "relay" ? false : null });
    }
    async create(preset, { invitation = false } = {}) {
      if (invitation && createInvitation) await createInvitation();
      if (failCreate) throw new Error("Relay unreachable");
      return this.activate("host", sessionState(preset, invitation ? { invitation, destination: null } : {}));
    }
    async join(code) {
      this.code = code;
      if (deferJoin) {
        this.publish({ pending: true, connectionStatus: "connecting" });
        return new Promise((resolve) => { this.completeJoin = () => resolve(this.activate("viewer", sessionState(REMOTE))); });
      }
      return this.activate("viewer", sessionState(REMOTE, claimedInvite ? { invitation: true, destination: null } : {}));
    }
    async pair() { throw Object.assign(new Error("Invitation already used"), { code: "INVITATION_USED" }); }
    async restore(saved) {
      this.restoredFrom = saved;
      if (restoreFailure) {
        this.code = saved.code;
        this.role = saved.hostToken ? "host" : "viewer";
        this.publish({ state: null, pending: false, connectionStatus: restoreFailure });
        throw new Error("The saved connection could not be reached.");
      }
      return this.activate(saved.hostToken ? "host" : "viewer", saved.state || sessionState(REMOTE));
    }
    exportCredentials() {
      return { code: this.code, sessionId: SESSION_ID, baseUrl: this.baseUrl, transport: kind,
        hostToken: this.role === "host" ? "host-token" : null, ...(this.role === "host" ? { state: this.view.state } : {}) };
    }
    async command(type, extra) {
      const state = { ...this.view.state, revision: this.view.state.revision + 1 };
      state.status = type === "start" ? "running" : type === "pause" ? "paused" : "ready";
      if (type === "set-preset") state.preset = copy(extra.preset);
      return this.publish({ state });
    }
    async refresh() { this.publish(); return this.getView(); }
    async end() {
      if (failEnd) throw new Error("Relay unreachable");
      return this.publish({ state: null, connectionStatus: "expired" });
    }
    leave() { this.code = ""; this.publish({ state: null, connectionStatus: "idle" }); }
  };
  const Relay = context.PresentationTimerSync.SessionClient;
  context.PresentationTimerSync = { ...context.PresentationTimerSync, SessionClient: relayFetch ? class extends Relay {
    constructor(options) { super({ ...options, fetchImpl: relayFetch }); clients.push(this); }
  } : clientClass("relay") };
  context.PresentationTimerPeer = { SessionClient: clientClass("peer") };
  if (transport === "peer") context.Peer = class {};
  if (peerNetwork) {
    const { SessionClient } = require("../dist/peer-sync.js");
    context.PresentationTimerPeer = { SessionClient: class extends SessionClient {
      constructor(options) {
        super({ ...options, PeerClass: peerNetwork.Peer, now: () => now,
          wallNow: () => wallOrigin + now, diagnostics: false });
        clients.push(this);
      }
    } };
  }
  const element = (id) => document.getElementById(id);
  if (!pendingStyles) element("timer-styles").sheet = {};
  vm.runInContext(inviteBootstrap, context, { filename: "invite-bootstrap" });
  if (browserLocks) context.navigator.locks = browserLocks;
  if (renderQr) {
    context.qrcode = require(join(DIST, "qrcode.js"));
  }
  if (transport === "relay") element("sync-server-input").value = "https://relay.example";
  vm.runInContext(readFileSync(join(DIST, "app.js"), "utf8"), context, { filename: "app.js" });
  await flush();
  const dispatch = async (id, type = "click", extra) => { await element(id).emit(type, extra); await flush(); };
  return { document, element, clients, locks, wakeRequests, dispatch, audio,
    settings: () => JSON.parse(localStorage.getItem(SETTINGS_KEY)),
    savedSession: () => JSON.parse(sessionStorage.getItem(SESSION_KEY)),
    currentUrl: () => new URL(context.location.href),
    pagehide: (persisted) => windowEvents.emit("pagehide", { persisted }),
    message: (event) => windowEvents.emit("message", event),
    animationFrame: async () => { animationFrames.splice(0).forEach(callback => callback(now)); await flush(); },
    savedLocalRun: () => JSON.parse(sessionStorage.getItem("presentation-timer.local-run.v1")),
    join: async () => { element("join-code-input").value = "012345"; await dispatch("join-session-form", "submit"); },
    create: () => dispatch("create-session-button"),
    tick: async (ms = 100) => {
      const end = now + ms;
      // Run actual timeout callbacks in deadline order, including newly queued
      // work, while interval callbacks remain a single deterministic heartbeat.
      for (;;) {
        const next = [...timeouts].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        timeouts.delete(next[0]);
        now = next[1].at;
        next[1].callback();
        await flush();
      }
      now = end;
      intervals.forEach((callback) => callback());
      await flush();
    },
    visibility: async (state) => { document.visibilityState = state; await document.emit("visibilitychange"); await flush(); },
    focus: async () => { await windowEvents.emit("focus"); await flush(); },
    online: async () => { await windowEvents.emit("online"); await flush(); },
  };
}

test("opening the timer ignores the former product's presets and active room", async () => {
  const oldSettings = "stage-timer.settings.v1", oldSession = "stage-timer.active-session.v1";
  const browserStorage = storage({ [oldSettings]: { ...LOCAL, selectedIndex: 2 } });
  const tabStorage = storage({ [oldSession]: { role: "viewer", code: "012345", sessionId: SESSION_ID,
    transport: "relay", baseUrl: "https://relay.example" } });
  const app = await appFixture({ browserStorage, tabStorage });
  assert.equal(app.element("preset-tab-1").getAttribute("aria-selected"), "true");
  assert.equal(app.clients.length, 0);
  assert.equal(app.savedSession(), null);
  assert.ok(browserStorage.getItem(oldSettings));
  assert.ok(tabStorage.getItem(oldSession));
});

function checkDisplayConnection(app, label, online = false) {
  const button = app.element("exit-speaker-button");
  const description = online ? "Connected to timekeeper"
    : label === "Reconnect" ? "Timekeeper offline. Reconnect" : label;
  assert.equal(app.element("exit-speaker-label").textContent, label);
  assert.equal(app.element("display-connection-status").hidden, label === "Exit display");
  assert.equal(button.dataset.connected, String(online));
  assert.equal(button.getAttribute("aria-label"), description);
  assert.equal(button.getAttribute("title"), description);
  assert.equal(button.classList.contains("reconnect-action"), label === "Reconnect");
}

function checkHostConnection(app, label, online = false, reason = "Presenter offline") {
  const button = app.element("sync-button");
  const description = online ? "Connected to presenter"
    : label === "Reconnect" ? `${reason}. Reconnect` : label === "Connect" ? "Connect displays" : label;
  assert.equal(app.element("sync-button-label").textContent, label);
  const dot = button.querySelector(".connection-status");
  assert.equal(dot.hidden, false);
  assert.equal(dot.getAttribute("aria-hidden"), "true");
  assert.equal(button.dataset.connected, String(online));
  assert.equal(button.getAttribute("aria-label"), description);
  assert.equal(button.getAttribute("title"), description);
  assert.equal(button.classList.contains("reconnect-action"), label === "Reconnect");
}

function helpFrameFixture(app) {
  const frame = app.element("help-frame");
  const navigations = [], messages = [];
  frame.contentWindow = {
    location: new URL("guide.html", app.currentUrl()),
    postMessage(data, origin) { messages.push({ data: copy(data), origin, open: app.element("help-dialog").open }); },
  };
  Object.defineProperty(frame, "src", {
    get() { return frame.getAttribute("src") || ""; },
    set(url) { frame.setAttribute("src", url); navigations.push(url); frame.contentWindow.location = new URL(url, app.currentUrl()); },
  });
  return { frame, navigations, messages };
}

test("contextual help reveals after opening and retries initial loading without reloading a chosen language", async () => {
  const app = await appFixture();
  const { frame, navigations, messages } = helpFrameFixture(app);
  const origin = app.currentUrl().origin;
  await app.dispatch("sync-button");
  await app.dispatch("sync-help");
  assert.equal(app.element("help-dialog").open, true);
  assert.deepEqual(navigations, ["./guide.html#two-screens"]);
  assert.equal(messages.length, 0, "do not try to scroll while opening the dialog");
  await app.animationFrame();
  const first = messages.at(-1).data;
  assert.equal(first.type, "presentation-timer:show-help-section");
  assert.equal(first.hash, "#two-screens");
  assert.equal(messages.at(-1).open, true);
  assert.equal(messages.at(-1).origin, origin);
  await frame.emit("load");
  await app.animationFrame();
  assert.equal(messages.length, 2, "a message sent before guide.js loads is retried");
  assert.deepEqual(messages.at(-1).data, first);
  const acknowledge = (request, source = frame.contentWindow, from = origin) => app.message({ source, origin: from,
    data: { type: "presentation-timer:help-section-shown", requestId: request.requestId } });
  await acknowledge(first);

  await app.dispatch("close-help");
  await app.dispatch("sync-help");
  await app.animationFrame();
  const repeated = messages.at(-1).data;
  assert.equal(messages.length, 3);
  assert.equal(repeated.hash, first.hash);
  assert.notEqual(repeated.requestId, first.requestId, "the current hash still needs an explicit reveal on reopening");
  await acknowledge(first);
  await acknowledge(repeated, {});
  await acknowledge(repeated, frame.contentWindow, "https://other.example");
  await frame.emit("load");
  await app.animationFrame();
  assert.equal(messages.length, 4, "old or unrelated acknowledgements cannot discard the current request");
  assert.deepEqual(messages.at(-1).data, repeated);
  await acknowledge(repeated);

  frame.contentWindow.location = new URL("guide.ja.html#shortcuts", app.currentUrl());
  await frame.emit("load");
  await app.animationFrame();
  assert.equal(messages.length, 4, "language navigation must not reapply an already handled contextual target");
  await app.dispatch("close-help");
  await app.dispatch("sync-help");
  await app.animationFrame();
  assert.equal(messages.length, 5);
  assert.equal(messages.at(-1).data.hash, "#two-screens");
  assert.equal(frame.contentWindow.location.pathname.endsWith("/guide.ja.html"), true);
  assert.equal(navigations.length, 1, "reopening uses the existing guide instead of reloading it");
});

test("closing help cancels a queued reveal and general Help preserves the reader's location", async () => {
  const app = await appFixture();
  const { frame, navigations, messages } = helpFrameFixture(app);
  await app.dispatch("sync-help");
  await app.dispatch("close-help");
  await app.animationFrame();
  await frame.emit("load");
  await app.animationFrame();
  assert.equal(messages.length, 0, "do not scroll a guide hidden by a closed dialog");
  frame.contentWindow.location = new URL("guide.ja.html#shortcuts", app.currentUrl());
  await app.dispatch("help-button");
  await app.animationFrame();
  assert.equal(app.element("help-dialog").open, true);
  assert.equal(messages.length, 0, "general Help does not revive an earlier contextual request");
  assert.equal(frame.contentWindow.location.hash, "#shortcuts");
  assert.equal(navigations.length, 1);
});

test("a slow invitation keeps progress and a reload action until the timer and stylesheet are ready", async () => {
  const url = "https://icetype.github.io/presentation-timer/?room=012345&session=" + SESSION_ID + "&transport=relay&server=https://relay.example";
  for (const stylesFirst of [true, false]) {
    const app = await appFixture({ url, transport: "relay", pendingStyles: true, deferJoin: true });
    const classes = app.document.documentElement.classList;
    assert.ok(classes.contains("invite-opening"));
    assert.equal(app.element("invite-progress").textContent, "Connecting…");
    assert.equal(classes.contains("invite-slow"), false);
    checkDisplayConnection(app, "Connection");
    await app.tick(5000);
    assert.ok(classes.contains("invite-slow"));
    if (stylesFirst) await app.element("timer-styles").emit("load");
    else { app.clients[0].completeJoin(); await flush(); }
    assert.ok(classes.contains("invite-opening"));
    checkDisplayConnection(app, "Connection");
    if (stylesFirst) { app.clients[0].completeJoin(); await flush(); }
    else await app.element("timer-styles").emit("load");
    assert.equal(classes.contains("invite-opening"), false);
    assert.equal(classes.contains("invite-slow"), false);
    assert.equal(app.element("time-digits").textContent, "10:00");
    checkDisplayConnection(app, "Connected", true);
  }
});

test("an invitation does not expose a saved local recovery dialog while choosing its connection", async () => {
  let resolveHealth;
  const health = new Promise(resolve => { resolveHealth = resolve; });
  const savedRun = { preset: LOCAL.presets[0], elapsedMs: 3200, running: false, savedAt: Date.now() };
  const url = "https://timer.example/?room=012345&session=" + SESSION_ID;
  const app = await appFixture({ url, savedRun, transport: "relay", deferJoin: true, fetchImpl: () => health });
  assert.equal(app.clients.length, 0, "the service check has not selected a session client yet");
  assert.equal(app.element("recovery-dialog").open, false, "a previous local timer must not open a native dialog over the invitation");
  assert.equal(app.document.body.classList.contains("recovery-open"), false);
  assert.equal(app.savedLocalRun().elapsedMs, 3200, "waiting for a connection must retain the local fallback");
  resolveHealth(Response.json({ ok: true, serverSentAt: Date.now() }));
  await flush();
  assert.equal(app.element("recovery-dialog").open, false);
  app.clients[0].completeJoin();
  await flush();
  assert.equal(app.document.documentElement.classList.contains("invite-opening"), false);
  assert.equal(app.element("recovery-dialog").open, false);
  assert.equal(app.element("time-digits").textContent, "10:00");
});

test("ordinary startup waits for styles and ignores timer shortcuts until the screen is ready", async () => {
  const app = await appFixture({ pendingStyles: true });
  const classes = app.document.documentElement.classList;
  assert.ok(classes.contains("invite-opening"));
  checkHostConnection(app, "Connect");
  await app.document.emit("keydown", { key: " ", target: app.document.body });
  await flush();
  assert.equal(app.document.body.dataset.state, "ready");
  assert.equal(app.savedLocalRun(), null, "a hidden timer cannot start behind the opening screen");
  await app.element("timer-styles").emit("load");
  assert.equal(classes.contains("invite-opening"), false);
  assert.equal(app.element("time-digits").textContent, "02:00", "the saved preset is rendered before reveal");
  await app.document.emit("keydown", { key: " ", target: app.document.body });
  await flush();
  assert.equal(app.document.body.dataset.state, "running");
});

test("handover state changes remove obsolete reconnect controls without a timer change", async () => {
  for (const transport of ["peer", "relay"]) {
    const app = await appFixture({ transport });
    await app.join();
    const client = app.clients[0];
    const state = client.getView().state;
    const target = { code: "654321", sessionId: "cd".repeat(16) };
    checkDisplayConnection(app, "Connected", true);
    for (const change of [{ handoverTo: target }, { handoverCommitted: true }, { awaitingHandover: true }]) {
      client.publish({ state: { ...state, ...change } });
      assert.equal(client.getView().state.revision, state.revision, "handover display changes must not depend on a timer revision");
      checkDisplayConnection(app, "Connection");
      assert.equal(app.element("exit-speaker-button").classList.contains("wait-indicator"), true);
      client.publish({ state });
      checkDisplayConnection(app, "Connected", true);
      assert.equal(app.element("exit-speaker-button").classList.contains("wait-indicator"), false);
    }
    client.publish({ timekeeperOnline: false });
    checkDisplayConnection(app, "Reconnect");
    client.publish({ state: { ...state, handoverTo: target } });
    checkDisplayConnection(app, "Connection");
    client.publish({ state });
    checkDisplayConnection(app, "Reconnect");
  }
});

test("Presenter toolbar shows Connected through peer and relay disconnection and recovery", async () => {
  for (const transport of ["peer", "relay"]) {
    const app = await appFixture({ transport });
    await app.join();
    const client = app.clients[0];
    const revision = client.getView().state.revision;
    if (transport === "relay") client.publish({ timekeeperOnline: true });
    else assert.equal(client.getView().timekeeperOnline, undefined, "peer connectivity does not require relay presence metadata");
    checkDisplayConnection(app, "Connected", true);
    client.publish({ pending: true });
    checkDisplayConnection(app, "Connection");
    client.publish({ pending: false });
    checkDisplayConnection(app, "Connected", true);
    client.publish(transport === "relay" ? { timekeeperOnline: false } : { connectionStatus: "reconnecting" });
    checkDisplayConnection(app, "Reconnect");
    client.publish(transport === "relay" ? { timekeeperOnline: true } : { connectionStatus: "connected" });
    assert.equal(client.getView().state.revision, revision);
    checkDisplayConnection(app, "Connected", true);
    await app.dispatch("exit-speaker-button");
    assert.equal(app.element("sync-dialog").open, true, "Connected opens the existing connection controls");
    assert.equal(app.element("connected-code").textContent, "012 345", "the room code stays available inside the dialog");
    await app.dispatch("leave-session-button");
    checkDisplayConnection(app, "Exit display");
  }
});

test("the connection dialog shows a live count only to the timekeeper and marks only an active connection", async () => {
  for (const transport of ["peer", "relay"]) {
    const host = await appFixture({ transport });
    await host.create();
    const client = host.clients[0];
    for (const n of [1, 3, 2, 0]) {
      client.publish({ viewerCount: n, presenterJoined: true, presenterOnline: n > 0 });
      const line = host.element("connection-state-line");
      assert.equal(line.dataset.connected, String(n > 0));
      assert.equal(host.element("connected-state").textContent, n === 0 ? "Presenter offline" :
        n === 1 ? "1 presenter connected" : n + " presenters connected");
    }
    if (transport === "relay") {
      client.publish({ viewerCount: null, presenterOnline: true });
      assert.equal(host.element("connected-state").textContent, "Presenter connected");
    }
    const display = await appFixture({ transport });
    await display.join();
    await display.dispatch("exit-speaker-button");
    display.clients[0].publish({ timekeeperOnline: true, viewerCount: 3 });
    assert.equal(display.element("connected-state").textContent, "Connected");
    assert.equal(display.element("connection-state-line").dataset.connected, "true");
    display.clients[0].publish({ timekeeperOnline: false });
    assert.equal(display.element("connection-state-line").dataset.connected, "false");
    assert.notEqual(display.element("connected-state").textContent, "Connected");
  }
});

test("Timekeeper Connected clears during pending connections and handover, then follows recovery without a timer change", async () => {
  for (const transport of ["peer", "relay"]) {
    const app = await appFixture({ transport });
    checkHostConnection(app, "Connect");
    await app.create();
    checkHostConnection(app, "Connection");
    const client = app.clients[0];
    client.publish(transport === "peer" ? { viewerCount: 1 } : { presenterJoined: true, presenterOnline: true, timekeeperOnline: true });
    checkHostConnection(app, "Connected", true);
    const state = client.getView().state;
    client.publish({ pending: true });
    checkHostConnection(app, "Connection");
    client.publish({ pending: false });
    checkHostConnection(app, "Connected", true);
    const target = { code: "654321", sessionId: "cd".repeat(16) };
    for (const change of [{ handoverTo: target }, { handoverTo: target, handoverCommitted: true }, { handoverFrom: target, awaitingHandover: true }]) {
      client.publish({ state: { ...state, ...change } });
      checkHostConnection(app, "Connection");
      assert.equal(app.element("sync-button").classList.contains("wait-indicator"), true);
      client.publish({ state });
      checkHostConnection(app, "Connected", true);
      assert.equal(app.element("sync-button").classList.contains("wait-indicator"), false);
    }
    client.publish({ state: { ...state, handoverFrom: target } });
    checkHostConnection(app, "Connected", true);
    client.publish({ connectionStatus: "reconnecting" });
    checkHostConnection(app, "Reconnect", false, "Connection interrupted");
    assert.equal(app.element("connection-announcement").textContent, "Connection interrupted");
    client.publish({ connectionStatus: "connected" });
    assert.equal(client.getView().state.revision, state.revision);
    checkHostConnection(app, "Connected", true);
    await app.dispatch("sync-button");
    assert.equal(app.element("connected-code").textContent, "012 345");
    await app.dispatch("leave-session-button");
    await app.dispatch("end-session-confirm");
    checkHostConnection(app, "Connect");
  }
});

test("terminal Timekeeper connections clear Connected and the online indicator", async () => {
  for (const transport of ["peer", "relay"]) {
    for (const connectionStatus of ["expired", "unauthorized", "unavailable", "replaced"]) {
      const app = await appFixture({ transport });
      await app.create();
      const client = app.clients[0];
      client.publish(transport === "peer" ? { viewerCount: 1 } : { presenterJoined: true, presenterOnline: true });
      checkHostConnection(app, "Connected", true);
      client.publish({ connectionStatus });
      checkHostConnection(app, "Connection");
      await app.dispatch("leave-session-button");
      checkHostConnection(app, "Connect");
    }
  }
});

test("Presenter connection indicator does not leak from invitations or pending joins into local display", async () => {
  for (const transport of ["peer", "relay"]) {
    const app = await appFixture({ transport, deferJoin: true });
    await app.dispatch("speaker-button");
    checkDisplayConnection(app, "Exit display");
    await app.dispatch("sync-button");
    await app.dispatch("create-presenter-button");
    checkDisplayConnection(app, "Connection");
    await app.dispatch("leave-session-button");
    checkDisplayConnection(app, "Exit display");
    await app.join();
    checkDisplayConnection(app, "Connection");
    app.clients.at(-1).completeJoin();
    checkDisplayConnection(app, "Connection");
    await flush();
    checkDisplayConnection(app, "Connected", true);
    await app.dispatch("leave-session-button");
    checkDisplayConnection(app, "Exit display");
    await app.dispatch("speaker-button");
    checkDisplayConnection(app, "Exit display");
  }
});

test("terminal Presenter connections clear Connected and the online indicator", async () => {
  for (const transport of ["peer", "relay"]) {
    for (const connectionStatus of ["expired", "unauthorized", "unavailable", "replaced"]) {
      const app = await appFixture({ transport });
      await app.join();
      checkDisplayConnection(app, "Connected", true);
      app.clients[0].publish({ connectionStatus });
      checkDisplayConnection(app, "Connection");
      await app.dispatch("leave-session-button");
      checkDisplayConnection(app, "Exit display");
    }
  }
});

test("a failed invitation restores its saved local timer after connection setup closes", async () => {
  let rejectHealth;
  const health = new Promise((_, reject) => { rejectHealth = reject; });
  const savedRun = { preset: LOCAL.presets[0], elapsedMs: 3200, running: false, savedAt: Date.now() };
  const url = "https://timer.example/?room=012345&session=" + SESSION_ID;
  const app = await appFixture({ url, savedRun, transport: "relay", fetchImpl: () => health });
  assert.equal(app.element("recovery-dialog").open, false);
  rejectHealth(new Error("Offline"));
  await flush();
  assert.equal(app.element("sync-dialog").open, true);
  assert.match(app.element("sync-error").textContent, /network|connection/i);
  assert.equal(app.savedLocalRun().elapsedMs, 3200);
  await app.dispatch("close-sync");
  await app.tick();
  checkRecovery(app, true);
  assert.equal(app.element("time-digits").textContent, "01:57");
  await app.dispatch("recovery-continue");
  checkRecovery(app, false);
  assert.equal(app.document.body.dataset.state, "running");
});

for (const first of ["Timekeeper", "Presenter"]) {
  test(`a Pages invitation from the ${first} joins a separate relay without the peer library`, async () => {
    const { createRelayHandler, MemoryStore } = await import("../server/relay.mjs");
    const origin = "https://icetype.github.io";
    const handle = createRelayHandler(new MemoryStore(), { allowedOrigins: [origin] });
    const relayFetch = (url, options) => {
      assert.equal(new URL(url).origin, "https://relay.example");
      return handle(new Request(url, { ...options, headers: { ...options.headers, Origin: origin } }));
    };
    const options = { transport: "relay", relayFetch };
    const owner = await appFixture(options);
    let joiner;
    try {
      await owner.dispatch(first === "Timekeeper" ? "create-session-button" : "create-presenter-button");
      const url = owner.element("display-link-input").value;
      assert.equal(new URL(url).origin, origin);
      assert.equal(new URL(url).searchParams.get("server"), "https://relay.example");
      joiner = await appFixture({ ...options, url });
      const [keeper, lectern] = first === "Timekeeper" ? [owner, joiner] : [joiner, owner];
      await waitForSessionUpdate(lectern, () => lectern.savedSession()?.role === "viewer");
      await keeper.dispatch("preset-tab-2");
      await lectern.clients.at(-1).refresh();
      assert.equal(lectern.element("time-digits").textContent, "08:00");
      assert.equal(joiner.document.documentElement.classList.contains("invite-opening"), false);
    } finally {
      for (const app of [owner, joiner]) app?.clients.forEach(client => client.leave());
    }
  });
}

test("Presenter uses remote timing without overwriting local presets or selection on later saves", async () => {
  for (const transport of ["peer", "relay"]) {
    const app = await appFixture({ transport });
    await app.join();
    const client = app.clients[0];
    assert.equal(app.element("time-digits").textContent, "10:00");
    assert.deepEqual(["reminder", "talk", "qa"].map((part) => app.element(`timeline-${part}-duration`).textContent), ["8:00", "2:00", "3:00"]);
    const changed = { ...REMOTE, id: "standard", name: "Another shared talk", warning: 900, talkEnd: 1200, sessionEnd: 1500 };
    client.publish({ state: sessionState(changed, { revision: 1 }) });
    assert.equal(app.element("time-digits").textContent, "20:00");
    assert.equal(app.element("preset-name").value, LOCAL.presets[0].name, "read-only viewing preserves the local draft");
    app.element("volume-input").value = "37";
    await app.dispatch("volume-input", "input");
    assert.deepEqual(app.settings().presets, LOCAL.presets);
    assert.equal(app.settings().selectedIndex, 0);
    await app.dispatch("leave-session-button");
    assert.equal(app.element("time-digits").textContent, "02:00");
    await app.dispatch("start-button");
    assert.equal(app.document.body.dataset.state, "running");
    assert.deepEqual(app.settings().presets, LOCAL.presets);
    app.element("volume-input").value = "43";
    await app.dispatch("volume-input", "input");
    assert.equal(app.settings().selectedIndex, 0);
    await app.dispatch("preset-tab-2");
    assert.ok(app.element("change-dialog").open);
    await app.dispatch("change-confirm");
    assert.equal(app.element("time-digits").textContent, "08:00");
    assert.deepEqual(app.settings().presets, LOCAL.presets);
    assert.equal(app.settings().selectedIndex, 2);
  }
});

test("losing a Presenter invitation preserves the local run even if cleanup fails", async () => {
  for (const paused of [false, true]) {
    const app = await appFixture({ transport: "relay", claimedInvite: true, failEnd: true });
    await app.dispatch("start-button");
    await app.tick(2000);
    if (paused) await app.dispatch("start-button");
    await app.join();
    assert.match(app.element("sync-error").textContent, /another timekeeper/i);
    assert.equal(app.document.body.dataset.state, paused ? "paused" : "running");
    assert.equal(app.element("time-digits").textContent, "01:58");
    assert.deepEqual(app.settings().presets, LOCAL.presets);
    await app.tick(1000);
    assert.equal(app.element("time-digits").textContent, paused ? "01:58" : "01:57");
  }
});

test("cancelling an offline Presenter invitation returns to setup", async () => {
  const app = await appFixture({ transport: "relay", failEnd: true });
  await app.dispatch("sync-button");
  await app.dispatch("create-presenter-button");
  assert.equal(app.element("leave-session-button").textContent, "Cancel invitation");
  await app.dispatch("leave-session-button");
  assert.equal(app.element("sync-dialog").open, true);
  assert.equal(app.element("sync-setup").hidden, false);
  assert.match(app.element("sync-error").textContent, /disconnected on this device/i);
});

test("restoring a Timekeeper still adopts and saves the authoritative preset", async () => {
  const remote = { ...REMOTE, id: "standard" };
  const app = await appFixture({ activeSession: { code: "012345", baseUrl: "", transport: "peer", hostToken: "host-token", state: sessionState(remote) } });
  assert.equal(app.element("time-digits").textContent, "10:00");
  assert.equal(app.element("preset-name").value, remote.name);
  assert.equal(app.settings().selectedIndex, 1);
  assert.deepEqual(app.settings().presets[1], remote);
  assert.deepEqual(app.settings().presets[0], LOCAL.presets[0]);
});

test("Timekeeper connection status updates without a new timer revision for peer presence and relay join acknowledgement", async () => {
  const app = await appFixture();
  await app.create();
  const client = app.clients[0];
  const revision = client.view.state.revision;
  for (const [viewerCount, expected] of [[0, "Waiting for presenter"], [1, "1 presenter connected"], [2, "2 presenters connected"], [0, "Presenter offline"]]) {
    client.publish({ viewerCount });
    assert.equal(client.view.state.revision, revision);
    assert.equal(app.element("connected-state").textContent, expected);
    assert.equal(app.element("sync-button").dataset.connected, String(viewerCount > 0));
    assert.equal(app.element("connection-announcement").textContent, expected === "Presenter offline" ? expected : "");
    if (expected === "Presenter offline") assert.equal(app.element("sync-title").textContent, "Reconnect presenter");
    assert.equal(app.element("sync-button").classList.contains("reconnect-action"), expected === "Presenter offline");
    checkHostConnection(app, expected === "Presenter offline" ? "Reconnect" : viewerCount > 0 ? "Connected" : "Connection", viewerCount > 0);
  }
  client.publish({ connectionStatus: "reconnecting" });
  assert.equal(app.element("sync-overlay-status").hidden, false);
  assert.equal(app.element("sync-overlay-status").textContent, "Reconnecting…");
  client.publish({ connectionStatus: "connected" });
  assert.equal(app.element("sync-overlay-status").hidden, true);
  const relay = await appFixture({ transport: "relay" });
  await relay.create();
  assert.equal(relay.element("connected-state").textContent, "Waiting for presenter");
  relay.clients[0].publish({ presenterJoined: true });
  assert.equal(relay.element("connected-state").textContent, "Connected");
  checkHostConnection(relay, "Connected", true);
  relay.clients[0].publish({ presenterOnline: false });
  checkHostConnection(relay, "Reconnect");
  relay.clients[0].publish({ presenterOnline: true });
  checkHostConnection(relay, "Connected", true);
  assert.equal(relay.clients[0].view.state.revision, 0);
});

test("P2P Create keeps the code visible until a Presenter is ready, then returns to the timer immediately", async () => {
  const app = await appFixture();
  const dialog = app.element("sync-dialog");
  assert(!dialog.querySelectorAll("button").some((button) => button.id === "sync-fullscreen-button"));
  for (const id of ["fullscreen-button", "display-fullscreen-button"]) {
    const button = app.element(id);
    assert(!dialog.contains(button));
    assert.equal(button.getAttribute("aria-label"), "Full screen");
    assert.equal(button.listeners.get("click").length, 1, `${id} remains usable`);
  }
  await app.dispatch("sync-button");
  await app.create();
  const client = app.clients[0];
  assert.equal(app.element("connected-state").textContent, "Waiting for presenter");
  assert.equal(app.element("connected-state").classList.contains("wait-indicator"), true);
  await app.tick(3000);
  assert.equal(dialog.open, true, "creating a P2P code alone is not a Presenter connection");
  client.publish({ viewerCount: 1, pending: true });
  assert.equal(app.element("connected-state").textContent, "Syncing…");
  await app.tick(1000);
  assert.equal(dialog.open, true, "a pending connection cannot dismiss the dialog");
  client.publish({ pending: false });
  assert.equal(app.element("connected-state").textContent, "1 presenter connected");
  assert.equal(app.element("connected-state").classList.contains("wait-indicator"), false);
  assert.equal(dialog.open, false);
});

test("muted timekeepers return to the timer as soon as the presenter joins", async () => {
  const app = await appFixture();
  app.element("volume-input").value = "0";
  await app.dispatch("volume-input", "input");
  await app.dispatch("sync-button");
  await app.create();
  app.clients[0].publish({ viewerCount: 1 });
  assert.equal(app.element("sync-dialog").open, false);
});

test("successful connection removes temporary invitation messages before returning to the timer", async () => {
  const app = await appFixture();
  await app.dispatch("sync-button");
  await app.create();
  await app.dispatch("copy-display-link");
  assert.equal(app.element("toast").hidden, false);
  assert.equal(app.element("toast").textContent, "Copy the selected link.");
  app.clients[0].publish({ viewerCount: 1 });
  assert.equal(app.element("sync-dialog").open, false);
  assert.equal(app.element("toast").hidden, true, "the closed invitation's instructions must not cover the timer");
});

test("starting a handover clears messages from the preceding invitation screen", async () => {
  const { createRelayHandler, MemoryStore } = await import("../server/relay.mjs");
  const relay = createRelayHandler(new MemoryStore());
  const app = await appFixture({ transport: "relay", relayFetch: (url, init) => relay(new Request(url, init)) });
  try {
    await app.dispatch("sync-button");
    await app.create();
    await app.dispatch("copy-display-link");
    assert.equal(app.element("toast").hidden, false);
    await app.dispatch("handover-open");
    assert.equal(app.element("handover-panel").dataset.mode, "offering");
    assert.equal(app.element("toast").hidden, true, "instructions for the old link must not remain over the handover QR");
  } finally {
    app.clients.forEach(client => client.leave());
  }
});

test("relay Timekeeper waits for Presenter acknowledgement and successful joins show Connected for 500 ms", async () => {
  for (const [transport, role] of [["relay", "host"], ["peer", "viewer"], ["relay", "viewer"]]) {
    const app = await appFixture({ transport, deferJoin: role === "viewer" });
    const dialog = app.element("sync-dialog");
    await app.dispatch("sync-button");
    if (role === "host") {
      await app.create();
      await app.tick(4000);
      assert.equal(dialog.open, true, "server readiness alone must not hide the code before a Presenter joins");
      assert.equal(app.element("connected-state").textContent, "Waiting for presenter");
      app.clients[0].publish({ presenterJoined: true });
    }
    else {
      await app.join();
      assert(app.document.body.classList.contains("speaker-mode"));
      await app.tick(1000);
      assert.equal(dialog.open, true, `${transport}: a Join still in progress stays open`);
      const button = app.element("sync-button");
      assert.equal(button.classList.contains("reconnect-action"), false);
      assert.equal(button.classList.contains("reconnecting"), false);
      assert.equal(app.element("countdown").getAttribute("aria-hidden"), "true");
      app.clients[0].completeJoin();
      await flush();
      assert.equal(app.element("countdown").getAttribute("aria-hidden"), "false");
      assert.match(app.element("time-digits").textContent, /^\d+:\d{2}$/);
    }
    assert.equal(app.element("connected-state").textContent, "Connected");
    if (role === "host") {
      assert.equal(dialog.open, false);
      continue;
    }
    assert.equal(dialog.open, true, `${transport} ${role}: success must be visible`);
    await app.tick(499);
    assert.equal(dialog.open, true);
    await app.tick(1);
    assert.equal(dialog.open, false);
    if (role === "viewer") assert(app.document.body.classList.contains("speaker-mode"));
  }
});

test("a legacy relay without Presenter acknowledgement keeps the host code visible", async () => {
  const app = await appFixture({ transport: "relay" });
  await app.dispatch("sync-button");
  await app.create();
  const client = app.clients[0];
  client.publish({ presenterJoined: null });
  assert.equal(app.element("connected-state").textContent, "Connected");
  await app.tick(5000);
  assert.equal(app.element("sync-dialog").open, true);
  client.publish();
  await app.tick(5000);
  assert.equal(app.element("sync-dialog").open, true);
});

test("an interrupted connection cancels dismissal and transient recovery starts a new 500 ms", async () => {
  const interruptions = [
    { name: "reconnecting", change: { connectionStatus: "reconnecting" }, recovery: { connectionStatus: "connected" } },
    { name: "pending", change: { pending: true }, recovery: { pending: false } },
    { name: "no state", change: { state: null }, recovery: { state: sessionState(REMOTE) } },
    { name: "Presenter left", host: true, change: { viewerCount: 0 }, recovery: { viewerCount: 1 } },
    { name: "session ended", change: { state: null, connectionStatus: "expired" } },
    { name: "connection unavailable", change: { connectionStatus: "unavailable" } },
  ];
  for (const { name, host, change, recovery } of interruptions) {
    const app = await appFixture();
    const dialog = app.element("sync-dialog");
    await app.dispatch("sync-button");
    await (host ? app.create() : app.join());
    const client = app.clients[0];
    if (host) client.publish({ viewerCount: 1, state: sessionState(REMOTE, { status: "paused" }) });
    await app.tick(200);
    client.publish(change);
    await app.tick(500);
    assert.equal(dialog.open, true, `${name}: an obsolete success cannot close the dialog`);
    if (recovery) {
      client.publish(recovery);
      await app.tick(499);
      assert.equal(dialog.open, true, `${name}: recovery gets a fresh success interval`);
      await app.tick(1);
      assert.equal(dialog.open, false);
    }
  }
});

test("dialogs reopened after connection success remain open through later updates and reconnects", async () => {
  for (const [transport, host] of [["peer", false], ["peer", true], ["relay", false], ["relay", true]]) {
    for (const manualClose of [false, true]) {
      const app = await appFixture({ transport });
      const dialog = app.element("sync-dialog");
      await app.dispatch("sync-button");
      await (host ? app.create() : app.join());
      const client = app.clients[0];
      if (host) client.publish(transport === "peer" ? { viewerCount: 1 } : { presenterJoined: true });
      await app.tick(manualClose ? 200 : 500);
      if (manualClose) await app.dispatch("close-sync");
      assert.equal(dialog.open, false);
      await app.dispatch(host ? "sync-button" : "exit-speaker-button");
      await app.tick(1000);
      assert.equal(dialog.open, true, "the original close timer must not affect an immediate reopen");
      client.publish();
      client.publish({ pending: true });
      client.publish({ pending: false });
      client.publish({ connectionStatus: "reconnecting" });
      client.publish({ connectionStatus: "connected" });
      await app.tick(1000);
      assert.equal(dialog.open, true, "later state updates cannot re-arm automatic dismissal");
    }
  }
});

test("Create closes as soon as the Presenter joins even when its waiting dialog was reopened during detection", async () => {
  for (const manuallyReopened of [false, true]) {
    let finishDetection;
    const app = await appFixture({ url: "https://timer.example/", fetchImpl: (url) => {
      assert.equal(url.href, "https://timer.example/api/health");
      return new Promise((resolve) => { finishDetection = () => resolve({ status: 404 }); });
    } });
    const dialog = app.element("sync-dialog");
    await app.dispatch("sync-button");
    const creating = app.create();
    await flush();
    assert.equal(typeof finishDetection, "function");
    assert.equal(app.clients.length, 0, "transport detection is still pending");
    if (manuallyReopened) {
      await app.dispatch("close-sync");
      await app.dispatch("sync-button");
    }
    finishDetection();
    await creating;
    const client = app.clients[0];
    client.publish({ viewerCount: 1 });
    assert.equal(app.element("connected-state").textContent, "1 presenter connected");
    assert.equal(dialog.open, false, "a dialog opened while waiting closes after connection succeeds");
  }
});

test("reopening a waiting dialog closes after connection, including after a delayed close event from its previous opening", async () => {
  for (const transport of ["peer", "relay"]) {
    for (const delayedCloseEvent of [false, true]) {
      const app = await appFixture({ transport });
      const dialog = app.element("sync-dialog");
      await app.dispatch("sync-button");
      await app.create();
      const close = dialog.close.bind(dialog);
      // Native dialog close events can be delivered after showModal reopens it.
      // Withhold only that event; keep the actual app's close-button handler.
      if (delayedCloseEvent) dialog.close = () => { dialog.open = false; };
      await app.dispatch("close-sync");
      dialog.close = close;
      assert.equal(dialog.open, false);
      await app.dispatch("sync-button");
      assert.equal(app.element("connected-state").textContent, "Waiting for presenter");
      app.clients[0].publish(transport === "peer" ? { viewerCount: 1 } : { presenterJoined: true });
      if (delayedCloseEvent) await dialog.emit("close");
      assert.equal(dialog.open, false, "an old close event cannot cancel dismissal of the new opening");
    }
  }
});

test("the regular paint detects Presenter presence even without a client change callback", async () => {
  for (const transport of ["peer", "relay"]) {
    const app = await appFixture({ transport });
    const dialog = app.element("sync-dialog");
    await app.dispatch("sync-button");
    await app.create();
    Object.assign(app.clients[0].view, transport === "peer" ? { viewerCount: 1 } : { presenterJoined: true });
    await app.tick(100);
    assert.equal(app.element("connected-state").textContent, transport === "peer" ? "1 presenter connected" : "Connected");
    assert.equal(dialog.open, false);
  }
});

test("leaving and creating a new session prevents the earlier success timer from closing it", async () => {
  const app = await appFixture();
  const dialog = app.element("sync-dialog");
  await app.dispatch("sync-button");
  await app.join();
  await app.tick(200);
  await app.dispatch("leave-session-button");
  await app.dispatch("sync-button");
  await app.create();
  assert.equal(app.clients.length, 2);
  await app.tick(400);
  assert.equal(dialog.open, true, "the new P2P host is still waiting for its Presenter");
  app.clients[1].publish({ viewerCount: 1 });
  assert.equal(dialog.open, false, "the new session is ready");
});

test("a restored host keeps the dialog closed until opened, then dismisses it when a Presenter joins", async () => {
  for (const transport of ["peer", "relay"]) {
    const app = await appFixture({ activeSession: { code: "012345", baseUrl: transport === "relay" ? "https://relay.example" : "",
      transport, hostToken: "host-token", state: sessionState(REMOTE) } });
    const dialog = app.element("sync-dialog");
    const client = app.clients[0];
    assert.equal(dialog.open, false);
    await app.tick(1000);
    assert.equal(dialog.open, false, "restoration does not open a dialog in the background");
    await app.dispatch("sync-button");
    assert.equal(app.element("connected-state").textContent, "Waiting for presenter");
    client.publish(transport === "peer" ? { viewerCount: 1 } : { presenterJoined: true });
    assert.equal(dialog.open, false, "opening while waiting arms dismissal even for a restored session");
  }
});

test("display-link autojoin does not dismiss an already-connected dialog opened later", async () => {
  const app = await appFixture({ url: `https://icetype.github.io/presentation-timer/?room=012345&session=${SESSION_ID}&transport=peer` });
  const dialog = app.element("sync-dialog");
  const client = app.clients[0];
  assert.equal(dialog.open, false);
  assert.equal(app.element("exit-speaker-glyph").getAttribute("href"), "#i-link");
  await app.dispatch("exit-speaker-button");
  client.publish();
  await app.tick(1000);
  assert.equal(dialog.open, true);
  client.publish({ connectionStatus: "reconnecting" });
  client.publish({ connectionStatus: "connected" });
  await app.tick(1000);
  assert.equal(dialog.open, true, "opening an already-connected session does not arm dismissal");
});

test("fullscreen changes keep both button labels and titles in sync", async () => {
  const app = await appFixture();
  for (const [active, label] of [[true, "Exit full screen"], [false, "Full screen"]]) {
    app.document.fullscreenElement = active ? app.document.documentElement : null;
    await app.document.emit("fullscreenchange");
    for (const [id, suffix] of [["fullscreen-button", " (F)"], ["display-fullscreen-button", ""]]) {
      const button = app.element(id);
      assert.equal(button.getAttribute("aria-label"), label);
      assert.equal(button.getAttribute("title"), label + suffix);
    }
  }
});

test("local Display keeps ready and paused screens awake and exiting releases the lock", async () => {
  const app = await appFixture();
  assert.equal(app.wakeRequests.length, 0, "ordinary idle local mode does not hold a screen lock");
  await app.dispatch("speaker-button");
  assert.equal(app.wakeRequests.length, 1);
  await app.dispatch("start-button");
  await app.tick(1000);
  await app.dispatch("start-button");
  assert.equal(app.document.body.dataset.state, "paused");
  assert.equal(app.wakeRequests.length, 1);
  assert.equal(app.locks[0].released, false);
  await app.dispatch("reset-button");
  assert.equal(app.document.body.dataset.state, "ready");
  assert.equal(app.locks[0].released, false);
  await app.dispatch("exit-speaker-button");
  assert.equal(app.locks[0].released, true);
});

test("shared ready, paused and reconnecting screens stay awake until hidden, ended or left", async () => {
  for (const role of ["host", "viewer"]) {
    const app = await appFixture();
    await (role === "host" ? app.create() : app.join());
    const client = app.clients[0];
    assert.equal(app.wakeRequests.length, 1);
    client.publish({ state: { ...client.view.state, status: "paused" }, elapsedMs: 1000 });
    client.publish({ connectionStatus: "reconnecting" });
    await flush();
    assert.equal(app.locks[0].released, false);
    assert.equal(app.wakeRequests.length, 1);
    await app.visibility("hidden");
    assert.equal(app.locks[0].released, true);
    await app.visibility("visible");
    assert.equal(app.wakeRequests.length, 2);
    assert.equal(app.locks[1].released, false);
    if (role === "host") client.publish({ connectionStatus: "connected" });
    await app.dispatch("leave-session-button");
    if (role === "host") await app.dispatch("end-session-confirm");
    assert.equal(app.locks[1].released, true, "End session and Leave both release the active lock");
  }
  const app = await appFixture();
  await app.join();
  app.clients[0].publish({ state: null, connectionStatus: "expired" });
  await app.tick();
  assert.equal(app.locks[0].released, true);
  assert.equal(app.wakeRequests.length, 1, "terminal Presenter mode cannot reacquire through speaker-mode");
});

test("a Presenter that is still connecting does not acquire a local Display wake lock", async () => {
  const app = await appFixture({ deferJoin: true });
  await app.join();
  assert(app.document.body.classList.contains("speaker-mode"));
  assert.equal(app.wakeRequests.length, 0);
  app.clients[0].completeJoin();
  await flush();
  assert.equal(app.wakeRequests.length, 1);
});

test("a deferred wake request from an earlier display activation is released before reacquiring", async () => {
  const app = await appFixture({ wake: "defer" });
  await app.dispatch("speaker-button");
  await app.dispatch("exit-speaker-button");
  await app.dispatch("speaker-button");
  assert.equal(app.wakeRequests.length, 1, "only one browser request may be pending");
  app.wakeRequests[0].resolve();
  await flush();
  assert.equal(app.locks[0].released, true);
  assert.equal(app.wakeRequests.length, 2, "the current activation receives a fresh request");
  app.wakeRequests[1].resolve();
  await flush();
  assert.equal(app.locks[1].released, false);
  await app.visibility("hidden");
  assert.equal(app.locks[1].released, true);
});

test("denied or OS-released wake locks do not cause heartbeat retry storms", async () => {
  for (const wake of ["reject", "resolve"]) {
    const app = await appFixture({ wake });
    await app.create();
    assert.equal(app.wakeRequests.length, 1);
    if (wake === "resolve") await app.locks[0].release();
    for (let index = 0; index < 3; index++) {
      app.clients[0].publish();
      await app.tick();
    }
    assert.equal(app.wakeRequests.length, 1);
    await app.focus();
    assert.equal(app.wakeRequests.length, 2, "an explicit foreground return can retry once");
  }
});

test("a restored standalone pause survives a failed attempt to create a session", async () => {
  const savedRun = { preset: LOCAL.presets[0], elapsedMs: 3200, running: false, savedAt: Date.now() };
  const app = await appFixture({ savedRun, failCreate: true, transport: "relay" });
  assert.equal(app.element("time-digits").textContent, "01:57");
  assert.equal(app.document.body.dataset.state, "paused");
  await app.dispatch("recovery-continue");
  await app.dispatch("start-button");
  await app.dispatch("sync-button");
  await app.create();
  assert.equal(app.element("sync-error").textContent, "Relay unreachable");
  await app.dispatch("close-sync");
  assert.equal(app.element("time-digits").textContent, "01:57");
  assert.equal(app.document.body.dataset.state, "paused");
  assert.equal(app.savedLocalRun().elapsedMs, 3200);
  await app.dispatch("reset-button");
  assert.equal(app.savedLocalRun(), null);
});

test("quick timer commands keep the controls steady; a slow command shows progress on the pressed button", async () => {
  for (const transport of ["peer", "relay"]) {
    const app = await appFixture({ transport });
    await app.create();
    const client = app.clients[0];
    client.publish({ viewerCount: 1, presenterJoined: true, presenterOnline: true, elapsedMs: 3000,
      state: sessionState(LOCAL.presets[0], { status: "running", elapsedAtAnchorMs: 3000 }) });
    let finish;
    const commands = [];
    client.command = type => {
      commands.push(type);
      client.publish({ pending: true });
      return new Promise(resolve => { finish = () => {
        const status = type === "pause" ? "paused" : "ready";
        resolve(client.publish({ pending: false, state: { ...client.view.state, status } }));
      }; });
    };
    for (const [id, label, next] of [["start-button", "Pause", "Resume"], ["reset-button", "Resume", "Start"]]) {
      const click = app.dispatch(id);
      await flush();
      await app.dispatch(id);
      await app.tick(100);
      assert.equal(app.element("start-label").textContent, label);
      assert.equal(app.element(id).classList.contains("wait-indicator"), false);
      assert.equal(app.element("preset-editor").disabled, false);
      assert.equal(app.element("sync-button").classList.contains("wait-indicator"), false);
      checkHostConnection(app, "Connected", true);
      const digits = app.element("time-digits").textContent;
      client.publish({ elapsedMs: 6000 });
      await app.tick(800);
      assert.equal(app.element(id).classList.contains("command-pending"), true);
      assert.equal(app.element(id).classList.contains("wait-indicator"), false);
      assert.equal(app.element("start-label").textContent, label);
      checkHostConnection(app, "Connected", true);
      if (id === "start-button") {
        assert.equal(app.element("time-digits").textContent, digits, "an older poll cannot advance the displayed pause");
        client.publish({ state: { ...client.view.state, status: "paused", revision: client.view.state.revision + 1 } });
        assert.notEqual(app.element("time-digits").textContent, digits, "a confirmed pause from polling wins immediately");
        assert.equal(app.element(id).classList.contains("command-pending"), false);
      }
      finish();
      await click;
      assert.equal(app.element("start-label").textContent, next);
      assert.equal(app.element(id).classList.contains("command-pending"), false);
      assert.equal(app.element(id).classList.contains("wait-indicator"), false);
    }
    assert.deepEqual(commands, ["pause", "reset"]);
  }
});

function delayTimerCommand(client) {
  const command = client.command.bind(client);
  let finish;
  client.command = async (type, extra) => {
    client.publish({ pending: true });
    await new Promise(resolve => { finish = resolve; });
    try { return await command(type, extra); }
    finally { client.publish({ pending: false }); }
  };
  return () => finish();
}

test("a slow recovery reset locks the choices in the visible dialog", async () => {
  const state = sessionState(LOCAL.presets[0], { status: "running", elapsedAtAnchorMs: 5000 });
  const app = await appFixture({ transport: "relay", activeSession: {
    code: state.code, baseUrl: "", transport: "relay", hostToken: "host-token", state,
  } });
  checkRecovery(app, true);
  const finish = delayTimerCommand(app.clients[0]);
  const reset = app.dispatch("recovery-reset");
  await flush();
  for (const id of ["recovery-reset", "recovery-continue", "recovery-silent"]) {
    assert.equal(app.element(id).disabled, true, id);
  }
  assert.ok(app.element("recovery-message").classList.contains("wait-indicator"));
  finish();
  await reset;
  checkRecovery(app, false);
  assert.equal(app.document.body.dataset.state, "ready");
});

test("a late reset acknowledgement preserves focus in settings", async () => {
  const app = await appFixture({ transport: "relay" });
  await app.create();
  await app.dispatch("start-button");
  const finish = delayTimerCommand(app.clients[0]);
  let focusedStart = false;
  app.element("start-button").focus = () => { focusedStart = true; };
  await app.dispatch("reset-button");
  assert.ok(app.element("change-dialog").open);
  const reset = app.dispatch("change-confirm");
  await flush();
  await app.dispatch("settings-button");
  finish();
  await reset;
  assert.equal(app.element("settings-dialog").open, true);
  assert.equal(focusedStart, false);
});

test("a slow preset save locks the submitted fields until acknowledgement", async () => {
  const app = await appFixture({ transport: "relay" });
  await app.create();
  await app.dispatch("settings-button");
  app.element("preset-name").value = "New name";
  await app.dispatch("preset-name", "input");
  const finish = delayTimerCommand(app.clients[0]);
  const save = app.dispatch("preset-form", "submit");
  await flush();
  assert.equal(app.element("preset-editor").disabled, true);
  finish();
  await save;
  assert.equal(app.element("preset-editor").disabled, false);
  assert.equal(app.element("settings-dialog").open, false);
  assert.equal(app.clients[0].getView().state.preset.name, "New name");
});

test("a disconnected relay Timekeeper can continue locally from the current time", async () => {
  const app = await appFixture({ transport: "relay" });
  await app.dispatch("sync-button");
  await app.create();
  app.clients[0].publish({ state: sessionState(LOCAL.presets[0], { status: "running" }),
    elapsedMs: 5300, connectionStatus: "reconnecting" });
  assert.equal(app.element("start-button").disabled, true);
  assert.equal(app.element("continue-local-button").hidden, false);
  await app.dispatch("continue-local-button");
  assert.equal(app.document.body.dataset.state, "running");
  assert.equal(app.element("time-digits").textContent, "01:55");
  assert.equal(app.element("start-button").disabled, false);
  await app.dispatch("start-button");
  assert.equal(app.document.body.dataset.state, "paused");
  assert.equal(app.savedLocalRun().elapsedMs, 5300);
});

function checkRecovery(app, visible) {
  assert.equal(app.element("recovery-dialog").open, visible);
  assert.equal(app.document.body.classList.contains("recovery-open"), visible);
  if (visible) {
    const action = app.document.body.dataset.state === "running" ? "Continue" : "Resume";
    assert.equal(app.element("recovery-action-label").textContent, action);
    assert.equal(app.element("recovery-reset").disabled, false);
    assert.equal(app.element("resume-sound-button").hidden, true);
  }
}

test("only an actionable audio interruption announces Resume sound, once per interruption", async () => {
  const app = await appFixture();
  const status = app.element("resume-announcement");
  const messages = [];
  let content = "";
  Object.defineProperty(status, "textContent", {
    get: () => content,
    set(value) {
      content = value;
      if (value) messages.push(value);
    },
  });
  app.audio.deferUnlock = true;
  await app.dispatch("start-button");
  await app.tick(500);
  app.audio.pendingUnlocks.shift()();
  await flush();
  assert.deepEqual(messages, [], "initial audio setup must be silent");
  app.audio.setState("interrupted");
  assert.match(content, /Resume sound/);
  app.audio.setState("suspended");
  await app.tick(3000);
  app.audio.available = false;
  const retry = app.dispatch("resume-sound-button");
  app.audio.pendingUnlocks.shift()();
  await retry;
  assert.equal(messages.length, 1, "ticks and a failed retry must not repeat the interruption announcement");
  app.audio.setState("running");
  assert.equal(content, "");
  app.audio.setState("interrupted");
  assert.equal(messages.length, 2);
  await app.dispatch("start-button");
  assert.equal(content, "", "pausing removes the prompt");
  app.audio.setState("suspended");
  assert.equal(messages.length, 2, "a paused clock needs no audio gesture");
});

test("Resume sound waits for a visible timer and drops interruptions that resolved in the background", async () => {
  const app = await appFixture();
  const status = app.element("resume-announcement");
  await app.dispatch("start-button");
  await app.visibility("hidden");
  app.audio.setState("interrupted");
  await app.tick();
  assert.equal(status.textContent, "", "a hidden tab cannot deliver a live announcement");
  await app.visibility("visible");
  assert.match(status.textContent, /Resume sound/);

  await app.visibility("hidden");
  app.audio.setState("running");
  assert.equal(status.textContent, "", "clear a stale prompt even while hidden");
  app.audio.setState("suspended");
  app.audio.setState("running");
  await app.visibility("visible");
  assert.equal(status.textContent, "", "automatic recovery needs no action");
});

test("Resume sound waits until the timer is accessible outside a modal dialog", async () => {
  const app = await appFixture();
  const status = app.element("resume-announcement");
  await app.dispatch("start-button");
  await app.dispatch("settings-button");
  app.audio.setState("suspended");
  await app.tick();
  assert.equal(status.textContent, "", "the timer is inert behind Settings");
  await app.dispatch("close-settings");
  await app.tick();
  assert.match(status.textContent, /Resume sound/);
  assert.equal(app.element("resume-sound-button").hidden, false);
});

test("audio interruption and recovery update Resume sound without changing the running clock", async () => {
  const app = await appFixture();
  await app.dispatch("start-button");
  await app.tick(1500);
  const time = app.element("time-digits").textContent;
  app.audio.setState("interrupted");
  assert.equal(app.element("resume-sound-button").hidden, false, "no visibility change or missed bell is needed");
  assert.equal(app.document.body.dataset.state, "running");
  assert.equal(app.element("time-digits").textContent, time);
  app.audio.setState("running");
  assert.equal(app.element("resume-sound-button").hidden, true, "automatic audio recovery clears the prompt");
  app.audio.setState("suspended");
  await app.dispatch("resume-sound-button");
  assert.equal(app.element("resume-sound-button").hidden, true);
  assert.equal(app.element("time-digits").textContent, time);
  assert.deepEqual(app.audio.strikes, [], "resuming audio does not ring a test bell");
  await app.tick(1000);
  assert.equal(app.element("time-digits").textContent, "01:58");
});

test("audio recovery respects muting, pause, Presenter role and the reload prompt", async () => {
  for (const setting of [{ autoBells: false }, { volume: 0 }]) {
    const app = await appFixture({ initialSettings: { ...copy(LOCAL), ...setting } });
    await app.dispatch("start-button");
    app.audio.setState("suspended");
    assert.equal(app.element("resume-sound-button").hidden, true);
  }
  const paused = await appFixture();
  await paused.dispatch("start-button");
  await paused.dispatch("start-button");
  paused.audio.setState("suspended");
  assert.equal(paused.element("resume-sound-button").hidden, true);
  const presenter = await appFixture();
  await presenter.join();
  presenter.clients[0].publish({ state: sessionState(REMOTE, { status: "running" }) });
  presenter.audio.setState("suspended");
  assert.equal(presenter.element("resume-sound-button").hidden, true);
  const reloaded = await appFixture({ savedRun: {
    preset: LOCAL.presets[0], elapsedMs: 1000, running: true, savedAt: Date.now(),
  } });
  reloaded.audio.setState("suspended");
  checkRecovery(reloaded, true);
});

test("audio startup does not flash Resume sound, and failed resuming leaves it available", async () => {
  const app = await appFixture();
  app.audio.deferUnlock = true;
  await app.dispatch("start-button");
  assert.equal(app.audio.pendingUnlocks.length, 1);
  assert.equal(app.element("resume-sound-button").hidden, true);
  await app.tick(300);
  assert.equal(app.element("resume-sound-button").hidden, true);
  app.audio.pendingUnlocks.shift()();
  await flush();
  assert.equal(app.element("resume-sound-button").hidden, true);
  app.audio.setState("interrupted");
  app.audio.available = false;
  const resume = app.dispatch("resume-sound-button");
  await flush();
  assert.equal(app.element("resume-sound-button").hidden, true);
  app.audio.pendingUnlocks.shift()();
  await resume;
  assert.equal(app.element("resume-sound-button").hidden, false);
  assert.equal(app.document.body.dataset.state, "running");
});

test("the settings summary previews timings without saving or resetting and clears invalid values", async () => {
  const app = await appFixture();
  assert.equal(app.element("preset-summary-duration").textContent, "2 min talk + 1 min Q&A");
  assert.equal(app.element("preset-summary-reminder").textContent, "Reminder: 0m 30s before talk ends");
  await app.dispatch("start-button");
  await app.tick(1500);
  const time = app.element("time-digits").textContent;
  const savedSettings = app.settings();
  await app.dispatch("settings-button");
  app.element("qa-input").value = "5";
  await app.dispatch("qa-input", "input");
  assert.equal(app.element("preset-summary-duration").textContent, "2 min talk + 3 min Q&A");
  app.element("preset-name").value = "";
  await app.dispatch("preset-name", "input");
  assert.equal(app.element("preset-summary-duration").textContent, "2 min talk + 3 min Q&A");
  assert.equal(app.document.body.dataset.state, "running");
  assert.equal(app.element("time-digits").textContent, time);
  assert.deepEqual(app.settings(), savedSettings);
  for (const value of ["", "1", "invalid"]) {
    app.element("qa-input").value = value;
    await app.dispatch("qa-input", "input");
    assert.equal(app.element("preset-summary-duration").textContent, "");
    assert.equal(app.element("preset-summary-reminder").textContent, "");
  }
  await app.dispatch("close-settings");
  assert.equal(app.element("preset-summary-duration").textContent, "2 min talk + 1 min Q&A");
  await app.dispatch("preset-tab-1");
  assert.ok(app.element("change-dialog").open);
  await app.dispatch("change-confirm");
  assert.equal(app.element("preset-summary-duration").textContent, "5 min talk + 2 min Q&A");
  assert.equal(app.element("preset-summary-reminder").textContent, "Reminder: 1 min before talk ends");
  assert.equal(app.document.body.dataset.state, "ready", "confirmed preset selection resets the timer");
});

for (const running of [true, false]) {
  for (const action of [running ? "Continue" : "Resume", "Reset"]) {
    test(`standalone reload: ${action} on a ${running ? "running" : "paused"} timer`, async () => {
      const savedRun = { preset: LOCAL.presets[0], elapsedMs: 89000, running, savedAt: Date.now() };
      const app = await appFixture({ savedRun });
      checkRecovery(app, true);
      await app.tick(2000);
      await app.dispatch(action === "Reset" ? "recovery-reset" : "recovery-continue");
      checkRecovery(app, false);
      if (action === "Reset") {
        assert.equal(app.savedLocalRun(), null);
        assert.equal(app.document.body.dataset.state, "ready");
        assert.equal(app.audio.unlocks, 0);
      } else {
        assert.equal(app.document.body.dataset.state, "running");
        assert.equal(app.audio.unlocks, 1);
        assert.deepEqual(app.audio.strikes, []);
        await app.tick(2000);
        assert.equal(app.element("time-digits").textContent, running ? "00:27" : "00:29");
        assert.deepEqual(app.audio.strikes, running ? [] : [1]);
      }
    });
  }
}

for (const transport of ["peer", "relay"]) {
  test(`${transport} reload: the Timekeeper resumes once and the Presenter stays read-only`, async () => {
    for (const status of ["ready", "running", "paused"]) {
      const state = sessionState(LOCAL.presets[0], { status, elapsedAtAnchorMs: status === "ready" ? 0 : 5000 });
      const activeSession = { code: state.code, baseUrl: "", transport, state };
      const viewer = await appFixture({ activeSession });
      checkRecovery(viewer, false);
      assert.equal(viewer.audio.unlocks, 0);
      const host = await appFixture({ activeSession: { ...activeSession, hostToken: "host-token" } });
      checkRecovery(host, status !== "ready");
      if (status === "ready") continue;
      await host.dispatch("recovery-continue");
      checkRecovery(host, false);
      const current = host.clients[0].getView();
      assert.equal(current.state.status, "running");
      assert.equal(current.state.revision, status === "paused" ? 1 : 0);
      assert.equal(host.audio.unlocks, 1);
      const resetHost = await appFixture({ activeSession: { ...activeSession, hostToken: "host-token" } });
      await resetHost.dispatch("recovery-reset");
      assert.equal(resetHost.clients[0].getView().state.status, "ready");
      checkRecovery(resetHost, false);
    }
  });
}

for (const transport of ["peer", "relay"]) {
  test(`${transport} reload uses tab storage only for the matching display link`, async () => {
    const state = sessionState(REMOTE, { status: "running" });
    const saved = { code: state.code, sessionId: state.sessionId, baseUrl: "", role: "viewer", transport, state };
    const url = `https://icetype.github.io/presentation-timer/?room=${state.code}&session=${state.sessionId}&transport=${transport}`;
    const same = await appFixture({ activeSession: saved, url });
    assert.equal(same.clients[0].restoredFrom.sessionId, saved.sessionId);
    assert.equal(same.document.body.classList.contains("speaker-mode"), true);
    checkRecovery(same, false);
    for (const other of [{ ...saved, sessionId: "f".repeat(32) }, { ...saved, baseUrl: "https://another.example" }, { ...saved, role: "host", hostToken: "secret" }]) {
      const fresh = await appFixture({ activeSession: other, url });
      assert.equal(fresh.clients[0].restoredFrom, undefined);
      assert.equal(fresh.clients[0].role, "viewer");
    }
  });
}

test("pagehide saves the peer session and only releases the code on a real departure", async () => {
  const app = await appFixture();
  await app.create();
  const host = app.clients[0];
  await app.pagehide(true);
  assert.equal(host.code, "012345");
  await app.pagehide(false);
  assert.equal(host.code, "");
  assert.equal(app.savedSession().role, "host");
  assert.equal(app.savedSession().state.sessionId, SESSION_ID);
});

test("the reload prompt requires a choice and reports blocked audio before continuing", async () => {
  for (const running of [true, false]) {
    const savedRun = { preset: LOCAL.presets[0], elapsedMs: 3000, running, savedAt: Date.now() };
    const app = await appFixture({ savedRun });
    let cancelled = false;
    await app.dispatch("recovery-dialog", "cancel", { preventDefault() { cancelled = true; } });
    assert.equal(cancelled, true);
    app.audio.available = false;
    await app.dispatch("recovery-continue");
    checkRecovery(app, true);
    assert.equal(app.element("recovery-failure").hidden, false);
    assert.equal(app.document.body.dataset.state, running ? "running" : "paused");
    app.audio.available = running;
    await app.dispatch(running ? "recovery-continue" : "recovery-silent");
    checkRecovery(app, false);
    assert.equal(app.document.body.dataset.state, "running");
  }
});

test("a pending successor returns to setup if the original relay session ends", async () => {
  const { createRelayHandler, MemoryStore } = await import("../server/relay.mjs");
  const handle = createRelayHandler(new MemoryStore());
  const relayFetch = (url, options) => handle(new Request(url, options));
  const baseUrl = "https://relay.example";
  async function create(options) {
    const response = await relayFetch(baseUrl + "/api/sessions", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ preset: REMOTE, ...options }),
    });
    assert.equal(response.status, 201);
    return response.json();
  }
  const original = await create({});
  const successor = await create({ handoverFrom: { code: original.state.code, sessionId: original.state.sessionId } });
  const app = await appFixture({ transport: "relay", relayFetch, activeSession: {
    code: successor.state.code, sessionId: successor.state.sessionId, hostToken: successor.hostToken, baseUrl, transport: "relay", role: "host",
  } });
  await relayFetch(baseUrl + "/api/sessions/" + original.state.code, {
    method: "DELETE", headers: { Authorization: "Bearer " + original.hostToken },
  });
  for (let i = 0; i < 80 && !app.element("sync-error").textContent.includes("original session has ended"); i++) {
    await app.tick(500);
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  assert.equal(app.element("sync-setup").hidden, false);
  assert.equal(app.element("sync-dialog").open, true);
  assert.match(app.element("sync-error").textContent, /original session has ended/i);
  app.clients.forEach(client => client.leave());
});

async function waitForSessionUpdate(app, condition) {
  for (let i = 0; i < 60; i++) {
    if (condition()) return;
    await app.tick(50);
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  assert.fail(app.element("sync-title").textContent + " / " + app.element("sync-error").textContent);
}

test("a reload during a QR pairing acknowledgement restores the pending host instead of consuming the invite again", async () => {
  const { createRelayHandler, MemoryStore } = await import("../server/relay.mjs");
  const relay = createRelayHandler(new MemoryStore());
  const baseUrl = "https://relay.example";
  const { state } = await (await relay(new Request(baseUrl + "/api/invitations", {
    method: "POST", body: JSON.stringify({ preset: REMOTE }), headers: { "Content-Type": "application/json" },
  }))).json();
  const inviteUrl = `https://icetype.github.io/presentation-timer/?room=${state.code}&session=${state.sessionId}&server=${baseUrl}&transport=relay&pair=1`;
  let loseReply = true, roomsCreated = 0;
  const relayFetch = async (url, options) => {
    if (options.method === "POST" && url.endsWith("/api/sessions")) roomsCreated++;
    const response = await relay(new Request(url, options));
    if (loseReply && url.endsWith("/pair")) throw Error("lost acknowledgement");
    return response;
  };
  const first = await appFixture({ transport: "relay", relayFetch, url: inviteUrl });
  await waitForSessionUpdate(first, () => first.savedSession()?.pendingInvitation && first.element("sync-error").textContent);
  assert.equal(first.currentUrl().searchParams.has("room"), false);
  const saved = first.savedSession();
  assert.equal(saved.role, "host");
  assert.equal(saved.pendingInvitation.sessionId, state.sessionId);
  first.clients.forEach(client => client.leave());
  loseReply = false;
  const resumed = await appFixture({ transport: "relay", relayFetch, activeSession: saved, url: first.currentUrl().href });
  await waitForSessionUpdate(resumed, () => !resumed.savedSession()?.pendingInvitation);
  assert.equal(resumed.savedSession().sessionId, saved.sessionId);
  assert.equal(resumed.savedSession().hostToken, saved.hostToken);
  assert.equal(resumed.savedSession().pendingInvitation, undefined);
  assert.equal(roomsCreated, 1);
  resumed.clients.forEach(client => client.leave());
});

test("a delayed handover invitation survives a second reload of the outgoing timekeeper", async () => {
  const { createRelayHandler, MemoryStore } = await import("../server/relay.mjs");
  const relay = createRelayHandler(new MemoryStore());
  let offerPath, delayOffer = false;
  const relayFetch = (url, options) => {
    if (delayOffer && new URL(url).pathname === offerPath) throw Error("offer temporarily offline");
    return relay(new Request(url, options));
  };
  const first = await appFixture({ transport: "relay", relayFetch });
  await first.create();
  await first.dispatch("sync-button"); await first.dispatch("handover-open");
  const original = first.savedSession();
  offerPath = "/api/sessions/" + original.handoverOffer.code;
  first.clients.forEach(client => client.leave());
  delayOffer = true;
  const waiting = await appFixture({ transport: "relay", relayFetch, activeSession: original });
  await waitForSessionUpdate(waiting, () => waiting.clients.length === 2 && waiting.clients[1].getView().connectionStatus === "reconnecting");
  const saved = waiting.savedSession();
  assert.deepEqual(saved.handoverOffer, original.handoverOffer);
  waiting.clients.forEach(client => client.leave());
  delayOffer = false;
  const resumed = await appFixture({ transport: "relay", relayFetch, activeSession: saved });
  await waitForSessionUpdate(resumed, () => resumed.element("handover-code").textContent.trim());
  assert.equal(resumed.element("handover-code").textContent.replace(/ /g, ""), original.handoverOffer.code);
  resumed.clients.forEach(client => client.leave());
});

test("an expired timekeeper cannot restore a handover invitation that outlives its session", async t => {
  const { createRelayHandler, MemoryStore } = await import("../server/relay.mjs");
  let relayTime = Date.now();
  const relay = createRelayHandler(new MemoryStore(), { now: () => relayTime });
  const options = { transport: "relay", relayFetch: (url, init) => relay(new Request(url, init)) };
  const first = await appFixture(options);
  const devices = [first];
  t.after(() => devices.forEach(device => device.clients.forEach(client => client.leave())));
  await first.create();
  const expiresAt = first.clients[0].getView().state.expiresAt;
  relayTime = expiresAt - 5 * 60_000;
  await first.dispatch("sync-button");
  await first.dispatch("handover-open");
  const saved = first.savedSession();
  assert.ok(saved.handoverOffer);
  assert.ok(first.clients[1].getView().state.expiresAt > expiresAt, "the invitation remains valid after the source expires");
  first.clients.forEach(client => client.leave());

  relayTime = expiresAt + 1;
  const reopened = await appFixture({ ...options, activeSession: saved });
  devices.push(reopened);
  await waitForSessionUpdate(reopened, () => reopened.clients[0].getView().connectionStatus === "expired");
  await reopened.tick(100);
  assert.equal(reopened.element("handover-panel").hidden, true);
  assert.equal(reopened.element("sync-title").textContent, "Timekeeper connection");
  assert.equal(reopened.element("close-sync").hidden, false);
  assert.equal(reopened.savedSession(), null);
  assert.equal(reopened.clients.length, 1, "do not reconnect the obsolete side invitation");
});

test("an expired timekeeper discards a pending handover reply without disturbing a new invitation", async t => {
  const { createRelayHandler, MemoryStore } = await import("../server/relay.mjs");
  let relayTime = Date.now();
  const relay = createRelayHandler(new MemoryStore(), { now: () => relayTime });
  const replies = [];
  const relayFetch = async (url, options) => {
    const response = await relay(new Request(url, options));
    if (options.method === "POST" && url.endsWith("/api/invitations")) {
      await new Promise(resolve => replies.push(resolve));
    }
    return response;
  };
  const app = await appFixture({ transport: "relay", relayFetch });
  t.after(() => {
    replies.forEach(resolve => resolve());
    app.clients.forEach(client => client.leave());
  });
  await app.create();
  const original = app.clients[0];
  const originalSessionId = original.sessionId;
  const expiresAt = original.getView().state.expiresAt;
  relayTime = expiresAt - 5 * 60_000;
  await app.dispatch("sync-button");
  const firstCreation = app.dispatch("handover-open");
  await waitForSessionUpdate(app, () => replies.length === 1);
  assert.equal(app.element("handover-panel").dataset.mode, "creating");

  relayTime = expiresAt + 1;
  await original.refresh().catch(() => {});
  assert.equal(original.getView().connectionStatus, "expired");
  assert.equal(app.element("handover-panel").hidden, true, "expiration must close the invitation before its reply arrives");
  assert.equal(app.element("close-sync").hidden, false);
  assert.equal(app.savedSession(), null);
  await app.dispatch("leave-session-button");
  assert.equal(app.element("handover-panel").hidden, true);
  checkHostConnection(app, "Connect");

  await app.create();
  await app.dispatch("sync-button");
  const nextCreation = app.dispatch("handover-open");
  await waitForSessionUpdate(app, () => replies.length === 2);
  replies[0]();
  await firstCreation;
  assert.equal(app.element("handover-panel").dataset.mode, "creating", "the old reply cannot clear a new invitation's pending state");
  assert.equal(app.element("handover-share").hidden, true);
  replies[1]();
  await nextCreation;
  assert.equal(app.element("handover-panel").dataset.mode, "offering");
  assert.equal(app.element("handover-share").hidden, false);
  assert.notEqual(app.savedSession().sessionId, originalSessionId);
});

test("a stylesheet arriving after handover completion does not reopen the connection dialog", async t => {
  const { createRelayHandler, MemoryStore } = await import("../server/relay.mjs");
  const handle = createRelayHandler(new MemoryStore());
  const relayFetch = (url, options) => handle(new Request(url, options));
  const outgoing = await appFixture({ transport: "relay", relayFetch });
  const presenter = await appFixture({ transport: "relay", relayFetch });
  const devices = [outgoing, presenter];
  t.after(() => devices.forEach(device => device.clients.forEach(client => client.leave())));
  async function until(condition) {
    for (let attempt = 0; attempt < 80; attempt++) {
      if (condition()) return;
      for (const device of devices) await device.tick(500);
      await new Promise(resolve => setTimeout(resolve, 2));
    }
    assert.fail("The relay handover did not finish while the stylesheet was pending.");
  }

  await outgoing.create();
  presenter.element("join-code-input").value = outgoing.clients[0].code;
  await presenter.dispatch("join-session-form", "submit");
  await until(() => outgoing.element("connected-state").textContent === "1 presenter connected");
  await outgoing.dispatch("sync-button");
  await outgoing.dispatch("handover-open");
  const incoming = await appFixture({ transport: "relay", relayFetch,
    url: outgoing.element("handover-link-input").value, pendingStyles: true });
  devices.push(incoming);
  await until(() => incoming.element("handover-panel").dataset.mode === "received");
  assert.equal(incoming.document.documentElement.classList.contains("invite-opening"), true);
  assert.equal(incoming.element("sync-dialog").open, false);

  // Completion can expire before the CSS arrives. Its deferred open request
  // must not bring an obsolete invitation back over the usable timer.
  await incoming.tick(1000);
  assert.equal(incoming.element("handover-panel").dataset.mode, "");
  await incoming.element("timer-styles").emit("load");
  assert.equal(incoming.document.documentElement.classList.contains("invite-opening"), false);
  assert.equal(incoming.element("sync-dialog").open, false);
  assert.equal(incoming.element("recovery-dialog").open, false);
  assert.equal(incoming.element("start-button").disabled, false);
  assert.equal(incoming.savedSession().sessionId, presenter.savedSession().sessionId);
  await incoming.tick(1000);
  assert.equal(incoming.element("sync-dialog").open, false, "later paints must keep the completed handover closed");
});

for (const first of ["Timekeeper", "Presenter"]) {
  test(`break handover from a ${first}-initiated session keeps the lectern and transfers all three presets`, async () => {
    const { createRelayHandler, MemoryStore } = await import("../server/relay.mjs");
    const handle = createRelayHandler(new MemoryStore());
    const relayFetch = (url, options) => handle(new Request(url, options));
    const initialSettings = { ...LOCAL, volume: 0.4, autoBells: false,
      presets: LOCAL.presets.map(p => ({ ...p, name: "Previous " + p.id, warning: 20, talkEnd: 40, sessionEnd: 60 })) };
    const devices = await Promise.all([LOCAL, LOCAL, initialSettings, LOCAL].map(settings =>
      appFixture({ initialSettings: settings, transport: "relay", relayFetch })));
    const [old, display, , secondDisplay] = devices;
    let incoming = devices[2];
    async function until(condition) {
      for (let i = 0; i < 80; i++) {
        if (condition()) return;
        for (const device of devices) await device.tick(500);
        await new Promise(resolve => setTimeout(resolve, 2));
      }
      assert.fail(devices.map(d => [d.element("sync-title").textContent, d.element("sync-error").textContent].join(" / ")).join(" | "));
    }
    async function join(device, code) {
      device.element("join-code-input").value = code;
      await device.dispatch("join-session-form", "submit");
    }
    const code = d => d.element("connected-code").textContent.replace(/ /g, "");
    const creator = first === "Timekeeper" ? old : display;
    await creator.dispatch("sync-button");
    await creator.dispatch(first === "Timekeeper" ? "create-session-button" : "create-presenter-button");
    await join(first === "Timekeeper" ? display : old, code(creator));
    await until(() => old.element("connected-state").textContent === "1 presenter connected");
    const originalCode = code(old);
    assert.deepEqual(old.audio.strikes, []);
    await old.dispatch("bell-button");
    assert.deepEqual(old.audio.strikes, [1]);
    assert.deepEqual(display.audio.strikes, []);
    await join(secondDisplay, code(old));
    await old.dispatch("preset-tab-2");
    await old.dispatch("start-button");
    const status = first === "Presenter" ? "paused" : "running";
    if (status === "paused") await old.dispatch("start-button");
    await until(() => display.document.body.dataset.state === status);
    await old.dispatch("sync-button");
    await old.dispatch("handover-open");
    assert.equal(old.element("handover-reset-dialog").open, true);
    await old.dispatch("handover-reset-cancel");
    assert.equal(old.element("handover-reset-dialog").open, false);
    assert.equal(old.document.body.dataset.state, status);
    assert.equal(display.document.body.dataset.state, status);
    await old.dispatch("handover-open");
    await old.dispatch("handover-reset-confirm");
    await until(() => display.document.body.dataset.state === "ready" && secondDisplay.document.body.dataset.state === "ready");
    assert.equal(old.element("handover-spinner").hidden, true);
    checkHostConnection(old, "Connection");
    if (first === "Timekeeper") {
      const url = old.element("handover-link-input").value;
      assert.equal(new URL(url).searchParams.get("pair"), "1");
      incoming = await appFixture({ url, initialSettings, transport: "relay", relayFetch });
      devices[2] = incoming;
    } else {
      await join(incoming, old.element("handover-code").textContent.replace(/ /g, ""));
    }
    assert.equal(incoming.element("handover-spinner").hidden, false);
    checkHostConnection(incoming, "Connection");
    const completed = new Set();
    await until(() => {
      for (const device of [old, incoming]) {
        if (device.element("sync-title").textContent === "Handover complete") {
          assert.equal(device.element("close-sync").hidden, true);
          assert.equal(device.element("handover-spinner").hidden, true);
          assert.equal(device.element("sync-dialog").open, true);
          checkHostConnection(device, "Connection");
          assert.equal(device.element("sync-button").classList.contains("wait-indicator"), false, "completed handovers do not keep a waiting spinner");
          completed.add(device);
        }
      }
      return completed.size === 2;
    });
    await until(() => !old.element("sync-dialog").open && !incoming.element("sync-dialog").open
      && code(display) === code(incoming) && code(secondDisplay) === code(incoming));
    assert.equal(display.element("sync-dialog").open, false);
    const nextCode = code(incoming);
    const displayedCode = nextCode.slice(0, 3) + " " + nextCode.slice(3);
    for (const device of [display, secondDisplay]) {
      const current = device.clients.find(client => client.code === nextCode && client.getView().state?.handoverFrom);
      assert.ok(current, "the completed session retains its handover history");
      assert.equal(current.getView().state.handoverFrom.code, originalCode);
      checkDisplayConnection(device, "Connected", true);
      assert.equal(device.element("connected-code").textContent, displayedCode, "the new room code remains in the connection dialog");
    }
    checkDisplayConnection(old, "Exit display");
    checkDisplayConnection(incoming, "Exit display");
    checkHostConnection(old, "Connect");
    checkHostConnection(incoming, "Connected", true);
    assert.deepEqual(incoming.settings().presets, old.settings().presets);
    assert.equal(incoming.settings().selectedIndex, old.settings().selectedIndex);
    assert.equal(incoming.settings().volume, old.settings().volume);
    assert.equal(incoming.element("volume-input").value, String(old.settings().volume * 100));
    assert.equal(incoming.settings().autoBells, old.settings().autoBells);
    assert.equal(incoming.element("auto-bells").checked, old.settings().autoBells);
    assert.equal(incoming.element("time-digits").textContent, "08:00");
    assert.equal(old.element("sync-button-label").textContent, "Connect");
    assert.deepEqual(incoming.audio.strikes, []);
    await incoming.dispatch("bell-button");
    assert.deepEqual(incoming.audio.strikes, [1]);
    assert.deepEqual(display.audio.strikes, []);
    await incoming.dispatch("start-button");
    await until(() => display.document.body.dataset.state === "running" && secondDisplay.document.body.dataset.state === "running");
    assert.equal(old.document.body.dataset.state, "ready");
    devices.forEach(device => device.clients.forEach(client => client.leave()));
  });
}

test("previous factory schedules update and ring once with two minutes left", async () => {
  const initialSettings = copy(LOCAL);
  initialSettings.presets[0] = { id: "short", name: "Short talk", warning: 480, talkEnd: 600, sessionEnd: 900 };
  initialSettings.presets[1] = { id: "standard", name: "Standard talk", warning: 780, talkEnd: 900, sessionEnd: 1200 };
  for (const [index, warningMinutes, talkMinutes, qaMinutes] of [[0, 10, 12, 3], [1, 18, 20, 5]]) {
    const app = await appFixture({ initialSettings: { ...initialSettings, selectedIndex: index } });
    assert.equal(app.element("time-digits").textContent, talkMinutes + ":00");
    await app.dispatch("start-button");
    await app.tick(warningMinutes * 60000);
    assert.deepEqual(app.audio.strikes, [1]);
    assert.equal(app.element("time-digits").textContent, "02:00");
    await app.tick(120000);
    assert.equal(app.element("time-digits").textContent, "0" + qaMinutes + ":00");
  }
  const savedRun = { preset: initialSettings.presets[0], elapsedMs: 60000, running: false, savedAt: Date.now() };
  const app = await appFixture({ initialSettings, savedRun });
  checkRecovery(app, true);
  assert.equal(app.element("time-digits").textContent, "09:00");
});

function deviceLocks() {
  const active = new Set();
  return { async request(name, options, use) {
    assert.equal(options.ifAvailable, true);
    if (active.has(name)) return use(null);
    active.add(name);
    try { return await use({ name }); } finally { active.delete(name); }
  } };
}

test("a disconnected lectern shows a scannable recovery QR and the pinned room code", async () => {
  for (const transport of ["peer", "relay"]) {
    const app = await appFixture({ transport, renderQr: true });
    await app.join();
    const client = app.clients[0];
    client.publish(transport === "relay" ? { timekeeperOnline: false } : { connectionStatus: "reconnecting" });
    await app.dispatch("exit-speaker-button");
    assert.equal(app.element("sync-dialog").open, true);
    assert.equal(app.element("connected-code").textContent, "012 345");
    assert.equal(app.element("display-link-qr").hidden, false);
    const link = new URL(app.element("display-link-input").value);
    assert.equal(link.searchParams.get("room"), "012345");
    assert.equal(link.searchParams.get("session"), SESSION_ID);
    assert.equal(link.searchParams.get("transport"), transport);
    assert.equal(link.searchParams.get("server"), transport === "relay" ? "https://relay.example" : null);
    assert.equal(app.element("exit-speaker-label").textContent, "Reconnect");
    assert.equal(app.element("connection-announcement").textContent, "Timekeeper offline");
    assert.equal(app.element("exit-speaker-button").getAttribute("aria-label"), "Timekeeper offline. Reconnect");
    assert.equal(app.element("sync-overlay-status").hidden, true);
    assert.equal(link.searchParams.get("reconnect"), "1");
    assert.equal(link.searchParams.has("pair"), false);
    const stranger = await appFixture({ url: link.href, deferJoin: true });
    assert.equal(stranger.clients.length, 1);
    assert.equal(stranger.clients[0].code, link.searchParams.get("inviteRoom"));
    assert.equal(stranger.currentUrl().searchParams.get("room"), link.searchParams.get("inviteRoom"));
    assert.equal(stranger.currentUrl().searchParams.get("session"), link.searchParams.get("inviteSession"));
    assert.equal(stranger.currentUrl().searchParams.get("usePresenterClock"), "1");
    assert.equal(stranger.currentUrl().searchParams.has("reconnect"), false);
    assert.equal(app.element("exit-speaker-button").classList.contains("reconnect-action"), true);
    client.publish({ connectionStatus: "expired" });
    assert.equal(app.element("display-link-qr").hidden, true);
    assert.equal(app.element("display-link-input").value, "");
  }
});

test("a lectern automatically replaces a failed invitation with a QR that a fresh browser can use", async () => {
  for (const transport of ["peer", "relay"]) {
    let attempts = 0;
    const app = await appFixture({ transport, renderQr: true, createInvitation() {
      if (++attempts <= 2) throw Object.assign(new Error("Temporarily offline"), { code: "NETWORK_ERROR" });
    } });
    await app.join();
    const client = app.clients[0];
    const offline = transport === "relay" ? { timekeeperOnline: false } : { connectionStatus: "reconnecting" };
    client.publish(offline);
    await app.dispatch("exit-speaker-button");
    for (const delay of [2000, 4000]) {
      const previous = attempts;
      assert.equal(app.element("display-link-qr").hidden, true);
      assert.equal(app.element("display-link-input").value, "");
      assert.equal(app.element("copy-display-link").hidden, true);
      assert.equal(app.element("connected-state").classList.contains("wait-indicator"), true);
      client.publish(offline);
      await app.tick(delay - 1);
      assert.equal(attempts, previous);
      await app.tick(1);
      assert.equal(attempts, previous + 1);
    }
    assert.equal(app.element("display-link-qr").hidden, false);
    assert.equal(app.element("connected-code").textContent, "012 345");
    const link = new URL(app.element("display-link-input").value);
    const fresh = await appFixture({ transport, url: link.href, deferJoin: true });
    assert.equal(fresh.clients[0].code, link.searchParams.get("inviteRoom"));
    assert.equal(fresh.currentUrl().searchParams.get("session"), link.searchParams.get("inviteSession"));
    assert.equal(fresh.currentUrl().searchParams.get("usePresenterClock"), "1");
  }
});

test("returning online prepares a recovery QR immediately and cancels the pending retry", async () => {
  let attempts = 0;
  const app = await appFixture({ transport: "relay", renderQr: true, createInvitation() {
    if (++attempts === 1) throw Object.assign(new Error("Temporarily offline"), { code: "NETWORK_ERROR" });
  } });
  await app.join();
  app.clients[0].publish({ timekeeperOnline: false });
  await app.dispatch("exit-speaker-button");
  await app.online();
  assert.equal(app.element("display-link-qr").hidden, false);
  assert.match(app.element("display-link-input").value, /inviteRoom=/);
  await app.tick(30000);
  assert.equal(attempts, 2);
});

test("recovery retries stop when the dialog closes, the original host returns, or the relay is incompatible", async () => {
  for (const reason of ["closed", "reconnected", "incompatible"]) {
    let attempts = 0;
    const app = await appFixture({ transport: "relay", renderQr: true, createInvitation() {
      if (++attempts === 1) throw Object.assign(new Error("Invitation failed"), {
        code: reason === "incompatible" ? "BACKEND_UNAVAILABLE" : "NETWORK_ERROR",
      });
    } });
    await app.join();
    const client = app.clients[0];
    client.publish({ timekeeperOnline: false });
    await app.dispatch("exit-speaker-button");
    if (reason === "closed") await app.dispatch("close-sync");
    if (reason === "reconnected") client.publish({ timekeeperOnline: true });
    await app.tick(60000);
    assert.equal(attempts, 1);
    assert.equal(app.element("display-link-input").value, "");
    if (reason === "incompatible") {
      assert.match(app.element("connected-state").textContent, /original timekeeper browser/i);
      await app.dispatch("close-sync");
    }
    if (reason !== "reconnected") {
      await app.dispatch("exit-speaker-button");
      assert.equal(attempts, 2);
      assert.equal(app.element("display-link-qr").hidden, false);
    }
  }
});

for (const transport of ["peer", "relay"]) {
  test(transport + " reopens the original role after a full tab close and forgets an explicit exit", async () => {
    for (const role of ["host", "viewer"]) {
      const device = { transport, browserStorage: storage(), browserLocks: deviceLocks() };
      const first = await appFixture(device);
      await (role === "host" ? first.create() : first.join());
      first.clients[0].publish({ state: sessionState(REMOTE, { status: "paused", expiresAt: Date.now() + 60000 }) });
      await flush();
      const duplicate = await appFixture(device);
      assert.equal(duplicate.clients.length, 0, "a second live tab must not take the role");
      await first.pagehide(false);
      const reopened = await appFixture(device);
      assert.equal(reopened.clients[0].role, role);
      assert.equal(reopened.clients[0].restoredFrom.sessionId, SESSION_ID);
      assert.equal(reopened.currentUrl().searchParams.has("hostToken"), false);
      if (role === "host") {
        assert.equal(reopened.clients[0].view.state.status, "paused");
        checkRecovery(reopened, true);
      }
      await reopened.dispatch("leave-session-button");
      if (role === "host") await reopened.dispatch("end-session-confirm");
      const afterExit = await appFixture(device);
      assert.equal(afterExit.clients.length, 0, "End session and Leave clear recovery");
    }
  });
}

test("ended connections forget tab recovery, bookmarks and display URLs without saving them again", async () => {
  for (const transport of ["peer", "relay"]) {
    for (const role of ["host", "viewer"]) {
      for (const connectionStatus of ["expired", "unauthorized", "replaced"]) {
        const device = { transport, browserStorage: storage(), browserLocks: deviceLocks() };
        const app = await appFixture(device);
        await (role === "host" ? app.create() : app.join());
        const client = app.clients[0];
        client.publish({ state: { ...client.view.state, expiresAt: Date.now() + 60000 } });
        await app.pagehide(true);
        assert(app.savedSession());
        assert(device.browserStorage.getItem(RECENT_KEY));
        client.publish({ connectionStatus, ...(connectionStatus === "expired" ? { state: null } : {}) });
        assert.equal(app.savedSession(), null, `${transport} ${role}: ${connectionStatus} clears tab recovery`);
        assert.equal(app.currentUrl().searchParams.has("room"), false);
        await app.tick();
        await app.pagehide(false);
        assert.equal(app.savedSession(), null, "later paints and pagehide cannot recreate ended credentials");
        assert.equal(device.browserStorage.getItem(RECENT_KEY), null);
        assert.equal(device.browserStorage.getItem(RECENT_KEY + ":host"), null);
        const reopened = await appFixture({ ...device, activeSession: app.savedSession(), url: app.currentUrl().href });
        assert.equal(reopened.clients.length, 0, "a fresh or restored page must not rejoin the ended session");
      }
    }
  }
});

test("leaving an active-tab restore that failed before its first snapshot forgets its bookmark", async () => {
  for (const transport of ["peer", "relay"]) {
    for (const role of ["host", "viewer"]) {
      for (const restoreFailure of ["reconnecting", "unavailable"]) {
        for (const browserLocks of [undefined, deviceLocks()]) {
          const state = sessionState(REMOTE, { status: "paused", elapsedAtAnchorMs: 12000, expiresAt: Date.now() + 60000 });
          const saved = { code: state.code, sessionId: state.sessionId, baseUrl: "", role, transport,
            hostToken: role === "host" ? "host-token" : null, state, expiresAt: state.expiresAt };
          const browserStorage = storage({ [RECENT_KEY]: saved, ...(role === "host" ? { [RECENT_KEY + ":host"]: saved } : {}) });
          const device = { transport, browserStorage, browserLocks };
          const app = await appFixture({ ...device, activeSession: saved, restoreFailure });
          assert.equal(app.savedSession().sessionId, saved.sessionId, "temporary failures keep the known session until the user leaves");
          assert(browserStorage.getItem(RECENT_KEY));
          await app.dispatch(role === "host" ? "sync-button" : "exit-speaker-button");
          await app.dispatch("leave-session-button");
          assert.equal(app.savedSession(), null);
          assert.equal(browserStorage.getItem(RECENT_KEY), null, `${transport} ${role}: ${restoreFailure} cannot leave a stale bookmark`);
          assert.equal(browserStorage.getItem(RECENT_KEY + ":host"), null);
          const reopened = await appFixture(device);
          assert.equal(reopened.clients.length, 0, "an explicit exit must also apply to the next new page");
        }
      }
    }
  }
});

test("leaving a failed restore preserves bookmarks for another session or role", async () => {
  const state = sessionState(REMOTE, { expiresAt: Date.now() + 60000 });
  const host = { code: state.code, sessionId: state.sessionId, baseUrl: "", role: "host", transport: "peer",
    hostToken: "host-token", state, expiresAt: state.expiresAt };
  const viewer = { ...host, role: "viewer", hostToken: null };
  for (const role of ["host", "viewer"]) {
    const other = role === "viewer" ? host : { ...viewer, sessionId: "cd".repeat(16), code: "654321" };
    const current = role === "host" ? host : viewer;
    const browserStorage = storage({ [RECENT_KEY]: role === "host" ? other : current,
      [RECENT_KEY + ":host"]: role === "host" ? current : other });
    const app = await appFixture({ activeSession: current, restoreFailure: "reconnecting", browserStorage, browserLocks: deviceLocks() });
    await app.dispatch(role === "host" ? "sync-button" : "exit-speaker-button");
    await app.dispatch("leave-session-button");
    const keptKey = role === "host" ? RECENT_KEY : RECENT_KEY + ":host";
    assert.deepEqual(JSON.parse(browserStorage.getItem(keptKey)), other);
    assert.equal(browserStorage.getItem(role === "host" ? RECENT_KEY + ":host" : RECENT_KEY), null);
  }
});

test("a failed duplicate Presenter restore cannot erase the live tab's bookmark", async () => {
  const device = { browserStorage: storage(), browserLocks: deviceLocks() };
  const owner = await appFixture(device);
  await owner.join();
  owner.clients[0].publish({ state: { ...owner.clients[0].view.state, expiresAt: Date.now() + 60000 } });
  await owner.pagehide(true);
  const bookmark = device.browserStorage.getItem(RECENT_KEY);
  const duplicate = await appFixture({ ...device, activeSession: owner.savedSession(), restoreFailure: "reconnecting" });
  await duplicate.dispatch("exit-speaker-button");
  await duplicate.dispatch("leave-session-button");
  assert.equal(duplicate.savedSession(), null);
  assert.equal(device.browserStorage.getItem(RECENT_KEY), bookmark);
  const third = await appFixture(device);
  assert.equal(third.clients.length, 0, "leaving the duplicate must not release the original tab's lock");
  await owner.pagehide(false);
});

test("leaving a failed duplicate Presenter restore forgets its bookmark after the owner closes", async () => {
  for (const transport of ["peer", "relay"]) {
    for (const restoreFailure of ["reconnecting", "unavailable"]) {
      const device = { transport, browserStorage: storage(), browserLocks: deviceLocks() };
      const owner = await appFixture(device);
      await owner.join();
      owner.clients[0].publish({ state: { ...owner.clients[0].view.state, expiresAt: Date.now() + 60000 } });
      await owner.pagehide(true);
      const duplicate = await appFixture({ ...device, activeSession: owner.savedSession(), restoreFailure });
      assert(device.browserStorage.getItem(RECENT_KEY));
      await owner.pagehide(false);
      await duplicate.dispatch("exit-speaker-button");
      await duplicate.dispatch("leave-session-button");
      assert.equal(duplicate.savedSession(), null);
      assert.equal(device.browserStorage.getItem(RECENT_KEY), null, `${transport}: an earlier denied lock must be checked again on explicit Leave`);
      const reopened = await appFixture(device);
      assert.equal(reopened.clients.length, 0, "the explicitly left session must not reopen in a new page");
    }
  }
});

test("known sessions still restore after closing during a temporary connection failure", async () => {
  for (const transport of ["peer", "relay"]) {
    for (const role of ["host", "viewer"]) {
      for (const connectionStatus of ["reconnecting", "unavailable"]) {
        const device = { transport, browserStorage: storage(), browserLocks: deviceLocks() };
        const app = await appFixture(device);
        await (role === "host" ? app.create() : app.join());
        const client = app.clients[0];
        client.publish({ state: { ...client.view.state, status: "paused", elapsedAtAnchorMs: 12000, expiresAt: Date.now() + 60000 } });
        await app.pagehide(true);
        client.publish({ connectionStatus });
        assert(app.savedSession());
        await app.pagehide(false);
        const reopened = await appFixture(device);
        assert.equal(reopened.clients[0].restoredFrom.sessionId, SESSION_ID);
        assert.equal(reopened.clients[0].role, role);
        if (role === "host") {
          assert.equal(reopened.clients[0].view.state.status, "paused");
          assert.equal(reopened.clients[0].view.state.elapsedAtAnchorMs, 12000);
        }
        await reopened.dispatch("leave-session-button");
        if (role === "host") await reopened.dispatch("end-session-confirm");
      }
    }
  }
});

test("an unreachable Timekeeper can Disconnect locally while Continue on this device stays available", async () => {
  for (const transport of ["peer", "relay"]) {
    const device = { transport, browserStorage: storage(), browserLocks: deviceLocks() };
    const app = await appFixture(device);
    await app.create();
    const client = app.clients[0];
    client.publish({ state: { ...client.view.state, status: "paused", elapsedAtAnchorMs: 12000, expiresAt: Date.now() + 60000 } });
    await app.pagehide(true);
    client.publish({ connectionStatus: "reconnecting" });
    let ended = 0;
    client.end = async () => { ended += 1; throw new Error("Network offline"); };
    await app.dispatch("sync-button");
    assert.equal(app.element("leave-session-button").textContent, "Disconnect");
    assert.equal(app.element("leave-session-button").disabled, false);
    assert.equal(app.element("continue-local-button").hidden, false);
    assert.equal(app.element("continue-local-button").disabled, false);
    await app.dispatch("leave-session-button");
    assert.equal(ended, 0, "Disconnect cannot depend on an unreachable server");
    assert.equal(app.savedSession(), null);
    assert.equal(app.document.body.dataset.state, "ready");
    assert.equal(app.element("sync-button-label").textContent, "Connect");
    const reopened = await appFixture(device);
    assert.equal(reopened.clients.length, 0);
  }
  const peer = await appFixture();
  await peer.create();
  const client = peer.clients[0];
  // A peer host can remain usable over its data channels while signaling is down.
  Object.assign(client.view, { connectionStatus: "reconnecting", connected: true });
  client.onChange(client.getView());
  assert.equal(peer.element("leave-session-button").textContent, "End session");
  assert.equal(peer.element("continue-local-button").hidden, true);
});

test("the same timekeeper browser can reclaim a relay room by recovery QR or six digits", async () => {
  const { createRelayHandler, MemoryStore } = await import("../server/relay.mjs");
  const relay = createRelayHandler(new MemoryStore());
  for (const method of ["qr", "code", "code-after-presenter"]) {
    const device = { transport: "relay", relayFetch: (url, init) => relay(new Request(url, init)), browserStorage: storage() };
    const first = await appFixture(device);
    const blank = await appFixture(device);
    await first.create();
    const owner = first.clients[0];
    const { code, sessionId } = owner;
    await owner.command("start");
    await owner.command("pause");
    await first.pagehide(false);
    owner.leave();
    const query = new URLSearchParams({ room: code, session: sessionId, transport: "relay", server: "https://relay.example", reconnect: "1" });
    const reopened = method === "qr" ? await appFixture({ ...device, url: first.currentUrl().origin + "/presentation-timer/?" + query }) : blank;
    if (method === "code-after-presenter") {
      // Closing another display tab replaces the general bookmark, not the host key.
      const key = "presentation-timer.recent-session.v1:/presentation-timer/";
      const saved = JSON.parse(device.browserStorage.getItem(key));
      device.browserStorage.setItem(key, JSON.stringify({ ...saved, role: "viewer", hostToken: null }));
    }
    if (method !== "qr") {
      blank.element("join-code-input").value = code;
      await blank.dispatch("join-session-form", "submit");
    }
    const recovered = reopened.clients[0];
    try {
      await waitForSessionUpdate(reopened, () => recovered.getView().connected && !recovered.getView().pending);
      assert.equal(recovered.role, "host");
      assert.equal(recovered.sessionId, sessionId);
      assert.equal(recovered.getView().state.status, "paused");
      await recovered.command("start");
      assert.equal(recovered.getView().state.status, "running");
    } finally { recovered.leave(); }
  }
});

test("both relay tabs can close and the display can return before the timekeeper", async () => {
  const { createRelayHandler, MemoryStore } = await import("../server/relay.mjs");
  const relay = createRelayHandler(new MemoryStore());
  const options = { transport: "relay", relayFetch: (url, init) => relay(new Request(url, init)) };
  const hostDevice = { ...options, browserStorage: storage(), browserLocks: deviceLocks() };
  const displayDevice = { ...options, browserStorage: storage(), browserLocks: deviceLocks() };
  let host = await appFixture(hostDevice);
  let display = await appFixture(displayDevice);
  const clients = [];
  try {
    await host.create();
    const owner = host.clients[0];
    clients.push(owner);
    display.element("join-code-input").value = owner.code;
    await display.dispatch("join-session-form", "submit");
    clients.push(display.clients[0]);
    await waitForSessionUpdate(display, () => display.clients[0].getView().connected);
    await owner.command("start");
    await display.pagehide(false);
    display.clients[0].leave();
    await owner.command("pause");
    const before = owner.getView().state;
    await host.pagehide(false);
    owner.leave();
    display = await appFixture(displayDevice);
    clients.push(display.clients[0]);
    await waitForSessionUpdate(display, () => display.clients[0].getView().connected);
    host = await appFixture(hostDevice);
    clients.push(host.clients[0]);
    await waitForSessionUpdate(host, () => host.clients[0].getView().connected);
    assert.equal(host.clients[0].role, "host");
    assert.equal(display.clients[0].role, "viewer");
    for (const client of [host.clients[0], display.clients[0]]) {
      assert.equal(client.sessionId, before.sessionId);
      assert.equal(client.getView().state.status, "paused");
      assert.equal(client.getView().state.elapsedAtAnchorMs, before.elapsedAtAnchorMs);
    }
    await host.clients[0].command("reset");
    await display.clients[0].refresh();
    assert.equal(display.clients[0].getView().state.status, "ready");
  } finally { for (const client of clients) client?.leave(); }
});

test("a timekeeper recovery QR does not restore a saved presenter as the timekeeper", async () => {
  const browserStorage = storage();
  const display = await appFixture({ browserStorage });
  await display.join();
  display.clients[0].publish({ state: sessionState(REMOTE, { expiresAt: Date.now() + 60000 }), connectionStatus: "reconnecting" });
  await display.dispatch("exit-speaker-button");
  const url = display.element("display-link-input").value;
  display.clients[0].publish({ connectionStatus: "connected" });
  await display.pagehide(false);
  const wrongDevice = await appFixture({ browserStorage, url, deferJoin: true });
  assert.equal(wrongDevice.clients.length, 1);
  assert.equal(wrongDevice.clients[0].restoredFrom, undefined);
  assert.equal(wrongDevice.currentUrl().searchParams.get("pair"), "1");
});

test("a duplicate timekeeper tab cannot restore controls while the original holds the session", async () => {
  const device = { transport: "relay", browserStorage: storage(), browserLocks: deviceLocks() };
  const original = await appFixture(device);
  await original.create();
  const duplicate = await appFixture({ ...device, activeSession: original.savedSession() });
  assert.equal(duplicate.clients.length, 0);
  assert.match(duplicate.element("sync-error").textContent, /another tab/);
});

test("an independent timer in a duplicate timekeeper tab survives reload after the original tab closes", async () => {
  for (const transport of ["relay", "peer"]) {
    for (const paused of [false, true]) {
      const device = { transport, browserStorage: storage(), browserLocks: deviceLocks() };
      const owner = await appFixture(device);
      await owner.create();
      const client = owner.clients[0];
      client.publish({ state: { ...client.view.state, expiresAt: Date.now() + 60000 } });
      await owner.pagehide(true);
      const tab = await appFixture({ ...device, activeSession: owner.savedSession() });
      assert.match(tab.element("sync-error").textContent, /another tab/);
      await tab.dispatch("close-sync");
      await tab.dispatch("start-button");
      await tab.tick(5000);
      if (paused) await tab.dispatch("start-button");
      await tab.pagehide(false);
      assert.equal(tab.savedSession(), null);
      assert.equal(tab.savedLocalRun().elapsedMs, 5000);
      await owner.pagehide(false);
      const reloaded = await appFixture({ ...device, activeSession: tab.savedSession(), savedRun: tab.savedLocalRun() });
      assert.equal(reloaded.clients.length, 0);
      assert.equal(reloaded.document.body.dataset.state, paused ? "paused" : "running");
      assert.equal(reloaded.savedLocalRun().running, !paused);
      assert.ok(reloaded.savedLocalRun().elapsedMs >= 5000);
      const reopenedOwner = await appFixture(device);
      assert.equal(reopenedOwner.clients[0].restoredFrom.sessionId, owner.savedSession().sessionId);
    }
  }
});

test("a display closed before End session forgets the ended relay on its first return", async () => {
  const { createRelayHandler, MemoryStore } = await import("../server/relay.mjs");
  const relay = createRelayHandler(new MemoryStore());
  const options = { transport: "relay", relayFetch: (url, init) => relay(new Request(url, init)) };
  const owner = await appFixture(options);
  const device = { ...options, browserStorage: storage(), browserLocks: deviceLocks() };
  const clients = [];
  try {
    await owner.create();
    const host = owner.clients[0];
    clients.push(host);
    const original = await appFixture(device);
    original.element("join-code-input").value = host.code;
    await original.dispatch("join-session-form", "submit");
    clients.push(original.clients[0]);
    await waitForSessionUpdate(original, () => original.clients[0].getView().connected);
    await original.pagehide(false);
    original.clients[0].leave();
    await host.end();
    const returning = await appFixture(device);
    clients.push(returning.clients[0]);
    await waitForSessionUpdate(returning, () => returning.clients[0].getView().connectionStatus === "expired");
    const next = await appFixture(device);
    clients.push(...next.clients);
    assert.equal(next.clients.length, 0, "no automatic retry of an ended session");
  } finally { for (const client of clients) client?.leave(); }
});

test("a fresh timekeeper recovers the clock owner's three presets from the lectern", async () => {
  const { createRelayHandler, MemoryStore } = await import("../server/relay.mjs");
  let now = Date.now();
  const relay = createRelayHandler(new MemoryStore(), { now: () => now });
  const options = { transport: "relay", relayFetch: (url, init) => relay(new Request(url, init)) };
  const custom = { ...LOCAL, selectedIndex: 2, presets: LOCAL.presets.map((p, i) => ({
    ...p, name: "Conference " + p.id, warning: 61 + i, talkEnd: 181 + i, sessionEnd: 241 + i,
  })) };
  const owner = await appFixture({ ...options, initialSettings: custom });
  const lectern = await appFixture(options);
  const devices = [owner, lectern];
  try {
    await owner.create();
    lectern.element("join-code-input").value = owner.clients[0].code;
    await lectern.dispatch("join-session-form", "submit");
    await owner.dispatch("start-button");
    await owner.dispatch("start-button");
    await lectern.clients[0].refresh();
    assert.deepEqual(lectern.settings().presets, LOCAL.presets, "viewer keeps standalone settings");
    now += 20000;
    await lectern.clients[0].refresh();
    await lectern.dispatch("exit-speaker-button");
    await waitForSessionUpdate(lectern, () => lectern.element("display-link-input").value.includes("inviteRoom="));
    const next = await appFixture({ ...options, url: lectern.element("display-link-input").value });
    devices.push(next);
    await waitForSessionUpdate(next, () => next.settings().selectedIndex === 2);
    assert.deepEqual(next.settings().presets, custom.presets);
    const recovered = next.clients.find(client => client.role === "host").getView().state;
    assert.equal(recovered.status, "paused");
    assert.deepEqual(copy(recovered.presets), custom.presets, "replacement host can support another recovery");
  } finally {
    for (const device of devices) for (const client of device.clients) client.leave();
  }
});

test("an incorrect join code can be corrected in the same dialog without interrupting a local talk", async () => {
  const { createRelayHandler, MemoryStore } = await import("../server/relay.mjs");
  const relay = createRelayHandler(new MemoryStore());
  const options = { transport: "relay", relayFetch: (url, init) => relay(new Request(url, init)) };
  const host = await appFixture(options);
  await host.create();
  const app = await appFixture(options);
  try {
    for (const running of [false, true]) {
      if (running) await app.dispatch("start-button");
      await app.dispatch("sync-button");
      const input = app.element("join-code-input");
      input.value = host.clients[0].code === "000000" ? "000001" : "000000";
      await app.dispatch("join-session-form", "submit");
      assert.equal(app.element("sync-dialog").open, true);
      assert.equal(app.element("sync-setup").hidden, false);
      assert.match(app.element("sync-error").textContent, /does not exist|expired/i);
      assert.equal(app.document.body.dataset.state, running ? "running" : "ready");
      if (!running) await app.dispatch("close-sync");
    }
    app.element("join-code-input").value = host.clients[0].code;
    await app.dispatch("join-session-form", "submit");
    assert.equal(app.clients.at(-1).sessionId, host.clients[0].sessionId);
    assert.equal(app.clients.at(-1).getView().connected, true);
  } finally {
    for (const client of [...app.clients, ...host.clients]) client.leave();
  }
});

// Exercise the production transports and audio scheduler together. The network
// and AudioContext are simulated so that no external server or speaker is used.
async function joinTimer(display, host) {
  display.element("join-code-input").value = host.clients[0].code;
  await display.dispatch("join-session-form", "submit");
}
function closeDevices(t, devices) {
  t.after(() => {
    for (const app of devices) for (const client of app.clients) {
      client.onChange = () => {};
      client.leave();
    }
  });
}
async function peerStep(devices, ms = 500) {
  for (const app of devices) await app.tick(ms);
  for (const app of devices) for (const client of app.clients) {
    if (client.code && client.role === "viewer" && client.getView().connected) await client.refresh();
  }
}
for (const transport of ["peer", "relay"]) {
  test(transport + " recovery prompts for sound before the first cue and clears the invitation", async t => {
    require("./audio-context").audioEnvironment(t);
    const { createRelayHandler, MemoryStore } = await import("../server/relay.mjs");
    let now = Date.now();
    const handler = createRelayHandler(new MemoryStore(), { now: () => now });
    const options = { transport, useBellAudio: true, ...(transport === "peer"
      ? { peerNetwork: require("./peer-network").network() }
      : { relayFetch: (url, init) => handler(new Request(url, init)) }) };
    const host = await appFixture(options), screen = await appFixture(options);
    const devices = [host, screen];
    closeDevices(t, devices);
    await host.create();
    await joinTimer(screen, host);
    await host.dispatch("start-button");
    if (transport === "peer") {
      for (let i = 0; i < 10; i++) await peerStep(devices, 2000);
      await host.pagehide(false);
    } else {
      now += 20000;
      await screen.clients[0].refresh();
    }
    await screen.dispatch("exit-speaker-button");
    await waitForSessionUpdate(screen, () => screen.element("display-link-input").value.includes("inviteRoom="));
    const next = await appFixture({ ...options, url: screen.element("display-link-input").value });
    devices.push(next);
    await waitForSessionUpdate(next, () => next.clients.some(c => c.role === "host" && c.getView().running));
    if (transport === "relay") {
      // The host can already be running before the invitation has published
      // its destination. Refresh presence only after both handshakes finish.
      await waitForSessionUpdate(next, () => next.savedSession()?.role === "host" && !next.savedSession().pendingInvitation);
      await screen.clients.at(-1).refresh();
      await waitForSessionUpdate(screen, () => {
        const view = screen.clients.at(-1).getView();
        return view.connected && view.state?.sessionId === next.savedSession().sessionId;
      });
      // Joining fetches the clock. Only the following request reports presence.
      await screen.clients.at(-1).refresh();
      await next.clients.at(-1).refresh();
    }
    await next.tick(650);
    assert.equal(next.element("sync-button-label").textContent, "Connected");
    assert.equal(next.element("sync-dialog").open, false);
    assert.equal(next.element("sync-error").textContent, "");
    assert.equal(next.savedSession().pendingInvitation, undefined);
    assert.equal(next.element("resume-sound-button").hidden, false);
    await next.dispatch("resume-sound-button");
    assert.equal(next.audio.bell.context.state, "running");
    if (transport === "peer") {
      for (let i = 0; i < 35; i++) await peerStep([next, screen], 2000);
    } else {
      now += 70500;
      await screen.clients.at(-1).refresh();
      await next.clients.at(-1).refresh();
    }
    await next.tick(100);
    assert.deepEqual(next.audio.strikes, [1]);
    assert.equal(next.audio.failed, undefined);
  });
}

test("a delayed pause acknowledgement cannot consume the next scheduled bell", async t => {
  require("./audio-context").audioEnvironment(t);
  const { createRelayHandler, MemoryStore } = await import("../server/relay.mjs");
  let now = Date.now(), release;
  const handler = createRelayHandler(new MemoryStore(), { now: () => now });
  const host = await appFixture({ useBellAudio: true, transport: "relay", relayFetch: async (url, init) => {
    const response = await handler(new Request(url, init));
    if (init.body && JSON.parse(init.body).type === "pause") await new Promise(resolve => { release = resolve; });
    return response;
  } });
  closeDevices(t, [host]);
  await host.create();
  await host.dispatch("start-button");
  for (let i = 0; i < 44; i++) {
    now += 2000;
    await host.tick(2000);
    await host.clients[0].refresh();
  }
  now += 1000;
  await host.tick(1000);
  const pause = host.dispatch("start-button");
  await waitForSessionUpdate(host, () => release);
  now += 1600;
  await host.tick(1600);
  release();
  await pause;
  assert.equal(host.element("time-digits").textContent, "00:31");
  assert.deepEqual(host.audio.strikes, []);
  await host.dispatch("start-button");
  now += 1500;
  await host.tick(1500);
  assert.deepEqual(host.audio.strikes, [1]);
  await host.tick(100);
  assert.deepEqual(host.audio.strikes, [1]);
});

test("a late second peer display follows the committed handover after the old host leaves", async t => {
  const options = { peerNetwork: require("./peer-network.js").network() };
  const old = await appFixture(options), a = await appFixture(options), b = await appFixture(options);
  const devices = [old, a, b];
  closeDevices(t, devices);
  await old.create();
  await joinTimer(a, old);
  await joinTimer(b, old);
  await old.dispatch("sync-button");
  await old.dispatch("handover-open");
  const next = await appFixture({ ...options, url: old.element("handover-link-input").value });
  devices.push(next);
  for (let i = 0; i < 30; i++) {
    await peerStep([old, next, a]);
    if (!old.element("sync-dialog").open && !next.element("sync-dialog").open) break;
  }
  assert.equal(old.clients[0].code, "");
  assert.ok(b.savedSession().committedTarget);
  assert.equal(next.element("display-warning").hidden, false);
  assert.match(next.element("display-warning").textContent, /1 of 2/);
  await next.dispatch("start-button");
  for (let i = 0; i < 4; i++) await peerStep([a, next, b]);
  assert.equal(b.savedSession().sessionId, next.savedSession().sessionId);
  assert.equal(b.document.body.dataset.state, "running");
  assert.equal(next.element("display-warning").hidden, true);
});

test("an active standalone tab restores its own preset across changes in another tab", async () => {
  const browserStorage = storage({ [SETTINGS_KEY]: LOCAL }), tabStorage = storage();
  const a = await appFixture({ browserStorage, tabStorage });
  await a.dispatch("start-button");
  await a.tick(40000);
  const b = await appFixture({ browserStorage });
  await b.dispatch("preset-tab-2");
  await a.pagehide(false);
  const restored = await appFixture({ browserStorage, tabStorage });
  checkRecovery(restored, true);
  assert.equal(restored.element("time-digits").textContent, "01:20");
  assert.deepEqual(restored.savedLocalRun().preset, LOCAL.presets[0]);
  assert.equal(b.settings().selectedIndex, 2);
});

test("browsing presets from the keyboard leaves the current talk untouched until activation", async () => {
  const app = await appFixture();
  const list = app.element("preset-tabs");
  const tabs = list.querySelectorAll(".preset-tab");
  const focus = (target) => {
    if (tabs.includes(app.document.activeElement)) list.emit("focusout", { relatedTarget: target });
    app.document.activeElement = target;
    if (tabs.includes(target)) list.emit("focusin", { target });
  };
  for (const tab of tabs) tab.focus = () => focus(tab);
  focus(tabs[0]);
  await app.dispatch("preset-tab-0", "keydown", { key: "ArrowLeft" });
  assert.equal(app.document.activeElement.id, tabs[2].id);
  assert.deepEqual(tabs.map(tab => tab.tabIndex), [-1, -1, 0]);
  assert.equal(app.settings().selectedIndex, 0);
  assert.equal(app.element("time-digits").textContent, "02:00");
  await app.dispatch("start-button");
  for (const [key, expected] of [["ArrowRight", 0], ["End", 2], ["Home", 0], ["ArrowRight", 1]]) {
    await app.document.activeElement.emit("keydown", { key });
    assert.equal(app.document.activeElement.id, tabs[expected].id);
    assert.equal(app.element("change-dialog").open, false);
    assert.equal(tabs[0].getAttribute("aria-selected"), "true");
  }
  for (const modifier of ["altKey", "metaKey", "ctrlKey", "shiftKey", "isComposing"]) {
    await tabs[1].emit("keydown", { key: "ArrowRight", [modifier]: true, preventDefault: assert.fail });
    assert.equal(app.document.activeElement.id, tabs[1].id);
  }
  await app.tick(1000);
  assert.equal(app.element("time-digits").textContent, "01:59");
  focus(app.element("sync-button"));
  assert.deepEqual(tabs.map(tab => tab.tabIndex), [0, -1, -1], "Tab re-enters on the selected preset");
  // A keyboard-activated button dispatches a native click.
  await app.dispatch("preset-tab-1");
  assert.equal(app.element("change-dialog").open, true);
  await app.dispatch("change-confirm");
  assert.equal(app.settings().selectedIndex, 1);
  assert.equal(app.element("time-digits").textContent, "05:00");
});

test("running timer confirms reset, shortcuts and edits without interrupting the clock", async () => {
  const app = await appFixture();
  await app.dispatch("start-button");
  for (const key of ["r", "2", "3"]) {
    await app.document.emit("keydown", { key });
    assert.ok(app.element("change-dialog").open);
    await app.tick(1000);
    await app.dispatch("change-cancel");
    assert.equal(app.document.body.dataset.state, "running");
  }
  assert.equal(app.element("time-digits").textContent, "01:57");
  await app.dispatch("sync-button");
  assert.equal(app.element("connect-warning").hidden, false);
  assert.equal(app.element("transport-label").textContent, "Direct connection");
  await app.dispatch("close-sync");
  await app.dispatch("settings-button");
  app.element("preset-name").value = "Revised";
  await app.dispatch("preset-form", "submit");
  assert.equal(app.element("change-dialog").open, true);
  await app.dispatch("change-cancel");
  assert.equal(app.settings().presets[0].name, LOCAL.presets[0].name);
  await app.dispatch("preset-form", "submit");
  await app.dispatch("change-confirm");
  assert.equal(app.settings().presets[0].name, "Revised");
  assert.equal(app.document.body.dataset.state, "ready");
});

test("sound and presenter warnings reflect current settings and connection count", async () => {
  const app = await appFixture({ transport: "relay" });
  app.element("auto-bells").checked = false;
  await app.dispatch("auto-bells", "change");
  assert.equal(app.element("mute-state").textContent, "Auto bells off");
  app.element("volume-input").value = "0";
  await app.dispatch("volume-input", "input");
  assert.equal(app.element("mute-state").textContent, "Bells muted");
  await app.create();
  assert.equal(app.element("transport-label").textContent, "Relay server");
  const client = app.clients[0];
  client.publish({ viewerCount: 2 });
  client.publish({ viewerCount: 1 });
  assert.equal(app.element("display-warning").hidden, false);
  client.publish({ viewerCount: 2 });
  assert.equal(app.element("display-warning").hidden, true);
});

for (const mode of ["standalone", "peer", "relay"]) {
  test(mode + " pause and resume keep the original schedule across settings and ring once", async t => {
    require("./audio-context").audioEnvironment(t);
    const { createRelayHandler, MemoryStore } = await import("../server/relay.mjs");
    let now = Date.now();
    const handler = createRelayHandler(new MemoryStore(), { now: () => now });
    const options = { useBellAudio: true, ...(mode === "relay"
      ? { transport: "relay", relayFetch: (url, init) => handler(new Request(url, init)) }
      : { peerNetwork: require("./peer-network").network() }) };
    const host = await appFixture(options);
    const display = mode !== "standalone" ? await appFixture(options) : null;
    closeDevices(t, display ? [host, display] : [host]);
    if (display) {
      await host.create();
      await joinTimer(display, host);
    }
    await host.dispatch("start-button");
    // Advance the relay and both device clocks together. A single 89 s jump
    // would make the transport stale before the test can request a pause.
    async function advance(ms) {
      while (ms > 0) {
        const step = Math.min(2000, ms);
        now += step;
        await host.tick(step);
        if (display) await display.tick(step);
        if (mode === "relay") {
          await display.clients[0].refresh();
          await host.clients[0].refresh();
        }
        ms -= step;
      }
    }
    await advance(89000);
    await host.dispatch("start-button");
    await host.dispatch("settings-button");
    assert.equal(host.element("settings-dialog").open, true);
    assert.equal(host.element("time-digits").textContent, "00:31");
    assert.equal(host.element("pause-indicator").hidden, false);
    await advance(5000);
    if (display) {
      await display.clients[0].refresh();
      assert.equal(display.element("time-digits").textContent, "00:31");
      assert.equal(display.document.body.dataset.state, "paused");
    }
    assert.deepEqual(host.audio.strikes, []);
    await host.dispatch("close-settings");
    await host.dispatch("start-button");
    await advance(1200);
    assert.deepEqual(host.audio.strikes, [1]);
    await host.dispatch("start-button");
    await host.dispatch("reset-button");
    assert.equal(host.element("change-dialog").open, false);
    assert.equal(host.document.body.dataset.state, "ready");
  });
}

test("a confirmed display clears the lost pairing reply without a reload", async t => {
  const { createRelayHandler, MemoryStore } = await import("../server/relay.mjs");
  const relay = createRelayHandler(new MemoryStore());
  const options = { transport: "relay", relayFetch: async (url, init) => {
    const response = await relay(new Request(url, init));
    if (url.endsWith("/pair")) throw Error("lost acknowledgement");
    return response;
  } };
  const display = await appFixture(options);
  await display.dispatch("create-presenter-button");
  const host = await appFixture({ ...options, url: display.element("display-link-input").value });
  closeDevices(t, [host, display]);
  await waitForSessionUpdate(host, () => host.element("sync-error").textContent);
  assert.ok(host.savedSession().pendingInvitation);
  await display.clients[0].refresh();
  await waitForSessionUpdate(display, () => display.clients.at(-1).getView().connected && !display.clients.at(-1).getView().state.invitation);
  await display.clients.at(-1).refresh();
  await host.clients.at(-1).refresh();
  await host.tick(600);
  assert.equal(host.element("sync-error").textContent, "");
  assert.equal(host.element("sync-dialog").open, false);
  assert.equal(host.savedSession().pendingInvitation, undefined);
  assert.equal(host.savedSession().sessionId, display.savedSession().sessionId);
});

test("only the primary countdown and the timeline remain on the timer panel", async () => {
  const markup = readFileSync(join(DIST, "index.html"), "utf8");
  assert.doesNotMatch(markup, /timing-info|elapsed-info|next-cue|until-cue|data-adjust|adjust-panel|adjust-shortcut/);
  const app = await appFixture();
  assert.equal(app.element("timer-panel").querySelectorAll(".countdown").length, 1);
  assert.equal(app.element("phase-heading").classList.contains("phase-hidden"), true);
  await app.dispatch("start-button");
  assert.equal(app.element("phase-heading").textContent, "PRESENTATION");
  await app.tick(90000);
  assert.equal(app.document.body.dataset.phase, "warning");
  assert.equal(app.element("phase-heading").textContent, "WRAP UP");
  assert.equal(app.element("countdown").getAttribute("aria-label"), "Wrap up. 00:30 remaining");
  assert.equal(app.element("time-digits").textContent, "00:30");
  await app.tick(30000);
  assert.equal(app.document.body.dataset.phase, "qa");
  assert.equal(app.element("phase-heading").textContent, "Q&A");
  assert.equal(app.element("time-digits").textContent, "01:00");
  await app.tick(61000);
  assert.equal(app.document.body.dataset.phase, "overtime");
  assert.equal(app.element("time-digits").textContent, "00:01");
});

test("the visual reminder survives muting and pause, then clears on reset", async () => {
  const app = await appFixture({ initialSettings: { ...LOCAL, volume: 0, autoBells: false } });
  await app.dispatch("start-button");
  await app.tick(90000);
  assert.equal(app.element("phase-heading").textContent, "WRAP UP");
  assert.equal(app.element("phase-announcement").textContent, "Wrap up.");
  await app.dispatch("start-button");
  assert.equal(app.element("pause-indicator").hidden, false);
  assert.equal(app.element("phase-heading").textContent, "WRAP UP");
  await app.dispatch("reset-button");
  assert.equal(app.element("phase-heading").classList.contains("phase-hidden"), true);
  assert.equal(app.element("phase-heading").textContent, "PRESENTATION");
  assert.equal(app.element("phase-announcement").textContent, "");
});

test("a closed presenter session does not retain the previous reminder or pause state", async () => {
  const display = await appFixture();
  await display.join();
  const client = display.clients[0];
  client.publish({ state: sessionState(REMOTE, { status: "paused", elapsedAtAnchorMs: 500000 }), elapsedMs: 500000 });
  assert.equal(display.element("phase-heading").textContent, "WRAP UP");
  assert.equal(display.element("pause-indicator").hidden, false);
  client.publish({ connectionStatus: "expired" });
  assert.equal(display.element("phase-heading").textContent, "SESSION ENDED");
  assert.equal(display.element("pause-indicator").hidden, true);
  assert.equal(display.document.body.dataset.phase, "connection");
  assert.equal(display.element("phase-announcement").textContent, "session ended.");
  assert.equal(display.element("time-digits").textContent, "--:--");
});

test("muted users can still reach sound settings without exposing preset fields", async () => {
  const app = await appFixture({initialSettings: {...LOCAL, volume: 0}});
  await app.dispatch("mute-state");
  assert.equal(app.element("preset-form").hidden, true);
  app.element("volume-input").value = "40";
  await app.dispatch("volume-input", "input");
  await app.dispatch("quick-done");
  assert.equal(app.element("settings-dialog").open, false);
  assert.equal(app.element("mute-state").hidden, true);
  await app.dispatch("settings-button");
  assert.equal(app.element("preset-form").hidden, false);
});

for (const transport of ["peer", "relay"]) {
  test(transport + " Hand over and End session have the same style, only confirmed End stops sharing", async () => {
    const app = await appFixture({transport});
    await app.create();
    const client = app.clients[0];
    client.publish({ viewerCount: 1, presenterJoined: true, presenterOnline: true });
    await app.dispatch("start-button");
    await app.dispatch("sync-button");
    assert.equal(app.element("handover-open").getAttribute("class"), app.element("leave-session-button").getAttribute("class"));
    assert.equal(app.element("leave-session-button").textContent, "End session");
    await app.dispatch("leave-session-button");
    assert.equal(app.element("end-session-dialog").open, true);
    assert.equal(client.getView().running, true);
    await app.dispatch("end-session-cancel");
    assert.equal(app.element("end-session-dialog").open, false);
    assert.equal(app.element("sync-dialog").open, true);
    assert.equal(client.getView().running, true);
    await app.dispatch("leave-session-button");
    await app.dispatch("end-session-confirm");
    assert.equal(app.savedSession(), null);
    assert.equal(app.element("sync-dialog").open, false);
    assert.equal(app.document.body.dataset.state, "ready");
  });

  test(transport + " an outdated confirmation cannot end a new talk or a disconnected session", async () => {
    const app = await appFixture({transport});
    await app.create();
    const client = app.clients[0];
    await app.dispatch("sync-button");
    await app.dispatch("leave-session-button");
    client.publish({state:{...client.view.state, runId:"next"}});
    assert.equal(app.element("end-session-dialog").open, false);
    await app.dispatch("end-session-confirm");
    assert.equal(client.getView().state.runId, "next");
    await app.dispatch("leave-session-button");
    client.publish({connectionStatus:"reconnecting"});
    assert.equal(app.element("end-session-dialog").open, false);
    await app.dispatch("end-session-confirm");
    assert.equal(client.getView().state.runId, "next");
  });
}

test("the toolbar counts known presenters without showing stale connections to viewers", async () => {
  for (const transport of ["peer", "relay"]) {
    const host = await appFixture({ transport });
    assert.equal(host.element("presenter-count").hidden, true);
    await host.create();
    const client = host.clients[0];
    client.publish({ viewerCount: 2, presenterOnline: true, presenterJoined: true });
    assert.equal(host.element("presenter-count").textContent, "2");
    assert.equal(host.element("presenter-count").hidden, false);
    client.publish({ connected: false, connectionStatus: "reconnecting" });
    assert.equal(host.element("presenter-count").hidden, true);
    client.publish({ connected: true, connectionStatus: "connected", viewerCount: 1 });
    assert.equal(host.element("presenter-count").textContent, "1");
    client.publish({ connected: false, connectionStatus: "expired" });
    assert.equal(host.element("sync-clock").hidden, true);
    const display = await appFixture({ transport });
    await display.join();
    assert.equal(display.element("sync-clock").hidden, true);
    assert.equal(display.element("presenter-count").hidden, true);
  }
});

test("the timekeeper can still read the live phase and clock in settings and connection dialogs", async () => {
  const app = await appFixture();
  assert.equal(app.element("settings-clock").hidden, true);
  await app.dispatch("start-button");
  await app.dispatch("settings-button");
  await app.tick(119000);
  assert.equal(app.element("settings-clock").hidden, false);
  assert.equal(app.element("settings-clock").textContent, "WRAP UP · 00:01");
  await app.tick(1000);
  assert.equal(app.element("settings-clock").textContent, "Q&A · 01:00");
  await app.dispatch("close-settings");
  await app.dispatch("sync-button");
  await app.tick(60000);
  assert.equal(app.element("sync-clock").textContent, "OVERTIME · 00:00");
  await app.dispatch("close-sync");
  await app.dispatch("start-button");
  assert.equal(app.element("settings-clock").hidden, true);
  assert.equal(app.element("sync-clock").hidden, true);
});

test("a paused talk retains the clock and wake lock until reset or a confirmed edit", async () => {
  const app = await appFixture();
  await app.dispatch("start-button");
  await app.tick(3000);
  await app.dispatch("start-button");
  assert.equal(app.locks[0].released, false);
  await app.dispatch("preset-tab-1");
  assert.ok(app.element("change-dialog").open);
  await app.tick(1000);
  await app.dispatch("change-cancel");
  assert.equal(app.settings().selectedIndex, 0);
  assert.equal(app.element("time-digits").textContent, "01:57");
  assert.equal(app.document.body.dataset.state, "paused");
  await app.dispatch("settings-button");
  app.element("preset-name").value = "Revised";
  await app.dispatch("preset-form", "submit");
  assert.ok(app.element("change-dialog").open);
  await app.dispatch("change-confirm");
  assert.equal(app.settings().presets[0].name, "Revised");
  assert.equal(app.document.body.dataset.state, "ready");
  assert.equal(app.locks[0].released, true);
});

test("Start uses saved settings even if a closed form still holds a draft", async () => {
  const app = await appFixture();
  app.element("talk-input").value = "0";
  await app.dispatch("start-button");
  assert.equal(app.document.body.dataset.state, "running");
  assert.equal(app.element("time-digits").textContent, "02:00");
  await app.dispatch("start-button");
  await app.dispatch("reset-button");
  assert.equal(app.locks[0].released, true);
  assert.equal(app.element("change-dialog").open, false);
});

test("muting stops pending bells and unmuting during a talk enables the next cue", async () => {
  const app = await appFixture({ initialSettings: { ...LOCAL, volume: 0 } });
  await app.dispatch("start-button");
  assert.equal(app.audio.unlocks, 0);
  for (const id of ["bell-button", "test-bell"]) assert.equal(app.element(id).disabled, true);
  await app.document.emit("keydown", { key: "b" });
  assert.deepEqual(app.audio.strikes, []);
  app.element("volume-input").value = "60";
  await app.dispatch("volume-input", "input");
  assert.equal(app.audio.unlocks, 1);
  assert.equal(app.element("bell-button").disabled, false);
  await app.tick(90000);
  assert.deepEqual(app.audio.strikes, [1]);
  let stopped = false;
  app.audio.bell.stop = () => { stopped = true; };
  app.element("volume-input").value = "0";
  await app.dispatch("volume-input", "input");
  assert.ok(stopped);
  await app.tick(30000);
  assert.deepEqual(app.audio.strikes, [1]);
});

test("only device-reachable URLs offer QR and link sharing, the room code is always visible", async () => {
  for (const prefix of ["file:///Users/a/Talk/index.html", "http://127.0.0.1:8787/", "http://[::1]/", "http://localhost/", "http://192.168.1.13:8787/"]) {
    const app = await appFixture({ renderQr: true, url: prefix + "?transport=peer" });
    await app.dispatch("sync-button");
    await app.create();
    assert.equal(app.element("connected-code").textContent, "012 345", prefix);
    const localOnly = !prefix.includes("192.168.");
    assert.equal(app.element("display-link-qr").hidden, localOnly, prefix);
    assert.equal(app.element("copy-display-link").hidden, localOnly, prefix);
  }
});

test("canceling End while waiting restores auto-close and a lost last display gets one warning", async () => {
  const app = await appFixture({ transport: "relay" });
  await app.dispatch("sync-button");
  await app.create();
  await app.dispatch("leave-session-button");
  assert.ok(app.element("end-session-dialog").open);
  await app.dispatch("end-session-cancel");
  assert.ok(app.element("sync-dialog").open);
  app.clients[0].publish({ viewerCount: 1, presenterJoined: true, presenterOnline: true });
  await app.tick(1500);
  assert.equal(app.element("sync-dialog").open, false);
  app.clients[0].publish({ viewerCount: 0, presenterJoined: true, presenterOnline: false });
  assert.equal(app.element("display-warning").hidden, true);
  assert.equal(app.element("sync-button-label").textContent, "Reconnect");
});

test("Join preserves leading zeroes and never silently shortens a pasted room number", async () => {
  const app = await appFixture();
  await app.dispatch("sync-button");
  const input = app.element("join-code-input");
  for (const value of ["012 3456", "01a2345"]) {
    input.value = value;
    await app.dispatch("join-code-input", "input");
    assert.ok(app.element("join-session-button").disabled);
    assert.ok(app.element("sync-error").textContent);
    await app.dispatch("join-session-form", "submit");
    assert.equal(app.clients.length, 0);
  }
  input.value = "０１２　３４５";
  await app.dispatch("join-code-input", "input");
  assert.equal(input.value, "012345");
  assert.equal(app.element("join-session-button").disabled, false);
  assert.equal(app.element("sync-error").textContent, "");
});

// Reconstruct the painted cells, including the quiet zone, so errors at
// either edge of a dark run cannot silently create an unscannable code.
function checkQrTile(app, tileId, linkId) {
  const tile = app.element(tileId);
  const svg = tile.querySelector("svg");
  const qr = require(join(DIST, "qrcode.js"))(0, "M");
  qr.addData(app.element(linkId).value);
  qr.make();
  const size = qr.getModuleCount();
  const side = size + 10;
  assert.equal(tile.hidden, false);
  assert.equal(svg.getAttribute("viewBox"), `0 0 ${side} ${side}`);
  const painted = Array.from({ length: side }, () => Array(side).fill(false));
  const d = svg.querySelector("path").getAttribute("d");
  const runs = [...d.matchAll(/M(\d+) (\d+)h(\d+)v1H(\d+)Z/g)];
  assert.equal(runs.map(match => match[0]).join(""), d);
  for (const [, x, y, length, end] of runs) {
    assert.equal(end, x);
    assert.ok(+x + +length <= side);
    painted[y].fill(true, +x, +x + +length);
  }
  const expected = painted.map((row, y) => row.map((_, x) =>
    x >= 5 && y >= 5 && x < size + 5 && y < size + 5 && qr.isDark(y - 5, x - 5)));
  assert.deepEqual(painted, expected);
}

test("invitation and reconnect QR tiles preserve the encoded link and quiet zone", async () => {
  for (const transport of ["peer", "relay"]) {
    const host = await appFixture({ transport, renderQr: true });
    await host.dispatch("sync-button");
    host.element("sync-dialog").scrollTop = 180;
    await host.create();
    assert.equal(host.element("sync-dialog").scrollTop, 0);
    assert.equal(host.element("sync-help").hidden, false);
    assert.ok(host.element("sync-help").closest(".dialog-heading"));
    assert.equal(host.element("sync-help").dataset.help, "two-screens");
    checkQrTile(host, "display-link-qr", "display-link-input");

    const lectern = await appFixture({ transport, renderQr: true });
    await lectern.join();
    lectern.clients[0].publish(transport === "relay" ? { timekeeperOnline: false } : { connectionStatus: "reconnecting" });
    await lectern.dispatch("exit-speaker-button");
    assert.equal(lectern.element("sync-help").dataset.help, "connections");
    assert.equal(lectern.element("sync-help").hidden, false);
    checkQrTile(lectern, "display-link-qr", "display-link-input");
  }
});

test("handover help opens the right section without changing the pending invitation", async () => {
  const { createRelayHandler, MemoryStore } = await import("../server/relay.mjs");
  const relay = createRelayHandler(new MemoryStore());
  const app = await appFixture({ renderQr: true, transport: "relay", relayFetch: (url, init) => relay(new Request(url, init)) });
  const { messages } = helpFrameFixture(app);
  try {
    await app.dispatch("sync-button");
    await app.create();
    await app.dispatch("handover-open");
    assert.equal(app.element("handover-panel").dataset.mode, "offering");
    assert.equal(app.element("sync-help").hidden, false);
    assert.equal(app.element("close-sync").hidden, true);
    const link = app.element("handover-link-input").value;
    assert.ok(link);
    checkQrTile(app, "handover-qr", "handover-link-input");
    await app.dispatch("sync-help");
    await app.animationFrame();
    assert.equal(messages.at(-1).data.hash, "#handover");
    await app.dispatch("close-help");
    assert.equal(app.element("sync-dialog").open, true);
    assert.equal(app.element("handover-link-input").value, link);
    assert.equal(app.element("handover-qr").hidden, false);
    await app.dispatch("handover-back");
    assert.equal(app.element("sync-help").dataset.help, "two-screens");
    assert.equal(app.element("close-sync").hidden, false);
  } finally {
    app.clients.forEach(client => client.leave());
  }
});

test("settings and connection headers keep Help beside the live clock without discarding edits", async () => {
  const app = await appFixture();
  const { messages } = helpFrameFixture(app);
  for (const id of ["settings", "sync"]) {
    const heading = app.element(id + "-help").closest(".dialog-heading");
    assert.ok(heading);
    assert.ok(heading.contains(app.element(id + "-clock")));
    assert.ok(heading.contains(app.element("close-" + id)));
  }
  await app.dispatch("start-button");
  await app.dispatch("settings-button");
  app.element("preset-name").value = "Unfinished";
  await app.dispatch("settings-help");
  await app.animationFrame();
  assert.equal(messages.at(-1).data.hash, "#bell-times");
  await app.tick(3000);
  await app.dispatch("close-help");
  assert.equal(app.element("settings-dialog").open, true);
  assert.equal(app.element("preset-name").value, "Unfinished");
  assert.equal(app.element("settings-clock").textContent, "PRESENTATION · 01:57");
  assert.equal(app.settings().presets[0].name, LOCAL.presets[0].name);
});
