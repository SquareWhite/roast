// The text views on the stage: a markdown doc (rendered, or its Source) and a
// code file (an HTML file's source too). Written for roast from the approved
// mockup (see docs/ui-layout.md).
//
// - The column: a centred reading column (~680 px for a doc, up to 1100 px
//   for code) in the scrolling stage. Pinned, the stage keeps clear of the
//   Threads panel and the column centres in what's left.
// - Margin cards (MarginCards.tsx): unpinned on a wide stage, each open
//   thread sits as a card beside its passage; the column moves left to make
//   room when it must (lib/margin.ts). Pinned or narrow: no cards (the panel,
//   or the popovers by a passage, serve). An open card folds on Escape, its
//   X, or a click on empty stage space (not a drag or a selection).
// - Contents (Contents.tsx, markdown with 2+ headings): top left, ~300 px
//   (never past 30% of the stage), its right edge drags to resize it
//   (lib/contentsWidth.ts keeps the width per viewer). Open, the column keeps
//   clear of it: centred in the room right of it, or (with cards) never under it.
// - The dock: Select text (T), Cut (X: code only; a doc cuts from a
//   selection's own buttons), a comment on the whole file, and a doc's Source
//   switch. The keys and icons are every dock's (lib/toolKeys.ts, hud/tools.tsx).
//
// App still owns the article (selections, highlights, figures) and passes it
// in as `children`; this lays it out and floats the rest round it.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MessageSquarePlus } from "lucide-react";
import type { FileKind } from "../../../../src/shared/fileKinds.ts";
import type { Thread } from "../../../../src/shared/types.ts";
import { cn } from "@/lib/utils.ts";
import type { Span } from "../../lib/anchor.ts";
import { contentsOf, sectionCounts, type ContentsItem } from "../../lib/contents.ts";
import type { DocModel } from "../../lib/docModel.ts";
import { CONTENTS_FOLDED_ROOM, CONTENTS_MAX, CONTENTS_MIN, contentsRoom, contentsWidth, loadContentsWidth, saveContentsWidth } from "../../lib/contentsWidth.ts";
import { EDGE, marginLayout } from "../../lib/margin.ts";
import { CODE_TOOLS, DOC_TOOLS, toolKey, type TextTool } from "../../lib/toolKeys.ts";
import { stageScroller } from "../../lib/stage.ts";
import { ordered } from "../../lib/threadsModel.ts";
import { DockButton, DockSeparator, DockTools, HudSlot, ToolDock, type DockTool } from "../hud/index.ts";
import { dockTools } from "../hud/tools.tsx";
import type { Located } from "../../lib/locate.ts";
import type { ThreadActions } from "../threads/ThreadCard.tsx";
import { useThreadsUi } from "../threads/ThreadsUi.tsx";
import { Contents } from "./Contents.tsx";
import { MarginCards, type MarginNoting } from "./MarginCards.tsx";

export type { TextTool } from "../../lib/toolKeys.ts";

/** A markdown doc: rendered, or its raw source in the code view. */
export type DocView = "rendered" | "source";

/** What a click on the stage may land on and keep an open margin card: a card, a popover by a passage, a control, the line gutter (a pick there comments or cuts). */
const STAGE_KEEPS = '[data-margin-card],[data-slot="popover-content"],[data-figure-lightbox],[role="dialog"],[role="alertdialog"],a,button,input,textarea,select,label,[contenteditable],.code-ln';

const DOC_COLUMN = { max: 680, min: 600 };
const CODE_COLUMN = { max: 1100, min: 600 };

export interface TextStageProps {
  kind: FileKind | undefined;
  /** Markdown: the rendered doc's model (its headings; where threads sit). Null for code. */
  docModel: DocModel | null;
  /** Markdown: rendered or Source, and the switch (unset: no switch). */
  docView?: DocView;
  onDocView?: (view: DocView) => void;
  tool: TextTool;
  onTool: (tool: TextTool) => void;
  threads: Thread[];
  /** Where each thread sits in the doc's model (markdown) or the file (code). */
  spans: ReadonlyMap<string, Span | null>;
  pending: Set<string>;
  focusId: string | null;
  onFocus: (id: string | null) => void;
  actions: ThreadActions;
  offline: boolean;
  /** Where a thread's passage is on screen (App's locator). */
  located: (id: string) => Located | null;
  /** The Threads panel is pinned and showing: no margin cards. */
  pinned: boolean;
  /** The threads that have a margin card now; null: cards are off. */
  onCards: (ids: ReadonlySet<string> | null) => void;
  /** A cut just made, with cards on: its card asks for the note (App shows no popover then). */
  noting?: MarginNoting | null;
  /** "Comment on the …". */
  wholeLabel: string;
  /** After the dock's own controls (an HTML file's Rendered/Source switch). */
  dockExtra?: ReactNode;
  /** The article App draws the file in. */
  children: ReactNode;
}

export function TextStage(props: TextStageProps) {
  const { kind, docModel, docView = "rendered", onDocView, tool, onTool, threads, spans, focusId, pinned, onCards } = props;
  const outerRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const markdown = docModel !== null;
  const source = markdown && docView === "source";

  useLayoutEffect(() => {
    const el = outerRef.current;
    if (!el) return;
    const read = () => setWidth(el.clientWidth);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ---- Contents (markdown with two headings or more)
  const items = useMemo(() => (docModel ? contentsOf(docModel) : []), [docModel]);
  const hasContents = items.length >= 2;
  const counts = useMemo(() => (docModel && hasContents ? sectionCounts(items, threads, spans, docModel) : []), [docModel, hasContents, items, threads, spans]);
  const headingEl = useCallback(
    (item: ContentsItem) => {
      const col = columnRef.current;
      if (!col) return null;
      return col.querySelector<HTMLElement>(source ? `.code-row[data-row="${item.line}"]` : `[data-heading][data-block="${item.block}"]`);
    },
    [source],
  );

  // ---- the column, the cards beside it, and the Contents panel's room on the left
  const spec = source || !markdown ? CODE_COLUMN : DOC_COLUMN;
  const [savedWidth, setSavedWidth] = useState(() => loadContentsWidth());
  const panelWidth = contentsWidth(savedWidth, width);
  const panelRoom = contentsRoom(panelWidth);
  const openLayout = hasContents && width > 0 ? marginLayout(width, { ...spec, reserveLeft: panelRoom, panelLeft: true }, !pinned) : null;
  const foldedLayout = width > 0 ? marginLayout(width, { ...spec, reserveLeft: hasContents ? CONTENTS_FOLDED_ROOM : EDGE }, !pinned) : null;
  /** The open panel clears the column (and costs no margin cards). */
  const roomy = openLayout !== null && openLayout.left >= panelRoom - 8 && (openLayout.cardsLeft !== null || foldedLayout?.cardsLeft == null);
  // The Contents panel starts open when it's roomy; folded otherwise (you can open it).
  const [contentsOpen, setContentsOpen] = useState<boolean | null>(null);
  const panelOpen = hasContents && (contentsOpen ?? roomy);
  const layout = panelOpen ? openLayout : foldedLayout;
  const cardsLeft = layout?.cardsLeft ?? null;
  /** The column sits where the layout says (cards, or beside the open panel); else centred by CSS. */
  const placed = layout !== null && (cardsLeft !== null || (panelOpen && layout.left >= panelRoom - 8));
  const resize = {
    width: panelWidth,
    min: CONTENTS_MIN,
    max: CONTENTS_MAX,
    onChange: (w: number) => {
      setContentsOpen(true); // a resize never folds it
      setSavedWidth(w);
    },
    onCommit: (w: number) => saveContentsWidth(w),
    onReset: () => {
      setSavedWidth(null);
      saveContentsWidth(null);
    },
  };

  const cardThreads = useMemo(() => ordered(threads, spans).filter((t) => t.state === "open" && t.anchor !== null && !t.anchor.dom && spans.get(t.id)), [threads, spans]);
  useEffect(() => {
    if (cardsLeft === null) onCards(null);
  }, [cardsLeft, onCards]);
  useEffect(() => () => onCards(null), [onCards]);

  // ---- tool keys: T, and X in code; Escape back to Select text
  const toolIds: readonly TextTool[] = markdown ? DOC_TOOLS : CODE_TOOLS;
  useEffect(() => {
    if (!toolIds.includes(tool)) onTool("text");
  }, [tool, toolIds, onTool]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat) return;
      const target = (e.composedPath()[0] ?? e.target) as HTMLElement | null;
      if (target instanceof Element && target.closest('[role="dialog"],[role="alertdialog"],[data-figure-lightbox]')) return;
      const busy = !!document.querySelector("[data-comment-popover],[data-cut-popover],[data-thread-popover],[data-threads-menu]");
      const a = toolKey({ key: e.key, code: e.code, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, isComposing: e.isComposing, keyCode: e.keyCode, target }, { tools: toolIds, initial: "text", busy });
      if (!a || !("tool" in a)) return;
      if (e.key === "Escape") {
        // Escape folds a focused margin card first, then drops the tool.
        if (focusId && document.querySelector(`[data-margin-card][data-focused]`)) {
          props.onFocus(null);
          return;
        }
        if (tool === "text") return;
      }
      e.preventDefault();
      onTool(a.tool);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // ---- a click on empty stage space folds an open margin card (as Escape and its X do)
  const cardOpen = cardsLeft !== null && focusId !== null && cardThreads.some((t) => t.id === focusId);
  const foldRef = useRef({ threads, located: props.located, onFocus: props.onFocus });
  foldRef.current = { threads, located: props.located, onFocus: props.onFocus };
  useEffect(() => {
    if (!cardOpen) return;
    // Where the press started, and whether it cleared a selection: a drag, or a click that ends a selection, keeps the card.
    let down: { x: number; y: number; selected: boolean } | null = null;
    const onDown = (e: PointerEvent) => {
      const s = window.getSelection();
      down = { x: e.clientX, y: e.clientY, selected: !!s && !s.isCollapsed };
    };
    const onClick = (e: MouseEvent) => {
      const start = down;
      down = null;
      if (e.button !== 0 || !start || start.selected || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4) return;
      const s = window.getSelection();
      if (s && !s.isCollapsed) return;
      const target = e.target instanceof Element ? e.target : null;
      const stage = stageScroller();
      if (!target || !stage?.contains(target)) return; // the HUD, the header, a menu: not the stage
      if (target.closest(STAGE_KEEPS)) return;
      const card = document.querySelector<HTMLElement>("[data-margin-card][data-focused]");
      if (!card || [...card.querySelectorAll("textarea")].some((t) => t.value.trim() !== "")) return; // a reply being written
      const { threads: all, located, onFocus } = foldRef.current;
      const onHighlight = all.some((t) => located(t.id)?.rects.some((r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom));
      if (onHighlight) return; // App opens that thread
      onFocus(null);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("click", onClick, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("click", onClick, true);
    };
  }, [cardOpen]);

  const tools = dockTools(toolIds);

  return (
    <div ref={outerRef} data-text-stage data-margin={cardsLeft !== null ? "" : undefined} className="relative w-full">
      <div
        ref={columnRef}
        data-text-column
        data-text-tool={tool}
        className={cn("pt-8 pb-28 sm:pt-12", !placed && cn("mx-auto px-4 sm:px-6", spec === DOC_COLUMN ? "max-w-[728px]" : "max-w-[1148px]"))}
        style={placed && layout ? { marginLeft: layout.left, width: layout.width } : undefined}
      >
        {props.children}
      </div>

      {cardsLeft !== null && (
        <MarginCards
          kind={kind}
          threads={cardThreads}
          spans={spans}
          located={props.located}
          frame={outerRef}
          left={cardsLeft}
          focusId={focusId}
          onFocus={props.onFocus}
          pending={props.pending}
          actions={props.actions}
          offline={props.offline}
          onShown={onCards}
          noting={props.noting}
        />
      )}

      {hasContents && (
        <HudSlot at="top-left">
          {/* A phone has no room beside the column: the panel would sit on the doc's title. */}
          <div className="max-sm:hidden">
            <Contents items={items} counts={counts} headingEl={headingEl} open={panelOpen} onOpenChange={setContentsOpen} resize={resize} />
          </div>
        </HudSlot>
      )}

      <HudSlot at="bottom-center">
        <TextDock tools={tools} tool={tool} onTool={onTool} wholeLabel={props.wholeLabel} source={onDocView ? source : undefined} onSource={onDocView && ((on) => onDocView(on ? "source" : "rendered"))}>
          {props.dockExtra}
        </TextDock>
      </HudSlot>
    </div>
  );
}

/** The text views' dock: the tools, a comment on the whole file, a doc's Source switch. */
function TextDock({ tools, tool, onTool, wholeLabel, source, onSource, children }: { tools: DockTool<TextTool>[]; tool: TextTool; onTool: (t: TextTool) => void; wholeLabel: string; source?: boolean; onSource?: (on: boolean) => void; children?: ReactNode }) {
  const ui = useThreadsUi();
  return (
    <ToolDock label="Review tools" data-text-dock>
      <DockTools value={tool} onChange={onTool} tools={tools} label="Tool" />
      <DockSeparator />
      <DockButton label={`Comment on the ${wholeLabel}`} onClick={ui.writeWhole}>
        <MessageSquarePlus />
      </DockButton>
      {onSource && (
        <DockButton label={source ? "Show the rendered doc" : "Show the markdown source"} text active={source} data-doc-source onClick={() => onSource(!source)}>
          Source
        </DockButton>
      )}
      {children && <DockSeparator />}
      {children}
    </ToolDock>
  );
}
