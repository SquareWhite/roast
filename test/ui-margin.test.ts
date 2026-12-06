// The markdown and code views' margin cards, Contents panel and Source view
// maps: lib/margin.ts, lib/contents.ts, lib/contentsWidth.ts, lib/sourceMap.ts.

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Anchor, Thread } from "../src/shared/types.ts";
import { anchorFor, locate } from "../ui/src/lib/anchor.ts";
import { buildCodeModel } from "../ui/src/lib/codeModel.ts";
import { activeSection, contentsOf, sectionCounts, sectionOf } from "../ui/src/lib/contents.ts";
import { buildDocModel } from "../ui/src/lib/docModel.ts";
import { CARD_GAP, CARD_WIDTH, EDGE, marginLayout, noteCardKey, stackCards, STACK_GAP, type CardSpot } from "../ui/src/lib/margin.ts";
import {
  CONTENTS_DEFAULT,
  CONTENTS_MAX,
  CONTENTS_MIN,
  CONTENTS_WIDTH_KEY,
  contentsRoom,
  contentsWidth,
  loadContentsWidth,
  saveContentsWidth,
  type WidthStore,
} from "../ui/src/lib/contentsWidth.ts";
import { anchorFromSource, sourceSpan } from "../ui/src/lib/sourceMap.ts";
import { fenceLanguage, highlightLines, MARKDOWN_SOURCE } from "../ui/src/lib/highlight.ts";

// ---- marginLayout

/** Room kept clear for a Contents panel 200 px wide (16 in, 16 clear). */
const CONTENTS_ROOM = contentsRoom(200);
const DOC_COLUMN = { max: 680, min: 600, reserveLeft: CONTENTS_ROOM };

test("a wide stage: the column stays centred and the cards fit to its right", () => {
  const l = marginLayout(1440, DOC_COLUMN);
  assert.equal(l.width, 680);
  assert.equal(l.left, 380);
  assert.equal(l.cardsLeft, 380 + 680 + CARD_GAP);
  assert.ok(l.cardsLeft! + CARD_WIDTH <= 1440 - EDGE);
});

test("a little narrower: the column moves left, clear of the Contents panel, then narrows", () => {
  const l = marginLayout(1300, DOC_COLUMN);
  assert.equal(l.width, 680);
  assert.ok(l.left >= CONTENTS_ROOM && l.left < (1300 - 680) / 2);
  assert.equal(l.cardsLeft! + CARD_WIDTH, 1300 - EDGE);
  const n = marginLayout(1200, DOC_COLUMN);
  assert.ok(n.width >= 600 && n.width < 680);
  assert.equal(n.left, CONTENTS_ROOM);
  assert.equal(n.cardsLeft! + CARD_WIDTH, 1200 - EDGE);
});

test("too narrow for cards (or cards off): no cards, the column centred", () => {
  for (const w of [1100, 1024, 390]) {
    const l = marginLayout(w, DOC_COLUMN);
    assert.equal(l.cardsLeft, null, `width ${w}`);
    assert.equal(l.left * 2 + l.width, w);
  }
  assert.equal(marginLayout(1600, DOC_COLUMN, false).cardsLeft, null);
  assert.equal(marginLayout(390, DOC_COLUMN).width, 390 - 2 * EDGE);
});

test("beside an open Contents panel with no cards: the column centres in the room right of it", () => {
  const room = contentsRoom(contentsWidth(null, 1028)); // pinned at 1440: the stage left of the Threads panel
  const l = marginLayout(1028, { max: 680, min: 600, reserveLeft: room, panelLeft: true }, false);
  assert.equal(l.cardsLeft, null);
  assert.ok(l.left >= room, "clear of the panel");
  assert.ok(Math.abs(l.left + l.width / 2 - (room + 1028 - EDGE) / 2) <= 1, "centred in what the panel leaves");
  assert.ok(l.width >= 600 && l.width <= 680);
  // A wide stage: the full column, still centred right of the panel.
  const w = marginLayout(1600, { max: 680, min: 600, reserveLeft: room, panelLeft: true }, false);
  assert.deepEqual([w.width, w.left], [680, Math.round(room + (1600 - room - EDGE - 680) / 2)]);
  // No room for the column's min beside the panel: centred on the stage, as without one.
  const n = marginLayout(900, { max: 680, min: 600, reserveLeft: room, panelLeft: true }, false);
  assert.equal(n.left * 2 + n.width, 900);
  // Not open (no panelLeft): the reserve only matters with cards.
  assert.equal(marginLayout(1028, DOC_COLUMN, false).left * 2 + 680, 1028);
});

test("the Contents panel: ~300 px by default, never past 30% of the stage; a width you set is kept between 220 and 480", () => {
  assert.equal(contentsWidth(null, 1440), CONTENTS_DEFAULT);
  assert.equal(CONTENTS_DEFAULT, 300);
  assert.equal(contentsWidth(null, 900), 270, "30% of a 900 px stage");
  assert.equal(contentsWidth(null, 600), CONTENTS_MIN, "never under the minimum");
  assert.equal(contentsWidth(null, 0), CONTENTS_DEFAULT, "not measured yet");
  assert.equal(contentsWidth(400, 900), 400, "a width you set wins over the 30%");
  assert.equal(contentsWidth(100, 1440), CONTENTS_MIN);
  assert.equal(contentsWidth(900, 1440), CONTENTS_MAX);
  assert.deepEqual([CONTENTS_MIN, CONTENTS_MAX], [220, 480]);
  assert.equal(contentsRoom(300), 16 + 300 + 16);
});

test("the Contents width is remembered per viewer; bad or missing storage forgets it", () => {
  const m = new Map<string, string>();
  const s: WidthStore = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
  assert.equal(loadContentsWidth(s), null);
  saveContentsWidth(360, s);
  assert.equal(m.get(CONTENTS_WIDTH_KEY), "360");
  assert.equal(loadContentsWidth(s), 360);
  saveContentsWidth(9999, s);
  assert.equal(loadContentsWidth(s), CONTENTS_MAX, "clamped");
  m.set(CONTENTS_WIDTH_KEY, "wide");
  assert.equal(loadContentsWidth(s), null);
  saveContentsWidth(null, s);
  assert.equal(m.has(CONTENTS_WIDTH_KEY), false, "a reset forgets it");
  const broken: WidthStore = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("full");
    },
    removeItem: () => {
      throw new Error("denied");
    },
  };
  assert.equal(loadContentsWidth(broken), null);
  assert.doesNotThrow(() => saveContentsWidth(300, broken));
  assert.equal(loadContentsWidth(null), null);
});

test("code: a wider column, cards from a smaller stage (no Contents panel)", () => {
  const code = { max: 1100, min: 600 };
  const wide = marginLayout(1900, code);
  assert.equal(wide.width, 1100);
  assert.equal(wide.left, 400);
  const mid = marginLayout(1100, code);
  assert.notEqual(mid.cardsLeft, null);
  assert.equal(mid.left, EDGE);
  assert.equal(marginLayout(900, code).cardsLeft, null);
});

// ---- stackCards

const spots = (...xs: [string, number, number][]): CardSpot[] => xs.map(([id, want, height]) => ({ id, want, height }));
const noOverlaps = (cards: CardSpot[], tops: Map<string, number>) => {
  for (let i = 1; i < cards.length; i++) {
    const above = cards[i - 1]!;
    assert.ok(tops.get(cards[i]!.id)! >= tops.get(above.id)! + above.height + STACK_GAP, `${cards[i]!.id} clears ${above.id}`);
  }
};

test("cards far apart sit by their passages", () => {
  const cards = spots(["a", 100, 80], ["b", 400, 80], ["c", 900, 60]);
  assert.deepEqual([...stackCards(cards)], [["a", 100], ["b", 400], ["c", 900]]);
});

test("cards that would collide are nudged down, in order, without overlapping", () => {
  const cards = spots(["a", 100, 120], ["b", 150, 80], ["c", 160, 60], ["d", 600, 40]);
  const tops = stackCards(cards);
  assert.equal(tops.get("a"), 100);
  assert.equal(tops.get("b"), 100 + 120 + STACK_GAP);
  assert.equal(tops.get("c"), tops.get("b")! + 80 + STACK_GAP);
  assert.equal(tops.get("d"), 600, "far enough down to stay put");
  noOverlaps(cards, tops);
  const order = [...tops.entries()].sort((x, y) => x[1] - y[1]).map(([id]) => id);
  assert.deepEqual(order, ["a", "b", "c", "d"]);
});

test("a focused card stays by its passage; the cards above move up out of its way", () => {
  const cards = spots(["a", 300, 100], ["b", 340, 200], ["c", 360, 60]);
  const tops = stackCards(cards, "b");
  assert.equal(tops.get("b"), 340);
  assert.equal(tops.get("a"), 340 - STACK_GAP - 100);
  assert.equal(tops.get("c"), 340 + 200 + STACK_GAP);
  noOverlaps(cards, tops);
});

test("no room above the focused card: everything stacks down from the top", () => {
  const cards = spots(["a", 10, 100], ["b", 20, 200]);
  const tops = stackCards(cards, "b");
  assert.equal(tops.get("a"), 10);
  assert.equal(tops.get("b"), 10 + 100 + STACK_GAP);
  noOverlaps(cards, tops);
  assert.deepEqual([...stackCards([])], []);
});

test("a cut's note card: found by either id, keyed by the id it was made with, through the swap", () => {
  const queued = { threadId: "tmp_c1", madeAs: "tmp_c1" };
  assert.equal(noteCardKey("tmp_c1", queued), "tmp_c1");
  assert.equal(noteCardKey("c_0001", queued), null);
  // The server's id has come: the card is the same card, by either id, while the view catches up.
  const swapped = { threadId: "c_0001", madeAs: "tmp_c1" };
  assert.equal(noteCardKey("tmp_c1", swapped), "tmp_c1");
  assert.equal(noteCardKey("c_0001", swapped), "tmp_c1");
  // Other cards, and no note asked for: their own keys.
  assert.equal(noteCardKey("c_0002", swapped), null);
  assert.equal(noteCardKey("c_0001", null), null);
});

// ---- Contents

const DOC = [
  "# Onboarding plan", // 1
  "", // 2
  "Draft for the first two weeks.", // 3
  "", // 4
  "## Week one", // 5
  "", // 6
  "Day one is for the **laptop** and a [walk](https://example.invalid/walk) through the code.", // 7
  "", // 8
  "They read every design doc.", // 9
  "", // 10
  "#### Not listed", // 11
  "", // 12
  "Deep detail.", // 13
  "", // 14
  "## Week two", // 15
  "", // 16
  "They pick a *starter* ticket.", // 17
  "", // 18
  "### Wrap-up", // 19
  "", // 20
  "Ask what was confusing.", // 21
  "",
].join("\n");

const model = buildDocModel(DOC);

function thread(id: string, quote: string, state: "open" | "resolved" = "open"): { t: Thread; span: ReturnType<typeof locate> } {
  const span = locate(model, { quote, startLine: 1, endLine: 1 })!;
  const anchor = anchorFor(model, span.start, span.end)!;
  const t: Thread = {
    id,
    anchor,
    state,
    lost: false,
    messages: [{ id: `m_${id}`, author: "you", text: "x", createdAt: "2026-01-01T00:00:00Z", status: "draft", mentionsAgent: false }],
  } as Thread;
  return { t, span };
}

test("contents: headings to level 3 with their ids and lines", () => {
  const items = contentsOf(model);
  assert.deepEqual(
    items.map((i) => [i.text, i.level, i.id, i.line]),
    [
      ["Onboarding plan", 1, "onboarding-plan", 1],
      ["Week one", 2, "week-one", 5],
      ["Week two", 2, "week-two", 15],
      ["Wrap-up", 3, "wrap-up", 19],
    ],
  );
  assert.equal(sectionOf(items, 0), -1);
  assert.equal(sectionOf(items, 13), 1, "an h4 doesn't start a listed section");
  assert.equal(sectionOf(items, 21), 3);
});

test("contents: open threads per section, by where they sit now", () => {
  const items = contentsOf(model);
  const all = [thread("a", "laptop"), thread("b", "every design doc"), thread("c", "Deep detail"), thread("d", "starter ticket"), thread("e", "confusing", "resolved"), thread("f", "Onboarding")];
  const spans = new Map(all.map(({ t, span }) => [t.id, span]));
  spans.set("lost", null);
  const threads = [...all.map(({ t }) => t), { ...all[0]!.t, id: "lost" }, { ...all[0]!.t, id: "whole", anchor: null }];
  assert.deepEqual(sectionCounts(items, threads, spans, model), [1, 3, 1, 0]);
});

test("contents: the section being read follows the scroll", () => {
  const tops = [0, 500, 1400, 2000];
  assert.equal(activeSection(tops, 0, 3000), 0);
  assert.equal(activeSection(tops, 400, 3000), 0, "Week one is still below the line");
  assert.equal(activeSection(tops, 421, 3000), 1, "80 px down, one pixel's tolerance");
  assert.equal(activeSection(tops, 1500, 3000), 2);
  assert.equal(activeSection(tops, 3000, 3000), 3, "the end of the doc: the last section");
  assert.equal(activeSection([300, 800], 0, 3000), 0, "before the first heading: the first");
  assert.equal(activeSection([], 0, 0), -1);
});

// ---- Source view maps

const src = buildCodeModel(DOC, "markdown");
const srcAt = (needle: string) => {
  const start = src.text.indexOf(needle);
  return { start, end: start + needle.length };
};

test("source: a thread on rendered text marks exactly that text in the source", () => {
  for (const quote of ["laptop", "walk through the code", "Day one is for the laptop", "starter ticket", "Week two"]) {
    const { t, span } = thread("x", quote);
    const s = sourceSpan(model, src, t.anchor!, span)!;
    const got = src.text.slice(s.start, s.end);
    assert.equal(got.replace(/\*\*|\*|\[|\]\(https:\/\/example\.invalid\/walk\)/g, ""), quote, quote);
  }
  assert.equal(sourceSpan(model, src, thread("x", "laptop").t.anchor!, null), null, "lost: nowhere");
});

test("source: a figure thread marks its figure's lines", () => {
  const anchor = { quote: "", startLine: 9, endLine: 9, figure: { kind: "image", index: 0 } } as unknown as Anchor;
  const s = sourceSpan(model, src, anchor, { start: 0, end: 1 })!;
  assert.equal(src.text.slice(s.start, s.end), "They read every design doc.");
});

test("source: a selection in the source becomes an anchor on the rendered text", () => {
  const a = anchorFromSource(model, src, srcAt("**laptop** and a [walk").start, srcAt("**laptop** and a [walk").end)!;
  assert.equal(a.quote, "laptop and a walk");
  assert.deepEqual([a.startLine, a.endLine], [7, 7]);
  // It lands where a selection in the rendered doc would.
  assert.deepEqual(locate(model, a), locate(model, { quote: "laptop and a walk", startLine: 7, endLine: 7 }));
  // Across lines.
  const b = anchorFromSource(model, src, srcAt("every design").start, srcAt("Week two").end)!;
  assert.match(b.quote, /^every design doc\. .*Week two$/);
  assert.deepEqual([b.startLine, b.endLine], [9, 15]);
});

test("source: a selection of syntax only takes its line; a blank one nothing", () => {
  const a = anchorFromSource(model, src, srcAt("## ").start, srcAt("## ").end)!;
  assert.equal(a.quote, "Week one");
  assert.equal(anchorFromSource(model, src, srcAt("\n\n").start, srcAt("\n\n").end), null);
});

test("source: the raw markdown is coloured; md fences and diffs of .md files stay plain", () => {
  const pieces = highlightLines(["## Week one", "Some **bold** text."], MARKDOWN_SOURCE);
  assert.ok(pieces?.[0]?.some((p) => p.classes.includes("hljs-section")), JSON.stringify(pieces));
  assert.equal(fenceLanguage("md"), null);
  assert.equal(fenceLanguage("markdown"), null);
});
