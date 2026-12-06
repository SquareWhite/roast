// The tab's link to the server: polling, the outbox, and re-attaching threads.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Anchor } from "../../src/shared/types.ts";
import type { StateResponse } from "../../src/shared/api.ts";
import type { DocModel } from "./lib/docModel.ts";
import { buildFileModel, fileModelKey } from "./lib/fileModel.ts";
import { reattach } from "./lib/reattach.ts";
import { getHealth, getState, patchThread, sendOp } from "./lib/client.ts";
import { POLL_MS, startHealthPoll, watchHealth, type HealthResult, type WorkerLike } from "./lib/healthPoll.ts";
import { submitNow } from "./lib/submit.ts";
import { THUMBS_UP } from "./lib/thumbs.ts";
import { tabStore } from "./lib/tabStore.ts";
import { setViewFile } from "./lib/viewStore.ts";
import type { PagePatch } from "./lib/web.ts";
import {
  applyOps,
  describeOp,
  enqueue,
  flushQueue,
  HttpError,
  retargetQueued,
  tempId,
  type KeyValueStore,
  type Op,
  type QueuedView,
} from "./lib/queue.ts";

function storage(): KeyValueStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

// Outbox and cached state, per reviewed file: another file's review can come
// up on this port (see tabStore.ts).
const tabs = tabStore(storage(), location.host);

/**
 * Runs `fn` unless another tab of this browser is running it under the same
 * name: then resolves null at once. Without the Web Locks API it just runs.
 */
async function oneTabAtATime<T>(name: string, fn: () => Promise<T>): Promise<T | null> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (!locks?.request) return fn();
  return locks.request(name, { ifAvailable: true }, (lock) => (lock ? fn() : null));
}

/** The health poller: a dedicated worker, or page timers when there's no worker. */
function healthSource(onResult: (r: HealthResult) => void) {
  return watchHealth(
    onResult,
    () =>
      typeof Worker === "undefined"
        ? null
        : (new Worker(new URL("./lib/healthWorker.ts", import.meta.url), { type: "module", name: "roast-health" }) as WorkerLike),
    (cb) =>
      startHealthPoll({
        intervalMs: POLL_MS,
        fetchHealth: getHealth,
        onResult: cb,
        setTimeout: (f, ms) => window.setTimeout(f, ms),
        clearTimeout: (t) => window.clearTimeout(t as number),
      }),
  );
}

export type Outcome = "submitted" | "finished" | null;

export interface Review {
  /** The reviewed file the tab shows (the absolute path `/api/health` reports), or null before any `roast` answered. */
  file: string | null;
  loaded: StateResponse | null;
  model: DocModel | null;
  view: QueuedView | null;
  /** null until the first health check answers or fails. */
  online: boolean | null;
  queue: Op[];
  queueLines: string[];
  outcome: Outcome;
  notices: string[];
  dismissNotice: (i: number) => void;
  /** `picture`: PDF and images, a region comment's PNG data URL. */
  createThread: (anchor: Anchor | null, text: string, picture?: string) => string;
  /** A cut, made at once with no note: the passage goes. Returns its temporary thread and message ids (the note edits that message). */
  createCut: (anchor: Anchor) => { threadId: string; messageId: string };
  /** A 👍, made at once: a draft comment whose message is 👍. Returns its temporary thread and message ids (the note edits that message). */
  createThumbsUp: (anchor: Anchor) => { threadId: string; messageId: string };
  reply: (threadId: string, text: string) => void;
  setThreadState: (threadId: string, state: "open" | "resolved") => void;
  /** Your draft region comment's marks moved: its new anchor and picture. */
  moveMarks: (threadId: string, anchor: Anchor, picture?: string) => void;
  editMessage: (messageId: string, text: string) => void;
  deleteMessage: (messageId: string) => void;
  submit: () => void;
  /**
   * ⌘↵: submits when Submit would do something now, judged on the outbox as
   * it is this instant (a comment box's text saved a moment ago counts, and
   * a Submit already queued makes a second one refused). Says whether it did.
   */
  trySubmit: () => boolean;
  /** Clear resolved: deletes these threads for good, those still resolved with no drafts once it goes out. */
  clearResolved: (threadIds: string[]) => void;
  /** The id a thread goes by now: the server's, once it replaced the temporary one `id`; else `id`. */
  currentId: (id: string) => string;
  /**
   * Web pages: what the page's re-attach found (lost or not, a new element).
   * Sent at once, not queued, like a file's re-attach: with roast down, the
   * next session's page re-attaches again.
   */
  patchPage: (patches: PagePatch[]) => void;
}

export function useReview(): Review {
  /** The reviewed file (absolute path) the tab shows; its outbox and cache are the ones in use. */
  const pathRef = useRef<string | null>(tabs.current());
  setViewFile(pathRef.current);
  const [loaded, setLoaded] = useState<StateResponse | null>(() => tabs.loadState(pathRef.current));
  const [online, setOnline] = useState<boolean | null>(null);
  const [queue, setQueueState] = useState<Op[]>(() => tabs.loadQueue(pathRef.current));
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [notices, setNotices] = useState<string[]>([]);

  const loadedRef = useRef(loaded);
  const queueRef = useRef(queue);
  const outcomeRef = useRef(outcome);
  outcomeRef.current = outcome;
  const onlineRef = useRef(online);
  onlineRef.current = online;
  const busyRef = useRef(false);
  const againRef = useRef(false);
  /** Re-anchor patches already sent this session, so a server that stores them differently can't make us loop. */
  const sentPatches = useRef(new Set<string>());
  /** The session whose wait ended (Submit, @agent, or it answered a change with 503). */
  const endedSession = useRef<string | null>(null);
  /** Temporary ids the server replaced, and with what. */
  const renamed = useRef(new Map<string, string>());

  const setQueue = useCallback((ops: Op[]) => {
    queueRef.current = ops;
    tabs.saveQueue(pathRef.current, ops);
    setQueueState(ops);
  }, []);

  /**
   * The outbox as stored. Another tab on this review (say `roast` opened a
   * new one while this one slept) shares it and may have sent or added ops
   * since, so every change starts from here, never from a stale copy.
   */
  const readQueue = useCallback((): Op[] => {
    const shared = tabs.peekQueue(pathRef.current);
    if (shared && JSON.stringify(shared) !== JSON.stringify(queueRef.current)) {
      queueRef.current = shared;
      setQueueState(shared);
    }
    return queueRef.current;
  }, []);

  const modelCache = useRef<{ key: string; model: DocModel } | null>(null);
  const modelFor = (s: StateResponse) => {
    const key = fileModelKey(s);
    if (modelCache.current?.key !== key) modelCache.current = { key, model: buildFileModel(s) };
    return modelCache.current.model;
  };

  const accept = useCallback((s: StateResponse) => {
    loadedRef.current = s;
    setLoaded(s);
    tabs.saveState(pathRef.current, s);
  }, []);

  /** Fetch the state, re-attach threads to this version of the file, record what moved. */
  const load = useCallback(async () => {
    let s = await getState();
    const model = modelFor(s);
    const patches = (endedSession.current === s.session ? [] : await reattach(s, () => model)).filter((p) => {
      // Per version: live reload can bring the same patch back (a passage gone, back, gone again).
      const key = `${s.session}:${s.version ?? ""}:${JSON.stringify(p)}`;
      if (sentPatches.current.has(key)) return false;
      sentPatches.current.add(key);
      return true;
    });
    if (patches.length > 0) {
      for (const p of patches) {
        try {
          await patchThread(p.id, { anchor: p.anchor, lost: p.lost });
        } catch (err) {
          // 503: the wait ended. The next session re-attaches again.
          if (!(err instanceof HttpError) || err.status >= 500) break;
        }
      }
      s = await getState();
    }
    accept(s);
  }, [accept]);

  /** One turn: act on a health result from the poller, or check health first (after a change you made). */
  const step = useCallback(async (given?: HealthResult) => {
    const result: HealthResult =
      given ??
      (await getHealth().then(
        (health) => ({ ok: true, health }) as const,
        () => ({ ok: false }) as const,
      ));
    if (!result.ok) {
      setOnline(false);
      return;
    }
    const { health } = result;
    if (health.path !== pathRef.current) {
      // Another file's review answers on this port (or the first one ever):
      // show that file, with its own outbox. The other file's queue waits in
      // storage for its own `roast`.
      pathRef.current = health.path;
      setViewFile(health.path);
      tabs.setCurrent(health.path);
      const cached = tabs.loadState(health.path);
      loadedRef.current = cached;
      setLoaded(cached);
      queueRef.current = tabs.loadQueue(health.path);
      setQueueState(queueRef.current);
      endedSession.current = null;
      setOutcome(null);
      setNotices([]);
    }
    const cur = loadedRef.current;
    const fresh = !cur || cur.session !== health.session;
    let mustLoad = fresh || cur.rev !== health.rev;
    // A session whose wait has ended still answers reads but refuses changes
    // (503) until it exits: the agent is working. Hold changes for the next one.
    const ended = endedSession.current === health.session;
    setOnline(!ended);
    if (cur && fresh) setOutcome(null);

    const queued = readQueue().length > 0; // also picks up what another tab sent or added
    if (!ended && queued) {
      // A new session may bring a new version of the file: re-attach threads
      // and point queued comments at it first, so a replayed Submit (which
      // ends the wait) hands the agent today's line numbers.
      if (fresh) {
        try {
          await load();
        } catch {
          setOnline(false);
          return;
        }
      }
      // One tab at a time sends the shared outbox; the others skip this turn.
      const res = await oneTabAtATime(`roast-outbox:${location.host}:${pathRef.current}`, async () => {
        if (fresh && modelCache.current) setQueue(retargetQueued(modelCache.current.model, readQueue()));
        return flushQueue(readQueue, setQueue, sendOp, (ids) => ids.forEach((to, from) => renamed.current.set(from, to)));
      });
      if (res) {
        if (res.sent > 0) mustLoad = true;
        if (res.submitOutcome) setOutcome(res.submitOutcome);
        if (res.refused.length > 0) {
          setNotices((n) => [...n, ...res.refused.map((r) => `Not sent — ${describeOp(r.op)}: ${r.reason}`)]);
          mustLoad = true;
        }
        if (res.offline || res.waitEnded) {
          endedSession.current = health.session;
          setOnline(false);
        }
      }
    }

    if (mustLoad) {
      try {
        await load();
      } catch {
        setOnline(false);
      }
    }
  }, [load, setQueue, readQueue]);

  /** The newest health result no step has used yet. */
  const nextHealth = useRef<HealthResult | undefined>(undefined);

  /** Run a step now, or right after the one in flight. */
  const kick = useCallback(
    (result?: HealthResult) => {
      if (result) nextHealth.current = result;
      if (busyRef.current) {
        againRef.current = true;
        return;
      }
      busyRef.current = true;
      void (async () => {
        do {
          againRef.current = false;
          const r = nextHealth.current;
          nextHealth.current = undefined;
          await step(r);
        } while (againRef.current);
        busyRef.current = false;
      })();
    },
    [step],
  );

  useEffect(() => {
    const source = healthSource((r) => kick(r));
    // Back on the tab, or back online: poll now instead of at the next tick.
    const now = () => source.pollNow();
    const events: [EventTarget, string][] = [
      [document, "visibilitychange"],
      [window, "focus"],
      [window, "online"],
      [window, "pageshow"],
    ];
    for (const [target, type] of events) target.addEventListener(type, now);
    return () => {
      for (const [target, type] of events) target.removeEventListener(type, now);
      source.stop();
    };
  }, [kick]);

  const patchPage = useCallback(
    async (patches: PagePatch[]) => {
      const s = loadedRef.current;
      if (!s || endedSession.current === s.session) return;
      let sent = 0;
      for (const p of patches) {
        const key = `${s.session}:${s.rev}:${JSON.stringify(p)}`;
        if (sentPatches.current.has(key)) continue;
        sentPatches.current.add(key);
        try {
          await patchThread(p.id, { anchor: p.anchor, lost: p.lost });
          sent++;
        } catch {
          break; // 503 or gone: the next session's page re-attaches again
        }
      }
      if (sent > 0) kick();
    },
    [kick],
  );

  const push = useCallback(
    (op: Op) => {
      setQueue(enqueue(readQueue(), op));
      kick();
    },
    [kick, setQueue, readQueue],
  );

  const now = () => new Date().toISOString();

  const model = useMemo(() => (loaded ? modelFor(loaded) : null), [loaded]);
  const view = useMemo(() => (loaded ? applyOps(loaded.state, queue) : null), [loaded, queue]);

  return {
    file: pathRef.current,
    loaded,
    model,
    view,
    online,
    queue,
    queueLines: queue.map(describeOp),
    outcome,
    notices,
    dismissNotice: (i) => setNotices((n) => n.filter((_, k) => k !== i)),
    createThread: (anchor, text, picture) => {
      const threadId = tempId("c");
      push({ kind: "create", opId: tempId("o"), threadId, messageId: tempId("m"), anchor, text, at: now(), ...(picture ? { picture } : {}) });
      return threadId;
    },
    createCut: (anchor) => {
      const threadId = tempId("c");
      const messageId = tempId("m");
      push({ kind: "create", opId: tempId("o"), threadId, messageId, anchor, text: "", at: now(), cut: true });
      return { threadId, messageId };
    },
    createThumbsUp: (anchor) => {
      const threadId = tempId("c");
      const messageId = tempId("m");
      push({ kind: "create", opId: tempId("o"), threadId, messageId, anchor, text: THUMBS_UP, at: now() });
      return { threadId, messageId };
    },
    reply: (threadId, text) => push({ kind: "reply", opId: tempId("o"), threadId, messageId: tempId("m"), text, at: now() }),
    setThreadState: (threadId, state) => push({ kind: "update", opId: tempId("o"), threadId, body: { state } }),
    moveMarks: (threadId, anchor, picture) => push({ kind: "update", opId: tempId("o"), threadId, body: { anchor, ...(picture ? { picture } : {}) } }),
    editMessage: (messageId, text) => push({ kind: "edit", opId: tempId("o"), messageId, text }),
    deleteMessage: (messageId) => push({ kind: "delete", opId: tempId("o"), messageId }),
    submit: () => push({ kind: "submit", opId: tempId("o") }),
    trySubmit: () => {
      const s = loadedRef.current;
      if (!s) return false;
      if (submitNow(s.state, readQueue(), { outcomeFinished: outcomeRef.current === "finished", offline: onlineRef.current === false }).disabled) return false;
      push({ kind: "submit", opId: tempId("o") });
      return true;
    },
    clearResolved: (threadIds) => {
      if (threadIds.length > 0) push({ kind: "clear", opId: tempId("o"), threadIds });
    },
    currentId: (id) => renamed.current.get(id) ?? id,
    patchPage: (patches) => void patchPage(patches),
  };
}
