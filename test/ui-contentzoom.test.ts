// ⌘ = / ⌘ − / ⌘ 0 zoom the content (ui/src/lib/contentZoom.ts): which keys
// count, on a Mac and off one, through a layout's physical keys, never in an
// input method's composition; the text views' steps and what's kept; and the
// handlers, the last one registered winning.

import assert from "node:assert/strict";
import { test } from "node:test";
import { TEXT_ZOOM_STEPS, handleZoomKey, hasContentZoom, onContentZoom, parseTextZoom, textZoomStep, zoomKey, zoomKeysLabel } from "../ui/src/lib/contentZoom.ts";

const mac = (key: string, extra: Record<string, unknown> = {}) => zoomKey({ key, metaKey: true, ...extra }, true);
const pc = (key: string, extra: Record<string, unknown> = {}) => zoomKey({ key, ctrlKey: true, ...extra }, false);

test("⌘ on a Mac, Ctrl elsewhere: = and + in, − and _ out, 0 back", () => {
  assert.equal(mac("="), "in");
  assert.equal(mac("+", { shiftKey: true }), "in");
  assert.equal(mac("-"), "out");
  assert.equal(mac("_", { shiftKey: true }), "out");
  assert.equal(mac("0"), "reset");
  assert.equal(pc("="), "in");
  assert.equal(pc("-"), "out");
  assert.equal(pc("0"), "reset");
});

test("the other platform's modifier, Alt, or no modifier: not a zoom", () => {
  assert.equal(zoomKey({ key: "=", ctrlKey: true }, true), null);
  assert.equal(zoomKey({ key: "=", metaKey: true }, false), null);
  assert.equal(zoomKey({ key: "=", metaKey: true, ctrlKey: true }, true), null);
  assert.equal(mac("=", { altKey: true }), null);
  assert.equal(zoomKey({ key: "=" }, true), null);
  assert.equal(mac("a"), null);
  assert.equal(mac("1"), null);
});

test("the numpad, and a layout whose key gives another character: its physical key", () => {
  assert.equal(mac("+", { code: "NumpadAdd" }), "in");
  assert.equal(mac("-", { code: "NumpadSubtract" }), "out");
  assert.equal(mac("Unidentified", { code: "Equal" }), "in");
  assert.equal(mac("ß", { code: "Minus" }), "out");
  assert.equal(mac("à", { code: "Digit0" }), "reset");
  // A punctuation key that isn't the zoom's, on its own key: left alone.
  assert.equal(mac("ü", { code: "BracketLeft" }), null);
});

test("never inside an input method's composition", () => {
  assert.equal(mac("=", { isComposing: true }), null);
  assert.equal(mac("=", { keyCode: 229 }), null);
});

test("the tooltips' keys", () => {
  assert.equal(zoomKeysLabel("in", true), "⌘=");
  assert.equal(zoomKeysLabel("out", true), "⌘−");
  assert.equal(zoomKeysLabel("reset", true), "⌘0");
  assert.equal(zoomKeysLabel("in", false), "Ctrl+=");
});

test("text views step 80 … 200%, held at the ends; between steps, the nearer one that way", () => {
  assert.deepEqual([...TEXT_ZOOM_STEPS], [0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]);
  assert.equal(textZoomStep(1, 1), 1.1);
  assert.equal(textZoomStep(1, -1), 0.9);
  assert.equal(textZoomStep(1.1, 1), 1.25);
  assert.equal(textZoomStep(2, 1), 2);
  assert.equal(textZoomStep(0.8, -1), 0.8);
  assert.equal(textZoomStep(1.3, 1), 1.5);
  assert.equal(textZoomStep(1.3, -1), 1.25);
});

test("a kept level is read back only when it's a step", () => {
  assert.equal(parseTextZoom("1.25"), 1.25);
  assert.equal(parseTextZoom(1.5), 1.5);
  assert.equal(parseTextZoom("1.3"), 1);
  assert.equal(parseTextZoom(null), 1);
  assert.equal(parseTextZoom("big"), 1);
});

test("the last handler registered gets the keys, kept from the browser; with none, the browser has them", () => {
  const got: string[] = [];
  const key = (k: string) => {
    let prevented = false;
    const zoomed = handleZoomKey({ key: k, metaKey: true, preventDefault: () => (prevented = true) }, true);
    return { zoomed, prevented };
  };
  assert.equal(hasContentZoom(), false);
  assert.deepEqual(key("="), { zoomed: false, prevented: false });
  const offA = onContentZoom((a) => got.push(`A ${a}`));
  const offB = onContentZoom((a) => got.push(`B ${a}`));
  assert.equal(hasContentZoom(), true);
  assert.deepEqual(key("="), { zoomed: true, prevented: true });
  assert.deepEqual(key("x"), { zoomed: false, prevented: false });
  offB();
  assert.deepEqual(key("-"), { zoomed: true, prevented: true });
  offA();
  assert.equal(hasContentZoom(), false);
  assert.deepEqual(key("0"), { zoomed: false, prevented: false });
  assert.deepEqual(got, ["B in", "A out"]);
  // A key something else already took is left alone.
  const off = onContentZoom((a) => got.push(`C ${a}`));
  assert.equal(handleZoomKey({ key: "=", metaKey: true, defaultPrevented: true, preventDefault: () => {} }, true), false);
  off();
});
