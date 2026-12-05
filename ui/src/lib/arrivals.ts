// Which messages and cards are new since the tab loaded: those fade in, the
// rest of the page just appears. Written for roast.
//
// A message is known by its author and text, not its id: a comment you send
// shows first under a temporary id, then under the server's, and it should
// arrive once.

const seen = new Set<string>();
let bootedAt = 0;
/** What the tab shows in its first moments is the page loading, not news. */
const SETTLE_MS = 1500;

/** True the first time `key` shows after the page settled. */
export function isArrival(key: string): boolean {
  const now = performance.now();
  if (bootedAt === 0) bootedAt = now;
  const fresh = !seen.has(key) && now - bootedAt > SETTLE_MS;
  seen.add(key);
  return fresh;
}
