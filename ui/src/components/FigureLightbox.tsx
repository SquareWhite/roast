// A figure in a markdown review, enlarged: the image or diagram fills the
// screen with the marks toolbar above it, as in an image review, and its
// threads sit beside it (below it on a narrow screen). The flow (a full-screen
// layer, the tools above the picture, a hint under it, Escape to leave)
// follows Plannotator's packages/ui/components/ImageAnnotator/index.tsx.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
// The dialog is shadcn/ui's (https://ui.shadcn.com, MIT) on Radix Dialog; the
// drawing, marks and comment box are PagedView's, given the figure as an image
// page. Plannotator's ZoomableCanvas (pinch zoom) isn't used: the figure is
// fitted to the screen, and a diagram is drawn sharp at that size.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { ImageOff, MessagesSquare, XIcon } from "lucide-react";
import type { StateResponse } from "../../../src/shared/api.ts";
import type { Anchor, Thread } from "../../../src/shared/types.ts";
import { figureTitle } from "../lib/figures.ts";
import { loadFigureImage, type FigureEl } from "../lib/figureDom.ts";
import { lineLabel } from "../lib/anchor.ts";
import { PagedView, type FigureImage } from "./PagedView.tsx";
import { ThreadCard, type ThreadActions } from "./ThreadsPanel.tsx";
import { Kbd } from "./ui/kbd.tsx";
import { Skeleton } from "./ui/skeleton.tsx";

interface Props {
  /** The figure shown, or null while closed. */
  figure: FigureEl | null;
  /** False plays the exit animation (lib/linger.ts). */
  open: boolean;
  onClose: () => void;
  loaded: StateResponse;
  /** The figure's threads, open and resolved. */
  threads: Thread[];
  focusId: string | null;
  onFocus: (id: string | null) => void;
  pending: Set<string>;
  actions: ThreadActions;
  offline: boolean;
  /** Starts a thread on the figure: its anchor (lines, figure, rect, marks) and picture. */
  onCreate: (anchor: Anchor, text: string, picture?: string) => void;
  onMoveMarks: (threadId: string, anchor: Anchor, picture?: string) => void;
  /** Wide screens list the threads beside the figure; narrow ones below it. */
  wide: boolean;
}

/** Height in the stage that isn't the figure: the toolbar above it, the hint under it, the padding. */
const CHROME_PX = 130;

/** A figure thread as PagedView draws it: a region on page 1. */
function asPageThread(t: Thread): Thread {
  return { ...t, anchor: t.anchor && { ...t.anchor, startLine: 0, endLine: 0, page: 1 } };
}

/** Top to bottom on the figure. */
const byTop = (a: Thread, b: Thread) => (a.anchor?.rect?.y ?? 0) - (b.anchor?.rect?.y ?? 0);

const isTextBox = (el: Element | null) => !!el && (el.tagName === "TEXTAREA" || el.tagName === "INPUT" || (el as HTMLElement).isContentEditable);

export function FigureLightbox({ figure, open, onClose, loaded, threads, focusId, onFocus, pending, actions, offline, onCreate, onMoveMarks, wide }: Props) {
  const [image, setImage] = useState<FigureImage | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A callback ref: the dialog's portal mounts its content a render after this component.
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const [fitHeight, setFitHeight] = useState(0);
  const busy = useRef(false);
  const onBusy = useCallback((b: boolean) => {
    busy.current = b;
  }, []);

  // The figure as an image to draw on, again for each figure opened.
  const el = figure?.el ?? null;
  useEffect(() => {
    if (!figure) return;
    let alive = true;
    setImage(null);
    setError(null);
    loadFigureImage(figure, `figure:${figure.kind}:${figure.src ?? ""}:${figure.startLine}`).then(
      (img) => alive && setImage(img),
      (err: unknown) => alive && setError((err as Error).message || "couldn't load the figure"),
    );
    return () => {
      alive = false;
    };
    // A figure is the element it was opened from.
  }, [el]);

  // The room for the figure: the stage less the toolbar, its padding and the hint under it.
  useLayoutEffect(() => {
    if (!stage) return;
    const measure = () => setFitHeight(Math.max(120, stage.clientHeight - CHROME_PX));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(stage);
    return () => ro.disconnect();
  }, [stage]);

  const sorted = useMemo(() => [...threads].sort(byTop), [threads]);
  const pageThreads = useMemo(() => sorted.map(asPageThread), [sorted]);

  if (!figure) return null;

  /** The page anchor PagedView made, as a figure anchor. */
  const toFigure = (a: Anchor, base: Pick<Anchor, "quote" | "startLine" | "endLine" | "figure">): Anchor => ({
    quote: base.quote,
    startLine: base.startLine,
    endLine: base.endLine,
    figure: base.figure,
    ...(a.rect ? { rect: a.rect } : {}),
    ...(a.hint !== undefined ? { hint: a.hint } : {}),
  });
  const own = { quote: figure.alt, startLine: figure.startLine, endLine: figure.endLine, figure: figure.kind === "image" ? { kind: "image" as const, src: figure.src! } : { kind: "diagram" as const } };
  const title = figureTitle(figure);
  const where = `${figure.kind === "image" ? "Image" : "Diagram"} · ${lineLabel(figure)}`;

  const list = (
    <div className="space-y-3">
      <div className="flex items-baseline justify-between px-0.5">
        <h3 className="text-[13px] font-semibold text-foreground">On this figure</h3>
        <span className="text-xs text-muted-foreground tabular-nums">
          {threads.filter((t) => t.state === "open").length} open · {threads.filter((t) => t.state !== "open").length} resolved
        </span>
      </div>
      {sorted.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg px-4 py-6 text-center">
          <span className="flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <MessagesSquare className="size-4" />
          </span>
          <p className="max-w-[26ch] text-[13px] leading-relaxed text-muted-foreground">Draw a box, arrow, circle or line on the figure to comment on that area.</p>
        </div>
      ) : (
        sorted.map((t) => (
          <ThreadCard key={t.id} kind="markdown" t={t} span={{ start: 0, end: 1 }} pending={pending} focused={focusId === t.id} onFocus={onFocus} actions={actions} offline={offline} />
        ))
      )}
    </div>
  );

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogPrimitive.Portal forceMount>
        <DialogPrimitive.Overlay
          forceMount
          className="fixed inset-0 z-[59] bg-background/80 backdrop-blur-sm data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:duration-200 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:duration-150 data-[state=closed]:fill-mode-forwards"
        />
        <DialogPrimitive.Content
          forceMount
          data-figure-lightbox
          aria-describedby={undefined}
          onEscapeKeyDown={(e) => {
            // Escape drops the mark or comment under way, or leaves a text box, before it closes the figure.
            if (busy.current || isTextBox(document.activeElement)) e.preventDefault();
          }}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>("[data-figure-close]")?.focus();
          }}
          className="fixed inset-0 z-[60] flex flex-col bg-background outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.98] data-[state=open]:duration-200 data-[state=open]:ease-out data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-[0.98] data-[state=closed]:duration-150 data-[state=closed]:ease-in data-[state=closed]:fill-mode-forwards"
        >
          <header className="flex h-13 shrink-0 items-center gap-2.5 border-b border-border px-4 sm:px-6">
            <DialogPrimitive.Title className="min-w-0 truncate font-mono text-[12.5px] font-medium text-foreground" title={figure.src ?? title}>
              {title}
            </DialogPrimitive.Title>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{where}</span>
            <DialogPrimitive.Close
              data-figure-close
              aria-label="Close figure"
              className="ml-auto inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/45"
            >
              <XIcon className="size-4" />
            </DialogPrimitive.Close>
          </header>
          <div className={wide ? "grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_360px]" : "flex min-h-0 flex-1 flex-col"}>
            <div ref={setStage} className="relative min-h-0 flex-1 overflow-auto px-4 pt-3 pb-4 sm:px-6">
              {error ? (
                <div className="flex flex-col items-center gap-3 py-20 text-center" role="alert">
                  <span className="flex size-10 items-center justify-center rounded-full bg-muted text-destructive">
                    <ImageOff className="size-4.5" />
                  </span>
                  <p className="max-w-[48ch] text-sm text-destructive">{error}</p>
                </div>
              ) : image && fitHeight > 0 ? (
                <PagedView
                  loaded={loaded}
                  figure={image}
                  fitHeight={fitHeight}
                  threads={pageThreads}
                  focusId={focusId}
                  onFocus={(id) => onFocus(id)}
                  onCreate={(a, text, picture) => onCreate(toFigure(a, own), text, picture)}
                  onMoveMarks={(id, a, picture) => {
                    const t = threads.find((x) => x.id === id);
                    if (t?.anchor) onMoveMarks(id, toFigure(a, t.anchor), picture);
                  }}
                  onBusy={onBusy}
                  offline={offline}
                />
              ) : (
                <div role="status" className="flex justify-center pt-16">
                  <span className="sr-only">Loading…</span>
                  <Skeleton className="h-64 w-full max-w-[640px] rounded-sm" />
                </div>
              )}
              <p className="mt-3 text-center text-xs text-muted-foreground">
                <Kbd>Esc</Kbd> to close
              </p>
            </div>
            <aside
              data-figure-threads-list
              className={
                wide
                  ? "min-h-0 overflow-y-auto border-l border-border p-4 [scrollbar-width:thin]"
                  : "max-h-[40vh] shrink-0 overflow-y-auto overscroll-contain border-t border-border p-4 [scrollbar-width:thin]"
              }
            >
              {list}
            </aside>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
