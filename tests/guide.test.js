"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync(require.resolve("../dist/guide.js"), "utf8");

function guide(hash = "", { embedded = false } = {}) {
  function element(tagName, id, parentElement = null, open = false) {
    const listeners = new Map();
    return {
      tagName, id, parentElement, open, scrolls: 0,
      addEventListener(type, listener) { listeners.set(type, listener); },
      dispatch(type) { listeners.get(type)?.(); },
      scrollIntoView() { this.scrolls += 1; },
    };
  }
  const outer = element("DETAILS", "connection-help");
  const inner = element("DETAILS", "relay-details", outer);
  const relay = element("DIV", "relay", inner);
  const network = element("OL", "venue-network", outer);
  const expanded = element("DETAILS", "already-open", null, true);
  const details = [outer, inner, expanded];
  const elements = new Map([...details, relay, network].map(item => [item.id, item]));
  const link = element("A", "relay-link");
  link.hash = "#relay";
  const language = element("A", "language-link");
  language.href = "https://timer.example/guide.ja.html";
  const messages = [];
  const parent = { postMessage(data, origin) { messages.push({ data, origin }); } };
  const listeners = new Map();
  const window = {
    location: new URL("https://timer.example/guide.html" + hash),
    addEventListener(type, listener) { listeners.set(type, listener); },
    dispatch(type, event) { listeners.get(type)?.(event); },
  };
  window.self = window;
  window.top = window.parent = embedded ? parent : window;
  const document = {
    documentElement: { classList: { add() {} } },
    getElementById(id) { return elements.get(id) || null; },
    addEventListener() {},
    querySelectorAll(selector) {
      if (selector === 'a[href^="#"]') return [link];
      if (selector === "details:not([open])") return details.filter(item => !item.open);
      if (selector === ".language-switch a") return [language];
      throw new Error("Unexpected selector: " + selector);
    },
  };
  vm.runInNewContext(source, { document, window, URL });
  return { window, parent, messages, outer, inner, relay, network, expanded, link, language };
}

test("an initial nested help fragment reveals every ancestor before scrolling", () => {
  const page = guide("#relay");
  assert.equal(page.outer.open, true);
  assert.equal(page.inner.open, true);
  assert.equal(page.relay.scrolls, 1);
});

test("hash navigation reveals a collapsed section, including a details target", () => {
  const page = guide();
  assert.equal(page.outer.open, false);
  page.window.location.hash = "#venue-network";
  page.window.dispatch("hashchange");
  assert.equal(page.outer.open, true);
  assert.equal(page.inner.open, false);
  assert.equal(page.network.scrolls, 1);
  page.outer.open = false;
  page.window.location.hash = "#connection-help";
  page.window.dispatch("hashchange");
  assert.equal(page.outer.open, true);
  assert.equal(page.outer.scrolls, 1);
});

test("clicking the same fragment reopens details closed by the reader", () => {
  const page = guide("#relay");
  page.outer.open = page.inner.open = false;
  page.link.dispatch("click");
  assert.equal(page.outer.open, true);
  assert.equal(page.inner.open, true);
  assert.equal(page.relay.scrolls, 1, "leave click scrolling to the browser");
});

test("reopening embedded help explicitly reveals the same fragment and keeps language links on the requested section", () => {
  const page = guide("#relay", { embedded: true });
  const reveal = (hash, requestId) => page.window.dispatch("message", { source: page.parent, origin: page.window.location.origin,
    data: { type: "presentation-timer:show-help-section", hash, requestId } });
  page.outer.open = page.inner.open = false;
  reveal("#relay", 1);
  assert.equal(page.outer.open, true);
  assert.equal(page.inner.open, true);
  assert.equal(page.relay.scrolls, 2, "the same hash must scroll again after reopening");
  assert.equal(page.messages[0].data.type, "presentation-timer:help-section-shown");
  assert.equal(page.messages[0].data.requestId, 1);
  assert.equal(page.messages[0].origin, page.window.location.origin);
  page.outer.open = false;
  reveal("#venue-network", 2);
  assert.equal(page.outer.open, true);
  assert.equal(page.network.scrolls, 1);
  assert.equal(page.window.location.hash, "#venue-network");
  page.language.dispatch("click");
  assert.equal(page.language.href, "https://timer.example/guide.ja.html#venue-network");
});

test("embedded help accepts only supported section requests from its own parent", () => {
  const page = guide("", { embedded: true });
  const event = { source: page.parent, origin: page.window.location.origin,
    data: { type: "presentation-timer:show-help-section", hash: "#relay", requestId: 1 } };
  for (const change of [{ source: {} }, { origin: "https://other.example" }, { data: {} },
    { data: { ...event.data, requestId: "1" } }, { data: { ...event.data, hash: "#missing" } },
    { data: { ...event.data, hash: "#%E0%A4%A" } }]) {
    page.window.dispatch("message", { ...event, ...change });
  }
  assert.equal(page.outer.open, false);
  assert.equal(page.inner.open, false);
  assert.equal(page.window.location.hash, "");
  assert.equal(page.messages.length, 0);
  const standalone = guide();
  standalone.window.dispatch("message", { ...event, source: standalone.window });
  assert.equal(standalone.outer.open, false, "standalone help does not accept embedding controls");
});

test("unknown and malformed fragments leave help usable", () => {
  for (const hash of ["#missing", "#%E0%A4%A", ""]) {
    const page = guide(hash);
    assert.equal(page.outer.open, false);
    assert.equal(page.inner.open, false);
  }
  const page = guide("#%72elay");
  assert.equal(page.inner.open, true);
});

test("printing reveals all help and restores the reader's expanded sections", () => {
  const page = guide();
  page.window.dispatch("beforeprint");
  assert.equal(page.outer.open, true);
  assert.equal(page.inner.open, true);
  assert.equal(page.expanded.open, true);
  page.window.dispatch("beforeprint");
  page.window.dispatch("afterprint");
  assert.equal(page.outer.open, false);
  assert.equal(page.inner.open, false);
  assert.equal(page.expanded.open, true);
  page.window.dispatch("afterprint");
  assert.equal(page.expanded.open, true);
});
