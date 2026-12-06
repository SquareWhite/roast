// The roast tab: the file, and its threads. Wide screens show the threads in
// a sidebar beside the file. Narrow ones show a thread in a popover by its
// passage, and the whole list in a drawer from the top bar. The page never
// scrolls by itself: only picking a thread in the list moves it. A figure in
// a markdown doc opens enlarged (FigureLightbox) to mark an area on it. When
// this tab's Submit finishes the review, FinishedScreen takes the page and the
// tab closes itself.

import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, ChevronDown, CircleAlert, Clock, MessageSquare, PlugZap, X } from "lucide-react";
import type { Anchor, Thread } from "../../src/shared/types.ts";
import { submitButton } from "./lib/submit.ts";
import { pageTitle } from "./lib/pageTitle.ts";
import { anchorFor, locate, type Span } from "./lib/anchor.ts";
import { offsetAtPoint, paintHighlights, selectionToSpan, spanToRange } from "./lib/dom.ts";
import { pickAt, pickRect, placePopover, useMedia, WIDE_QUERY, type Box, type PopoverPlace, type RectPick } from "./lib/popover.ts";
import { PagedFileView, TextFileView, fileViewSpans, hasFileView, mainWidth, ownsSpans, showsPage, viewClass, type HtmlView } from "./components/FileView.tsx";
import { ToggleGroup, ToggleGroupItem } from "./components/ui/toggle-group.tsx";
import { pageSpans } from "./lib/web.ts";
import type { Locate, Located } from "./components/PagedView.tsx";
import { locateInDiff } from "./components/DiffView.tsx";
import { CutNote, NewThreadForm, SelectionButtons } from "./components/NewThread.tsx";
import { FinishedScreen, useFinishClose } from "./components/FinishedScreen.tsx";
import { SubmitButton } from "./components/SubmitButton.tsx";
import { ThreadCard, ThreadsPanel, threadCounts, Working, type ThreadActions } from "./components/ThreadsPanel.tsx";
import { ThreadsDrawer } from "./components/ThreadsDrawer.tsx";
import { Badge } from "./components/ui/badge.tsx";
import { Button } from "./components/ui/button.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./components/ui/collapsible.tsx";
import { AnchoredPopover } from "./components/ui/popover.tsx";
import { Separator } from "./components/ui/separator.tsx";
import { Skeleton } from "./components/ui/skeleton.tsx";
import { cn } from "@/lib/utils.ts";
import { decorateFigures, FIGURE_SELECTOR, readFigure, readFigures, sameFigure, type FigureEl } from "./lib/figureDom.ts";
import { isFigureAnchor, nearestFigure, offsetAtLine, threadsOnFigures } from "./lib/figures.ts";
import { buildLayers, canCut } from "./lib/cut.ts";
import { useLinger } from "./lib/linger.ts";
import { pulseRects } from "./lib/pulse.ts";
import { useReview } from "./useReview.ts";

// Loaded on first use: most docs have no figure to open.
const FigureLightbox = lazy(() => import("./components/FigureLightbox.tsx").then((m) => ({ default: m.FigureLightbox })));

interface PendingSelection {
  anchor: Anchor;
  span: Span;
  top: number;
  left: number;
  writing: boolean;
}

/** The note box of a cut just made: its thread and first message (temporary ids at first), and where it goes. */
interface CutPop {
  threadId: string;
  messageId: string;
  top: number;
  left: number;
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
  const title = pageTitle(r.loaded);
  useEffect(() => {
    document.title = title;
  }, [title]);
  const docRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  /** Where the sticky bits at the top end: the header, and the bar under it (an HTML file's toggle, a web page's tools) while it's stuck there. */
  const stickyBottom = () => {
    const header = headerRef.current?.getBoundingClientRect().bottom ?? 0;
    const bar = document.querySelector("[data-sticky-bar]")?.getBoundingClientRect();
    return bar && bar.top <= header + 1 ? Math.max(header, bar.bottom) : header;
  };
  /** The PDF, image or web page view's thread locator. */
  const locateRef = useRef<Locate | null>(null);
  /** The web page view's: shows a thread picked in the list (opening its page first when it's on another). */
  const revealRef = useRef<((id: string) => boolean) | null>(null);
  /** An HTML file: the page itself, or its source. */
  const [htmlView, setHtmlView] = useState<HtmlView>("rendered");
  const wide = useMedia(WIDE_QUERY);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [sel, setSel] = useState<PendingSelection | null>(null);
  const [cutPop, setCutPop] = useState<CutPop | null>(null);
  /** The passage last cut: a second click on Cut (a fast double-click) doesn't cut it again. */
  const lastCut = useRef<Anchor | null>(null);
  const [pop, setPop] = useState<Pop | null>(null);
  const [place, setPlace] = useState<PopoverPlace | null>(null);
  const [drawer, setDrawer] = useState(false);
  const offline = r.online === false;
  const threads = r.view?.state.threads ?? [];
  const web = r.loaded ? showsPage(r.loaded.kind, htmlView) : false;
  const paged = r.loaded ? hasFileView(r.loaded.kind) || web : false;

  // Where each anchored thread sits in this version of the file (null: lost).
  const spans = useMemo(() => {
    if (r.loaded && ownsSpans(r.loaded.kind)) return fileViewSpans(r.loaded.kind, threads, r.loaded.diff?.files);
    // Web pages: threads on the page sort by page; an HTML file's source threads by line, below.
    const m = r.loaded?.kind === "url" || r.loaded?.kind === "html" ? pageSpans(threads) : new Map<string, Span | null>();
    if (!r.model || r.loaded?.kind === "url") return m;
    for (const t of threads) {
      if (!t.anchor || t.anchor.dom) continue;
      if (isFigureAnchor(t.anchor)) {
        // A figure thread sits on its figure, not on text: its span only orders the list.
        const at = offsetAtLine(r.model.lines, t.anchor.startLine);
        m.set(t.id, t.lost ? null : { start: at, end: at + 1 });
      } else m.set(t.id, locate(r.model, t.anchor));
    }
    return m;
  }, [r.loaded, r.model, threads]);

  // Paint: open threads, resolved ones (faint), the focused one, and the selection being commented on. Cuts strike through from the moment you cut.
  useLayoutEffect(() => {
    const root = docRef.current;
    const model = r.model;
    if (!root || !model) return;
    const range = (s: Span) => spanToRange(model, root, s.start, s.end);
    const rangeOf = (t: Thread) => {
      if (isFigureAnchor(t.anchor) || t.anchor?.dom) return null; // drawn on its figure (decorateFigures), or in the rendered page
      const s = spans.get(t.id);
      return s ? range(s) : null;
    };
    const pending = sel?.writing ? range(sel.span) : null;
    paintHighlights(buildLayers(threads, rangeOf, focusId, pending));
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
    if (threads.some((t) => t.id === id && t.anchor?.dom)) return null; // on the rendered page, not in the source
    const figureThread = threads.find((t) => t.id === id && isFigureAnchor(t.anchor));
    if (figureThread) {
      if (figureThread.lost) return null;
      const figures = readFigures(docRef.current);
      const f = figures[nearestFigure(figures, figureThread.anchor!)];
      return f ? { rects: [f.el.getBoundingClientRect()], exact: true } : null;
    }
    const root = docRef.current;
    const s = spans.get(id);
    if (!root || !r.model || !s) return null;
    const rg = spanToRange(r.model, root, s.start, s.end);
    return rg ? { rects: Array.from(rg.getClientRects()), exact: true } : null;
  };

  /** The part of the viewport a popover may use: under the sticky header (and the HTML view toggle, once it sticks), inside small gutters. */
  const bounds = (): Box => ({
    top: stickyBottom() + 4,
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
      if (!s || isFigureAnchor(t.anchor) || t.anchor?.dom) continue;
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
    const onPage = threads.find((t) => t.id === id)?.anchor?.dom;
    if (onPage && r.loaded?.kind === "html" && htmlView === "source") setHtmlView("rendered");
    if (onPage && revealRef.current) {
      // A web page: the page scrolls (or opens the thread's page first); narrow screens get the popover once it's there.
      const placed = revealRef.current(id);
      if (wide || !placed) return;
      setDrawer(false);
      setPop({ id, at: "first" });
      return;
    }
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

  // The focused passage pulses once (text views; diff rows and marked areas pulse in CSS).
  // A new thread trading its temporary id for the server's isn't a new focus.
  const pulsedRef = useRef<string | null>(null);
  useEffect(() => {
    const before = pulsedRef.current;
    pulsedRef.current = focusId;
    if (!focusId || (before && r.currentId(before) === focusId) || paged || r.loaded?.kind === "diff") return;
    const frame = requestAnimationFrame(() => {
      const l = located(focusId);
      if (l) pulseRects(l.rects);
    });
    return () => cancelAnimationFrame(frame);
    // `located` reads the latest layout.
  }, [focusId]);

  // ---- figures (markdown): a badge and an outline on those with threads; a click opens one enlarged ----

  const [figure, setFigure] = useState<FigureEl | null>(null);
  const shownFigure = useLinger(figure, 200);
  const markdown = r.loaded?.kind === "markdown";

  useLayoutEffect(() => {
    const root = docRef.current;
    if (!root || !markdown) return;
    const paint = () => decorateFigures(root, threads, focusId);
    paint();
    // Figures can come later (a diagram renders on its own time) or be drawn anew.
    let frame = 0;
    const mo = new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(paint);
    });
    mo.observe(root, { childList: true, subtree: true });
    return () => {
      mo.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [threads, focusId, markdown, r.model]);

  const openFigure = (el: Element | null) => {
    const f = el instanceof HTMLElement ? readFigure(el) : null;
    if (!f) return false;
    setSel(null);
    setPop(null);
    setDrawer(false);
    setFigure(f);
    return true;
  };

  /** A figure thread picked in the list: its figure opens, with the thread focused. */
  const openFigureOf = (id: string) => {
    const t = threads.find((x) => x.id === id);
    if (!t || !isFigureAnchor(t.anchor)) return;
    const figures = readFigures(docRef.current);
    const f = figures[nearestFigure(figures, t.anchor)];
    if (f && openFigure(f.el)) setFocusId(id);
  };

  /** The open figure's threads: those whose nearest figure it is. */
  const figureThreads = useMemo(() => {
    const open = shownFigure.value;
    if (!open) return [];
    const figures = readFigures(docRef.current);
    const index = sameFigure(figures, open);
    if (index < 0) return [];
    const on = threadsOnFigures(figures, threads);
    return threads.filter((t) => on.get(t.id) === index);
  }, [shownFigure.value, threads]);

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
    // A cut that's gone (undone here or in another tab) takes its note box with it.
    if (cutPop && follow(cutPop.threadId) === null) setCutPop(null);
  }, [r.view, focusId, pop, cutPop]);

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
    clearResolved: r.clearResolved,
  };

  /** The selection's Comment button: the box for the comment. */
  const write = () => {
    if (!sel) return;
    setSel({ ...sel, writing: true });
    window.getSelection()?.removeAllRanges();
  };

  /**
   * Cut: the cut is made now (a draft, struck through at once), then a box
   * by the passage offers its optional note. `at`: where that box goes, in
   * page pixels.
   */
  const cutNow = (anchor: Anchor, at: { top: number; left: number }) => {
    if (lastCut.current === anchor) return;
    lastCut.current = anchor;
    const ids = r.createCut(anchor);
    setSel(null);
    setPop(null);
    window.getSelection()?.removeAllRanges();
    setFocusId(ids.threadId);
    // Kept on the page, as the comment box is (popoverAt): a narrow screen never scrolls sideways.
    const left = Math.max(window.scrollX + 8, Math.min(at.left, window.scrollX + document.documentElement.clientWidth - 320 - 8));
    setCutPop({ ...ids, top: at.top, left });
  };
  const closeCutPop = useCallback(() => setCutPop(null), []);
  const cutSelection = () => sel && cutNow(sel.anchor, { top: sel.top, left: sel.left });
  /** The note goes on the cut's first message, by the id it goes by now. */
  const cutMessage = () => (cutPop ? r.currentId(cutPop.messageId) : null);

  /** A new passage or area comment: wide, the sidebar shows it; narrow, it stays in a popover by its passage. */
  const created = (id: string) => {
    setFocusId(id);
    if (!wide) setPop({ id, at: "last" });
  };

  const state = r.view?.state;
  const finished = r.outcome === "finished" || (state?.finished ?? false);
  const submit = submitButton({ state: state ?? null, queued: r.view?.submitQueued ?? false, finished, offline });
  const openCount = threads.filter((t) => t.state === "open").length;
  const panel = (onFocus: (id: string | null) => void, heading = true) =>
    r.loaded && (
      <ThreadsPanel
        kind={r.loaded.kind}
        threads={threads}
        spans={spans}
        pending={r.view?.pending ?? new Set()}
        focusId={focusId}
        onFocus={onFocus}
        actions={actions}
        offline={offline}
        heading={heading}
        onOpenFigure={markdown ? openFigureOf : undefined}
        pagePath={r.loaded.frame?.path}
      />
    );
  // The popovers keep their last content while they animate out.
  const comment = useLinger(sel);
  const cutNote = useLinger(cutPop);
  const threadPop = useLinger(!wide && pop && place && popThread && r.loaded ? { place, t: popThread, kind: r.loaded.kind } : null);

  // This tab's Submit finished the review: a moment's confirmation, then the
  // tab closes itself, or says you can close it. A new round brings the review back.
  const finishPhase = useFinishClose(r.outcome === "finished");

  // The sticky header's height: an HTML file's Rendered/Source toggle sticks just under it.
  const [headerH, setHeaderH] = useState(53);
  useEffect(() => {
    const el = headerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => setHeaderH(Math.round(el.getBoundingClientRect().height));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [finishPhase]);

  if (finishPhase) return <FinishedScreen phase={finishPhase} file={r.loaded?.displayPath} />;

  return (
    <div className="min-h-screen">
      <header ref={headerRef} className="sticky top-0 z-30 border-b border-border bg-background/88 backdrop-blur-md">
        <div className={`mx-auto flex ${mainWidth(r.loaded?.kind)} h-13 items-center gap-2.5 px-4 sm:gap-3 sm:px-6`}>
          <span className="shrink-0 font-serif text-[1.15rem] leading-none font-semibold tracking-tight text-primary"><span aria-hidden="true" className="mr-1 font-sans">🔥</span>roast</span>
          <Separator orientation="vertical" className="!h-4" />
          <span className="min-w-0 truncate font-mono text-[12.5px] text-soft-foreground" title={r.loaded?.displayPath}>
            {r.loaded?.displayPath ?? ""}
          </span>
          {state && (
            <Badge variant="secondary" className="hidden tabular-nums sm:inline-flex">
              round {state.round}
            </Badge>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {!wide && r.loaded && (
              <Button variant="outline" size="sm" data-threads-toggle aria-expanded={drawer} onClick={() => setDrawer(true)}>
                <MessageSquare className="size-3.5" />
                Threads <span className="text-muted-foreground tabular-nums">({openCount} open)</span>
              </Button>
            )}
            <SubmitButton label={submit.label} disabled={submit.disabled} hint={submit.hint} onSubmit={r.submit} />
          </div>
        </div>
        <StatusBar r={r} finished={finished} />
      </header>

      {!r.loaded ? (
        <Placeholder waiting={r.online === false} />
      ) : (
        <main className={`mx-auto grid ${mainWidth(r.loaded.kind)} gap-8 px-4 ${web ? "py-4" : "py-8"} sm:px-6 lg:grid-cols-[minmax(0,1fr)_360px]`}>
          <div className="min-w-0">
          {r.loaded.kind === "html" && !web && (
            // The source: the toggle sticks under the header, however far down you are. (Rendered, it's in the page's sticky tool bar.)
            <div className="sticky z-20 -mt-2 mb-1 bg-background/88 py-2 backdrop-blur-md" style={{ top: headerH }} data-sticky-bar>
              <HtmlViewToggle view={htmlView} onChange={setHtmlView} />
            </div>
          )}
          {paged ? (
            <PagedFileView
              stickyTop={headerH}
              lead={r.loaded.kind === "html" ? <HtmlViewToggle view={htmlView} onChange={setHtmlView} /> : undefined}
              loaded={r.loaded}
              threads={threads}
              focusId={focusId}
              onFocus={openThread}
              locate={locateRef}
              onCreate={(a, text, picture) => created(r.createThread(a, text, picture))}
              onCut={cutNow}
              onMoveMarks={r.moveMarks}
              offline={offline}
              reveal={revealRef}
              onPatches={r.patchPage}
            />
          ) : (
            <article
              ref={docRef}
              className={`${viewClass(r.loaded.kind)} mx-auto w-full lg:mx-0`}
              onMouseUp={() => requestAnimationFrame(readSelection)}
              onKeyUp={(e) => e.shiftKey && readSelection()}
              onKeyDown={(e) => {
                // Enter (or Space) on a focused figure opens it.
                if ((e.key !== "Enter" && e.key !== " ") || !markdown) return;
                const target = e.target as Element;
                if (target.matches(FIGURE_SELECTOR) && openFigure(target)) e.preventDefault();
              }}
              onClick={(e) => {
                const s = window.getSelection();
                if (s && !s.isCollapsed) return;
                if (markdown && !e.defaultPrevented && openFigure((e.target as Element).closest(FIGURE_SELECTOR))) return;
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
                  path={r.loaded.displayPath}
                  model={r.model}
                  pending={sel?.writing ? sel.anchor : null}
                  onLines={commentOnLines}
                  diffView={r.loaded.diff && { diff: r.loaded.diff, session: r.loaded.session, threads, focusId, onFocus: openThread, onSelect: offerComment }}
                />
              )}
            </article>
          )}
          </div>
          {wide && <aside className="sticky top-[72px] max-h-[calc(100vh-88px)] overflow-y-auto pr-1 pb-8 [scrollbar-width:thin]">{panel(pickFromList)}</aside>}
        </main>
      )}

      {shownFigure.value && r.loaded && (
        <Suspense fallback={null}>
          <FigureLightbox
            figure={shownFigure.value}
            open={shownFigure.open}
            onClose={() => setFigure(null)}
            loaded={r.loaded}
            threads={figureThreads}
            focusId={focusId}
            onFocus={setFocusId}
            pending={r.view?.pending ?? new Set()}
            actions={actions}
            offline={offline}
            onCreate={(a, text, picture) => setFocusId(r.createThread(a, text, picture))}
            onMoveMarks={r.moveMarks}
            wide={wide}
          />
        </Suspense>
      )}

      {!wide && r.loaded && (
        <ThreadsDrawer open={drawer} onOpenChange={setDrawer} counts={threadCounts(threads)}>
          {panel(pickFromList, false)}
        </ThreadsDrawer>
      )}

      {threadPop.value && (
        <AnchoredPopover
          data-thread-popover
          open={threadPop.open}
          dismissible
          onClose={closePop}
          at={threadPop.value.place}
          above={threadPop.value.place.above}
          style={{ width: threadPop.value.place.width }}
        >
          <div className="overflow-y-auto overscroll-contain rounded-lg" style={{ maxHeight: threadPop.value.place.maxHeight }}>
            <ThreadCard
              variant="popover"
              kind={threadPop.value.kind}
              t={threadPop.value.t}
              span={spans.get(threadPop.value.t.id)}
              pending={r.view?.pending ?? new Set()}
              focused
              onFocus={() => {}}
              actions={actions}
              offline={offline}
              onClose={closePop}
              pagePath={r.loaded?.frame?.path}
            />
          </div>
        </AnchoredPopover>
      )}

      {comment.value && (
        <AnchoredPopover
          data-comment-popover
          open={comment.open}
          at={comment.value}
          className={comment.value.writing ? "w-80 max-w-[calc(100vw-16px)] p-3" : "p-1"}
          onMouseUp={(e) => e.stopPropagation()}
        >
          {comment.value.writing ? (
            <NewThreadForm
              quote={comment.value.anchor.quote || (comment.value.anchor.path ? `${comment.value.anchor.path} (whole file)` : "")}
              offline={offline}
              onCut={canCut(comment.value.anchor) ? cutSelection : undefined}
              onSend={(text) => {
                if (!sel) return;
                created(r.createThread(sel.anchor, text));
                setSel(null);
              }}
              onCancel={() => setSel(null)}
            />
          ) : (
            <SelectionButtons onComment={write} onCut={canCut(comment.value.anchor) ? cutSelection : undefined} />
          )}
        </AnchoredPopover>
      )}

      {cutNote.value && (
        <AnchoredPopover
          data-cut-popover
          open={cutNote.open}
          dismissible
          onClose={closeCutPop}
          at={cutNote.value}
          className="w-80 max-w-[calc(100vw-16px)] p-3"
          onMouseUp={(e) => e.stopPropagation()}
        >
          <CutNote
            key={cutNote.value.messageId}
            offline={offline}
            onSave={(note) => {
              const id = cutMessage();
              if (id) r.editMessage(id, note);
            }}
            onUndo={() => {
              const id = cutMessage();
              if (id) r.deleteMessage(id);
              setFocusId(null);
              setCutPop(null);
            }}
            onClose={closeCutPop}
          />
        </AnchoredPopover>
      )}
    </div>
  );
}

/** An HTML file: the page as it renders (its scripts run), or its source, each with its own comments. */
function HtmlViewToggle({ view, onChange }: { view: HtmlView; onChange: (v: HtmlView) => void }) {
  return (
    <ToggleGroup type="single" value={view} onValueChange={(v) => v && onChange(v as HtmlView)} aria-label="Show the page" className="w-fit rounded-lg border border-border bg-card p-1" data-html-view>
      <ToggleGroupItem value="rendered" data-view="rendered" className="h-7 w-auto px-3 text-[13px]">
        Rendered
      </ToggleGroupItem>
      <ToggleGroupItem value="source" data-view="source" className="h-7 w-auto px-3 text-[13px]">
        Source
      </ToggleGroupItem>
    </ToggleGroup>
  );
}

/** Before the first state: a page-shaped placeholder, or (roast isn't running) how to bring it up. */
function Placeholder({ waiting }: { waiting: boolean }) {
  if (waiting) {
    return (
      <div className="roast-arrive mx-auto flex max-w-[44ch] flex-col items-center gap-3 px-4 py-24 text-center" role="status">
        <span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <PlugZap className="size-4.5" />
        </span>
        <Working className="text-sm font-medium">Waiting for roast…</Working>
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          The page connects when <code className="rounded bg-muted px-1 py-px font-mono text-[12px] text-soft-foreground">roast</code> is running.
        </p>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-[1240px] px-4 py-8 sm:px-6" role="status">
      <span className="sr-only">Loading…</span>
      <div className="max-w-[70ch] space-y-4">
        <Skeleton className="h-8 w-3/5" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-11/12" />
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="mt-8 h-6 w-2/5" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
      </div>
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
    <Collapsible open={showQueue && queued > 0} onOpenChange={setShowQueue} className="roast-arrive border-t border-border bg-muted/70">
      <div className={`mx-auto flex ${mainWidth(r.loaded?.kind)} min-h-8 flex-wrap items-center gap-x-4 gap-y-1 px-4 py-1 text-xs sm:px-6`} role="status">
        {message &&
          (tone === "done" ? (
            <span className="flex items-center gap-1.5 font-medium text-ok-foreground">
              <CheckCircle2 className="size-3.5" />
              {message}
            </span>
          ) : offline || r.outcome === "submitted" ? (
            <Working className="font-medium">{message}</Working>
          ) : (
            <span className="font-medium text-agent">{message}</span>
          ))}
        {offline && !finished && r.loaded && <span className="text-muted-foreground">Keep going: comments, replies and Submit wait here and go out when it's back.</span>}
        {queued > 0 && (
          <CollapsibleTrigger asChild>
            <Button variant="ghost" size="xs" className="-mx-1.5 text-soft-foreground underline decoration-dotted underline-offset-2">
              <Clock className="size-3" /> {queued} change{queued === 1 ? "" : "s"} queued
              <ChevronDown className={cn("size-3 transition-transform duration-200", showQueue && "rotate-180")} />
            </Button>
          </CollapsibleTrigger>
        )}
        {r.notices.map((n, i) => (
          <span key={i} className="roast-arrive flex items-center gap-1 text-destructive">
            <CircleAlert className="size-3.5" />
            {n}
            <Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={() => r.dismissNotice(i)} className="text-destructive hover:text-destructive">
              <X className="size-3" />
            </Button>
          </span>
        ))}
      </div>
      <CollapsibleContent open={showQueue && queued > 0}>
        <ol className={`mx-auto ${mainWidth(r.loaded?.kind)} list-decimal space-y-0.5 px-4 pb-2 pl-10 text-[11.5px] text-soft-foreground sm:px-6 sm:pl-12`}>
          {r.queueLines.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ol>
      </CollapsibleContent>
    </Collapsible>
  );
}
