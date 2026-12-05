import { test } from "node:test";
import assert from "node:assert/strict";
import type { HealthResponse } from "../src/shared/api.ts";
import { POLL_NOW, startHealthPoll, watchHealth, type HealthResult, type Poller, type WorkerLike } from "../ui/src/lib/healthPoll.ts";

const health = (rev: number): HealthResponse => ({ session: "s1", rev, path: "/review/doc.md" });
const tick = () => new Promise<void>((r) => setImmediate(r));

/** Hand-driven timers: `fire()` runs the pending one. */
function fakeTimers() {
  let next = 1;
  const pending = new Map<number, { fn: () => void; ms: number }>();
  return {
    pending,
    setTimeout: (fn: () => void, ms: number) => {
      const id = next++;
      pending.set(id, { fn, ms });
      return id;
    },
    clearTimeout: (t: unknown) => void pending.delete(t as number),
    fire() {
      const [id, t] = [...pending][0] ?? [];
      assert.ok(id !== undefined && t, "a timer is pending");
      pending.delete(id);
      t.fn();
    },
  };
}

/** A fetchHealth whose answers the test releases one by one. */
function gatedFetch() {
  const calls: { resolve: (h: HealthResponse) => void; reject: (e: Error) => void }[] = [];
  return {
    calls,
    fetchHealth: () => new Promise<HealthResponse>((resolve, reject) => calls.push({ resolve, reject })),
  };
}

test("polls at once, then one interval after each answer", async () => {
  const timers = fakeTimers();
  const f = gatedFetch();
  const results: HealthResult[] = [];
  startHealthPoll({ intervalMs: 1000, fetchHealth: f.fetchHealth, onResult: (r) => results.push(r), ...timers });
  assert.equal(f.calls.length, 1, "first poll starts at once");
  assert.equal(timers.pending.size, 0, "no timer while a request is in flight");
  f.calls[0]!.resolve(health(1));
  await tick();
  assert.deepEqual(results, [{ ok: true, health: health(1) }]);
  assert.deepEqual([...timers.pending.values()].map((t) => t.ms), [1000]);
  timers.fire();
  assert.equal(f.calls.length, 2);
  f.calls[1]!.reject(new Error("connection refused"));
  await tick();
  assert.deepEqual(results[1], { ok: false }, "a failed request reads as the server being gone");
  assert.equal(timers.pending.size, 1, "keeps polling after a failure");
});

test("pollNow polls at once, and never runs two requests at the same time", async () => {
  const timers = fakeTimers();
  const f = gatedFetch();
  const results: HealthResult[] = [];
  const p = startHealthPoll({ intervalMs: 1000, fetchHealth: f.fetchHealth, onResult: (r) => results.push(r), ...timers });
  p.pollNow();
  p.pollNow();
  assert.equal(f.calls.length, 1, "pollNow during a request waits for it");
  f.calls[0]!.resolve(health(1));
  await tick();
  assert.equal(f.calls.length, 2, "then polls once more right away");
  assert.equal(timers.pending.size, 0);
  f.calls[1]!.resolve(health(2));
  await tick();
  assert.equal(timers.pending.size, 1);
  p.pollNow();
  assert.equal(f.calls.length, 3, "pollNow while waiting polls at once");
  assert.equal(timers.pending.size, 0, "and drops the pending timer");
  f.calls[2]!.resolve(health(3));
  await tick();
  assert.deepEqual(results.map((r) => r.ok && r.health.rev), [1, 2, 3]);
  assert.equal(timers.pending.size, 1, "one timer, not two");
});

test("stop ends polling, even with a request in flight", async () => {
  const timers = fakeTimers();
  const f = gatedFetch();
  const results: HealthResult[] = [];
  const p = startHealthPoll({ intervalMs: 1000, fetchHealth: f.fetchHealth, onResult: (r) => results.push(r), ...timers });
  p.stop();
  f.calls[0]!.resolve(health(1));
  await tick();
  p.pollNow();
  assert.deepEqual(results, []);
  assert.equal(timers.pending.size, 0);
  assert.equal(f.calls.length, 1);
});

class FakeWorker implements WorkerLike {
  sent: unknown[] = [];
  terminated = false;
  private on: { message: ((ev: { data: unknown }) => void)[]; error: (() => void)[] } = { message: [], error: [] };
  postMessage(msg: unknown) {
    this.sent.push(msg);
  }
  terminate() {
    this.terminated = true;
  }
  addEventListener(type: "message" | "error", fn: any) {
    this.on[type].push(fn);
  }
  emit(data: unknown) {
    for (const fn of this.on.message) fn({ data });
  }
  fail() {
    for (const fn of this.on.error) fn();
  }
}

function pagePoll() {
  const started: ((r: HealthResult) => void)[] = [];
  const polls = { now: 0, stopped: 0 };
  const start = (cb: (r: HealthResult) => void): Poller => {
    started.push(cb);
    return { pollNow: () => void polls.now++, stop: () => void polls.stopped++ };
  };
  return { started, polls, start };
}

test("watchHealth passes on the worker's results and asks it to poll now", () => {
  const w = new FakeWorker();
  const page = pagePoll();
  const results: HealthResult[] = [];
  const src = watchHealth((r) => results.push(r), () => w, page.start);
  assert.equal(src.mode(), "worker");
  w.emit({ ok: true, health: health(4) });
  w.emit({ ok: false });
  w.emit("something else");
  w.emit({ ok: true });
  assert.deepEqual(results, [{ ok: true, health: health(4) }, { ok: false }], "only health results get through");
  src.pollNow();
  assert.deepEqual(w.sent, [POLL_NOW]);
  assert.equal(page.started.length, 0, "no page timers while the worker runs");
  src.stop();
  assert.ok(w.terminated);
  w.emit({ ok: false });
  assert.equal(results.length, 2, "nothing after stop");
});

test("watchHealth falls back to page timers without a worker", () => {
  for (const create of [() => null, () => { throw new Error("SecurityError"); }]) {
    const page = pagePoll();
    const results: HealthResult[] = [];
    const src = watchHealth((r) => results.push(r), create, page.start);
    assert.equal(src.mode(), "page");
    assert.equal(page.started.length, 1);
    page.started[0]!({ ok: false });
    assert.deepEqual(results, [{ ok: false }]);
    src.pollNow();
    assert.equal(page.polls.now, 1);
    src.stop();
    assert.equal(page.polls.stopped, 1);
  }
});

test("watchHealth falls back to page timers when the worker fails", () => {
  const w = new FakeWorker();
  const page = pagePoll();
  const results: HealthResult[] = [];
  const src = watchHealth((r) => results.push(r), () => w, page.start);
  w.fail();
  w.fail();
  assert.ok(w.terminated);
  assert.equal(src.mode(), "page");
  assert.equal(page.started.length, 1, "one page poller, however many errors");
  w.emit({ ok: false });
  assert.deepEqual(results, [], "a dead worker's late messages are dropped");
  src.pollNow();
  assert.equal(page.polls.now, 1);
  assert.deepEqual(w.sent, []);
});
