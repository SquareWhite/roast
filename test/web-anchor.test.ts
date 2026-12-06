// Web page anchors: finding a quote in a page's text (whitespace ignored, the
// copy whose surroundings match), the page an anchor names, what the tab
// records after the bridge re-attaches a page's threads, and how cards name
// a place on a page.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Thread } from "../src/shared/types.ts";
import { bestCopy, contextAround, findCopies, pageUrlOf } from "../ui/src/bridge/text.ts";
import { anchorFromPage, bridgeThreads, pagePatches, pageSpans, pageWhere, shortSelector } from "../ui/src/lib/web.ts";

const PAGE = "Lantern walk\n  Lanterns lit at dusk.\nThe canal path: lanterns lit at dusk, then the tram stop.";

test("findCopies: whitespace doesn't count, offsets are the page text's", () => {
  const copies = findCopies(PAGE, "lanterns  lit\nat dusk");
  assert.equal(copies.length, 1, "case counts");
  assert.equal(PAGE.slice(copies[0]!.start, copies[0]!.end), "lanterns lit at dusk");
  assert.deepEqual(findCopies(PAGE, "   "), []);
  assert.equal(findCopies("a b c a b c", "abc").length, 2);
});

test("bestCopy: the copy whose surroundings match the context; the first with none", () => {
  const text = "Rain: bring a coat. Wind: bring a coat. Snow: bring a coat.";
  const second = bestCopy(text, "bring a coat", { before: "Wind:", after: ". Snow" })!;
  assert.equal(text.slice(0, second.start), "Rain: bring a coat. Wind: ");
  const third = bestCopy(text, "bring a coat", { before: "Snow:", after: "." })!;
  assert.equal(text.slice(0, third.start), "Rain: bring a coat. Wind: bring a coat. Snow: ");
  assert.equal(bestCopy(text, "bring a coat")!.start, 6);
  assert.equal(bestCopy(text, "bring an umbrella"), null);
});

test("contextAround: up to 40 flattened characters each side", () => {
  const text = `${"x".repeat(60)}  before\nthe   QUOTE after  it ${"y".repeat(60)}`;
  const at = text.indexOf("QUOTE");
  const c = contextAround(text, { start: at, end: at + 5 });
  assert.equal(c.before.length, 40);
  assert.ok(c.before.endsWith("before the"));
  assert.ok(c.after.startsWith("after it y"));
  assert.equal(c.after.length, 40);
});

test("pageUrlOf: path and query; a hash only when it's a route", () => {
  assert.equal(pageUrlOf({ pathname: "/settings", search: "?tab=2", hash: "#top" }), "/settings?tab=2");
  assert.equal(pageUrlOf({ pathname: "/", search: "", hash: "#/inbox/3" }), "/#/inbox/3");
  assert.equal(pageUrlOf({ pathname: "/", search: "", hash: "#!/inbox" }), "/#!/inbox");
});

const domThread = (id: string, url: string, extra: Partial<Thread> = {}, selector = "#out"): Thread => ({
  id,
  anchor: { quote: "lanterns lit at dusk", startLine: 0, endLine: 0, dom: { url, selector, context: { before: "path:", after: ", then" } } },
  state: "open",
  lost: false,
  messages: [{ id: `m_${id}`, author: "you", text: "x", createdAt: "2026-01-01T00:00:00.000Z", status: "draft", mentionsAgent: false }],
  ...extra,
});

test("pagePatches: found ones come back, moved ones get their new element, missing ones are lost once the page settles", () => {
  const threads = [
    domThread("c_0001", "/", { lost: true }),
    domThread("c_0002", "/"),
    domThread("c_0003", "/"),
    domThread("c_0004", "/about"),
    domThread("tmp_abc", "/"),
    { ...domThread("c_0005", "/"), anchor: { quote: "x", startLine: 3, endLine: 3 } },
  ];
  const report = { type: "attached" as const, url: "/", found: ["c_0001", "c_0002", "tmp_abc"], missing: ["c_0003", "c_0004"], moved: [{ id: "c_0002", selector: "main > p", context: { before: "a", after: "b" } }] };
  assert.deepEqual(pagePatches(threads, { ...report, settled: false }), [
    { id: "c_0001", lost: false },
    { id: "c_0002", anchor: { quote: "lanterns lit at dusk", startLine: 0, endLine: 0, dom: { url: "/", selector: "main > p", context: { before: "a", after: "b" } } } },
  ]);
  const settled = pagePatches(threads, { ...report, settled: true });
  assert.deepEqual(settled.slice(2), [{ id: "c_0003", lost: true }], "the /about thread isn't on this page: left alone");
  // Nothing changed: nothing to record.
  assert.deepEqual(pagePatches([domThread("c_0002", "/")], { ...report, found: ["c_0002"], missing: [], moved: [], settled: true }), []);
});

test("bridgeThreads and anchorFromPage: a marked area's marks travel in the hint", () => {
  const marks = [{ id: "s1", tool: "box" as const, points: [{ x: 0.1, y: 0.1 }, { x: 0.5, y: 0.3 }], color: "#ef4444", size: 0.004 }];
  const anchor = anchorFromPage({ quote: "Map", dom: { url: "/", selector: "#map" }, rect: { x: 0.1, y: 0.2, w: 0.5, h: 0.4 }, marks });
  assert.deepEqual(anchor, { quote: "Map", startLine: 0, endLine: 0, dom: { url: "/", selector: "#map" }, rect: { x: 0.1, y: 0.2, w: 0.5, h: 0.4 }, hint: { v: "marks", marks } });
  const area: Thread = { ...domThread("c_00aa", "/"), kind: "cut", anchor };
  assert.deepEqual(bridgeThreads([area, { ...domThread("c_00bb", "/"), anchor: null }]), [
    { id: "c_00aa", state: "open", quote: "Map", dom: { url: "/", selector: "#map" }, kind: "cut", rect: { x: 0.1, y: 0.2, w: 0.5, h: 0.4 }, marks, movable: true },
  ]);
});

test("a marked area on a scrolling panel: its scroll offset travels in the hint too", () => {
  const marks = [{ id: "s1", tool: "circle" as const, points: [{ x: 0.1, y: 0.1 }, { x: 0.5, y: 0.3 }], color: "#ef4444", size: 0.004 }];
  const anchor = anchorFromPage({ quote: "Row 40", dom: { url: "/", selector: "#list" }, rect: { x: 0.1, y: 0.2, w: 0.5, h: 0.4 }, marks, scroll: { x: 0, y: 640 } });
  assert.deepEqual(anchor.hint, { v: "marks", marks, scroll: { x: 0, y: 640 } });
  const [t] = bridgeThreads([{ ...domThread("c_00cc", "/"), anchor }]);
  assert.deepEqual(t!.scroll, { x: 0, y: 640 });
  assert.equal(t!.movable, true, "all drafts: its marks can be dragged");
  const sent = domThread("c_00dd", "/");
  sent.messages[0]!.status = "sent";
  assert.equal(bridgeThreads([{ ...sent, anchor }])[0]!.movable, undefined, "the agent has seen it: its marks stay put");
});

test("pageSpans: by page, then as made; lost ones go to the Lost list", () => {
  const spans = pageSpans([domThread("c_1", "/b"), domThread("c_2", "/a"), domThread("c_3", "/b", { lost: true }), domThread("c_4", "/a")]);
  const order = ["c_1", "c_2", "c_4"].sort((x, y) => spans.get(x)!.start - spans.get(y)!.start);
  assert.deepEqual(order, ["c_2", "c_4", "c_1"]);
  assert.equal(spans.get("c_3"), null);
});

test("pageWhere: rendered on the HTML file itself, the page elsewhere, marked area for an area", () => {
  const a = domThread("c_1", "/docs/page.html").anchor!;
  assert.equal(pageWhere(a, "html", "/docs/page.html"), "rendered · #out");
  assert.equal(pageWhere({ ...a, dom: { ...a.dom!, url: "/docs/other.html" } }, "html", "/docs/page.html"), "/docs/other.html · #out");
  assert.equal(pageWhere({ ...a, dom: { url: "/settings", selector: "main > form > button:nth-of-type(2)" } }, "url"), "/settings · button:nth-of-type(2)");
  assert.equal(pageWhere({ ...a, rect: { x: 0, y: 0, w: 1, h: 1 }, dom: { url: "/", selector: "#map" } }, "url"), "/ · marked area");
  assert.equal(pageWhere({ ...a, dom: { url: "/", selector: "" } }, "url"), "/");
  assert.equal(shortSelector(`div > ${"x".repeat(60)}`).length, 40);
});
