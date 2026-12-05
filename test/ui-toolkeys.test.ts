// The marks toolbar's keys: which key picks which tool, and keys left alone
// while you type, hold a modifier or compose with an input method.

import assert from "node:assert/strict";
import { test } from "node:test";
import { isTypingTarget, toolForKey, TOOL_KEYS, type ToolKeyEvent } from "../ui/src/components/marks/keys.ts";

const pdf = { withText: true, busy: false };
const image = { withText: false, busy: false };
const key = (k: string, extra: Partial<ToolKeyEvent> = {}): ToolKeyEvent => ({ key: k, code: /^[a-z]$/i.test(k) ? `Key${k.toUpperCase()}` : k, target: { tagName: "BODY" }, ...extra });

test("each tool has its key, and the keys pick them in either case", () => {
  assert.deepEqual(TOOL_KEYS, { text: "V", box: "B", arrow: "A", circle: "C", pen: "P" });
  assert.equal(toolForKey(key("v"), pdf), "text");
  assert.equal(toolForKey(key("b"), pdf), "box");
  assert.equal(toolForKey(key("a"), pdf), "arrow");
  assert.equal(toolForKey(key("c"), pdf), "circle");
  assert.equal(toolForKey(key("p"), pdf), "pen");
  assert.equal(toolForKey(key("B"), pdf), "box", "Caps Lock on");
  assert.equal(toolForKey(key("x"), pdf), null, "not a tool's key");
  assert.equal(toolForKey(key("1"), pdf), null);
  assert.equal(toolForKey(key("Enter"), pdf), null);
});

test("images and figures have no text tool: V does nothing there", () => {
  assert.equal(toolForKey(key("v"), image), null);
  assert.equal(toolForKey(key("b"), image), "box");
  assert.equal(toolForKey(key("p"), image), "pen");
});

test("Escape goes back to text on a PDF only once nothing is under way", () => {
  assert.equal(toolForKey(key("Escape"), pdf), "text");
  assert.equal(toolForKey(key("Escape"), { withText: true, busy: true }), null, "it drops the mark or comment first");
  assert.equal(toolForKey(key("Escape"), image), null, "no text mode: the lightbox keeps Escape to close");
});

test("a modifier held leaves the key alone", () => {
  for (const mod of ["metaKey", "ctrlKey", "altKey", "shiftKey"] as const) {
    assert.equal(toolForKey(key("b", { [mod]: true }), pdf), null, mod);
    assert.equal(toolForKey(key("Escape", { [mod]: true }), pdf), null, `Escape with ${mod}`);
  }
});

test("keys while typing are text, not tools", () => {
  for (const target of [{ tagName: "TEXTAREA" }, { tagName: "INPUT" }, { tagName: "input", type: "search" }, { tagName: "SELECT" }, { tagName: "DIV", isContentEditable: true }]) {
    assert.equal(toolForKey(key("b", { target }), pdf), null, JSON.stringify(target));
    assert.equal(toolForKey(key("Escape", { target }), pdf), null, `Escape in ${JSON.stringify(target)}`);
  }
  // Focus on a button, a checkbox or the page: the keys work.
  assert.equal(toolForKey(key("b", { target: { tagName: "BUTTON" } }), pdf), "box");
  assert.equal(toolForKey(key("b", { target: { tagName: "INPUT", type: "checkbox" } }), pdf), "box");
  assert.equal(toolForKey(key("b", { target: null }), pdf), "box");
  assert.equal(isTypingTarget({ tagName: "TEXTAREA" }), true);
  assert.equal(isTypingTarget({ tagName: "INPUT", type: "radio" }), false);
  assert.equal(isTypingTarget(null), false);
});

test("an input method's composition and a non-Latin layout", () => {
  assert.equal(toolForKey(key("b", { isComposing: true }), pdf), null);
  assert.equal(toolForKey(key("Process", { keyCode: 229 }), pdf), null);
  assert.equal(toolForKey({ key: "и", code: "KeyB", target: null }, pdf), "box", "Cyrillic и sits on the B key");
  assert.equal(toolForKey({ key: ".", code: "KeyE", target: null }, pdf), null, "punctuation never turns into a letter");
});
