// The Threads component: every thread of the review in one list, with tabs
// (Open, Drafts, Resolved, All), grouped by file (a diff), by page path (a
// web review) or by page (a PDF). The same component drops down from the
// dock's Threads button, sits pinned as a floating side panel on the
// right, or fills the narrow screen's sheet (ThreadsMenu.tsx picks which).
//
// Written for roast from the approved mockups. The grouped list (a heading
// per document, its cards under it) follows Plannotator's
// packages/ui/components/AnnotationPanel.tsx (`data-annotation-group`
// sections); the tabs, the drafts strip and the folded resolved row are
// roast's. The cards are ThreadCard.tsx's. Built from the shadcn/ui pieces in
// ../ui.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.

import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { Check, ChevronRight, FileDiff, MessageSquarePlus, MessagesSquare, PanelRight, PencilLine, Unlink } from "lucide-react";
import { isClearable } from "../../../../src/shared/api.ts";
import type { FileKind } from "../../../../src/shared/fileKinds.ts";
import type { Thread } from "../../../../src/shared/types.ts";
import { cn } from "@/lib/utils.ts";
import type { Span } from "../../lib/anchor.ts";
import { EXIT_MS } from "../../lib/linger.ts";
import { draftCount, groupRuns, inTab, listOrder, ordered, resolvedSummary, TABS, tabCounts, type ThreadsTab } from "../../lib/threadsModel.ts";
import { CommentBox } from "../CommentBox.tsx";
import { Button } from "../ui/button.tsx";
import { Tip } from "../ui/tooltip.tsx";
import { ClearResolved, ThreadCard, type ThreadActions } from "./ThreadCard.tsx";

export interface ThreadsProps {
  /** The reviewed file's kind: it picks the grouping, the labels and the empty hint. */
  kind: FileKind | undefined;
  threads: Thread[];
  /** Where each anchored thread sits (null: lost), for the order and the Lost section. */
  spans: Map<string, Span | null>;
  /** Messages still on their way to roast (queued). */
  pending: Set<string>;
  focusId: string | null;
  /** A card picked: the tab goes to its passage (App's pickFromList). Null: nothing focused. */
  onPick: (id: string | null) => void;
  actions: ThreadActions;
  offline: boolean;
  /** The review's round, in the header. */
  round?: number;
  /** "menu": the dock's dropdown. "panel": pinned on the right. "sheet": the narrow screen's (its own header names it). */
  variant: "menu" | "panel" | "sheet";
  tab: ThreadsTab;
  onTabChange: (tab: ThreadsTab) => void;
  /** Pinned as a side panel; with `onPinnedChange` the header has a pin button (wide screens only). */
  pinned?: boolean;
  onPinnedChange?: (pinned: boolean) => void;
  /** Goes up to open the whole-file comment box (a dock's "Comment on the whole file"). */
  writeWhole?: number;
  /** Markdown: opens a figure thread's figure, enlarged. */
  onOpenFigure?: (id: string) => void;
  /** An HTML file: its own path on the frame server (a thread on it says "rendered"). */
  pagePath?: string;
  /** What the review is (the file, a diff's label, an app's address; an image's size): a line under the header. */
  about?: ReactNode;
}

/** "whole file", "whole review", "whole app". */
export function wholeLabel(kind: FileKind | undefined): string {
  return kind === "diff" ? "whole review" : kind === "url" ? "whole app" : "whole file";
}

/** The dashed "Comment on the whole file" row at the foot of a threads list (the figure viewer's list has one too). */
export function CommentWholeButton({ className, children, ...props }: ComponentProps<"button">) {
  return (
    <Button variant="outline" className={cn("mt-1 h-9 w-full justify-start rounded-xl border-dashed bg-transparent px-3 font-normal shadow-none", className)} {...props}>
      <MessageSquarePlus /> {children}
    </Button>
  );
}

/** What to do to make a first thread, by kind. */
function emptyHint(kind: FileKind | undefined): string {
  if (kind === "image") return "Draw on the image to comment on an area.";
  if (kind === "pdf") return "Select text, or mark an area, to comment on it.";
  if (kind === "diff") return "Click or drag line numbers, or select code, to comment on lines. Comment on file covers a whole file.";
  if (kind === "url" || kind === "html") return "Select text on the page, or mark an area, to comment on it.";
  return "Select any passage in the file to comment on it.";
}

/** A section heading in the list: Lost, Code changed. */
function SectionHeading({ icon, tone, children }: { icon: ReactNode; tone: "agent" | "muted"; children: string }) {
  return <h3 className={cn("flex items-center gap-1.5 px-1 pt-2 pb-0.5 text-xs font-semibold [&_svg]:size-3", tone === "agent" ? "text-agent" : "text-muted-foreground")}>{icon}{children}</h3>;
}

export function Threads(props: ThreadsProps) {
  const { kind, threads, spans, pending, focusId, onPick, actions, offline, round, variant, tab, onTabChange, pinned = false, onPinnedChange, writeWhole = 0, onOpenFigure, pagePath, about } = props;
  const [writing, setWriting] = useState(false);
  const [showResolved, setShowResolved] = useState(false);
  /** Threads just cleared: they fade out, then go. */
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    if (writeWhole > 0) setWriting(true);
  }, [writeWhole]);

  const clearable = threads.filter((t) => isClearable(t) && !leaving.has(t.id));
  const clear = () => {
    const ids = clearable.map((t) => t.id);
    setLeaving(new Set([...leaving, ...ids]));
    // Not cancelled on unmount: the menu may close meanwhile, and the clear still goes.
    window.setTimeout(() => {
      actions.clearResolved(ids);
      setLeaving((now) => new Set([...now].filter((id) => !ids.includes(id))));
    }, EXIT_MS);
  };

  const counts = tabCounts(threads);
  const drafts = draftCount(threads);
  // The focused thread always shows, whatever the tab: a comment you just made, a thread you picked on the page.
  const shown = threads.filter((t) => inTab(t, tab) || t.id === focusId);
  const resolvedFolded = tab === "open" ? threads.filter((t) => t.state === "resolved" && t.id !== focusId) : [];
  const order = listOrder(shown, spans);

  const card = (t: Thread) => (
    <ThreadCard key={t.id} kind={kind} t={t} span={spans.get(t.id)} pending={pending} focused={focusId === t.id} onFocus={onPick} actions={actions} offline={offline} onOpenFigure={onOpenFigure} leaving={leaving.has(t.id)} pagePath={pagePath} />
  );

  const aboutLine = about && (
    <div data-threads-about className={cn("flex min-w-0 items-center gap-2 text-xs text-muted-foreground", variant === "sheet" ? "px-4 pt-2" : "-mt-1.5 px-4 pb-2")}>
      {about}
    </div>
  );
  const header = (
    <div className={cn("flex shrink-0 items-center gap-2", (!aboutLine || variant === "sheet") && "border-b border-border/80", variant === "sheet" ? "px-3 py-1.5" : "py-2.5 pr-3 pl-4")}>
      {variant !== "sheet" && (
        <>
          <h2 className="text-[15px] font-semibold text-foreground">Threads</h2>
          {round !== undefined && <span className="text-xs text-muted-foreground tabular-nums">round {round}</span>}
        </>
      )}
      <span className="ml-auto flex items-center gap-1">
        {clearable.length > 0 && <ClearResolved count={clearable.length} onClear={clear} />}
        {onPinnedChange && (
          <Tip label={pinned ? "Unpin: a menu from the Threads button" : "Pin as a side panel"} side="bottom">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={pinned ? "Unpin the threads panel" : "Pin as a side panel"}
              aria-pressed={pinned}
              data-threads-pin
              onClick={() => onPinnedChange(!pinned)}
              className={cn("text-soft-foreground", pinned && "bg-accent text-primary hover:text-primary")}
            >
              <PanelRight className="size-4" />
            </Button>
          </Tip>
        )}
      </span>
    </div>
  );

  const tabs = (
    <div role="tablist" aria-label="Show threads" className="flex shrink-0 gap-1 overflow-x-auto border-b border-border/80 bg-background px-3 py-2 [scrollbar-width:none]">
      {TABS.map(({ id, label }) => {
        const on = tab === id;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={on}
            data-threads-tab={id}
            onClick={() => onTabChange(id)}
            className={cn(
              "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[7px] px-2.5 text-[12.5px] outline-none transition-[background-color,color,box-shadow] duration-150 focus-visible:ring-[3px] focus-visible:ring-ring/45",
              on ? "bg-card font-semibold text-foreground shadow-[0_0_0_1px_var(--border)]" : "text-soft-foreground hover:bg-accent hover:text-foreground",
            )}
          >
            {label}
            <span
              className={cn(
                "rounded-full px-1.5 text-[11px] leading-[17px] tabular-nums",
                id === "open" && counts.open > 0 ? "bg-highlight/20 text-draft-foreground" : "bg-secondary text-secondary-foreground",
              )}
            >
              {counts[id]}
            </span>
          </button>
        );
      })}
    </div>
  );

  const grouped = (list: Thread[]) =>
    groupRuns(list, kind).map((g, k) =>
      g.label === null ? (
        <div key={`plain-${k}`} className="space-y-2">
          {g.threads.map(card)}
        </div>
      ) : (
        <section key={g.key} data-group={g.key} className="space-y-2">
          <h3 className="truncate px-1 pt-2 pb-0.5 font-mono text-[11.5px] font-medium text-muted-foreground" title={g.label}>
            {g.label}
          </h3>
          {g.threads.map(card)}
        </section>
      ),
    );

  const nothingHere = shown.length === 0 && threads.length > 0;
  const body = (
    <div className="space-y-2 px-3 pt-1 pb-3">
      {threads.length === 0 && (
        <div className="flex flex-col items-center gap-2 rounded-lg px-4 py-8 text-center">
          <span className="flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <MessagesSquare className="size-4" />
          </span>
          <p className="max-w-[26ch] text-[13px] leading-relaxed text-muted-foreground">{emptyHint(kind)}</p>
        </div>
      )}
      {nothingHere && <p className="px-1 py-3 text-[13px] text-muted-foreground">No {tab === "all" ? "" : `${TABS.find((x) => x.id === tab)!.label.toLowerCase()} `}threads.</p>}

      {order.whole.map(card)}
      {grouped(order.placed)}

      {order.changed.length > 0 && (
        <section className="space-y-2">
          <SectionHeading icon={<FileDiff />} tone="agent">
            Code changed · lines rewritten
          </SectionHeading>
          {order.changed.map(card)}
        </section>
      )}

      {order.lost.length > 0 && (
        <section className="space-y-2">
          <SectionHeading icon={<Unlink />} tone="muted">
            {kind === "diff" ? "Lost · file no longer in the diff" : kind === "url" ? "Lost · passage no longer on its page" : "Lost · passage no longer in the file"}
          </SectionHeading>
          {order.lost.map(card)}
        </section>
      )}

      {tab !== "drafts" && drafts > 0 && (
        <div data-drafts-strip className="roast-arrive mt-1.5 flex items-center gap-2.5 rounded-xl border border-draft-foreground/15 bg-draft px-3 py-2 text-[13px] text-draft-foreground">
          <PencilLine className="size-[15px] shrink-0" />
          <span className="flex-1">
            {drafts} draft{drafts === 1 ? "" : "s"} go{drafts === 1 ? "es" : ""} to the agent when you submit
          </span>
          <Button variant="ghost" size="xs" onClick={() => onTabChange("drafts")} className="-my-1 text-draft-foreground hover:bg-draft-foreground/10 hover:text-draft-foreground">
            Show
          </Button>
        </div>
      )}

      {resolvedFolded.length > 0 && (
        <>
          <button
            type="button"
            data-resolved-fold
            aria-expanded={showResolved}
            onClick={() => setShowResolved((v) => !v)}
            className="flex w-full items-center gap-2 rounded-xl border border-dashed border-input px-3 py-2 text-left text-[13px] text-muted-foreground outline-none transition-colors hover:bg-accent/50 focus-visible:ring-[3px] focus-visible:ring-ring/45"
          >
            <Check className="size-[15px] shrink-0 text-ok-foreground" />
            <span className="flex-1">{resolvedSummary(resolvedFolded)}</span>
            <ChevronRight className={cn("size-[15px] transition-transform duration-200 ease-out", showResolved && "rotate-90")} />
          </button>
          {showResolved && <div className="roast-arrive space-y-2">{ordered(resolvedFolded, spans).map(card)}</div>}
        </>
      )}

      {writing ? (
        <div className="roast-arrive rounded-xl border border-border bg-card p-3 shadow-xs">
          <div className="mb-2 flex items-center gap-1.5 text-[12.5px] font-medium text-soft-foreground">
            <MessageSquarePlus className="size-3.5" /> {kind === "diff" ? "Whole review" : kind === "url" ? "Whole app" : "Whole file"}
          </div>
          <CommentBox
            mode="comment"
            autoFocus
            offline={offline}
            onSend={(text) => {
              actions.createWhole(text);
              setWriting(false);
            }}
            onCancel={() => setWriting(false)}
          />
        </div>
      ) : (
        <CommentWholeButton onClick={() => setWriting(true)}>Comment on the {wholeLabel(kind)}</CommentWholeButton>
      )}
    </div>
  );

  return (
    <div data-threads={variant} className={cn("flex min-h-0 flex-col", variant !== "menu" && "h-full")}>
      {variant === "sheet" && aboutLine}
      {(variant !== "sheet" || clearable.length > 0) && header}
      {variant !== "sheet" && aboutLine && <div className="border-b border-border/80">{aboutLine}</div>}
      {tabs}
      <div data-threads-list className={cn("min-h-0 overflow-y-auto overscroll-contain [scrollbar-width:thin]", variant === "menu" ? "max-h-[min(70dvh,640px)]" : "flex-1")}>
        {body}
      </div>
    </div>
  );
}
