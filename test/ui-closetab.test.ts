// After the review finishes: a moment's confirmation, window.close(), and the
// "you can close this tab" screen when the browser keeps the tab open.

import assert from "node:assert/strict";
import { test } from "node:test";
import { CLOSE_CHECK_MS, CONFIRM_MS, closeAfterFinish, type CloseDeps, type FinishPhase } from "../ui/src/lib/closeTab.ts";

/** Fake timers and window: `advance(ms)` runs what's due. */
function fakeWindow(closes: boolean) {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let closed = false;
  const calls = { close: 0 };
  const deps: CloseDeps = {
    close: () => {
      calls.close++;
      if (closes) closed = true;
    },
    closed: () => closed,
    setTimeout: (fn, ms) => {
      const id = next++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (t) => void timers.delete(t as number),
  };
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].fn();
    }
    now = end;
  };
  return { deps, advance, calls, pending: () => timers.size };
}

test("shows the confirmation, then closes after CONFIRM_MS; a closed window says nothing more", () => {
  const w = fakeWindow(true);
  const phases: FinishPhase[] = [];
  closeAfterFinish(w.deps, (p) => phases.push(p));
  assert.deepEqual(phases, ["closing"]);
  w.advance(CONFIRM_MS - 1);
  assert.equal(w.calls.close, 0, "the confirmation shows first");
  w.advance(1);
  assert.equal(w.calls.close, 1);
  w.advance(CLOSE_CHECK_MS * 3);
  assert.deepEqual(phases, ["closing"]);
  assert.equal(w.pending(), 0);
});

test("the browser refuses (a tab it didn't open by script): the tab stays and says so", () => {
  const w = fakeWindow(false);
  const phases: FinishPhase[] = [];
  closeAfterFinish(w.deps, (p) => phases.push(p));
  w.advance(CONFIRM_MS);
  assert.equal(w.calls.close, 1);
  assert.deepEqual(phases, ["closing"]);
  w.advance(CLOSE_CHECK_MS);
  assert.deepEqual(phases, ["closing", "stayed"]);
});

test("window.close() throwing counts as refused", () => {
  const w = fakeWindow(false);
  w.deps.close = () => {
    throw new Error("blocked");
  };
  const phases: FinishPhase[] = [];
  closeAfterFinish(w.deps, (p) => phases.push(p));
  w.advance(CONFIRM_MS + CLOSE_CHECK_MS);
  assert.deepEqual(phases, ["closing", "stayed"]);
});

test("cancelled (the review came back): no close, no later phase", () => {
  for (const at of [CONFIRM_MS / 2, CONFIRM_MS + CLOSE_CHECK_MS / 2]) {
    const w = fakeWindow(false);
    const phases: FinishPhase[] = [];
    const cancel = closeAfterFinish(w.deps, (p) => phases.push(p));
    w.advance(at);
    cancel();
    w.advance(10_000);
    assert.deepEqual(phases, ["closing"]);
    assert.equal(w.calls.close, at < CONFIRM_MS ? 0 : 1);
    assert.equal(w.pending(), 0);
  }
});
