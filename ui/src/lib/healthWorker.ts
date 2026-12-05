// The tab's health poller, in a dedicated worker so a hidden tab keeps
// polling about once a second (see healthPoll.ts). It posts every
// HealthResult to the page, and polls at once when the page sends POLL_NOW.

import type { HealthResponse } from "../../../src/shared/api.ts";
import { POLL_MS, POLL_NOW, startHealthPoll } from "./healthPoll.ts";

// The project's TS lib is "dom", not "webworker": type the bits of the worker scope we use.
const scope = self as unknown as {
  postMessage(msg: unknown): void;
  addEventListener(type: "message", fn: (ev: { data: unknown }) => void): void;
};

async function fetchHealth(): Promise<HealthResponse> {
  const res = await fetch("/api/health", { cache: "no-store" });
  if (!res.ok) throw new Error(`${res.status}`);
  return (await res.json()) as HealthResponse;
}

const poller = startHealthPoll({
  intervalMs: POLL_MS,
  fetchHealth,
  onResult: (r) => scope.postMessage(r),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
});

scope.addEventListener("message", (ev) => {
  if (ev.data === POLL_NOW) poller.pollNow();
});
