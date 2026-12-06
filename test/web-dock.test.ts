// The web page's dock: its keys (T R A P, I for Interact, H to hide marks,
// Escape) and the address you type to open another page of the app.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToolKeyEvent } from "../ui/src/components/marks/keys.ts";
import { typedPath, WEB_TOOL_KEYS, webKey } from "../ui/src/lib/web.ts";

const idle = { busy: false, interact: false };
const key = (k: string, extra: Partial<ToolKeyEvent> = {}): ToolKeyEvent => ({ key: k, code: /^[a-z]$/i.test(k) ? `Key${k.toUpperCase()}` : k, target: { tagName: "BODY" }, ...extra });

test("webKey: T R A P pick the tools, I and H toggle, in either case", () => {
  assert.deepEqual(WEB_TOOL_KEYS, { text: "T", box: "R", arrow: "A", pen: "P" });
  assert.deepEqual(webKey(key("t"), idle), { tool: "text" });
  assert.deepEqual(webKey(key("r"), idle), { tool: "box" });
  assert.deepEqual(webKey(key("a"), idle), { tool: "arrow" });
  assert.deepEqual(webKey(key("P"), idle), { tool: "pen" }, "Caps Lock on");
  assert.deepEqual(webKey(key("i"), idle), { interact: true });
  assert.deepEqual(webKey(key("h"), idle), { hide: true });
  assert.equal(webKey(key("b"), idle), null, "the PDF's box key isn't the page's");
  assert.equal(webKey(key("n"), idle), null, "N is the threads list's");
  assert.deepEqual(webKey(key("е", { code: "KeyT" }), idle), { tool: "text" }, "a non-Latin layout: the letter on the key");
});

test("webKey: never while typing, with a modifier, or composing", () => {
  assert.equal(webKey(key("r", { target: { tagName: "INPUT", type: "text" } }), idle), null);
  assert.equal(webKey(key("r", { target: { tagName: "TEXTAREA" } }), idle), null);
  assert.equal(webKey(key("r", { target: { isContentEditable: true } }), idle), null);
  assert.deepEqual(webKey(key("r", { target: { tagName: "INPUT", type: "checkbox" } }), idle), { tool: "box" });
  for (const mod of ["metaKey", "ctrlKey", "altKey", "shiftKey"] as const) assert.equal(webKey(key("h", { [mod]: true }), idle), null, mod);
  assert.equal(webKey(key("i", { isComposing: true }), idle), null);
});

test("webKey: Escape goes back to text, unless something's under way or in Interact (the page's)", () => {
  assert.deepEqual(webKey(key("Escape"), idle), { tool: "text" });
  assert.equal(webKey(key("Escape"), { busy: true, interact: false }), null);
  assert.equal(webKey(key("Escape"), { busy: false, interact: true }), null);
  assert.deepEqual(webKey(key("i"), { busy: false, interact: true }), { interact: true }, "I again leaves Interact");
});

test("typedPath: a path, bare or with the app's own address", () => {
  const host = "localhost:3000";
  assert.equal(typedPath("/settings", host), "/settings");
  assert.equal(typedPath("  settings?tab=2#top ", host), "/settings?tab=2#top");
  assert.equal(typedPath("?q=1", host), "/?q=1");
  assert.equal(typedPath("/a/../b", host), "/b");
  assert.equal(typedPath("localhost:3000/about", host), "/about");
  assert.equal(typedPath("127.0.0.1:3000", host), "/");
  assert.equal(typedPath("http://localhost:3000/about?x=1", host), "/about?x=1");
  assert.equal(typedPath("http://[::1]:3000/", host), "/");
});

test("typedPath: nothing typed, or another site, opens nothing", () => {
  const host = "localhost:3000";
  for (const bad of ["", "   ", "//example.invalid/x", "/\\example.invalid", "\\\\example.invalid", "http://example.invalid/", "https://localhost:3000/", "http://localhost:4000/", "localhost:4000/about", "example.invalid:3000/", "javascript:alert(1)", "mailto:someone@example.invalid"]) {
    assert.equal(typedPath(bad, host), null, bad);
  }
});
