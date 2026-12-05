// Polls GET /api/health about once a second, one request at a time.
//
// `roast` opens a new tab unless an open one polls within BROWSER_WAIT_MS of
// it starting (see src/cli/main.ts). Chrome throttles a hidden page's chained
// timers to one wake-up a minute ("intensive throttling"), so a page timer
// misses that window after a long agent turn. Timers in a dedicated worker
// aren't throttled that way, so the tab polls from one (healthWorker.ts) and
// falls back to page timers only when it can't start a worker.
//
// Pure: no fetch, no DOM, no Worker. The callers hand those in.

import type { HealthResponse } from "../../../src/shared/api.ts";

export const POLL_MS = 1000;

/** One health check: the server answered, or it didn't (gone, or an error status). */
export type HealthResult = { ok: true; health: HealthResponse } | { ok: false };

export interface Poller {
  /** Poll now, or right after the request in flight. */
  pollNow(): void;
  stop(): void;
}

export interface PollDeps {
  intervalMs: number;
  fetchHealth: () => Promise<HealthResponse>;
  onResult: (r: HealthResult) => void;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (t: unknown) => void;
}

/** Polls at once, then `intervalMs` after each answer. */
export function startHealthPoll(d: PollDeps): Poller {
  let timer: unknown;
  let inFlight = false;
  let again = false;
  let stopped = false;

  const run = async (): Promise<void> => {
    if (stopped) return;
    if (inFlight) {
      again = true;
      return;
    }
    if (timer !== undefined) d.clearTimeout(timer);
    timer = undefined;
    inFlight = true;
    let r: HealthResult;
    try {
      r = { ok: true, health: await d.fetchHealth() };
    } catch {
      r = { ok: false };
    }
    inFlight = false;
    if (stopped) return;
    d.onResult(r);
    if (again) {
      again = false;
      void run();
    } else if (!stopped) {
      timer = d.setTimeout(() => void run(), d.intervalMs);
    }
  };

  void run();
  return {
    pollNow: () => void run(),
    stop: () => {
      stopped = true;
      if (timer !== undefined) d.clearTimeout(timer);
      timer = undefined;
    },
  };
}

/** What `watchHealth` needs from a Worker. */
export interface WorkerLike {
  postMessage(msg: unknown): void;
  terminate(): void;
  addEventListener(type: "message", fn: (ev: { data: unknown }) => void): void;
  addEventListener(type: "error", fn: () => void): void;
}

/** The message the page sends the worker to poll at once. */
export const POLL_NOW = "poll";

export function isHealthResult(v: unknown): v is HealthResult {
  if (typeof v !== "object" || v === null || !("ok" in v)) return false;
  if (v.ok === false) return true;
  return v.ok === true && "health" in v && typeof v.health === "object" && v.health !== null;
}

/**
 * Health results from a worker, or from page timers when `createWorker`
 * gives null, throws, or the worker fails (say it can't load): then the page
 * polls from then on.
 */
export function watchHealth(
  onResult: (r: HealthResult) => void,
  createWorker: () => WorkerLike | null,
  startPagePoll: (onResult: (r: HealthResult) => void) => Poller,
): Poller & { mode(): "worker" | "page" } {
  let worker: WorkerLike | null = null;
  try {
    worker = createWorker();
  } catch {
    worker = null;
  }
  let page: Poller | null = null;
  let stopped = false;
  const toPage = () => {
    if (page || stopped) return;
    worker?.terminate();
    worker = null;
    page = startPagePoll(onResult);
  };
  if (worker) {
    worker.addEventListener("message", (ev) => {
      if (!stopped && worker && isHealthResult(ev.data)) onResult(ev.data);
    });
    worker.addEventListener("error", toPage);
  } else toPage();

  return {
    pollNow: () => {
      if (page) page.pollNow();
      else worker?.postMessage(POLL_NOW);
    },
    stop: () => {
      stopped = true;
      worker?.terminate();
      worker = null;
      page?.stop();
    },
    mode: () => (page ? "page" : "worker"),
  };
}
