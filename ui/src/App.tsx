// The roast tab: the stage, the file full screen and edge to edge (no
// header: the browser's tab shows the 🔥 and the file's name), with its
// controls floating over it as a HUD (docs/ui-layout.md). Every view's tool
// dock ends with the review's own group: Threads and Submit. The threads
// live in one Threads component: a menu from the dock's Threads button, a
// floating side panel when pinned (wide screens), a sheet on a narrow one. Unpinned, a thread shows in a popover by
// its passage. The stage never scrolls by itself: only picking a thread in
// the list (or N / Shift+N) moves it. A figure in a markdown doc opens
// enlarged (FigureLightbox) to mark an area on it. When this tab's Submit
// finishes the review, FinishedScreen takes the page and the tab closes itself.

import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CheckCircle2, ChevronDown, ChevronUp, CircleAlert, Clock, MessageSquare, MessageSquarePlus, PlugZap, X } from "lucide-react";
import type { Anchor, Thread } from "../../src/shared/types.ts";
import { submitButton } from "./lib/submit.ts";
import { pageTitle } from "./lib/pageTitle.ts";
import { anchorFor, locate, trimSpan, type Span } from "./lib/anchor.ts";
import { offsetAtPoint, paintHighlights, selectionToSpan, spanToRange } from "./lib/dom.ts";
import { pickAt, pickRect, placePopover, useMedia, WIDE_QUERY, type Box, type PopoverPlace, type RectPick } from "./lib/popover.ts";
import { dockRoom, onStageMoved, scrollStageBy, stageBox, stageContent, stageOffset, stageScroller, toStage } from "./lib/stage.ts";
import { ordered, stepOpen, tabCounts, type ThreadsTab } from "./lib/threadsModel.ts";
import { usePinned } from "./lib/threadsPin.ts";
import { isImeCompositionKey } from "./lib/submitKey.ts";
import { PagedFileView, TextFileView, fileViewSpans, hasFileView, ownsSpans, showsPage, viewClass, type HtmlView } from "./components/FileView.tsx";
import { PAGE_TOP_CLEAR, pageSpans } from "./lib/web.ts";
import type { Locate, Located } from "./lib/locate.ts";
import { DiffView, locateInDiff } from "./components/DiffView.tsx";
import { showsInline } from "./lib/diffModel.ts";
import { CutNote, NewThreadForm, SelectionButtons } from "./components/NewThread.tsx";
import { FinishedScreen, useFinishClose } from "./components/FinishedScreen.tsx";
import { SubmitButton, type SubmitButtonHandle } from "./components/SubmitButton.tsx";
import { MAC_KEYS, submitShortcut } from "./lib/submitShortcut.ts";
import { ThemeButton } from "./components/ThemeButton.tsx";
import { DockButton, DockEnd, DockLabel, DockSegments, DockSeparator, HudPill, HudSlot, Stage, ToolDock, dockItem } from "./components/hud/index.ts";
import { Tip } from "./components/ui/tooltip.tsx";
import { useFavicon } from "./lib/favicon.ts";
import { isTypingTarget } from "./lib/toolKeys.ts";
import { ThreadCard, threadCounts, Working, type ThreadActions } from "./components/threads/ThreadCard.tsx";
import { Threads } from "./components/threads/Threads.tsx";
import { PINNED_INSET, ThreadsDropdown, ThreadsPinned } from "./components/threads/ThreadsMenu.tsx";
import { ThreadsSheet } from "./components/threads/ThreadsSheet.tsx";
import { ThreadsUiContext, useThreadsUi, type ThreadsUi } from "./components/threads/ThreadsUi.tsx";
import { Button } from "./components/ui/button.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./components/ui/collapsible.tsx";
import { AnchoredPopover } from "./components/ui/popover.tsx";
import { Skeleton } from "./components/ui/skeleton.tsx";
import { cn } from "@/lib/utils.ts";
import { decorateFigures, FIGURE_SELECTOR, readFigure, readFigures, sameFigure, type FigureEl } from "./lib/figureDom.ts";
import { figureSpot, isFigureAnchor, isFigureSpot, isWholeFigureAnchor, keptFigure, nearestFigure, offsetAtLine, threadsOnFigures } from "./lib/figures.ts";
import { readView, saveView } from "./lib/viewStore.ts";
import { buildCodeModel } from "./lib/codeModel.ts";
import { MARKDOWN_SOURCE } from "./lib/highlight.ts";
import { anchorFromSource, sourceSpan } from "./lib/sourceMap.ts";
import { TextStage, type DocView, type TextTool } from "./components/text/TextStage.tsx";
import type { MarginNoting } from "./components/text/MarginCards.tsx";
import { buildLayers, canCut } from "./lib/cut.ts";
import { canThumbsUp, thumbsUpText } from "./lib/thumbs.ts";
import { useLinger } from "./lib/linger.ts";
import { pulseRects } from "./lib/pulse.ts";
import { useReview } from "./useReview.ts";
import { contentKey } from "./lib/fileModel.ts";
import { useKeepScroll } from "./lib/keepScroll.ts";
import { anchorText, captureAnchor, restoreAnchor, type ScrollTarget } from "./lib/scrollAnchor.ts";
import { loadTextZoom, onContentZoom, saveTextZoom, TEXT_ZOOM_DEFAULT, textZoomStep } from "./lib/contentZoom.ts";

// Loaded on first use: most docs have no figure to open.
const FigureLightbox = lazy(() => import("./components/FigureLightbox.tsx").then((m) => ({ default: m.FigureLightbox })));
/** The figure open in the lightbox, kept per file in sessionStorage (lib/viewStore.ts): a reload opens it again. */
const FIGURE_VIEW = "figure";
/** Longest wait after a reload for the kept figure's diagrams to draw before the nearest one (or none) will do. */
const FIGURE_BACK_MS = 8000;

interface PendingSelection {
  anchor: Anchor;
  span: Span;
  top: number;
  left: number;
  writing: boolean;
}

/** The note box of a cut (or a 👍) just made: which, its thread and first message (temporary ids at first), and where it goes. */
interface CutPop {
  kind: "cut" | "thumbs";
  threadId: string;
  messageId: string;
  top: number;
  left: number;
}

/** The thread popover (when the Threads panel isn't pinned): which thread, and which of its line boxes it sits by. */
interface Pop {
  id: string;
  at: RectPick;
}

/** Where the comment popover goes: under `rect`, near its right end, kept on the stage. In the stage's content pixels. */
function popoverAt(rect: DOMRect): { top: number; left: number } {
  const width = 320;
  const box = stageBox();
  const left = Math.max(box.left + 8, Math.min(rect.right - 40, box.right - width - 8));
  return toStage(left, rect.bottom + 8);
}

export function App() {
  const r = useReview();
  const title = pageTitle(r.loaded);
  useEffect(() => {
    document.title = title;
  }, [title]);
  const docRef = useRef<HTMLDivElement>(null);
  /** The PDF, image or web page view's thread locator. */
  const locateRef = useRef<Locate | null>(null);
  /** The web page view's: shows a thread picked in the list (opening its page first when it's on another). */
  const revealRef = useRef<((id: string) => boolean) | null>(null);
  /** An HTML file: the page itself, or its source. */
  const [htmlView, setHtmlView] = useState<HtmlView>("rendered");
  const wide = useMedia(WIDE_QUERY);
  /** The Threads component pinned as a side panel (remembered); it can only pin on a wide screen. */
  const [pinned, setPinned] = usePinned();
  /** The pinned panel, put away for now with the dock's Threads button (not remembered). */
  const [panelHidden, setPanelHidden] = useState(false);
  /** The panel shows a thread you pick on the page; otherwise a popover by its passage does. */
  const sidebar = wide && pinned && !panelHidden;
  const [focusId, setFocusId] = useState<string | null>(null);
  const [sel, setSel] = useState<PendingSelection | null>(null);
  const [cutPop, setCutPop] = useState<CutPop | null>(null);
  /** The passage last cut or 👍'd: a second click on Cut or 👍 (a fast double-click) doesn't make it again. */
  const lastCut = useRef<Anchor | null>(null);
  const [pop, setPop] = useState<Pop | null>(null);
  const [place, setPlace] = useState<PopoverPlace | null>(null);
  /** The Threads menu (wide, unpinned) or sheet (narrow) is open. */
  const [threadsOpen, setThreadsOpen] = useState(false);
  const [threadsTab, setThreadsTab] = useState<ThreadsTab>("open");
  /** Goes up to open the whole-file comment box in the Threads component. */
  const [writeWhole, setWriteWhole] = useState(0);
  /** Text views: the dock's tool (Cut in code only), and a markdown doc shown rendered or as its source. */
  const [textTool, setTextTool] = useState<TextTool>("text");
  const [docView, setDocView] = useState<DocView>("rendered");
  /** An image review: the picture's own size, for the Threads header and the Threads button's tooltip. */
  const [imageSize, setImageSize] = useState<{ w: number; h: number } | null>(null);
  /** Text views: the threads shown as margin cards now (TextStage); a click on their passage opens the card, not a popover. */
  const marginIds = useRef<ReadonlySet<string>>(new Set());
  /** Margin cards are on (a new comment gets a card, not a popover). */
  const [marginOn, setMarginOn] = useState(false);
  const onCards = useCallback((ids: ReadonlySet<string> | null) => {
    marginIds.current = ids ?? new Set();
    setMarginOn(ids !== null);
  }, []);
  const offline = r.online === false;
  const threads = r.view?.state.threads ?? [];
  const web = r.loaded ? showsPage(r.loaded.kind, htmlView) : false;
  const paged = r.loaded ? hasFileView(r.loaded.kind) || web : false;
  /** The view fills the stage and moves itself: a web page, an image (pan and zoom). */
  const fills = web || r.loaded?.kind === "image";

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

  // A markdown doc's Source view: the raw text as code, its threads mapped onto it (lib/sourceMap.ts).
  const sourceModel = useMemo(
    () => (r.loaded?.kind === "markdown" && docView === "source" ? buildCodeModel(r.loaded.text, MARKDOWN_SOURCE) : null),
    [r.loaded, docView],
  );
  /** The model the article draws (the doc, or its source), and where each thread sits in it. */
  const viewModel = sourceModel ?? r.model;
  const viewSpans = useMemo(() => {
    if (!sourceModel || !r.model) return spans;
    const m = new Map<string, Span | null>();
    for (const t of threads) if (t.anchor && !t.anchor.dom) m.set(t.id, sourceSpan(r.model, sourceModel, t.anchor, spans.get(t.id)));
    return m;
  }, [sourceModel, r.model, threads, spans]);
  /** An anchor from a span of the drawn model: the doc's own, or (Source view) mapped back to the rendered text. */
  const anchorAt = (start: number, end: number): Anchor | null => {
    if (sourceModel && r.model) return anchorFromSource(r.model, sourceModel, start, end);
    return viewModel ? anchorFor(viewModel, start, end) : null;
  };

  // ---- the reader's place: kept across a new version of the file (live reload), the next `roast` and a reload of the tab (lib/keepScroll.ts) ----
  const keepKind = r.loaded?.kind;
  /** Text views keep a line (a markdown doc's rendered and source views share it); a diff a file's line; a PDF a page. Web pages and images keep their own. */
  const keepWhat =
    keepKind === "diff" ? "diff" : keepKind === "pdf" ? "pdf" : keepKind === "markdown" || keepKind === "code" || (keepKind === "html" && htmlView === "source") ? "text" : null;
  const keepTarget: ScrollTarget =
    keepWhat === "diff"
      ? {
          elements: () => [...document.querySelectorAll<HTMLElement>(".diff-review section[data-diff-path] > header, .diff-review .diff-row")],
          describe: (el) => ({
            group: el.closest<HTMLElement>("section[data-diff-path]")?.dataset.diffPath ?? "",
            line: Number(el.dataset.new ?? el.dataset.old ?? 0) || 0,
            text: el.tagName === "HEADER" ? "" : anchorText(el.querySelector(".code-text")?.textContent ?? ""),
          }),
        }
      : keepWhat === "pdf"
        ? {
            elements: () => [...document.querySelectorAll<HTMLElement>(".roast-page[data-page]")],
            describe: (el) => ({ group: "", line: Number(el.dataset.page) || 0, text: "" }),
          }
        : sourceModel || keepKind !== "markdown"
          ? {
              elements: () => [...(docRef.current?.querySelectorAll<HTMLElement>(".code-view [data-row]") ?? [])],
              describe: (el) => ({ group: "", line: Number(el.dataset.row) || 0, text: anchorText(el.querySelector(".code-text")?.textContent ?? "") }),
            }
          : {
              elements: () => [...(docRef.current?.querySelectorAll<HTMLElement>("[data-block]") ?? [])],
              describe: (el) => ({ group: "", line: viewModel?.blocks[Number(el.dataset.block)]?.startLine ?? 0, text: anchorText(el.textContent ?? "") }),
            };
  useKeepScroll({
    what: keepWhat,
    file: r.file,
    contentKey: r.loaded ? `${contentKey(r.loaded)}:${docView}:${htmlView}` : "",
    target: keepTarget,
  });

  // ---- text views' zoom: ⌘ = / ⌘ − / ⌘ 0 (Ctrl off a Mac) scale the type, not the browser's page (lib/contentZoom.ts) ----
  // Markdown, code, plain text, an HTML file's source and a diff: one level for them all, kept per browser. The
  // reader's place stays (the first item at the stage's top, as keepScroll notes it); highlights are ranges, and the
  // margin cards and a popover by a passage are measured again. A PDF and an image zoom themselves.
  const [textZoom, setTextZoom] = useState(loadTextZoom);
  const textZoomRef = useRef(textZoom);
  const keepTargetRef = useRef(keepTarget);
  keepTargetRef.current = keepTarget;
  /** The level, shown a moment after a change (a pill over the dock). */
  const [zoomShown, setZoomShown] = useState<number | null>(null);
  useLayoutEffect(() => {
    document.documentElement.style.setProperty("--text-zoom", String(textZoom));
  }, [textZoom]);
  const textZooms = !!r.loaded && !paged;
  useEffect(() => {
    if (!textZooms) return;
    let timer = 0;
    const off = onContentZoom((a) => {
      const now = textZoomRef.current;
      const next = a === "reset" ? TEXT_ZOOM_DEFAULT : textZoomStep(now, a === "in" ? 1 : -1);
      window.clearTimeout(timer);
      setZoomShown(next);
      timer = window.setTimeout(() => setZoomShown(null), 900);
      if (next === now) return;
      const s = stageScroller();
      const place = s ? captureAnchor(s, keepTargetRef.current) : null;
      // Applied now, not on the next render, so the place is put back on the new layout before it's painted.
      document.documentElement.style.setProperty("--text-zoom", String(next));
      if (s && place) restoreAnchor(s, keepTargetRef.current, { ...place, offset: (place.offset * next) / now });
      textZoomRef.current = next;
      setTextZoom(next);
      saveTextZoom(next);
      window.dispatchEvent(new Event("roast-layout"));
    });
    return () => {
      off();
      window.clearTimeout(timer);
    };
  }, [textZooms]);

  // Paint: open threads, resolved ones (faint), the focused one, and the selection being commented on. Cuts strike through from the moment you cut.
  useLayoutEffect(() => {
    const root = docRef.current;
    const model = viewModel;
    if (!root || !model) return;
    const range = (s: Span) => spanToRange(model, root, s.start, s.end);
    const rangeOf = (t: Thread) => {
      if ((isFigureAnchor(t.anchor) && !sourceModel) || t.anchor?.dom) return null; // drawn on its figure (decorateFigures), or in the rendered page
      const s = viewSpans.get(t.id);
      return s ? range(s) : null;
    };
    const pending = sel?.writing ? range(sel.span) : null;
    paintHighlights(buildLayers(threads, rangeOf, focusId, pending));
  }, [viewModel, sourceModel, threads, viewSpans, focusId, sel]);

  // A new version of the file while you write a comment (live reload): the box stays, with what you typed,
  // and its passage is found again in the new text, as a thread's is (when it's gone, the comment goes to Lost once sent).
  const selModel = useRef(viewModel);
  useLayoutEffect(() => {
    if (selModel.current === viewModel) return;
    selModel.current = viewModel;
    const root = docRef.current;
    if (!sel || !viewModel || !r.model || !root || sel.anchor.figure || sel.anchor.dom || r.loaded?.kind === "diff") return;
    const at = locate(r.model, sel.anchor);
    const span = at && sourceModel ? sourceSpan(r.model, sourceModel, sel.anchor, at) : at;
    if (!at || !span) {
      setSel({ ...sel, span: { start: 0, end: 0 } });
      return;
    }
    const anchor = anchorFor(r.model, at.start, at.end) ?? sel.anchor;
    const rects = spanToRange(viewModel, root, span.start, span.end)?.getClientRects();
    const last = rects?.[rects.length - 1];
    setSel({ ...sel, anchor, span, ...(last ? popoverAt(last) : {}) });
    // Only when the drawn model changes.
  }, [viewModel]);

  // A selection in the doc offers a Comment button.
  const readSelection = () => {
    const root = docRef.current;
    const model = viewModel;
    if (!root || !model) return;
    const got = selectionToSpan(model, root);
    if (!got) return;
    const anchor = anchorAt(got.start, got.end);
    if (!anchor) return;
    const rects = got.range.getClientRects();
    const last = rects[rects.length - 1] ?? got.range.getBoundingClientRect();
    // The Cut tool (code) cuts the selection at once.
    if (textTool === "cut" && canCut(anchor)) return cutNow(anchor, popoverAt(last));
    const span = sourceModel ? (trimSpan(model, got.start, got.end) ?? { start: got.start, end: got.end }) : { start: (anchor.hint as Span).start, end: (anchor.hint as Span).end };
    setSel({ anchor, span, ...popoverAt(last), writing: false });
  };

  // Code: lines picked in the gutter open the comment box straight away (the Cut tool, in code, cuts them).
  const linesPicked = (picked: Anchor, at: DOMRect) => {
    const hint = picked.hint as Span | undefined; // diffs have none
    const anchor = sourceModel && hint ? anchorAt(hint.start, hint.end) : picked;
    if (!anchor) return;
    if (textTool === "cut" && r.loaded?.kind !== "diff" && canCut(anchor)) return cutNow(anchor, popoverAt(at));
    setSel({ anchor, span: { start: hint?.start ?? 0, end: hint?.end ?? 0 }, ...popoverAt(at), writing: true });
  };
  const linesPickedRef = useRef(linesPicked);
  linesPickedRef.current = linesPicked;
  /** Stable, so the code and diff views don't draw again for it. */
  const commentOnLines = useCallback((picked: Anchor, at: DOMRect) => linesPickedRef.current(picked, at), []);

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
    const figureThread = sourceModel ? undefined : threads.find((t) => t.id === id && isFigureAnchor(t.anchor));
    if (figureThread) {
      if (figureThread.lost) return null;
      const figures = readFigures(docRef.current);
      const f = figures[nearestFigure(figures, figureThread.anchor!)];
      return f ? { rects: [f.el.getBoundingClientRect()], exact: true } : null;
    }
    const root = docRef.current;
    const s = viewSpans.get(id);
    if (!root || !viewModel || !s) return null;
    const rg = spanToRange(viewModel, root, s.start, s.end);
    return rg ? { rects: Array.from(rg.getClientRects()), exact: true } : null;
  };

  /** The part of the viewport a popover may use: the stage, inside small gutters. */
  const bounds = (): Box => {
    const b = stageBox();
    return { top: b.top + 8, left: b.left + 8, right: b.right - 8, bottom: b.bottom - 8 };
  };

  // Clicking a highlight focuses its thread (resolved ones too: they stay faint on the page).
  const threadAt = (x: number, y: number): string | null => {
    const root = docRef.current;
    if (!root || !viewModel) return null;
    const at = offsetAtPoint(viewModel, root, x, y);
    if (at === null) return null;
    let best: string | null = null;
    let bestLen = Infinity;
    for (const t of threads) {
      const s = viewSpans.get(t.id);
      if (!s || (isFigureAnchor(t.anchor) && !sourceModel) || t.anchor?.dom) continue;
      if (at >= s.start && at < s.end && s.end - s.start < bestLen) {
        best = t.id;
        bestLen = s.end - s.start;
      }
    }
    return best;
  };

  /**
   * A click on a thread's highlight or marked area. Pinned: the side panel
   * shows the thread. Otherwise a popover by the passage does. Neither moves the stage.
   */
  const openThread = (id: string | null, point?: { x: number; y: number }) => {
    setFocusId(id);
    if (!id || sidebar || marginIds.current.has(id)) return; // pinned: the panel shows it; a margin card: it opens
    const l = located(id);
    setPop({ id, at: l && point ? pickAt(l.rects, point.x, point.y) : "first" });
  };

  /** Scrolls the stage to a thread's passage when it's out of view. Only for a thread you picked in the list. */
  const reveal = (id: string, smooth: boolean): boolean => {
    const l = located(id);
    const box = l ? pickRect(l.rects, "first") : null;
    if (!box) return false;
    const b = stageBox();
    // The tool dock floats at the bottom: keep clear of it.
    if (box.top < b.top + 16 || box.bottom > b.bottom - dockRoom() - 8) scrollStageBy(box.top - b.top - (b.bottom - b.top) / 3, smooth);
    return true;
  };

  /** A thread picked in the Threads list (or by N): the stage goes to its passage (you asked), and unpinned its popover opens. */
  const pickFromList = (id: string | null) => {
    setFocusId(id);
    if (!id) return;
    const onPage = threads.find((t) => t.id === id)?.anchor?.dom;
    if (onPage && r.loaded?.kind === "html" && htmlView === "source") setHtmlView("rendered");
    if ((onPage || r.loaded?.kind === "image") && revealRef.current) {
      // A web page: the page scrolls (or opens the thread's page first); an image pans to the area. Unpinned, the popover once it's there.
      const placed = revealRef.current(id);
      if (sidebar || !placed) return;
      setThreadsOpen(false);
      setPop({ id, at: "first" });
      return;
    }
    if (sidebar) {
      reveal(id, true);
      return;
    }
    if (marginIds.current.has(id)) {
      // Its margin card opens by its passage.
      setThreadsOpen(false);
      reveal(id, true);
      return;
    }
    // Whole-file and lost threads have no passage: they stay in the menu, open in place.
    if (!reveal(id, false)) return;
    setThreadsOpen(false);
    // A diff shows its thread as a card under its lines: no popover (a changed thread has none: it gets one).
    if (r.loaded?.kind === "diff" && showsInline(threads.find((t) => t.id === id))) return;
    setPop({ id, at: "first" });
  };

  /** N / Shift+N, or a dock's arrows: the next or previous open thread, in the list's order. */
  const stepThread = (dir: 1 | -1) => {
    const id = stepOpen(ordered(threads, spans), focusId, dir);
    if (id) pickFromList(id);
  };
  const stepRef = useRef(stepThread);
  stepRef.current = stepThread;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.repeat || isImeCompositionKey(e)) return;
      const isN = /^n$/i.test(e.key) || (e.key.length === 1 && /\p{L}/u.test(e.key) && e.code === "KeyN");
      if (!isN) return;
      const target = (e.composedPath()[0] ?? e.target) as EventTarget | null;
      if (target instanceof Element && (isTypingTarget(target as HTMLElement) || target.closest('[role="alertdialog"],[data-figure-lightbox]'))) return;
      e.preventDefault();
      stepRef.current(e.shiftKey ? -1 : 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ⌘↵ (Ctrl+Enter off a Mac): Submit, from anywhere in the tab, the figure
  // too (a key from the framed page comes through WebView). A comment box
  // with text saved it a moment ago (CommentBox), so it counts. Not over a
  // confirm dialog. Nothing to send: the button shakes and says why.
  const submitRef = useRef<SubmitButtonHandle>(null);
  const trySubmitRef = useRef(r.trySubmit);
  trySubmitRef.current = r.trySubmit;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = (e.composedPath()[0] ?? e.target) as EventTarget | null;
      if (target instanceof Element && target.closest('[role="alertdialog"]')) return;
      const did = submitShortcut(e, MAC_KEYS, () => trySubmitRef.current());
      if (!did) return;
      e.preventDefault();
      if (did === "submitted") submitRef.current?.ring();
      else submitRef.current?.refuse();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const readSelectionRef = useRef(readSelection);
  readSelectionRef.current = readSelection;

  const closePop = useCallback(() => {
    setPop(null);
    setFocusId(null);
  }, []);

  // The popover goes by its passage, below or above it, and moves with the stage.
  useLayoutEffect(() => {
    if (!pop || sidebar) {
      setPlace(null);
      return;
    }
    let frame = 0;
    let tries = 0;
    const run = () => {
      const l = located(pop.id);
      const box = l ? pickRect(l.rects, pop.at) : null;
      if (box) setPlace(placePopover(box, bounds(), stageOffset().x, stageOffset().y));
      // A PDF page's text may not be laid out yet: try again for a second.
      if ((!l || !l.exact) && ++tries < 60) frame = requestAnimationFrame(run);
    };
    run();
    const onResize = () => run();
    window.addEventListener("resize", onResize);
    // A view that zoomed (a PDF) moved the passage within the stage.
    window.addEventListener("roast-layout", onResize);
    // A fill view panned or zoomed (the image): the passage moved without a scroll.
    const offMoved = onStageMoved(onResize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("roast-layout", onResize);
      offMoved();
    };
    // `located` and `bounds` read the latest layout; spans change when threads move.
  }, [pop, sidebar, spans]);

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
  /** Rendered or Source: what you were writing or had open by a passage goes (it was on the other view). */
  const changeDocView = (v: DocView) => {
    setSel(null);
    setPop(null);
    setCutPop(null);
    setDocView(v);
  };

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
    setThreadsOpen(false);
    setFigure(f);
    saveView(FIGURE_VIEW, figureSpot(f), r.file);
    return true;
  };
  const closeFigure = () => {
    setFigure(null);
    saveView(FIGURE_VIEW, null, r.file);
  };

  // The figure open when the tab reloaded opens again (kept per file in viewStore.ts): the one with
  // the same lines, else the nearest of its kind once every diagram has drawn. None: the doc, as it was.
  const figureBackFor = useRef<string | null>(null);
  const figureBackReady = markdown && !sourceModel && !!r.model && !!r.file;
  useEffect(() => {
    const root = docRef.current;
    const file = r.file;
    if (!root || !figureBackReady || !file || figureBackFor.current === file) return;
    figureBackFor.current = file;
    const kept = readView(FIGURE_VIEW, file);
    if (!isFigureSpot(kept)) return;
    let frame = 0;
    const started = performance.now();
    const tryOpen = () => {
      frame = 0;
      const figures = readFigures(root);
      const late = performance.now() - started > FIGURE_BACK_MS;
      const settled = late || !root.querySelector(".doc-figure-diagram[data-loading]");
      const i = keptFigure(figures, kept, settled);
      if (i >= 0 && openFigure(figures[i]!.el)) return stop();
      if (settled) {
        saveView(FIGURE_VIEW, null, file);
        stop();
      }
    };
    const later = () => {
      if (!frame) frame = requestAnimationFrame(tryOpen);
    };
    // Diagrams draw late (the mermaid runtime loads first); the timer gives up on one that never does.
    const mo = new MutationObserver(later);
    mo.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-figure-kind", "data-loading"] });
    const timer = window.setTimeout(later, FIGURE_BACK_MS + 50);
    function stop() {
      mo.disconnect();
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
    }
    tryOpen();
    return stop;
    // Once per file, when its rendered doc is there (a newer version of it, cached then fetched, doesn't start
    // again: the watch carries on); `openFigure` only sets state.
  }, [figureBackReady, r.file]);

  /** A figure thread picked in the list: its figure opens, with the thread focused. */
  const openFigureOf = (id: string) => {
    const t = threads.find((x) => x.id === id);
    if (!t || !isFigureAnchor(t.anchor)) return;
    const figures = readFigures(docRef.current);
    const f = figures[nearestFigure(figures, t.anchor)];
    if (f && openFigure(f.el)) setFocusId(id);
  };

  /** A card picked in the Threads list: a comment on a whole figure opens its figure; anything else goes to its passage. */
  const pickFromMenu = (id: string | null) => {
    const t = id ? threads.find((x) => x.id === id) : undefined;
    if (id && markdown && !sourceModel && t && !t.lost && isWholeFigureAnchor(t.anchor)) {
      openFigureOf(id);
      return;
    }
    pickFromList(id);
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

  // Pinned (or wide again with the panel pinned): the side panel takes over from the popover and the menu.
  useEffect(() => {
    if (!sidebar) return;
    setPop(null);
    setThreadsOpen(false);
  }, [sidebar]);
  // The menu and the sheet are different things: crossing the width closes either.
  useEffect(() => setThreadsOpen(false), [wide]);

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
   * by the passage offers its optional note; with margin cards on, the cut's
   * card does instead (`noting`). `at`: where that box goes, in the stage's
   * content pixels (lib/stage.ts).
   */
  const cutNow = (anchor: Anchor, at: { top: number; left: number }) => quickNow("cut", anchor, at);
  /** 👍: works as Cut does. The 👍 is a draft comment at once; its optional note goes after the 👍. */
  const thumbsUpNow = (anchor: Anchor, at: { top: number; left: number }) => quickNow("thumbs", anchor, at);
  const quickNow = (kind: CutPop["kind"], anchor: Anchor, at: { top: number; left: number }) => {
    if (lastCut.current === anchor) return;
    lastCut.current = anchor;
    const ids = kind === "cut" ? r.createCut(anchor) : r.createThumbsUp(anchor);
    setSel(null);
    setPop(null);
    window.getSelection()?.removeAllRanges();
    setFocusId(ids.threadId);
    // Kept on the stage, as the comment box is (popoverAt): a narrow screen never scrolls sideways.
    const width = stageContent()?.clientWidth ?? document.documentElement.clientWidth;
    const left = Math.max(8, Math.min(at.left, width - 320 - 8));
    setCutPop({ kind, ...ids, top: at.top, left });
  };
  const closeCutPop = useCallback(() => setCutPop(null), []);
  const cutSelection = () => sel && cutNow(sel.anchor, { top: sel.top, left: sel.left });
  const thumbsUpSelection = () => sel && thumbsUpNow(sel.anchor, { top: sel.top, left: sel.left });
  /** The note goes on the cut's (or the 👍's) first message, by the id it goes by now. */
  const cutMessage = () => (cutPop ? r.currentId(cutPop.messageId) : null);
  const saveCutNote = (note: string) => {
    const id = cutMessage();
    if (id) r.editMessage(id, cutPop?.kind === "thumbs" ? thumbsUpText(note) : note);
  };
  const undoCut = () => {
    const id = cutMessage();
    if (id) r.deleteMessage(id);
    setFocusId(null);
    setCutPop(null);
  };
  /** Margin cards on: the cut's card asks for the note, not a popover. Done (saved or skipped), the card folds. */
  const noting: MarginNoting | null =
    marginOn && cutPop
      ? {
          kind: cutPop.kind,
          threadId: r.currentId(cutPop.threadId),
          madeAs: cutPop.threadId,
          onSave: saveCutNote,
          onUndo: undoCut,
          onDone: () => {
            setFocusId(null);
            setCutPop(null);
          },
        }
      : null;
  // Another thread picked, or the card folded (its X, Escape, a click on the stage): the note isn't asked for any more.
  useEffect(() => {
    if (marginOn && cutPop && (focusId === null || r.currentId(focusId) !== r.currentId(cutPop.threadId))) setCutPop(null);
  }, [marginOn, cutPop, focusId]);

  /** A new passage or area comment: pinned, the side panel shows it; else it stays in a popover by its passage. */
  const created = (id: string) => {
    setFocusId(id);
    if (!sidebar && !marginOn && r.loaded?.kind !== "diff") setPop({ id, at: "last" }); // a diff's new thread shows as a card under its lines
  };

  const state = r.view?.state;
  const finished = r.outcome === "finished" || (state?.finished ?? false);
  const submit = submitButton({ state: state ?? null, queued: r.view?.submitQueued ?? false, finished, offline });
  const openCount = threads.filter((t) => t.state === "open").length;
  const kind = r.loaded?.kind;

  /** Pin (from the menu) or unpin (from the panel). Pinning shows the panel. */
  const pin = (next: boolean) => {
    setPinned(next);
    setPanelHidden(false);
    setThreadsOpen(false);
  };
  /** Shows the Threads component wherever it lives now. */
  const showThreads = () => {
    if (wide && pinned) setPanelHidden(false);
    else setThreadsOpen(true);
  };
  const threadsUi: ThreadsUi = {
    open: showThreads,
    writeWhole: () => {
      setWriteWhole((n) => n + 1);
      showThreads();
    },
    step: stepThread,
    openCount,
  };

  const threadsList = (variant: "menu" | "panel" | "sheet") =>
    r.loaded && (
      <Threads
        kind={r.loaded.kind}
        threads={threads}
        spans={spans}
        pending={r.view?.pending ?? new Set()}
        focusId={focusId}
        onPick={pickFromMenu}
        actions={actions}
        offline={offline}
        round={state?.round}
        variant={variant}
        tab={threadsTab}
        onTabChange={setThreadsTab}
        pinned={pinned}
        onPinnedChange={wide ? pin : undefined}
        writeWhole={writeWhole}
        onOpenFigure={markdown ? openFigureOf : undefined}
        pagePath={r.loaded.frame?.path}
        about={about}
      />
    );
  // The popovers keep their last content while they animate out.
  const comment = useLinger(sel);
  const cutNote = useLinger(marginOn ? null : cutPop);
  const threadPop = useLinger(!sidebar && pop && place && popThread && r.loaded ? { place, t: popThread, kind: r.loaded.kind } : null);

  // This tab's Submit finished the review: a moment's confirmation, then the
  // tab closes itself, or says you can close it. A new round brings the review back.
  const finishPhase = useFinishClose(r.outcome === "finished");

  // The tab's icon: the 🔥, with a dot while drafts wait for Submit.
  const drafts = threads.reduce((n, th) => n + th.messages.filter((m) => m.status === "draft").length, 0);
  useFavicon(drafts > 0 && !finished);

  if (finishPhase) return <FinishedScreen phase={finishPhase} file={r.loaded?.displayPath} />;

  /** What the review is, for the Threads header: the file, a diff's label or the app's address, and an image's size. */
  const about = r.loaded && (
    <>
      <span className="min-w-0 truncate font-mono" title={reviewName(r.loaded)}>
        {reviewName(r.loaded)}
      </span>
      {r.loaded.kind === "image" && imageSize && (
        <span data-image-size className="shrink-0 font-mono tabular-nums">
          {imageSize.w} × {imageSize.h}
        </span>
      )}
    </>
  );
  // The Open tab's count: open threads the agent has seen (a thread that's all drafts is under Drafts).
  const openShown = tabCounts(threads).open;
  const threadsTip = `Threads · ${openShown} open${state ? ` · round ${state.round}` : ""}${r.loaded?.kind === "image" && imageSize ? ` · ${imageSize.w} × ${imageSize.h}` : ""}`;
  /** The pinned panel is on screen: the Threads button shows pressed. */
  const panelShown = wide && pinned && !panelHidden;
  const threadsButton = (
    <button
      type="button"
      data-threads-toggle
      aria-label={`Threads, ${openShown} open`}
      aria-expanded={wide && pinned ? !panelHidden : threadsOpen}
      onClick={wide && !pinned ? undefined : () => (wide ? setPanelHidden((h) => !h) : setThreadsOpen(true))}
      className={cn(dockItem, "px-2.5 tabular-nums", panelShown && "bg-dock-on text-dock-on-foreground")}
    >
      <MessageSquare />
      <span data-threads-count>{openShown}</span>
    </button>
  );
  /** What a whole-file comment is on, in the dock's words. */
  const whole = kind === "markdown" ? "doc" : kind === "image" ? "image" : kind === "diff" ? "change" : kind === "url" ? "app" : "file";
  /**
   * The end of every view's tool dock: Comment (a comment on the whole file:
   * its box opens in the Threads list), then the review's own group: the
   * theme (System, Light, Dark), Threads and Submit, one height (36 px). They keep together, at the right end of
   * the dock's last row when it's on rows (a phone; lib/dockFit.ts).
   */
  const dockEnd = r.loaded && (
    <span data-dock-end className="flex shrink-0 items-center gap-0.5">
      <DockSeparator />
      <Tip label={`Comment on the whole ${whole}`}>
        <button type="button" aria-label={`Comment on the whole ${whole}`} data-dock-comment onClick={threadsUi.writeWhole} className={cn(dockItem, "px-2.5")}>
          <MessageSquarePlus />
          <DockLabel>Comment</DockLabel>
        </button>
      </Tip>
      <DockSeparator />
      <span data-dock-actions className="flex shrink-0 items-center gap-0.5">
        <ThemeButton />
      {wide && !pinned ? (
        <ThreadsDropdown open={threadsOpen} onOpenChange={setThreadsOpen} trigger={threadsButton} tip={threadsTip}>
          {threadsList("menu")}
        </ThreadsDropdown>
      ) : (
        <Tip label={threadsTip}>{threadsButton}</Tip>
      )}
      <SubmitButton ref={submitRef} label={submit.label} disabled={submit.disabled} hint={submit.hint} onSubmit={r.submit} className="ml-1 h-9 rounded-[10px]" tipSide="top" />
      </span>
    </span>
  );

  /** The agent is working, changes wait in the queue, a notice: a pill over the dock (the header's status line, before). */
  const status = (
    <>
      {/* A text view's zoom, a moment after ⌘ = / ⌘ − / ⌘ 0. */}
      {zoomShown !== null && textZooms && (
        <HudPill data-zoom-pill role="status" aria-live="polite" className="pointer-events-none mx-1 px-3 font-medium tabular-nums">
          {Math.round(zoomShown * 100)}%
        </HudPill>
      )}
      <StatusPill r={r} finished={finished} />
    </>
  );

  const htmlToggle = kind === "html" ? <HtmlViewToggle view={htmlView} onChange={setHtmlView} /> : undefined;
  /** Markdown, code and an HTML file's source: TextStage lays them out (a diff keeps its own layout). */
  const textView = !!r.loaded && !paged && r.loaded.kind !== "diff";

  const article = r.loaded && (
    <article
      ref={docRef}
      className={`${viewClass(sourceModel ? "code" : r.loaded.kind)} mx-auto w-full`}
      data-text-tool={textTool}
      onMouseUp={() => requestAnimationFrame(() => readSelectionRef.current())}
      onKeyUp={(e) => e.shiftKey && readSelectionRef.current()}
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
      {viewModel && (
        <TextFileView
          kind={sourceModel ? "code" : r.loaded.kind}
          path={r.loaded.displayPath}
          model={viewModel}
          pending={sel?.writing ? sel.anchor : null}
          onLines={commentOnLines}
        />
      )}
    </article>
  );

  return (
    <ThreadsUiContext.Provider value={threadsUi}>
    <div className="flex h-dvh flex-col overflow-hidden">

      {!r.loaded ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <Placeholder waiting={r.online === false} />
          {status && <div className="fixed inset-x-3 bottom-5 flex justify-center">{status}</div>}
        </div>
      ) : (
        <DockEnd value={dockEnd}>
        <Stage
          mode={fills ? "fill" : "scroll"}
          insetRight={sidebar ? PINNED_INSET : 0}
          overlay={sidebar && <ThreadsPinned top={web ? PAGE_TOP_CLEAR : undefined}>{threadsList("panel")}</ThreadsPinned>}
          status={status}
        >
          {fills ? (
            <PagedFileView
              lead={htmlToggle}
              loaded={r.loaded}
              threads={threads}
              focusId={focusId}
              onFocus={openThread}
              locate={locateRef}
              onCreate={(a, text, picture) => created(r.createThread(a, text, picture))}
              onCut={cutNow}
              onThumbsUp={thumbsUpNow}
              onMoveMarks={r.moveMarks}
              offline={offline}
              reveal={revealRef}
              onPatches={r.patchPage}
              onImageSize={setImageSize}
            />
          ) : kind === "diff" && r.loaded.diff ? (
            // A diff: full width, its own dock and Files panel, threads as cards under their lines (docs/ui-layout.md).
            <DiffView
              diff={r.loaded.diff}
              session={r.loaded.session}
              threads={threads}
              focusId={focusId}
              onFocus={(id) => setFocusId(id)}
              pending={sel?.writing ? sel.anchor : null}
              onLines={commentOnLines}
              onSelect={offerComment}
              actions={actions}
              pendingIds={r.view?.pending ?? new Set()}
              offline={offline}
            />
          ) : paged ? (
            // A PDF fills the stage's width with its own backdrop and gutters (pdf/PdfView.tsx).
            <div>
              <PagedFileView
                loaded={r.loaded}
                threads={threads}
                focusId={focusId}
                onFocus={openThread}
                locate={locateRef}
                onCreate={(a, text, picture) => created(r.createThread(a, text, picture))}
                onCut={cutNow}
                onThumbsUp={thumbsUpNow}
                onMoveMarks={r.moveMarks}
                offline={offline}
              />
            </div>
          ) : textView ? (
            <TextStage
              kind={r.loaded.kind}
              docModel={markdown ? r.model : null}
              docView={docView}
              onDocView={markdown ? changeDocView : undefined}
              tool={textTool}
              onTool={setTextTool}
              threads={threads}
              spans={spans}
              pending={r.view?.pending ?? new Set()}
              focusId={focusId}
              onFocus={setFocusId}
              actions={actions}
              offline={offline}
              located={located}
              pinned={sidebar}
              onCards={onCards}
              noting={noting}
              dockExtra={htmlToggle}
            >
              {article}
            </TextStage>
          ) : (
            <div className="mx-auto max-w-[1040px] px-4 pt-8 pb-28 sm:px-6">
              <HudSlot at="bottom-center">
                <ReviewDock>{htmlToggle}</ReviewDock>
              </HudSlot>
              {article}
            </div>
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
                  onThumbsUp={canThumbsUp(comment.value.anchor) ? thumbsUpSelection : undefined}
                  onCut={canCut(comment.value.anchor) ? cutSelection : undefined}
                  onSend={(text) => {
                    if (!sel) return;
                    created(r.createThread(sel.anchor, text));
                    setSel(null);
                  }}
                  onCancel={() => setSel(null)}
                />
              ) : (
                <SelectionButtons
                  onComment={write}
                  onThumbsUp={canThumbsUp(comment.value.anchor) ? thumbsUpSelection : undefined}
                  onCut={canCut(comment.value.anchor) ? cutSelection : undefined}
                />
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
                kind={cutNote.value.kind}
                offline={offline}
                onSave={saveCutNote}
                onUndo={undoCut}
                onClose={closeCutPop}
              />
            </AnchoredPopover>
          )}
        </Stage>
        </DockEnd>
      )}

      {shownFigure.value && r.loaded && (
        <Suspense fallback={null}>
          <FigureLightbox
            figure={shownFigure.value}
            open={shownFigure.open}
            onClose={closeFigure}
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
        <ThreadsSheet open={threadsOpen} onOpenChange={setThreadsOpen} counts={threadCounts(threads)}>
          {threadsList("sheet")}
        </ThreadsSheet>
      )}
    </div>
    </ThreadsUiContext.Provider>
  );
}

/**
 * The text views' dock (markdown, code, a diff, an HTML file's source) until
 * each gets its own: the previous and next open thread, and what the view
 * adds (an HTML file's Rendered/Source switch). App's group ends it.
 */
function ReviewDock({ children }: { children?: ReactNode }) {
  const ui = useThreadsUi();
  return (
    <ToolDock label="Review">
      <DockButton label="Previous open thread" keys="⇧N" onClick={() => ui.step(-1)} disabled={ui.openCount === 0}>
        <ChevronUp />
      </DockButton>
      <DockButton label="Next open thread" keys="N" onClick={() => ui.step(1)} disabled={ui.openCount === 0}>
        <ChevronDown />
      </DockButton>
      {children && <DockSeparator />}
      {children}
    </ToolDock>
  );
}

/** An HTML file: the page as it renders (its scripts run), or its source, each with its own comments. */
function HtmlViewToggle({ view, onChange }: { view: HtmlView; onChange: (v: HtmlView) => void }) {
  return (
    <DockSegments
      label="Show the page"
      value={view}
      onChange={onChange}
      data-html-view
      options={[
        { value: "rendered", label: "Rendered" },
        { value: "source", label: "Source" },
      ]}
    />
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

/** What's going on with the review, in a light pill over the tool dock; nothing when all is quiet. */
function StatusPill({ r, finished }: { r: ReturnType<typeof useReview>; finished: boolean }) {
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
    <Collapsible
      open={showQueue && queued > 0}
      onOpenChange={setShowQueue}
      data-status-pill
      className="roast-arrive pointer-events-auto max-w-full rounded-xl border border-border/70 bg-hud text-foreground shadow-hud backdrop-blur-md"
    >
      <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-1 px-3.5 py-1 text-xs" role="status">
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
        <ol className="list-decimal space-y-0.5 px-3.5 pb-2 pl-9 text-[11.5px] text-soft-foreground">
          {r.queueLines.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ol>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** The review's name, as the old header showed it: the file's path, the diff's line ("feature/login: changes since main"), or the app's address. */
function reviewName(loaded: NonNullable<ReturnType<typeof useReview>["loaded"]>): string {
  return loaded.displayPath;
}
