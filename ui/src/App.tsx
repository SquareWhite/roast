// The roast tab: the file on the left, its threads on the right.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Clock, MessageSquare, X } from "lucide-react";
import type { Anchor } from "../../src/shared/types.ts";
import { submitButton } from "./lib/submit.ts";
import { anchorFor, locate, type Span } from "./lib/anchor.ts";
import { offsetAtPoint, paintHighlights, selectionToSpan, spanToRange } from "./lib/dom.ts";
import { PagedFileView, TextFileView, fileViewSpans, hasFileView, viewClass } from "./components/FileView.tsx";
import { CommentBox } from "./components/CommentBox.tsx";
import { ThreadsPanel, type ThreadActions } from "./components/ThreadsPanel.tsx";
import { useReview } from "./useReview.ts";

interface PendingSelection {
  anchor: Anchor;
  span: Span;
  top: number;
  left: number;
  writing: boolean;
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
  const [focusId, setFocusId] = useState<string | null>(null);
  const [sel, setSel] = useState<PendingSelection | null>(null);
  const offline = r.online === false;
  const threads = r.view?.state.threads ?? [];

  // Where each anchored thread sits in this version of the file (null: lost).
  const spans = useMemo(() => {
    if (r.loaded && hasFileView(r.loaded.kind)) return fileViewSpans(r.loaded.kind, threads);
    const m = new Map<string, Span | null>();
    if (!r.model) return m;
    for (const t of threads) if (t.anchor) m.set(t.id, locate(r.model, t.anchor));
    return m;
  }, [r.loaded, r.model, threads]);

  // Paint: open threads, the focused one, and the selection being commented on.
  useLayoutEffect(() => {
    const root = docRef.current;
    const model = r.model;
    if (!root || !model) return;
    const range = (s: Span) => spanToRange(model, root, s.start, s.end);
    const open: Range[] = [];
    const focus: Range[] = [];
    for (const t of threads) {
      const s = spans.get(t.id);
      if (!s) continue;
      if (t.id === focusId) {
        const rg = range(s);
        if (rg) focus.push(rg);
      } else if (t.state === "open") {
        const rg = range(s);
        if (rg) open.push(rg);
      }
    }
    const pending = sel?.writing ? [range(sel.span)].filter((x): x is Range => x !== null) : [];
    paintHighlights({ "roast-thread": open, "roast-focus": focus, "roast-pending": pending });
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
    const hint = anchor.hint as Span;
    setSel({ anchor, span: { start: hint.start, end: hint.end }, ...popoverAt(at), writing: true });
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

  // Clicking a highlight focuses its thread.
  const threadAt = (x: number, y: number): string | null => {
    const root = docRef.current;
    if (!root || !r.model) return null;
    const at = offsetAtPoint(r.model, root, x, y);
    if (at === null) return null;
    let best: string | null = null;
    let bestLen = Infinity;
    for (const t of threads) {
      const s = spans.get(t.id);
      if (!s || (t.state !== "open" && t.id !== focusId)) continue;
      if (at >= s.start && at < s.end && s.end - s.start < bestLen) {
        best = t.id;
        bestLen = s.end - s.start;
      }
    }
    return best;
  };

  const focusFromList = (id: string | null) => {
    setFocusId(id);
    const root = docRef.current;
    const s = id ? spans.get(id) : null;
    if (!root || !r.model || !s) return;
    const rect = spanToRange(r.model, root, s.start, s.end)?.getBoundingClientRect();
    if (rect && (rect.top < 80 || rect.bottom > window.innerHeight - 40)) {
      window.scrollBy({ top: rect.top - window.innerHeight / 3, behavior: "smooth" });
    }
  };

  const actions: ThreadActions = {
    createWhole: (text) => setFocusId(r.createThread(null, text)),
    reply: r.reply,
    setState: r.setThreadState,
    edit: r.editMessage,
    remove: r.deleteMessage,
  };

  // Focus follows a new thread through its temporary id to the server's.
  useEffect(() => {
    if (focusId && r.view && !r.view.state.threads.some((t) => t.id === focusId)) setFocusId(null);
  }, [r.view, focusId]);

  const state = r.view?.state;
  const finished = r.outcome === "finished" || (state?.finished ?? false);
  const submit = submitButton({ state: state ?? null, queued: r.view?.submitQueued ?? false, finished, offline });
  const submitHint = submit.hint;

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 border-b border-[var(--line)] bg-[var(--bg)]/90 backdrop-blur">
        <div className="mx-auto flex max-w-[1240px] items-center gap-3 px-4 py-2.5 sm:px-6">
          <span className="font-semibold tracking-tight text-[var(--accent)]">roast</span>
          <span className="truncate font-mono text-[0.8rem] text-[var(--ink-soft)]" title={r.loaded?.displayPath}>
            {r.loaded?.displayPath ?? ""}
          </span>
          {state && <span className="hidden shrink-0 text-[0.72rem] text-[var(--muted)] sm:inline">round {state.round}</span>}
          <div className="ml-auto flex items-center gap-3">
            <span className="hidden text-right text-[0.72rem] text-[var(--muted)] md:block">{submitHint}</span>
            <button
              type="button"
              disabled={submit.disabled}
              onClick={r.submit}
              title={submitHint}
              className="rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-[0.82rem] font-semibold text-[var(--on-accent)] shadow-sm transition-opacity disabled:cursor-not-allowed disabled:opacity-35"
            >
              {submit.label}
            </button>
          </div>
        </div>
        <div className="px-4 pb-1.5 text-right text-[0.7rem] text-[var(--muted)] md:hidden">{submitHint}</div>
        <StatusBar r={r} finished={finished} />
      </header>

      {!r.loaded ? (
        <div className="mx-auto max-w-[68ch] px-4 py-24 text-center text-[var(--ink-soft)]">
          {r.online === false ? "Waiting for roast… The page connects when `roast` is running." : "Loading…"}
        </div>
      ) : (
        <main className="mx-auto grid max-w-[1240px] gap-8 px-4 py-8 sm:px-6 lg:grid-cols-[minmax(0,1fr)_360px]">
          {hasFileView(r.loaded.kind) ? (
            <PagedFileView loaded={r.loaded} threads={threads} focusId={focusId} onFocus={setFocusId} onCreate={(a, text, picture) => setFocusId(r.createThread(a, text, picture))} offline={offline} />
          ) : (
          <article
            ref={docRef}
            className={viewClass(r.loaded.kind)}
            onMouseUp={() => requestAnimationFrame(readSelection)}
            onKeyUp={(e) => e.shiftKey && readSelection()}
            onClick={(e) => {
              const s = window.getSelection();
              if (s && !s.isCollapsed) return;
              const id = threadAt(e.clientX, e.clientY);
              if (id) setFocusId(id);
            }}
            onMouseMove={(e) => {
              const el = e.currentTarget;
              const hit = threadAt(e.clientX, e.clientY) !== null;
              el.style.cursor = hit ? "pointer" : "";
            }}
          >
            {r.model && <TextFileView kind={r.loaded.kind} model={r.model} pending={sel?.writing ? sel.anchor : null} onLines={commentOnLines} />}
          </article>
          )}
          <aside className="lg:sticky lg:top-[72px] lg:max-h-[calc(100vh-88px)] lg:overflow-y-auto lg:pb-8">
            <ThreadsPanel kind={r.loaded.kind} threads={threads} spans={spans} pending={r.view?.pending ?? new Set()} focusId={focusId} onFocus={focusFromList} actions={actions} offline={offline} />
          </aside>
        </main>
      )}

      {sel && (
        <div className="absolute z-40" style={{ top: sel.top, left: sel.left, width: sel.writing ? 320 : undefined }} onMouseUp={(e) => e.stopPropagation()}>
          {sel.writing ? (
            <div className="rounded-lg border border-[var(--line)] bg-[var(--surface)] p-3 shadow-xl">
              <blockquote className="mb-2 line-clamp-2 border-l-2 border-[var(--hl-strong)] pl-2 text-[0.78rem] italic text-[var(--ink-soft)]">{sel.anchor.quote}</blockquote>
              <CommentBox
                mode="comment"
                autoFocus
                offline={offline}
                onSend={(text) => {
                  setFocusId(r.createThread(sel.anchor, text));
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
  if (!message && r.queue.length === 0 && r.notices.length === 0) return null;

  return (
    <div className="border-t border-[var(--line)] bg-[var(--band)]">
      <div className="mx-auto flex max-w-[1240px] flex-wrap items-center gap-x-4 gap-y-1 px-4 py-1.5 text-[0.78rem] sm:px-6">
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
        {r.queue.length > 0 && (
          <button type="button" onClick={() => setShowQueue(!showQueue)} className="flex items-center gap-1 text-[var(--ink-soft)] underline decoration-dotted underline-offset-2">
            <Clock size={12} /> {r.queue.length} change{r.queue.length === 1 ? "" : "s"} queued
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
      {showQueue && r.queue.length > 0 && (
        <ol className="mx-auto max-w-[1240px] list-decimal space-y-0.5 px-4 pb-2 pl-10 text-[0.75rem] text-[var(--ink-soft)] sm:px-6 sm:pl-12">
          {r.queueLines.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ol>
      )}
    </div>
  );
}
