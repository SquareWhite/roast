// The Threads component's list: its tabs and counts, the order and grouping,
// N / Shift+N, the resolved row's words, and the pinned choice kept per viewer.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Anchor, Message, Thread } from "../src/shared/types.ts";
import type { Span } from "../ui/src/lib/anchor.ts";
import { askedAgent, draftCount, groupRuns, inTab, lastAgentMessage, listOrder, ordered, resolvedSummary, stepOpen, tabCounts, threadCategory } from "../ui/src/lib/threadsModel.ts";
import { loadPinned, PIN_KEY, savePinned, type PinStore } from "../ui/src/lib/threadsPin.ts";

let n = 0;
const msg = (author: "you" | "agent", status: "draft" | "sent", text = "x", mentionsAgent = false): Message => ({
  id: `m_${(n++).toString(16).padStart(8, "0")}`,
  author,
  text,
  createdAt: "2026-01-01T00:00:00Z",
  status,
  mentionsAgent,
});
const anchor = (over: Partial<Anchor> = {}): Anchor => ({ quote: "q", startLine: 1, endLine: 1, ...over });
const thread = (id: string, over: Partial<Thread> = {}): Thread => ({ id, anchor: anchor(), state: "open", lost: false, messages: [msg("you", "sent")], ...over });

const draft = thread("c_d", { messages: [msg("you", "draft")] });
const open = thread("c_o", { messages: [msg("you", "sent"), msg("agent", "sent", "Done.")] });
const replying = thread("c_r", { messages: [msg("you", "sent"), msg("you", "draft")] });
const resolved = thread("c_x", { state: "resolved", resolvedBy: "agent" });
const mine = thread("c_y", { state: "resolved", resolvedBy: "you" });

test("each thread has one tab besides All: open, a draft, or resolved", () => {
  assert.equal(threadCategory(draft), "drafts");
  assert.equal(threadCategory(open), "open");
  assert.equal(threadCategory(replying), "open");
  assert.equal(threadCategory(resolved), "resolved");
  // Drafts also lists an open thread with a draft reply waiting.
  assert.equal(inTab(replying, "drafts"), true);
  assert.equal(inTab(draft, "open"), false);
  assert.equal(inTab(resolved, "all"), true);
});

test("the tabs count their threads; the strip counts draft messages", () => {
  const all = [draft, open, replying, resolved, mine];
  assert.deepEqual(tabCounts(all), { open: 2, drafts: 2, resolved: 2, all: 5 });
  assert.equal(draftCount(all), 2);
});

test("the resolved row says how many, and how many the agent resolved", () => {
  assert.equal(resolvedSummary([resolved]), "1 resolved · by the agent");
  assert.equal(resolvedSummary([resolved, mine]), "2 resolved · 1 by the agent");
  assert.equal(resolvedSummary([mine]), "1 resolved");
});

test("the list: whole-file threads, then placed ones by place, then changed, then lost", () => {
  const whole = thread("c_w", { anchor: null });
  const a = thread("c_a");
  const b = thread("c_b");
  const lost = thread("c_l", { lost: true });
  const changed = thread("c_c", { changed: true });
  const spans = new Map<string, Span | null>([
    ["c_a", { start: 50, end: 60 }],
    ["c_b", { start: 10, end: 20 }],
    ["c_l", null],
    ["c_c", null],
  ]);
  const o = listOrder([a, lost, whole, changed, b], spans);
  assert.deepEqual([o.whole, o.placed, o.changed, o.lost].map((l) => l.map((t) => t.id)), [["c_w"], ["c_b", "c_a"], ["c_c"], ["c_l"]]);
  assert.deepEqual(ordered([a, lost, whole, changed, b], spans).map((t) => t.id), ["c_w", "c_b", "c_a", "c_c", "c_l"]);
});

test("grouping: a diff by file, a web review by page path, a PDF by page; others not at all", () => {
  const f1 = thread("c_1", { anchor: anchor({ path: "src/a.ts" }) });
  const f2 = thread("c_2", { anchor: anchor({ path: "src/a.ts" }) });
  const f3 = thread("c_3", { anchor: anchor({ path: "src/b.ts" }) });
  assert.deepEqual(groupRuns([f1, f2, f3], "diff").map((g) => [g.label, g.threads.length]), [["src/a.ts", 2], ["src/b.ts", 1]]);
  const p1 = thread("c_4", { anchor: anchor({ dom: { url: "/", selector: "#a" } }) });
  const p2 = thread("c_5", { anchor: anchor({ dom: { url: "/settings", selector: "#b" } }) });
  assert.deepEqual(groupRuns([p1, p2], "url").map((g) => g.label), ["/", "/settings"]);
  const pg = thread("c_6", { anchor: anchor({ page: 3 }) });
  assert.deepEqual(groupRuns([pg], "pdf").map((g) => g.label), ["Page 3"]);
  assert.deepEqual(groupRuns([f1, pg], "markdown").map((g) => [g.label, g.threads.length]), [[null, 2]]);
});

test("N and Shift+N step through the open threads, wrapping round", () => {
  const order = [open, resolved, replying, draft, mine];
  assert.equal(stepOpen(order, null, 1), "c_o");
  assert.equal(stepOpen(order, null, -1), "c_d");
  assert.equal(stepOpen(order, "c_o", 1), "c_r"); // skips the resolved one
  assert.equal(stepOpen(order, "c_d", 1), "c_o"); // wraps round
  assert.equal(stepOpen(order, "c_o", -1), "c_d");
  assert.equal(stepOpen(order, "c_x", 1), "c_r"); // from a resolved one too
  assert.equal(stepOpen([resolved, mine], null, 1), null);
});

test("a card's preview: the agent's last word, and whether you asked it", () => {
  assert.equal(lastAgentMessage(open), "Done.");
  assert.equal(lastAgentMessage(draft), null);
  const asked = thread("c_q", { messages: [msg("you", "sent", "@agent why?", true)] });
  assert.equal(askedAgent(asked), true);
  assert.equal(askedAgent(open), false);
});

test("the pinned choice: pinned unless you unpinned, kept per viewer, and storage that throws is ignored", () => {
  const m = new Map<string, string>();
  const s: PinStore = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
  assert.equal(loadPinned(s), true);
  savePinned(false, s);
  assert.equal(m.get(PIN_KEY), "0");
  assert.equal(loadPinned(s), false);
  savePinned(true, s);
  assert.equal(loadPinned(s), true);
  const broken: PinStore = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("full");
    },
  };
  assert.equal(loadPinned(broken), true);
  assert.doesNotThrow(() => savePinned(false, broken));
  assert.equal(loadPinned(null), true);
});
