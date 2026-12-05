import { test } from "node:test";
import assert from "node:assert/strict";
import type { StateResponse } from "../src/shared/api.ts";
import { flushQueue, type KeyValueStore, type Op } from "../ui/src/lib/queue.ts";
import { tabStore } from "../ui/src/lib/tabStore.ts";

function memory(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const op = (text: string): Op => ({ kind: "create", opId: `o_${text}`, threadId: "tmp_c1", messageId: "tmp_m1", anchor: null, text, at: "2026-01-01T00:00:00Z" });

const state = (displayPath: string): StateResponse => ({
  session: "s1",
  rev: 1,
  displayPath,
  kind: "markdown",
  text: "# Doc\n",
  state: { version: 1, file: displayPath, round: 1, finished: false, threads: [] },
});

// Regression: the tab kept one outbox per port, so a comment queued for one
// file replayed into another file's review that came up on the same port.
test("each reviewed file on a port keeps its own outbox and cached state", () => {
  const store = memory();
  const tabs = tabStore(store, "127.0.0.1:41234");
  tabs.saveQueue("/work/a.md", [op("for a")]);
  tabs.saveState("/work/a.md", state("a.md"));

  assert.deepEqual(tabs.loadQueue("/work/b.md"), []);
  assert.equal(tabs.loadState("/work/b.md"), null);
  tabs.saveQueue("/work/b.md", [op("for b")]);

  assert.deepEqual(tabs.loadQueue("/work/a.md").map((o) => o.opId), ["o_for a"]);
  assert.deepEqual(tabs.loadQueue("/work/b.md").map((o) => o.opId), ["o_for b"]);
  assert.equal(tabs.loadState("/work/a.md")?.displayPath, "a.md");

  // Another port is another set of keys.
  assert.deepEqual(tabStore(store, "127.0.0.1:41235").loadQueue("/work/a.md"), []);
});

test("the tab remembers the file it showed last", () => {
  const store = memory();
  assert.equal(tabStore(store, "h:1").current(), null);
  tabStore(store, "h:1").setCurrent("/work/a.md");
  assert.equal(tabStore(store, "h:1").current(), "/work/a.md");
  assert.equal(tabStore(store, "h:2").current(), null);
});

test("no file yet, or no storage: nothing is kept and nothing throws", () => {
  const store = memory();
  const tabs = tabStore(store, "h:1");
  tabs.saveQueue(null, [op("x")]);
  tabs.saveState(null, state("a.md"));
  assert.equal(store.data.size, 0);
  assert.deepEqual(tabs.loadQueue(null), []);
  assert.equal(tabs.loadState(null), null);

  const broken: KeyValueStore = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
    removeItem: () => {
      throw new Error("blocked");
    },
  };
  const none = tabStore(broken, "h:1");
  assert.doesNotThrow(() => none.setCurrent("/work/a.md"));
  assert.doesNotThrow(() => none.saveState("/work/a.md", state("a.md")));
  assert.equal(none.current(), null);
  assert.equal(none.loadState("/work/a.md"), null);
  assert.equal(tabStore(null, "h:1").current(), null);
});

// Regression: two tabs on one review (roast opens a new one when the old tab
// slept through its start) each flushed their own copy of the outbox, so a
// queued comment reached the review twice.
test("a tab that reads the shared outbox never resends what another tab sent", async () => {
  const store = memory();
  const path = "/work/a.md";
  const tabA = tabStore(store, "h:1");
  const tabB = tabStore(store, "h:1");
  tabA.saveQueue(path, [op("once")]);
  const staleCopyInA = tabA.loadQueue(path);

  const sent: string[] = [];
  const send = async (o: Op) => {
    sent.push(o.opId);
    return { rev: 2, thread: { id: "c_0001", anchor: null, state: "open" as const, lost: false, messages: [] } };
  };
  const flushFrom = (tabs: typeof tabA, mine: Op[]) =>
    flushQueue(
      () => tabs.peekQueue(path) ?? mine,
      (ops) => tabs.saveQueue(path, ops),
      send,
    );

  assert.equal((await flushFrom(tabB, [])).sent, 1);
  assert.equal((await flushFrom(tabA, staleCopyInA)).sent, 0);
  assert.deepEqual(sent, ["o_once"]);
  assert.deepEqual(tabA.peekQueue(path), []);
});

test("without readable storage, a tab's own copy is the outbox", () => {
  assert.equal(tabStore(null, "h:1").peekQueue("/work/a.md"), null);
  const broken: KeyValueStore = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {},
    removeItem: () => {},
  };
  assert.equal(tabStore(broken, "h:1").peekQueue("/work/a.md"), null);
  assert.equal(tabStore(memory(), "h:1").peekQueue(null), null);
});
