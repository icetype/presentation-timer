"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync(require.resolve("../dist/guide.js"), "utf8");

function guide(hash = "") {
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
  const listeners = new Map();
  const window = {
    location: new URL("https://timer.example/guide.html" + hash),
    addEventListener(type, listener) { listeners.set(type, listener); },
    dispatch(type) { listeners.get(type)?.(); },
  };
  window.self = window.top = window;
  const document = {
    getElementById(id) { return elements.get(id) || null; },
    addEventListener() {},
    querySelectorAll(selector) {
      if (selector === 'a[href^="#"]') return [link];
      if (selector === "details:not([open])") return details.filter(item => !item.open);
      if (selector === ".language-switch a") return [];
      throw new Error("Unexpected selector: " + selector);
    },
  };
  vm.runInNewContext(source, { document, window, URL });
  return { window, outer, inner, relay, network, expanded, link };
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
