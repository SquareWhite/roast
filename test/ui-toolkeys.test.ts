// One key map for every view's dock (lib/toolKeys.ts): each kind's tools
// answer the same letters, I and H where the view has them, Escape back to
// the view's first tool, Cmd/Ctrl+Z for a mark under way, and keys left
// alone while you type, hold a modifier or compose with an input method.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CODE_TOOLS,
  DOC_TOOLS,
  IMAGE_TOOLS,
  isTypingTarget,
  PDF_TOOLS,
  TOOL_KEYS,
  TOOL_LABELS,
  toolKey,
  WEB_TOOLS,
  type ToolId,
  type ToolKeyContext,
  type ToolKeyEvent,
} from "../ui/src/lib/toolKeys.ts";

const key = (k: string, extra: Partial<ToolKeyEvent> = {}): ToolKeyEvent => ({ key: k, code: /^[a-z]$/i.test(k) ? `Key${k.toUpperCase()}` : k, target: { tagName: "BODY" }, ...extra });

/** Every kind's dock as its view sets it up. */
const KINDS: Record<string, ToolKeyContext> = {
  markdown: { tools: DOC_TOOLS, initial: "text", busy: false },
  code: { tools: CODE_TOOLS, initial: "text", busy: false },
  pdf: { tools: PDF_TOOLS, initial: "text", busy: false, hide: true, canUndo: false },
  image: { tools: IMAGE_TOOLS, initial: "pan", busy: false, hide: true, canUndo: false },
  web: { tools: WEB_TOOLS, initial: "text", busy: false, interact: false, hide: true, canUndo: false },
};

test("one letter per tool, one name per tool", () => {
  assert.deepEqual(TOOL_KEYS, { text: "T", pan: "V", box: "R", arrow: "A", circle: "O", pen: "P", cut: "X" });
  assert.deepEqual(TOOL_LABELS, { text: "Select text", pan: "Pan", box: "Area", arrow: "Arrow", circle: "Circle", pen: "Pen", cut: "Cut" });
  assert.equal(new Set(Object.values(TOOL_KEYS)).size, Object.keys(TOOL_KEYS).length, "no two tools share a key");
  for (const k of Object.values(TOOL_KEYS)) assert.ok(!["I", "H", "N"].includes(k), `${k} is Interact's, Hide's or the threads list's`);
});

test("each kind's tools, in the dock's order", () => {
  assert.deepEqual(DOC_TOOLS, ["text"], "markdown: no Area, no Cut (a selection's buttons cut; a figure opens on a click)");
  assert.deepEqual(CODE_TOOLS, ["text", "cut"]);
  assert.deepEqual(PDF_TOOLS, ["text", "box", "arrow", "circle", "pen"]);
  assert.deepEqual(IMAGE_TOOLS, ["pan", "box", "arrow", "circle", "pen"]);
  assert.deepEqual(WEB_TOOLS, ["text", "box", "arrow", "pen"]);
});

test("every kind: its tools' letters pick them (either case), others are left alone", () => {
  const all = Object.keys(TOOL_KEYS) as ToolId[];
  for (const [kind, ctx] of Object.entries(KINDS)) {
    for (const tool of all) {
      const letter = TOOL_KEYS[tool];
      const want = ctx.tools.includes(tool) ? { tool } : null;
      assert.deepEqual(toolKey(key(letter.toLowerCase()), ctx), want, `${kind}: ${letter}`);
      assert.deepEqual(toolKey(key(letter), ctx), want, `${kind}: ${letter} with Caps Lock`);
    }
    assert.equal(toolKey(key("n"), ctx), null, `${kind}: N is the threads list's`);
    assert.equal(toolKey(key("b"), ctx), null, `${kind}: B is no tool's any more`);
    assert.equal(toolKey(key("1"), ctx), null, `${kind}: 1 is the zoom's`);
    assert.equal(toolKey(key("Enter"), ctx), null);
  }
});

test("markdown: R and X do nothing; code keeps X", () => {
  const md = KINDS.markdown!;
  for (const k of ["r", "R", "x", "X"]) assert.equal(toolKey(key(k), md), null, `markdown: ${k}`);
  assert.equal(toolKey({ key: "ч", code: "KeyX", target: null }, md), null, "markdown: X on a non-Latin layout");
  assert.deepEqual(toolKey(key("t"), md), { tool: "text" });
  assert.deepEqual(toolKey(key("x"), KINDS.code!), { tool: "cut" });
});

test("H hides the marks where a kind has marks; I is the web page's", () => {
  for (const [kind, ctx] of Object.entries(KINDS)) {
    assert.deepEqual(toolKey(key("h"), ctx), ctx.hide ? { hide: true } : null, `${kind}: H`);
    assert.deepEqual(toolKey(key("i"), ctx), kind === "web" ? { interact: true } : null, `${kind}: I`);
  }
  assert.deepEqual(toolKey(key("i"), { ...KINDS.web!, interact: true }), { interact: true }, "I again leaves Interact");
});

test("Escape goes back to the kind's first tool once nothing is under way", () => {
  for (const [kind, ctx] of Object.entries(KINDS)) {
    assert.deepEqual(toolKey(key("Escape"), ctx), { tool: ctx.initial }, kind);
    assert.equal(toolKey(key("Escape"), { ...ctx, busy: true }), null, `${kind}: it drops the mark or comment first`);
  }
  assert.deepEqual(toolKey(key("Escape"), KINDS.image!), { tool: "pan" }, "an image: back to the hand");
  assert.equal(toolKey(key("Escape"), { ...KINDS.web!, interact: true }), null, "in Interact, Escape is the page's");
});

test("Cmd/Ctrl+Z undoes a mark under way, and only then", () => {
  for (const [kind, ctx] of Object.entries(KINDS)) {
    const pending = { ...ctx, canUndo: true };
    assert.deepEqual(toolKey(key("z", { metaKey: true }), pending), { undo: true }, `${kind}: Cmd+Z`);
    assert.deepEqual(toolKey(key("z", { ctrlKey: true }), pending), { undo: true }, `${kind}: Ctrl+Z`);
    assert.deepEqual(toolKey(key("я", { code: "KeyZ", metaKey: true }), pending), { undo: true }, `${kind}: Z on its key`);
    assert.equal(toolKey(key("z", { metaKey: true }), { ...ctx, canUndo: false }), null, `${kind}: nothing to undo`);
    assert.equal(toolKey(key("z", { metaKey: true, shiftKey: true }), pending), null, `${kind}: Shift+Cmd+Z is redo, not ours`);
    assert.equal(toolKey(key("z", { metaKey: true, altKey: true }), pending), null);
    assert.equal(toolKey(key("z"), pending), null, `${kind}: Z alone does nothing`);
    assert.equal(toolKey(key("z", { metaKey: true, target: { tagName: "TEXTAREA" } }), pending), null, `${kind}: the text box's own undo`);
  }
});

test("a modifier held leaves the keys alone", () => {
  for (const [kind, ctx] of Object.entries(KINDS)) {
    for (const mod of ["metaKey", "ctrlKey", "altKey", "shiftKey"] as const) {
      assert.equal(toolKey(key("a", { [mod]: true }), ctx), null, `${kind}: A with ${mod}`);
      assert.equal(toolKey(key("h", { [mod]: true }), ctx), null, `${kind}: H with ${mod}`);
      assert.equal(toolKey(key("Escape", { [mod]: true }), ctx), null, `${kind}: Escape with ${mod}`);
    }
  }
});

test("keys while typing are text, not tools, in every kind", () => {
  const typing = [{ tagName: "TEXTAREA" }, { tagName: "INPUT" }, { tagName: "input", type: "search" }, { tagName: "SELECT" }, { tagName: "DIV", isContentEditable: true }];
  for (const [kind, ctx] of Object.entries(KINDS)) {
    for (const target of typing) {
      for (const k of ["t", "v", "r", "a", "o", "p", "x", "i", "h", "Escape"]) assert.equal(toolKey(key(k, { target }), ctx), null, `${kind}: ${k} in ${JSON.stringify(target)}`);
    }
    // Focus on a button, a checkbox or the page: the keys work.
    for (const target of [{ tagName: "BUTTON" }, { tagName: "INPUT", type: "checkbox" }, null]) assert.deepEqual(toolKey(key("r", { target }), { ...ctx, tools: ["box"] }), { tool: "box" }, `${kind}: ${JSON.stringify(target)}`);
  }
  assert.equal(isTypingTarget({ tagName: "TEXTAREA" }), true);
  assert.equal(isTypingTarget({ tagName: "INPUT", type: "radio" }), false);
  assert.equal(isTypingTarget(null), false);
});

test("an input method's composition and a non-Latin layout", () => {
  const pdf = KINDS.pdf!;
  assert.equal(toolKey(key("r", { isComposing: true }), pdf), null);
  assert.equal(toolKey(key("Process", { keyCode: 229 }), pdf), null);
  assert.deepEqual(toolKey({ key: "к", code: "KeyR", target: null }, pdf), { tool: "box" }, "Cyrillic к sits on the R key");
  assert.deepEqual(toolKey({ key: "е", code: "KeyT", target: null }, KINDS.web!), { tool: "text" });
  assert.deepEqual(toolKey({ key: "ч", code: "KeyX", target: null }, KINDS.code!), { tool: "cut" });
  assert.equal(toolKey({ key: ".", code: "KeyE", target: null }, pdf), null, "punctuation never turns into a letter");
});
