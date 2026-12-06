// A figure in a markdown review, enlarged: the image or diagram fills the
// screen with the marks toolbar above it, as in an image review, and its
// threads sit beside it (below it on a narrow screen). The flow (a full-screen
// layer, the tools above the picture, a hint under it, Escape to leave)
// follows Plannotator's packages/ui/components/ImageAnnotator/index.tsx.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
// The dialog is shadcn/ui's (https://ui.shadcn.com, MIT) on Radix Dialog; the
// canvas is the image review's (image/ImageView.tsx), given the figure: it
// opens fitted to the screen (enlarged up to 3x), and zooms, pans and marks
// as an image review does, its docks over the figure. The tool dock ends with
// Comment (on the whole figure, no marks), as does the list of the figure's
// threads ("Comment on the whole image", the Threads panel's dashed row): the
// box opens at the foot of that list, in the row's place. The header offers
// Clear resolved for this figure's threads.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { ImageOff, MessageSquarePlus, MessagesSquare, XIcon } from "lucide-react";
import { isClearable, type StateResponse } from "../../../src/shared/api.ts";
import type { Anchor, Thread } from "../../../src/shared/types.ts";
import { cn } from "@/lib/utils.ts";
import { figureTitle, wholeFigureAnchor } from "../lib/figures.ts";
import { loadFigureImage, type FigureEl, type FigureImage } from "../lib/figureDom.ts";
import { lineLabel } from "../lib/anchor.ts";
import { CommentBox } from "./CommentBox.tsx";
import { DockEnd, DockLabel, DockSeparator, dockItem } from "./hud/index.ts";
import { ImageView } from "./image/ImageView.tsx";
import { ClearResolved, ThreadCard, type ThreadActions } from "./threads/ThreadCard.tsx";
import { CommentWholeButton } from "./threads/Threads.tsx";
import { Kbd } from "./ui/kbd.tsx";
import { Skeleton } from "./ui/skeleton.tsx";
import { Tip } from "./ui/tooltip.tsx";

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
  /** Starts a thread on the figure: its anchor (lines, figure, and for a marked area its rect, marks and picture). */
  onCreate: (anchor: Anchor, text: string, picture?: string) => void;
  onMoveMarks: (threadId: string, anchor: Anchor, picture?: string) => void;
  /** Wide screens list the threads beside the figure; narrow ones below it. */
  wide: boolean;
}

/** A figure thread as the image view draws it: a region on page 1. */
function asPageThread(t: Thread): Thread {
  return { ...t, anchor: t.anchor && { ...t.anchor, startLine: 0, endLine: 0, page: 1 } };
}

/** Top to bottom on the figure; those on the whole figure first. */
const byTop = (a: Thread, b: Thread) => (a.anchor?.rect?.y ?? -1) - (b.anchor?.rect?.y ?? -1);

const isTextBox = (el: Element | null) => !!el && (el.tagName === "TEXTAREA" || el.tagName === "INPUT" || (el as HTMLElement).isContentEditable);

export function FigureLightbox({ figure, open, onClose, loaded, threads, focusId, onFocus, pending, actions, offline, onCreate, onMoveMarks, wide }: Props) {
  const [image, setImage] = useState<FigureImage | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The box for a comment on the whole figure is open. */
  const [writing, setWriting] = useState(false);
  const writeRef = useRef<HTMLDivElement>(null);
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
    setWriting(false);
    loadFigureImage(figure, `figure:${figure.kind}:${figure.src ?? ""}:${figure.startLine}`).then(
      (img) => alive && setImage(img),
      (err: unknown) => alive && setError((err as Error).message || "couldn't load the figure"),
    );
    return () => {
      alive = false;
    };
    // A figure is the element it was opened from.
  }, [el]);

  const sorted = useMemo(() => [...threads].sort(byTop), [threads]);
  const pageThreads = useMemo(() => sorted.map(asPageThread), [sorted]);

  // The box comes into view (below the figure on a narrow screen, the list may be scrolled).
  useEffect(() => {
    if (writing) writeRef.current?.scrollIntoView({ block: "nearest" });
  }, [writing]);

  if (!figure) return null;

  /** The page anchor the image view made, as a figure anchor. */
  const toFigure = (a: Anchor, base: Pick<Anchor, "quote" | "startLine" | "endLine" | "figure">): Anchor => ({
    quote: base.quote,
    startLine: base.startLine,
    endLine: base.endLine,
    figure: base.figure,
    ...(a.rect ? { rect: a.rect } : {}),
    ...(a.hint !== undefined ? { hint: a.hint } : {}),
  });
  const own = wholeFigureAnchor(figure);
  const title = figureTitle(figure);
  const where = `${figure.kind === "image" ? "Image" : "Diagram"} · ${lineLabel(figure)}`;
  const noun = figure.kind === "image" ? "image" : "diagram";
  const clearable = threads.filter(isClearable);

  /** The end of the figure's tool dock: Comment, on the whole figure (no marks). */
  const dockEnd = (
    <span data-dock-end className="flex shrink-0 items-center gap-0.5">
      <DockSeparator />
      <Tip label={`Comment on the whole ${noun}`}>
        <button
          type="button"
          aria-label={`Comment on the whole ${noun}`}
          data-figure-comment
          aria-pressed={writing}
          onClick={() => setWriting(true)}
          className={cn(dockItem, "px-2.5")}
        >
          <MessageSquarePlus />
          <DockLabel>Comment</DockLabel>
        </button>
      </Tip>
    </span>
  );

  const writeBox = writing && (
    <div ref={writeRef} data-figure-write className="roast-arrive rounded-xl border border-border bg-card p-3 shadow-xs">
      <div className="mb-2 flex items-center gap-1.5 text-[12.5px] font-medium text-soft-foreground">
        <MessageSquarePlus className="size-3.5" /> Whole {noun}
      </div>
      <CommentBox
        mode="comment"
        autoFocus
        offline={offline}
        onSend={(text) => {
          onCreate(own, text);
          setWriting(false);
        }}
        onCancel={() => setWriting(false)}
      />
    </div>
  );

  const list = (
    <div className="space-y-3">
      <div className="flex items-baseline justify-between px-0.5">
        <h3 className="text-[13px] font-semibold text-foreground">On this figure</h3>
        <span className="text-xs text-muted-foreground tabular-nums">
          {threads.filter((t) => t.state === "open").length} open · {threads.filter((t) => t.state !== "open").length} resolved
        </span>
      </div>
      {sorted.length === 0 ? (
        !writing && <div className="flex flex-col items-center gap-2 rounded-lg px-4 py-6 text-center">
          <span className="flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <MessagesSquare className="size-4" />
          </span>
          <p className="max-w-[26ch] text-[13px] leading-relaxed text-muted-foreground">Pick Area, Arrow or Pen and draw on the figure to comment on that spot, or Comment on the whole {noun}.</p>
        </div>
      ) : (
        sorted.map((t) => (
          <ThreadCard key={t.id} kind="markdown" t={t} span={{ start: 0, end: 1 }} pending={pending} focused={focusId === t.id} onFocus={onFocus} actions={actions} offline={offline} />
        ))
      )}
      {writeBox || (
        <CommentWholeButton data-figure-list-comment onClick={() => setWriting(true)}>
          Comment on the whole {noun}
        </CommentWholeButton>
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
            {clearable.length > 0 && (
              <span data-figure-clear className="ml-auto flex shrink-0 items-center">
                <ClearResolved count={clearable.length} showCount onClear={() => actions.clearResolved(clearable.map((t) => t.id))} />
              </span>
            )}
            <span className={cn("hidden text-xs text-muted-foreground sm:inline", clearable.length === 0 && "ml-auto")}>
              <Kbd>Esc</Kbd> to close
            </span>
            <DialogPrimitive.Close
              data-figure-close
              aria-label="Close figure"
              className="ml-auto inline-flex size-8 sm:ml-0 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/45"
            >
              <XIcon className="size-4" />
            </DialogPrimitive.Close>
          </header>
          <div className={wide ? "grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_360px]" : "flex min-h-0 flex-1 flex-col"}>
            <div className="relative min-h-0 min-w-0 flex-1">
              {error ? (
                <div className="flex flex-col items-center gap-3 py-20 text-center" role="alert">
                  <span className="flex size-10 items-center justify-center rounded-full bg-muted text-destructive">
                    <ImageOff className="size-4.5" />
                  </span>
                  <p className="max-w-[48ch] text-sm text-destructive">{error}</p>
                </div>
              ) : image ? (
                // No HUD in this dialog: the docks float over the figure's own canvas.
                <div className="absolute inset-0">
                  <DockEnd value={dockEnd}>
                  <ImageView
                    hud="local"
                    loaded={loaded}
                    figure={image}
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
                  </DockEnd>
                </div>
              ) : (
                <div role="status" className="flex justify-center pt-16">
                  <span className="sr-only">Loading…</span>
                  <Skeleton className="h-64 w-full max-w-[640px] rounded-sm" />
                </div>
              )}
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
