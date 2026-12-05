// The roast tab: the file, and its threads. Wide screens show the threads in
// a sidebar beside the file. Narrow ones show a thread in a popover by its
// passage, and the whole list in a drawer from the top bar. The page never
// scrolls by itself: only picking a thread in the list moves it.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Clock, MessageSquare, X } from "lucide-react";
import type { Anchor, Thread } from "../../src/shared/types.ts";
import { submitButton } from "./lib/submit.ts";
import { anchorFor, locate, type Span } from "./lib/anchor.ts";
import { offsetAtPoint, paintHighlights, selectionToSpan, spanToRange } from "./lib/dom.ts";
import { pickAt, pickRect, placePopover, useMedia, WIDE_QUERY, type Box, type PopoverPlace, type RectPick } from "./lib/popover.ts";
import { PagedFileView, TextFileView, fileViewSpans, hasFileView, mainWidth, ownsSpans, viewClass } from "./components/FileView.tsx";
import type { Locate, Located } from "./components/PagedView.tsx";
import { locateInDiff } from "./components/DiffView.tsx";
import { CommentBox } from "./components/CommentBox.tsx";
import { SubmitButton } from "./components/SubmitButton.tsx";
import { ThreadCard, ThreadsPanel, type ThreadActions } from "./components/ThreadsPanel.tsx";
import { ThreadsDrawer } from "./components/ThreadsDrawer.tsx";
import { useReview } from "./useReview.ts";

interface PendingSelection {
  anchor: Anchor;
  span: Span;
  top: number;
  left: number;
  writing: boolean;
}

/** The thread popover (narrow screens): which thread, and which of its line boxes it sits by. */
interface Pop {
  id: string;
  at: RectPick;
}

/** Where the comment popover goes: under `rect`, near its right end, kept on the page. */
function popoverAt(rect: DOMRect): { top: number; left: number } {
  const width = 320;
  const left = Math.max(8, Math.min(rect.right + window.scrollX - 40, window.scrollX + document.documentElement.clientWidth - width - 8));
  return { top: rect.bottom + window.scrollY + 8, left };
}

export function App() {
  const r = useReview();
  const docRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  /** The PDF or image view's thread locator. */
  const locateRef = useRef<Locate | null>(null);
  const wide = useMedia(WIDE_QUERY);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [sel, setSel] = useState<PendingSelection | null>(null);
  const [pop, setPop] = useState<Pop | null>(null);
  const [place, setPlace] = useState<PopoverPlace | null>(null);
  const [drawer, setDrawer] = useState(false);
  const offline = r.online === false;
  const threads = r.view?.state.threads ?? [];
  const paged = r.loaded ? hasFileView(r.loaded.kind) : false;

  // Where each anchored thread sits in this version of the file (null: lost).
  const spans = useMemo(() => {
    if (r.loaded && ownsSpans(r.loaded.kind)) return fileViewSpans(r.loaded.kind, threads, r.loaded.diff?.files);
    const m = new Map<string, Span | null>();
    if (!r.model) return m;
    for (const t of threads) if (t.anchor) m.set(t.id, locate(r.model, t.anchor));
    return m;
  }, [r.loaded, r.model, threads]);

  // Paint: open threads, resolved ones (faint), the focused one, and the selection being commented on.
  useLayoutEffect(() => {
    const root = docRef.current;
    const model = r.model;
    if (!root || !model) return;
    const range = (s: Span) => spanToRange(model, root, s.start, s.end);
    const layers: Record<"roast-resolved" | "roast-thread" | "roast-focus", Range[]> = { "roast-resolved": [], "roast-thread": [], "roast-focus": [] };
    for (const t of threads) {
      const s = spans.get(t.id);
      const rg = s ? range(s) : null;
      if (rg) layers[t.id === focusId ? "roast-focus" : t.state === "open" ? "roast-thread" : "roast-resolved"].push(rg);
    }
    const pending = sel?.writing ? [range(sel.span)].filter((x): x is Range => x !== null) : [];
    paintHighlights({ ...layers, "roast-pending": pending });
  }, [r.model, threads, spans, focusId, sel]);

  // A selection in the doc offers a Comment button.
  const readSelection = useCallback(() => {
    const root = docRef.current;
    const model = r.model;
    if (!root || !model) return;
    const got = selectionToSpan(model, root);
    if (!got) return;
    const anchor = anchorFor(model, got.start, got.end);
    if (!anchor) return;
    const rects = got.range.getClientRects();
    const last = rects[rects.length - 1] ?? got.range.getBoundingClientRect();
    setSel({ anchor, span: { start: (anchor.hint as Span).start, end: (anchor.hint as Span).end }, ...popoverAt(last), writing: false });
  }, [r.model]);

  // Code: lines picked in the gutter open the comment box straight away.
  const commentOnLines = useCallback((anchor: Anchor, at: DOMRect) => {
    const hint = anchor.hint as Span | undefined; // diffs have none
    setSel({ anchor, span: { start: hint?.start ?? 0, end: hint?.end ?? 0 }, ...popoverAt(at), writing: true });
  }, []);

  // Diffs: a text selection in the diff view offers a Comment button for its lines.
  const offerComment = useCallback((anchor: Anchor, at: DOMRect) => {
    setSel({ anchor, span: { start: 0, end: 0 }, ...popoverAt(at), writing: false });
  }, []);

  useEffect(() => {
    const onChange = () => {
      const s = window.getSelection();
      if ((!s || s.isCollapsed) && sel && !sel.writing) setSel(null);
    };
    document.addEventListener("selectionchange", onChange);
    return () => document.removeEventListener("selectionchange", onChange);
  }, [sel]);

  useEffect(() => {
    if (!sel?.writing) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setSel(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sel?.writing]);

  /** Where a thread sits on screen now, in viewport pixels (null: whole file, lost, or not drawn). */
  const located = (id: string): Located | null => {
    if (paged) return locateRef.current?.(id) ?? null;
    if (r.loaded?.kind === "diff") return locateInDiff(threads.find((t) => t.id === id) ?? null);
    const root = docRef.current;
    const s = spans.get(id);
    if (!root || !r.model || !s) return null;
    const rg = spanToRange(r.model, root, s.start, s.end);
    return rg ? { rects: Array.from(rg.getClientRects()), exact: true } : null;
  };

  /** The part of the viewport a popover may use: under the sticky header, inside small gutters. */
  const bounds = (): Box => ({
    top: (headerRef.current?.getBoundingClientRect().bottom ?? 0) + 4,
    left: 8,
    right: document.documentElement.clientWidth - 8,
    bottom: window.innerHeight - 8,
  });

  // Clicking a highlight focuses its thread (resolved ones too: they stay faint on the page).
  const threadAt = (x: number, y: number): string | null => {
    const root = docRef.current;
    if (!root || !r.model) return null;
    const at = offsetAtPoint(r.model, root, x, y);
    if (at === null) return null;
    let best: string | null = null;
    let bestLen = Infinity;
    for (const t of threads) {
      const s = spans.get(t.id);
      if (!s) continue;
      if (at >= s.start && at < s.end && s.end - s.start < bestLen) {
        best = t.id;
        bestLen = s.end - s.start;
      }
    }
    return best;
  };

  /**
   * A click on a thread's highlight or marked area. Wide: the sidebar shows
   * the thread. Narrow: a popover by the passage does. Neither moves the page.
   */
  const openThread = (id: string | null, point?: { x: number; y: number }) => {
    setFocusId(id);
    if (!id || wide) return;
    const l = located(id);
    setPop({ id, at: l && point ? pickAt(l.rects, point.x, point.y) : "first" });
  };

  /** Scrolls the page to a thread's passage when it's out of view. Only for a thread you picked in the list. */
  const reveal = (id: string, smooth: boolean): boolean => {
    const l = located(id);
    const box = l ? pickRect(l.rects, "first") : null;
    if (!box) return false;
    if (box.top < bounds().top + 16 || box.bottom > window.innerHeight - 40) {
      window.scrollBy({ top: box.top - window.innerHeight / 3, behavior: smooth ? "smooth" : "auto" });
    }
    return true;
  };

  /** A thread picked in the sidebar or the drawer: the page goes to its passage (you asked), and narrow screens open its popover. */
  const pickFromList = (id: string | null) => {
    setFocusId(id);
    if (!id) return;
    if (wide) {
      reveal(id, true);
      return;
    }
    // Whole-file and lost threads have no passage: they stay in the drawer.
    if (!reveal(id, false)) return;
    setDrawer(false);
    setPop({ id, at: "first" });
  };

  const closePop = useCallback(() => {
    setPop(null);
    setFocusId(null);
  }, []);
  const closeDrawer = useCallback(() => setDrawer(false), []);

  // The popover goes by its passage, below or above it, and moves with the page.
  useLayoutEffect(() => {
    if (!pop || wide) {
      setPlace(null);
      return;
    }
    let frame = 0;
    let tries = 0;
    const run = () => {
      const l = located(pop.id);
      const box = l ? pickRect(l.rects, pop.at) : null;
      if (box) setPlace(placePopover(box, bounds(), window.scrollX, window.scrollY));
      // A PDF page's text may not be laid out yet: try again for a second.
      if ((!l || !l.exact) && ++tries < 60) frame = requestAnimationFrame(run);
    };
    run();
    const onResize = () => run();
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
    };
    // `located` and `bounds` read the latest layout; spans change when threads move.
  }, [pop, wide, spans]);

  // Escape, or a press anywhere outside it, closes the popover.
  useEffect(() => {
    if (!pop) return;
    const onDown = (e: PointerEvent) => {
      if (!(e.target as Element | null)?.closest?.("[data-thread-popover]")) closePop();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) closePop();
    };
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [pop, closePop]);

  // Wide again: the sidebar takes over from the popover and the drawer.
  useEffect(() => {
    if (!wide) return;
    setPop(null);
    setDrawer(false);
  }, [wide]);

  // Focus and the popover follow a new thread from its temporary id to the
  // server's; a thread that's gone (its only draft deleted) drops them.
  useEffect(() => {
    if (!r.view) return;
    const ids = new Set(r.view.state.threads.map((t) => t.id));
    const follow = (id: string): string | null => {
      if (ids.has(id)) return id;
      const now = r.currentId(id);
      if (now === id) return null;
      return ids.has(now) ? now : id; // renamed, still on its way: wait
    };
    if (focusId) {
      const f = follow(focusId);
      if (f !== focusId) setFocusId(f);
    }
    if (pop) {
      const p = follow(pop.id);
      if (p === null) setPop(null);
      else if (p !== pop.id) setPop({ ...pop, id: p });
    }
  }, [r.view, focusId, pop]);

  // The popover's thread; while a new one swaps ids, the last copy shown.
  const lastPopThread = useRef<Thread | null>(null);
  const last = lastPopThread.current;
  const popThread = pop ? (threads.find((t) => t.id === pop.id) ?? (last && (last.id === pop.id || r.currentId(last.id) === pop.id) ? last : null)) : null;
  if (popThread) lastPopThread.current = popThread;

  const actions: ThreadActions = {
    createWhole: (text) => setFocusId(r.createThread(null, text)),
    reply: r.reply,
    setState: r.setThreadState,
    edit: r.editMessage,
    remove: r.deleteMessage,
  };

  /** A new passage or area comment: wide, the sidebar shows it; narrow, it stays in a popover by its passage. */
  const created = (id: string) => {
    setFocusId(id);
    if (!wide) setPop({ id, at: "last" });
  };

  const state = r.view?.state;
  const finished = r.outcome === "finished" || (state?.finished ?? false);
  const submit = submitButton({ state: state ?? null, queued: r.view?.submitQueued ?? false, finished, offline });
  const openCount = threads.filter((t) => t.state === "open").length;
  const panel = (onFocus: (id: string | null) => void) =>
    r.loaded && <ThreadsPanel kind={r.loaded.kind} threads={threads} spans={spans} pending={r.view?.pending ?? new Set()} focusId={focusId} onFocus={onFocus} actions={actions} offline={offline} />;

  return (
    <div className="min-h-screen">
      <header ref={headerRef} className="sticky top-0 z-30 border-b border-[var(--line)] bg-[var(--bg)]/90 backdrop-blur">
        <div className={`mx-auto flex ${mainWidth(r.loaded?.kind)} items-center gap-2 px-4 py-2.5 sm:gap-3 sm:px-6`}>
          <span className="shrink-0 font-semibold tracking-tight text-[var(--accent)]">roast</span>
          <span className="min-w-0 truncate font-mono text-[0.8rem] text-[var(--ink-soft)]" title={r.loaded?.displayPath}>
            {r.loaded?.displayPath ?? ""}
          </span>
          {state && <span className="hidden shrink-0 text-[0.72rem] text-[var(--muted)] sm:inline">round {state.round}</span>}
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {!wide && r.loaded && (
              <button
                type="button"
                data-threads-toggle
                aria-expanded={drawer}
                onClick={() => setDrawer(true)}
                className="flex items-center gap-1.5 rounded-md border border-[var(--line)] px-2.5 py-1.5 text-[0.8rem] font-medium whitespace-nowrap text-[var(--ink-soft)] hover:border-[var(--ink-soft)]"
              >
                <MessageSquare size={13} />
                Threads <span className="text-[var(--muted)]">({openCount} open)</span>
              </button>
            )}
            <SubmitButton label={submit.label} disabled={submit.disabled} hint={submit.hint} onSubmit={r.submit} />
          </div>
        </div>
        <StatusBar r={r} finished={finished} />
      </header>

      {!r.loaded ? (
        <div className="mx-auto max-w-[68ch] px-4 py-24 text-center text-[var(--ink-soft)]">
          {r.online === false ? "Waiting for roast… The page connects when `roast` is running." : "Loading…"}
        </div>
      ) : (
        <main className={`mx-auto grid ${mainWidth(r.loaded.kind)} gap-8 px-4 py-8 sm:px-6 lg:grid-cols-[minmax(0,1fr)_360px]`}>
          {paged ? (
            <PagedFileView
              loaded={r.loaded}
              threads={threads}
              focusId={focusId}
              onFocus={openThread}
              locate={locateRef}
              onCreate={(a, text, picture) => created(r.createThread(a, text, picture))}
              onMoveMarks={r.moveMarks}
              offline={offline}
            />
          ) : (
            <article
              ref={docRef}
              className={`${viewClass(r.loaded.kind)} mx-auto w-full lg:mx-0`}
              onMouseUp={() => requestAnimationFrame(readSelection)}
              onKeyUp={(e) => e.shiftKey && readSelection()}
              onClick={(e) => {
                const s = window.getSelection();
                if (s && !s.isCollapsed) return;
                const id = threadAt(e.clientX, e.clientY);
                if (id) openThread(id, { x: e.clientX, y: e.clientY });
              }}
              onMouseMove={(e) => {
                const el = e.currentTarget;
                const hit = threadAt(e.clientX, e.clientY) !== null;
                el.style.cursor = hit ? "pointer" : "";
              }}
            >
              {r.model && (
                <TextFileView
                  kind={r.loaded.kind}
                  model={r.model}
                  pending={sel?.writing ? sel.anchor : null}
                  onLines={commentOnLines}
                  diffView={r.loaded.diff && { diff: r.loaded.diff, session: r.loaded.session, threads, focusId, onFocus: openThread, onSelect: offerComment }}
                />
              )}
            </article>
          )}
          {wide && <aside className="sticky top-[72px] max-h-[calc(100vh-88px)] overflow-y-auto pb-8">{panel(pickFromList)}</aside>}
        </main>
      )}

      {!wide && drawer && r.loaded && <ThreadsDrawer onClose={closeDrawer}>{panel(pickFromList)}</ThreadsDrawer>}

      {!wide && pop && place && popThread && r.loaded && (
        <div
          data-thread-popover
          className="absolute z-40"
          style={{ top: place.top, left: place.left, width: place.width, transform: place.above ? "translateY(-100%)" : undefined }}
        >
          <div className="overflow-y-auto overscroll-contain rounded-lg shadow-xl" style={{ maxHeight: place.maxHeight }}>
            <ThreadCard
              variant="popover"
              kind={r.loaded.kind}
              t={popThread}
              span={spans.get(popThread.id)}
              pending={r.view?.pending ?? new Set()}
              focused
              onFocus={() => {}}
              actions={actions}
              offline={offline}
              onClose={closePop}
            />
          </div>
        </div>
      )}

      {sel && (
        <div className="absolute z-40" style={{ top: sel.top, left: sel.left, width: sel.writing ? 320 : undefined }} onMouseUp={(e) => e.stopPropagation()}>
          {sel.writing ? (
            <div className="rounded-lg border border-[var(--line)] bg-[var(--surface)] p-3 shadow-xl">
              <blockquote className="mb-2 line-clamp-2 border-l-2 border-[var(--hl-strong)] pl-2 text-[0.78rem] italic text-[var(--ink-soft)]">{sel.anchor.quote || (sel.anchor.path && `${sel.anchor.path} (whole file)`)}</blockquote>
              <CommentBox
                mode="comment"
                autoFocus
                offline={offline}
                onSend={(text) => {
                  created(r.createThread(sel.anchor, text));
                  setSel(null);
                }}
                onCancel={() => setSel(null)}
              />
            </div>
          ) : (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setSel({ ...sel, writing: true });
                window.getSelection()?.removeAllRanges();
              }}
              className="flex items-center gap-1.5 rounded-md border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-[0.8rem] font-medium text-[var(--ink)] shadow-lg hover:border-[var(--ink-soft)]"
            >
              <MessageSquare size={13} /> Comment
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function StatusBar({ r, finished }: { r: ReturnType<typeof useReview>; finished: boolean }) {
  const [showQueue, setShowQueue] = useState(false);
  const offline = r.online === false;
  // Changes go out in a blink while the agent waits: say they're queued only
  // when they wait (the agent is away, or a second has passed). A line that
  // flashes up for every comment would push the page down and back.
  const anyQueued = r.queue.length > 0;
  const [queueSlow, setQueueSlow] = useState(false);
  useEffect(() => {
    setQueueSlow(false);
    if (!anyQueued) return;
    const t = window.setTimeout(() => setQueueSlow(true), 1000);
    return () => window.clearTimeout(t);
  }, [anyQueued]);
  const queued = anyQueued && (offline || queueSlow) ? r.queue.length : 0;
  let message: string | null = null;
  let tone: "work" | "done" = "work";
  if (finished) {
    message = "Review finished";
    tone = "done";
  } else if (r.outcome === "submitted") {
    message = "Sent — the agent is working on it";
  } else if (offline && r.loaded) {
    message = "Agent is working…";
  }
  if (!message && queued === 0 && r.notices.length === 0) return null;

  return (
    <div className="border-t border-[var(--line)] bg-[var(--band)]">
      <div className={`mx-auto flex ${mainWidth(r.loaded?.kind)} flex-wrap items-center gap-x-4 gap-y-1 px-4 py-1.5 text-[0.78rem] sm:px-6`}>
        {message && (
          <span className={`flex items-center gap-2 font-medium ${tone === "done" ? "text-[var(--ok-ink)]" : "text-[var(--agent)]"}`}>
            {tone === "work" && offline && (
              <span className="roast-dots" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
            )}
            {message}
          </span>
        )}
        {offline && !finished && r.loaded && <span className="text-[var(--muted)]">Keep going: comments, replies and Submit wait here and go out when it's back.</span>}
        {queued > 0 && (
          <button type="button" onClick={() => setShowQueue(!showQueue)} className="flex items-center gap-1 text-[var(--ink-soft)] underline decoration-dotted underline-offset-2">
            <Clock size={12} /> {queued} change{queued === 1 ? "" : "s"} queued
          </button>
        )}
        {r.notices.map((n, i) => (
          <span key={i} className="flex items-center gap-1 text-[var(--warn)]">
            {n}
            <button type="button" aria-label="Dismiss" onClick={() => r.dismissNotice(i)}>
              <X size={12} />
            </button>
          </span>
        ))}
      </div>
      {showQueue && queued > 0 && (
        <ol className={`mx-auto ${mainWidth(r.loaded?.kind)} list-decimal space-y-0.5 px-4 pb-2 pl-10 text-[0.75rem] text-[var(--ink-soft)] sm:px-6 sm:pl-12`}>
          {r.queueLines.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ol>
      )}
    </div>
  );
}
