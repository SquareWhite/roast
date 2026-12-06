// A thread's card: in the Threads list (Threads.tsx) a compact summary that
// opens into the whole thread when you pick it, and in the thread popover by
// its passage the whole thread. Written for roast; the indented replies
// follow Plannotator's packages/ui/components/AnnotationPanel.tsx. Built from
// the shadcn/ui pieces in ../ui (Badge, Button, Collapsible, Tooltip, Alert Dialog).
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.

import { useEffect, useRef, useState } from "react";
import { Check, ChevronRight, Clock, FileText, Maximize2, Pencil, RotateCcw, Scissors, Trash2, Undo2, X } from "lucide-react";
import type { FileKind } from "../../../../src/shared/fileKinds.ts";
import type { Anchor, Message, Thread } from "../../../../src/shared/types.ts";
import { cn } from "@/lib/utils.ts";
import { lineLabel, type Span } from "../../lib/anchor.ts";
import { isArrival } from "../../lib/arrivals.ts";
import { isCut } from "../../lib/cut.ts";
import { useLinger } from "../../lib/linger.ts";
import { diffWhere } from "../../lib/diffModel.ts";
import { askedAgent, lastAgentMessage, threadCategory } from "../../lib/threadsModel.ts";
import { figureWhere, isFigureAnchor } from "../../lib/figures.ts";
import { pageWhere } from "../../lib/web.ts";
import { pageLabel } from "../../lib/pages.ts";
import { CommentBox } from "../CommentBox.tsx";
import { ShowCurrentCode } from "../DiffView.tsx";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "../ui/alert-dialog.tsx";
import { Badge } from "../ui/badge.tsx";
import { Button } from "../ui/button.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui/collapsible.tsx";
import { Tip } from "../ui/tooltip.tsx";

export interface ThreadActions {
  createWhole: (text: string) => void;
  reply: (threadId: string, text: string) => void;
  setState: (threadId: string, state: "open" | "resolved") => void;
  edit: (messageId: string, text: string) => void;
  remove: (messageId: string) => void;
  /** Clear resolved: deletes these threads for good. */
  clearResolved: (threadIds: string[]) => void;
}

/**
 * A cut (or a 👍) just made, its margin card open for the note (what CutNote
 * does when a popover serves): Enter saves the note, Esc skips it, Undo drops
 * the cut or the 👍.
 */
export interface CutNoting {
  /** What was just made. Unset: a cut. */
  kind?: "cut" | "thumbs";
  onSave: (note: string) => void;
  /** The note is saved or skipped. */
  onDone: () => void;
  onUndo: () => void;
}

/** The agent owes this thread a reply: your last message went out and nothing came back yet. */
export function waitingForAgent(t: Thread): boolean {
  const last = t.messages[t.messages.length - 1];
  return t.state === "open" && last?.author === "you" && last.status === "sent";
}

/** The badge on a resolved thread: who resolved it. Yours (or unknown, from an older review) is just "Resolved". */
export function resolvedLabel(t: Thread): string {
  return t.resolvedBy === "agent" ? "Resolved by agent" : "Resolved";
}

function MessageText({ text }: { text: string }) {
  const parts = text.split(/(@agent\b)/gi);
  return (
    <p className="text-sm leading-relaxed break-words whitespace-pre-wrap text-foreground">
      {parts.map((p, k) =>
        /^@agent$/i.test(p) ? (
          <span key={k} className="font-medium text-agent">
            {p}
          </span>
        ) : (
          p
        ),
      )}
    </p>
  );
}

function whereLabel(anchor: Anchor, kind: FileKind | undefined, lost = false, pagePath?: string): string {
  if (kind === "diff") return diffWhere(anchor, lost); // a lost or changed card isn't under its file's heading
  if (anchor.dom) return pageWhere(anchor, kind, pagePath);
  if (isFigureAnchor(anchor)) return figureWhere(anchor);
  return anchor.page !== undefined ? pageLabel(anchor, kind) : lineLabel(anchor);
}

function time(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString([], { day: "numeric", month: "short" });
}

/** Deleting a draft asks first: it's gone for good (and its thread with it, when it's the thread's only message). */
function DeleteDraft({ onDelete, last, cut }: { onDelete: () => void; last: boolean; cut: boolean }) {
  const [open, setOpen] = useState(false);
  // Mounted while open and while it fades out: gone on time, whatever else animates.
  const mounted = useLinger(open ? true : null, 150);
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <Tip label={cut && last ? "Drop the cut" : "Delete draft"}>
        <AlertDialogTrigger asChild>
          <Button variant="ghost" size="icon-xs" aria-label={cut && last ? "Drop the cut" : "Delete draft"} className="text-muted-foreground hover:text-destructive">
            <Trash2 className="size-3" />
          </Button>
        </AlertDialogTrigger>
      </Tip>
      {mounted.value && (
      <AlertDialogContent forceMount onCloseAutoFocus={(e) => e.preventDefault()}>
        <AlertDialogHeader>
          <AlertDialogTitle>{cut && last ? "Drop this cut?" : "Delete this draft?"}</AlertDialogTitle>
          <AlertDialogDescription>
            {cut && last ? "It hasn't gone to the agent yet. The passage stays." : last ? "It hasn't gone to the agent yet. Its thread goes with it." : "It hasn't gone to the agent yet."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <AlertDialogAction onClick={onDelete}>Delete</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
      )}
    </AlertDialog>
  );
}

/** Clear resolved: asks first, since the threads go for good (open ones and drafts stay). */
/** Clear resolved, after a confirm. `showCount`: the button says how many ("Clear resolved (2)"). */
export function ClearResolved({ count, onClear, showCount = false }: { count: number; onClear: () => void; showCount?: boolean }) {
  const [open, setOpen] = useState(false);
  // Mounted while open and while it fades out, as DeleteDraft's.
  const mounted = useLinger(open ? true : null, 150);
  const noun = `${count} resolved thread${count === 1 ? "" : "s"}`;
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" size="xs" data-clear-resolved className="-my-1 text-muted-foreground hover:text-destructive">
          <Trash2 className="size-3" /> Clear resolved{showCount ? ` (${count})` : ""}
        </Button>
      </AlertDialogTrigger>
      {mounted.value && (
        <AlertDialogContent forceMount data-clear-resolved-dialog onCloseAutoFocus={(e) => e.preventDefault()}>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear {noun}?</AlertDialogTitle>
            <AlertDialogDescription>This can't be undone. Open threads and drafts stay.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={onClear}>Clear</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      )}
    </AlertDialog>
  );
}

/**
 * One message. A cut's note (`cutNote`) may be empty: then a draft shows only
 * its line (Add note, Drop the cut), and a sent one shows nothing.
 */
function MessageRow({ m, first, only, pending, actions, offline, cutNote = false, onUndo }: { m: Message; first: boolean; only: boolean; pending: boolean; actions: ThreadActions; offline: boolean; cutNote?: boolean; onUndo?: () => void }) {
  const [editing, setEditing] = useState(false);
  const draft = m.status === "draft";
  // New since the page loaded: fades in. A draft that just went out: a wash of the agent's colour.
  const [arrive] = useState(() => isArrival(`${m.author}\0${m.text}`));
  const wasDraft = useRef(draft);
  const [justSent, setJustSent] = useState(false);
  useEffect(() => {
    if (wasDraft.current && !draft) {
      setJustSent(true);
      const t = window.setTimeout(() => setJustSent(false), 900);
      wasDraft.current = draft;
      return () => window.clearTimeout(t);
    }
    wasDraft.current = draft;
  }, [draft]);

  const empty = cutNote && m.text.trim() === "";
  if (empty && !draft && !editing) return null;

  return (
    <li className={cn("-mx-1.5 rounded-md px-1.5", !first && "ml-1.5 border-l-2 border-border pl-3", arrive && "roast-arrive", justSent && "roast-sent")}>
      <div className="mb-0.5 flex min-h-6 items-center gap-1.5 text-xs">
        <span className={cn("font-semibold", m.author === "agent" ? "text-agent" : "text-foreground")}>{m.author}</span>
        <span className="text-muted-foreground tabular-nums">{time(m.createdAt)}</span>
        {draft && (
          <Badge variant="draft">
            Draft
          </Badge>
        )}
        {pending && (
          <Badge variant="secondary" title="Queued: goes out when the agent is back">
            <Clock /> queued
          </Badge>
        )}
        {onUndo ? (
          // A cut just made, its note being asked for: Undo drops it at once.
          <Button variant="ghost" size="xs" onMouseDown={(e) => e.preventDefault()} onClick={onUndo} className="-my-1 ml-auto text-muted-foreground">
            <Undo2 className="size-3" /> Undo
          </Button>
        ) : draft && !editing && (
          <span className="ml-auto flex gap-0.5">
            {empty ? (
              <Button variant="ghost" size="xs" onClick={() => setEditing(true)} className="text-muted-foreground">
                <Pencil className="size-3" /> Add note
              </Button>
            ) : (
              <Tip label="Edit draft">
                <Button variant="ghost" size="icon-xs" aria-label="Edit draft" onClick={() => setEditing(true)} className="text-muted-foreground">
                  <Pencil className="size-3" />
                </Button>
              </Tip>
            )}
            <DeleteDraft last={only} cut={cutNote} onDelete={() => actions.remove(m.id)} />
          </span>
        )}
      </div>
      {editing ? (
        <CommentBox
          mode="edit"
          optional={cutNote}
          placeholder={cutNote ? "Add a note (optional)" : undefined}
          initial={m.text}
          autoFocus
          offline={offline}
          onSend={(text) => {
            actions.edit(m.id, text);
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        !empty && <MessageText text={m.text} />
      )}
    </li>
  );
}

/**
 * Scrolls `el` into view inside the box that scrolls it (the sidebar, the
 * drawer), never the page: the page moves only when you move it.
 */
function revealInPanel(el: HTMLElement): void {
  for (let up = el.parentElement; up && up !== document.body && up !== document.documentElement; up = up.parentElement) {
    const oy = getComputedStyle(up).overflowY;
    if ((oy !== "auto" && oy !== "scroll") || up.scrollHeight <= up.clientHeight) continue;
    const box = up.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.top < box.top) up.scrollBy({ top: r.top - box.top - 8, behavior: "smooth" });
    else if (r.bottom > box.bottom) up.scrollBy({ top: Math.min(r.bottom - box.bottom + 8, r.top - box.top - 8), behavior: "smooth" });
    return;
  }
}

/** "waiting for the agent…": three dots and a light sweep over the words. */
export function Working({ children, className }: { children: string; className?: string }) {
  return (
    <span className={cn("flex items-center gap-2 text-agent", className)}>
      <span className="roast-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <span className="roast-shimmer">{children}</span>
    </span>
  );
}

export interface ThreadCardProps {
  kind: FileKind | undefined;
  t: Thread;
  span: Span | null | undefined;
  pending: Set<string>;
  focused: boolean;
  onFocus: (id: string | null) => void;
  actions: ThreadActions;
  offline: boolean;
  /**
   * "panel": in the Threads list, folded to a summary until picked. "popover": the card by its passage. Always open, no id, a close button.
   * "inline": under its lines in a diff, always open, no id: a dot and where it is instead of the quote (the lines are right above it).
   */
  variant?: "panel" | "popover" | "inline";
  onClose?: () => void;
  /** A figure thread: opens its figure, enlarged. */
  onOpenFigure?: (id: string) => void;
  /** Cleared: fades out before it goes. */
  leaving?: boolean;
  /** An HTML file: its own path on the frame server (a thread on it says "rendered"). */
  pagePath?: string;
  /** A cut just made: the card asks for its note in place of Reply (a margin card). */
  noting?: CutNoting;
}

/** The dot on a list card: open, a draft, waiting on the agent, resolved. */
const DOT: Record<string, string> = {
  open: "bg-highlight",
  drafts: "bg-draft-foreground/70",
  waiting: "bg-agent",
  resolved: "bg-ok-foreground/60",
};

/** A list card, folded: its first message, the agent's last word (or that it's waiting), and a count. */
function CardSummary({ t, cut, shownCount, drafts, onReopen }: { t: Thread; cut: boolean; shownCount: number; drafts: number; onReopen: () => void }) {
  const first = t.messages[0];
  const firstText = first && !(cut && first.text.trim() === "") ? first.text : null;
  const agent = lastAgentMessage(t);
  const asked = askedAgent(t);
  return (
    <div className="mt-1.5 min-w-0 pl-3.5" data-card-summary>
      {firstText && <p className="line-clamp-2 text-[13.5px] leading-snug break-words text-foreground">{firstText}</p>}
      {waitingForAgent(t) ? (
        <Working className="mt-1.5 text-[12.5px]">waiting for the agent…</Working>
      ) : (
        agent && (
          <p className="mt-1.5 truncate text-[12.5px] text-soft-foreground">
            <strong className="font-semibold text-agent">agent</strong> {agent}
          </p>
        )
      )}
      <div className="mt-1.5 flex min-h-6 items-center gap-1.5 text-[11.5px] text-muted-foreground">
        <span className="tabular-nums">
          {shownCount} message{shownCount === 1 ? "" : "s"}
        </span>
        {drafts > 0 && <Badge variant="draft">{drafts === 1 ? "Draft" : `${drafts} drafts`}</Badge>}
        {asked && <span className="rounded-full bg-agent/12 px-1.5 py-px text-agent">asked @agent</span>}
        {t.state === "resolved" && (
          <Button
            variant="ghost"
            size="xs"
            onClick={(e) => {
              e.stopPropagation();
              onReopen();
            }}
            className="-my-1 ml-auto"
          >
            <RotateCcw className="size-3" />
            Reopen
          </Button>
        )}
      </div>
    </div>
  );
}

export function ThreadCard({ kind, t, span, pending, focused, onFocus, actions, offline, variant = "panel", onClose, onOpenFigure, leaving = false, pagePath, noting }: ThreadCardProps) {
  const [open, setOpen] = useState(false);
  const [replying, setReplying] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const inPopover = variant !== "panel";
  const inline = variant === "inline";
  const resolved = t.state === "resolved";
  const lost = t.anchor !== null && span === null;
  // In the list a card is folded to its summary until you pick it (or unfold it with its arrow).
  const expanded = inPopover || open || focused;
  const [arrive] = useState(() => !inPopover && isArrival(`thread\0${t.anchor?.quote ?? ""}\0${t.messages[0]?.text ?? ""}`));
  // A cut's empty note isn't a message you'd count.
  const shownCount = t.messages.filter((m, k) => !(k === 0 && isCut(t) && m.text.trim() === "")).length;
  const drafts = t.messages.filter((m) => m.status === "draft").length;
  const category = threadCategory(t);
  const dot = waitingForAgent(t) ? "waiting" : category;

  useEffect(() => {
    if (focused && !inPopover && ref.current) revealInPanel(ref.current);
  }, [focused, inPopover]);

  const cut = isCut(t);
  const header = inline && t.anchor ? (
    <div data-where className="flex min-h-6 min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground">
      <span aria-hidden="true" data-dot={dot} className={cn("size-2 shrink-0 rounded-full", DOT[dot])} />
      {cut && (
        <Badge variant="cut" data-cut-badge>
          <Scissors /> Cut
        </Badge>
      )}
      <span className="truncate font-mono tabular-nums">{whereLabel(t.anchor, kind, false, pagePath) || "Whole file"}</span>
    </div>
  ) : t.anchor ? (
    <div className="min-w-0 flex-1">
      {cut && (
        <Badge variant="cut" data-cut-badge className="mb-1 ml-2.5">
          <Scissors /> Cut
        </Badge>
      )}
      <blockquote
        data-cut-quote={cut ? "" : undefined}
        className={cn(
          "border-l-2 pl-2 text-[12.5px] leading-snug italic",
          expanded ? "line-clamp-2" : "line-clamp-1",
          lost ? "border-muted-foreground/50 text-muted-foreground" : cut ? "border-destructive/60 text-soft-foreground" : "border-highlight text-soft-foreground",
          cut && "line-through decoration-destructive/60",
        )}
      >
        {t.anchor.quote || (t.anchor.rect ? <span className="not-italic">Marked area</span> : kind === "diff" ? <span className="not-italic">Whole file</span> : "")}
      </blockquote>
      <div data-where className="mt-1 pl-2.5 font-mono text-[11px] text-muted-foreground tabular-nums">
        {lost ? `was ${whereLabel(t.anchor, kind, true, pagePath)}` : whereLabel(t.anchor, kind, false, pagePath)}
      </div>
      {kind === "diff" && t.changed && !t.lost && <ShowCurrentCode anchor={t.anchor} onPick={() => onFocus(t.id)} />}
    </div>
  ) : (
    <div className="flex min-h-6 flex-1 items-center gap-1.5 text-[12.5px] font-medium text-soft-foreground">
      <FileText className="size-3.5" /> {kind === "diff" ? "Whole review" : kind === "url" ? "Whole app" : "Whole file"}
    </div>
  );

  return (
    <Collapsible
      asChild
      open={expanded}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next && focused) onFocus(null);
      }}
    >
      <article
        ref={ref}
        id={inPopover ? undefined : `thread-${t.id}`}
        data-thread={t.id}
        data-state-thread={t.state}
        data-category={category}
        data-drafts={drafts}
        data-expanded={expanded ? "" : undefined}
        onClick={(e) => {
          // Buttons and boxes in the card do their own thing (in a menu or a sheet, picking the card closes it).
          if ((e.target as Element).closest("button, textarea")) return;
          onFocus(t.id);
        }}
        className={cn(
          "group/card relative bg-card transition-[border-color,box-shadow,opacity] duration-200 ease-out",
          inline ? "rounded-xl border p-3 shadow-[0_6px_18px_rgb(40_44_52/0.08)]" : inPopover ? "rounded-lg p-3" : "cursor-pointer rounded-xl border px-3 py-2.5",
          inline && (focused ? "border-highlight shadow-[0_0_0_3px_var(--highlight-glow)]" : "border-border"),
          !inPopover && (focused ? "border-highlight shadow-[0_0_0_3px_var(--highlight-glow)]" : "border-border hover:border-foreground/20"),
          resolved && !expanded && "bg-card/70 opacity-80 hover:opacity-100",
          arrive && "roast-arrive",
          leaving && "roast-leave pointer-events-none",
        )}
      >
        <div className="flex items-start gap-1.5">
          {!inPopover && <span aria-hidden="true" data-dot={dot} className={cn("mt-[5px] size-2 shrink-0 rounded-full", DOT[dot])} />}
          {header}
          {onOpenFigure && !lost && isFigureAnchor(t.anchor) && (
            <Tip label="Open the figure">
              <Button variant="ghost" size="icon-xs" aria-label="Open the figure" onClick={() => onOpenFigure(t.id)} className="-mt-0.5 text-muted-foreground">
                <Maximize2 className="size-3" />
              </Button>
            </Tip>
          )}
          {resolved && (
            <Badge variant="ok" className="mt-0.5">
              <Check /> {resolvedLabel(t)}
            </Badge>
          )}
          {!inPopover && (
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="icon-xs" aria-label={expanded ? "Fold" : "Unfold"} className="-mt-0.5 -mr-1.5 text-muted-foreground">
                <ChevronRight className={cn("size-3.5 transition-transform duration-200 ease-out", expanded && "rotate-90")} />
              </Button>
            </CollapsibleTrigger>
          )}
          {onClose && (
            <Button variant="ghost" size="icon-xs" aria-label="Close thread" onClick={onClose} className="-mt-0.5 -mr-1 text-muted-foreground">
              <X className="size-3.5" />
            </Button>
          )}
        </div>

        {!expanded && <CardSummary t={t} cut={cut} shownCount={shownCount} drafts={drafts} onReopen={() => actions.setState(t.id, "open")} />}

        <CollapsibleContent open={expanded}>
          <ul className="mt-2.5 space-y-2.5">
            {t.messages.map((m, k) => (
              <MessageRow key={m.id} m={m} first={k === 0} only={t.messages.length === 1} pending={pending.has(m.id)} actions={actions} offline={offline} cutNote={cut && k === 0} onUndo={noting && k === 0 ? noting.onUndo : undefined} />
            ))}
          </ul>
          {waitingForAgent(t) && <Working className="roast-arrive mt-2.5 text-xs">waiting for the agent…</Working>}
          <div className="mt-3" onClick={(e) => e.stopPropagation()}>
            {noting ? (
              // Here, not in the message row: what you type stays while the cut swaps its temporary ids for the server's.
              <div data-cut-note data-note-kind={noting.kind ?? "cut"}>
                <CommentBox
                  mode={noting.kind ?? "cut"}
                  autoFocus
                  offline={offline}
                  hint="A draft until Submit"
                  onSend={(note) => {
                    if (note) noting.onSave(note);
                    noting.onDone();
                  }}
                  onCancel={noting.onDone}
                />
              </div>
            ) : replying ? (
              <CommentBox
                mode="reply"
                autoFocus
                offline={offline}
                onSend={(text) => {
                  actions.reply(t.id, text);
                  setReplying(false);
                }}
                onCancel={() => setReplying(false)}
              />
            ) : (
              <div className="flex items-center gap-1.5">
                <Button
                  variant="outline"
                  onClick={() => setReplying(true)}
                  className="h-8 flex-1 justify-start px-2.5 font-normal text-muted-foreground shadow-none hover:bg-card hover:text-soft-foreground"
                >
                  Reply…
                </Button>
                <Button variant="ghost" onClick={() => actions.setState(t.id, resolved ? "open" : "resolved")} className="px-2">
                  {resolved ? <RotateCcw /> : <Check />}
                  {resolved ? "Reopen" : "Resolve"}
                </Button>
              </div>
            )}
          </div>
        </CollapsibleContent>
      </article>
    </Collapsible>
  );
}

/** "2 open · 3 resolved". */
export function threadCounts(threads: readonly Thread[]): string {
  const open = threads.filter((t) => t.state === "open").length;
  return `${open} open · ${threads.length - open} resolved`;
}
