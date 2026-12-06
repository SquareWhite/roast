// The threads sidebar, and the thread card it shares with the thread popover
// (narrow screens). Written for roast; the indented replies follow
// Plannotator's packages/ui/components/AnnotationPanel.tsx. Built from the
// shadcn/ui pieces in ./ui (Badge, Button, Collapsible, Tooltip, Alert Dialog).

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronRight, Clock, FileDiff, FileText, Maximize2, MessageSquarePlus, MessagesSquare, Pencil, RotateCcw, Scissors, Trash2, Unlink, X } from "lucide-react";
import { isClearable } from "../../../src/shared/api.ts";
import type { FileKind } from "../../../src/shared/fileKinds.ts";
import type { Anchor, Message, Thread } from "../../../src/shared/types.ts";
import { cn } from "@/lib/utils.ts";
import { lineLabel, type Span } from "../lib/anchor.ts";
import { isArrival } from "../lib/arrivals.ts";
import { isCut } from "../lib/cut.ts";
import { EXIT_MS, useLinger } from "../lib/linger.ts";
import { diffWhere, groupByFile } from "../lib/diffModel.ts";
import { figureWhere, isFigureAnchor } from "../lib/figures.ts";
import { pageWhere } from "../lib/web.ts";
import { pageLabel } from "../lib/pages.ts";
import { CommentBox } from "./CommentBox.tsx";
import { ShowCurrentCode } from "./DiffView.tsx";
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
} from "./ui/alert-dialog.tsx";
import { Badge } from "./ui/badge.tsx";
import { Button } from "./ui/button.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible.tsx";
import { Tip } from "./ui/tooltip.tsx";

export interface ThreadActions {
  createWhole: (text: string) => void;
  reply: (threadId: string, text: string) => void;
  setState: (threadId: string, state: "open" | "resolved") => void;
  edit: (messageId: string, text: string) => void;
  remove: (messageId: string) => void;
  /** Clear resolved: deletes these threads for good. */
  clearResolved: (threadIds: string[]) => void;
}

interface Props {
  /** The reviewed file's kind: PDF and image anchors are labelled by page and marked area. */
  kind?: FileKind;
  threads: Thread[];
  spans: Map<string, Span | null>;
  pending: Set<string>;
  focusId: string | null;
  onFocus: (id: string | null) => void;
  actions: ThreadActions;
  offline: boolean;
  /** Off in the drawer: its own header names it and counts the threads. */
  heading?: boolean;
  /** Markdown: opens a figure thread's figure, enlarged. */
  onOpenFigure?: (id: string) => void;
  /** An HTML file: its own path on the frame server (a thread on it says "rendered"). */
  pagePath?: string;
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
function ClearResolved({ count, onClear }: { count: number; onClear: () => void }) {
  const [open, setOpen] = useState(false);
  // Mounted while open and while it fades out, as DeleteDraft's.
  const mounted = useLinger(open ? true : null, 150);
  const noun = `${count} resolved thread${count === 1 ? "" : "s"}`;
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" size="xs" data-clear-resolved className="-my-1 text-muted-foreground hover:text-destructive">
          <Trash2 className="size-3" /> Clear resolved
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
function MessageRow({ m, first, only, pending, actions, offline, cutNote = false }: { m: Message; first: boolean; only: boolean; pending: boolean; actions: ThreadActions; offline: boolean; cutNote?: boolean }) {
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
        {draft && !editing && (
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
  /** "popover": the card over its passage (narrow screens). Always open, no id, a close button. */
  variant?: "panel" | "popover";
  onClose?: () => void;
  /** A figure thread: opens its figure, enlarged. */
  onOpenFigure?: (id: string) => void;
  /** Cleared: fades out before it goes. */
  leaving?: boolean;
  /** An HTML file: its own path on the frame server (a thread on it says "rendered"). */
  pagePath?: string;
}

export function ThreadCard({ kind, t, span, pending, focused, onFocus, actions, offline, variant = "panel", onClose, onOpenFigure, leaving = false, pagePath }: ThreadCardProps) {
  const [open, setOpen] = useState(false);
  const [replying, setReplying] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const inPopover = variant === "popover";
  const resolved = t.state === "resolved";
  const lost = t.anchor !== null && span === null;
  const expanded = inPopover || !resolved || open || focused;
  const [arrive] = useState(() => !inPopover && isArrival(`thread\0${t.anchor?.quote ?? ""}\0${t.messages[0]?.text ?? ""}`));
  // A cut's empty note isn't a message you'd count.
  const shownCount = t.messages.filter((m, k) => !(k === 0 && isCut(t) && m.text.trim() === "")).length;

  useEffect(() => {
    if (focused && !inPopover && ref.current) revealInPanel(ref.current);
  }, [focused, inPopover]);

  const cut = isCut(t);
  const header = t.anchor ? (
    <div className="min-w-0 flex-1">
      {cut && (
        <Badge variant="cut" data-cut-badge className="mb-1 ml-2.5">
          <Scissors /> Cut
        </Badge>
      )}
      <blockquote
        data-cut-quote={cut ? "" : undefined}
        className={cn(
          "line-clamp-2 border-l-2 pl-2 text-[12.5px] leading-snug italic",
          lost ? "border-muted-foreground/50 text-muted-foreground" : cut ? "border-destructive/60 text-soft-foreground" : "border-highlight text-soft-foreground",
          cut && "line-through decoration-destructive/60",
        )}
      >
        {t.anchor.quote || (t.anchor.rect ? <span className="not-italic">Marked area</span> : kind === "diff" ? <span className="not-italic">Whole file</span> : "")}
      </blockquote>
      <div className="mt-1 pl-2.5 text-[11px] text-muted-foreground tabular-nums">{lost ? `was ${whereLabel(t.anchor, kind, true, pagePath)}` : whereLabel(t.anchor, kind, false, pagePath)}</div>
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
        onClick={(e) => {
          // Buttons and boxes in the card do their own thing (in the drawer, picking the card closes it).
          if ((e.target as Element).closest("button, textarea")) return;
          onFocus(t.id);
        }}
        className={cn(
          "group/card relative rounded-lg bg-card p-3 transition-[border-color,box-shadow,opacity] duration-200 ease-out",
          inPopover ? "" : "border shadow-xs",
          !inPopover && (focused ? "border-highlight shadow-[0_0_0_3px_var(--highlight-glow)]" : "border-border hover:border-foreground/15"),
          resolved && !expanded && "bg-card/60 opacity-75 hover:opacity-100",
          arrive && "roast-arrive",
          leaving && "roast-leave pointer-events-none",
        )}
      >
        <div className="flex items-start gap-1.5">
          {resolved && !inPopover && (
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="icon-xs" aria-label={expanded ? "Collapse" : "Expand"} className="-ml-1 text-muted-foreground">
                <ChevronRight className={cn("size-3.5 transition-transform duration-200 ease-out", expanded && "rotate-90")} />
              </Button>
            </CollapsibleTrigger>
          )}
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
          {onClose && (
            <Button variant="ghost" size="icon-xs" aria-label="Close thread" onClick={onClose} className="-mt-0.5 -mr-1 text-muted-foreground">
              <X className="size-3.5" />
            </Button>
          )}
        </div>

        {!expanded && (
          <div className="roast-arrive mt-1.5 flex items-center pl-6 text-xs text-muted-foreground">
            {shownCount} message{shownCount === 1 ? "" : "s"}
            <Button
              variant="ghost"
              size="xs"
              onClick={(e) => {
                e.stopPropagation();
                actions.setState(t.id, "open");
              }}
              className="ml-auto"
            >
              <RotateCcw className="size-3" />
              Reopen
            </Button>
          </div>
        )}

        <CollapsibleContent open={expanded}>
          <ul className="mt-2.5 space-y-2.5">
            {t.messages.map((m, k) => (
              <MessageRow key={m.id} m={m} first={k === 0} only={t.messages.length === 1} pending={pending.has(m.id)} actions={actions} offline={offline} cutNote={cut && k === 0} />
            ))}
          </ul>
          {waitingForAgent(t) && <Working className="roast-arrive mt-2.5 text-xs">waiting for the agent…</Working>}
          <div className="mt-3" onClick={(e) => e.stopPropagation()}>
            {replying ? (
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

/** A section heading in the list: Lost, Code changed. */
function SectionHeading({ icon, tone, children }: { icon: ReactNode; tone: "agent" | "muted"; children: string }) {
  return <h3 className={cn("flex items-center gap-1.5 px-0.5 text-xs font-semibold [&_svg]:size-3", tone === "agent" ? "text-agent" : "text-muted-foreground")}>{icon}{children}</h3>;
}

export function ThreadsPanel({ kind, threads, spans, pending, focusId, onFocus, actions, offline, heading = true, onOpenFigure, pagePath }: Props) {
  const [writing, setWriting] = useState(false);
  /** Threads just cleared: they fade out, then go. */
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(() => new Set());
  const clearable = threads.filter((t) => isClearable(t) && !leaving.has(t.id));
  const clear = () => {
    const ids = clearable.map((t) => t.id);
    setLeaving(new Set([...leaving, ...ids]));
    // Not cancelled on unmount: the drawer may close meanwhile, and the clear still goes.
    window.setTimeout(() => {
      actions.clearResolved(ids);
      setLeaving((now) => new Set([...now].filter((id) => !ids.includes(id))));
    }, EXIT_MS);
  };
  const clearButton = clearable.length > 0 && <ClearResolved count={clearable.length} onClear={clear} />;
  const whole = threads.filter((t) => t.anchor === null);
  const placed = threads
    .filter((t) => t.anchor !== null && spans.get(t.id))
    .sort((a, b) => spans.get(a.id)!.start - spans.get(b.id)!.start);
  // Diffs: a thread whose lines the agent rewrote is "changed", listed apart from lost ones.
  const changed = threads.filter((t) => t.anchor !== null && t.changed && !t.lost && !spans.get(t.id));
  const lost = threads.filter((t) => t.anchor !== null && !spans.get(t.id) && !changed.includes(t));
  const wholeLabel = kind === "diff" ? "whole review" : kind === "url" ? "whole app" : "whole file";
  const card = (t: Thread) => (
    <ThreadCard key={t.id} kind={kind} t={t} span={spans.get(t.id)} pending={pending} focused={focusId === t.id} onFocus={onFocus} actions={actions} offline={offline} onOpenFigure={onOpenFigure} leaving={leaving.has(t.id)} pagePath={pagePath} />
  );

  return (
    <div className="space-y-3">
      {heading ? (
        <div className="flex items-center justify-between gap-2 px-0.5">
          <h2 className="text-[13px] font-semibold text-foreground">Threads</h2>
          <span className="flex items-center gap-1.5">
            {clearButton}
            <span className="text-xs text-muted-foreground tabular-nums">{threadCounts(threads)}</span>
          </span>
        </div>
      ) : (
        // The drawer's header counts the threads; Clear resolved sits on top of the list.
        clearButton && <div className="-mt-1 flex justify-end">{clearButton}</div>
      )}

      {writing ? (
        <div className="roast-arrive rounded-lg border border-border bg-card p-3 shadow-xs">
          <div className="mb-2 flex items-center gap-1.5 text-[12.5px] font-medium text-soft-foreground">
            <FileText className="size-3.5" /> {kind === "diff" ? "Whole review" : kind === "url" ? "Whole app" : "Whole file"}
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
        <Button variant="outline" onClick={() => setWriting(true)} className="h-9 w-full justify-start border-dashed bg-transparent px-3 font-normal shadow-none">
          <MessageSquarePlus /> Comment on the {wholeLabel}
        </Button>
      )}

      {threads.length === 0 && (
        <div className="flex flex-col items-center gap-2 rounded-lg px-4 py-8 text-center">
          <span className="flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <MessagesSquare className="size-4" />
          </span>
          <p className="max-w-[26ch] text-[13px] leading-relaxed text-muted-foreground">
            {kind === "image"
              ? "Draw on the image to comment on an area."
              : kind === "pdf"
                ? "Select text, or mark an area, to comment on it."
                : kind === "diff"
                  ? "Click or drag line numbers, or select code, to comment on lines. Comment on file covers a whole file."
                  : kind === "url" || kind === "html"
                    ? "Select text on the page, or mark an area, to comment on it."
                    : "Select any passage in the file to comment on it."}
          </p>
        </div>
      )}

      {whole.map(card)}
      {kind === "diff"
        ? groupByFile(placed).map((g) => (
            <section key={g.path} className="space-y-3 pt-1">
              <h3 className="truncate px-0.5 font-mono text-[11.5px] font-medium text-soft-foreground" title={g.path}>
                {g.path}
              </h3>
              {g.threads.map(card)}
            </section>
          ))
        : placed.map(card)}

      {changed.length > 0 && (
        <section className="space-y-3 pt-2">
          <SectionHeading icon={<FileDiff />} tone="agent">
            Code changed · lines rewritten
          </SectionHeading>
          {changed.map(card)}
        </section>
      )}

      {lost.length > 0 && (
        <section className="space-y-3 pt-2">
          <SectionHeading icon={<Unlink />} tone="muted">
            {kind === "diff" ? "Lost · file no longer in the diff" : kind === "url" ? "Lost · passage no longer on its page" : "Lost · passage no longer in the file"}
          </SectionHeading>
          {lost.map(card)}
        </section>
      )}
    </div>
  );
}
