// The threads sidebar, and the thread card it shares with the thread popover
// (narrow screens). Written for roast; the indented replies follow
// Plannotator's packages/ui/components/AnnotationPanel.tsx.

import { useEffect, useRef, useState } from "react";
import { Check, ChevronRight, Clock, FileDiff, FileText, Pencil, RotateCcw, Trash2, Unlink, MessageSquarePlus, X } from "lucide-react";
import type { FileKind } from "../../../src/shared/fileKinds.ts";
import type { Anchor, Message, Thread } from "../../../src/shared/types.ts";
import { lineLabel, type Span } from "../lib/anchor.ts";
import { diffWhere, groupByFile } from "../lib/diffModel.ts";
import { pageLabel } from "../lib/pages.ts";
import { CommentBox } from "./CommentBox.tsx";
import { ShowCurrentCode } from "./DiffView.tsx";

export interface ThreadActions {
  createWhole: (text: string) => void;
  reply: (threadId: string, text: string) => void;
  setState: (threadId: string, state: "open" | "resolved") => void;
  edit: (messageId: string, text: string) => void;
  remove: (messageId: string) => void;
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
    <p className="whitespace-pre-wrap break-words text-[0.875rem] leading-relaxed text-[var(--ink)]">
      {parts.map((p, k) =>
        /^@agent$/i.test(p) ? (
          <span key={k} className="font-medium text-[var(--agent)]">
            {p}
          </span>
        ) : (
          p
        ),
      )}
    </p>
  );
}

function whereLabel(anchor: Anchor, kind: FileKind | undefined, lost = false): string {
  if (kind === "diff") return diffWhere(anchor, lost); // a lost or changed card isn't under its file's heading
  return anchor.page !== undefined ? pageLabel(anchor, kind) : lineLabel(anchor);
}

function time(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString([], { day: "numeric", month: "short" });
}

function MessageRow({ m, first, pending, actions, offline }: { m: Message; first: boolean; pending: boolean; actions: ThreadActions; offline: boolean }) {
  const [editing, setEditing] = useState(false);
  const draft = m.status === "draft";
  return (
    <li className={first ? "" : "ml-3 border-l-2 border-[var(--line)] pl-3"}>
      <div className="mb-0.5 flex items-center gap-1.5 text-[0.72rem]">
        <span className={`font-semibold ${m.author === "agent" ? "text-[var(--agent)]" : "text-[var(--ink)]"}`}>{m.author}</span>
        <span className="text-[var(--muted)]">{time(m.createdAt)}</span>
        {draft && <span className="rounded bg-[var(--draft-bg)] px-1.5 py-px text-[0.65rem] font-medium uppercase tracking-wide text-[var(--draft-ink)]">Draft</span>}
        {pending && (
          <span className="flex items-center gap-0.5 text-[var(--muted)]" title="Queued: goes out when the agent is back">
            <Clock size={11} /> queued
          </span>
        )}
        {draft && !editing && (
          <span className="ml-auto flex gap-0.5">
            <button type="button" title="Edit draft" onClick={() => setEditing(true)} className="rounded p-1 text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]">
              <Pencil size={12} />
            </button>
            <button type="button" title="Delete draft" onClick={() => actions.remove(m.id)} className="rounded p-1 text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]">
              <Trash2 size={12} />
            </button>
          </span>
        )}
      </div>
      {editing ? (
        <CommentBox
          mode="edit"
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
        <MessageText text={m.text} />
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
}

export function ThreadCard({ kind, t, span, pending, focused, onFocus, actions, offline, variant = "panel", onClose }: ThreadCardProps) {
  const [open, setOpen] = useState(false);
  const [replying, setReplying] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const inPopover = variant === "popover";
  const resolved = t.state === "resolved";
  const lost = t.anchor !== null && span === null;
  const expanded = inPopover || !resolved || open || focused;

  useEffect(() => {
    if (focused && !inPopover && ref.current) revealInPanel(ref.current);
  }, [focused, inPopover]);

  const header = t.anchor ? (
    <div className="min-w-0 flex-1">
      <blockquote className={`line-clamp-2 border-l-2 pl-2 text-[0.8rem] italic ${lost ? "border-[var(--muted)] text-[var(--muted)]" : "border-[var(--hl-strong)] text-[var(--ink-soft)]"}`}>
        {t.anchor.quote || (t.anchor.rect ? <span className="not-italic">Marked area</span> : kind === "diff" ? <span className="not-italic">Whole file</span> : "")}
      </blockquote>
      <div className="mt-0.5 text-[0.68rem] text-[var(--muted)]">{lost ? `was ${whereLabel(t.anchor, kind, true)}` : whereLabel(t.anchor, kind)}</div>
      {kind === "diff" && t.changed && !t.lost && <ShowCurrentCode anchor={t.anchor} onPick={() => onFocus(t.id)} />}
    </div>
  ) : (
    <div className="flex flex-1 items-center gap-1.5 text-[0.78rem] font-medium text-[var(--ink-soft)]">
      <FileText size={13} /> {kind === "diff" ? "Whole review" : "Whole file"}
    </div>
  );

  return (
    <article
      ref={ref}
      id={inPopover ? undefined : `thread-${t.id}`}
      data-thread={t.id}
      onClick={(e) => {
        // Buttons and boxes in the card do their own thing (in the drawer, picking the card closes it).
        if ((e.target as Element).closest("button, textarea")) return;
        onFocus(t.id);
      }}
      className={`rounded-lg border bg-[var(--surface)] p-3 transition-shadow ${
        inPopover ? "border-[var(--line)]" : focused ? "border-[var(--hl-strong)] shadow-[0_0_0_3px_var(--ring)]" : "border-[var(--line)]"
      } ${resolved && !expanded ? "opacity-70" : ""}`}
    >
      <div className="flex items-start gap-2">
        {resolved && !inPopover && (
          <button
            type="button"
            aria-label={expanded ? "Collapse" : "Expand"}
            onClick={(e) => {
              e.stopPropagation();
              setOpen(!open);
              if (open && focused) onFocus(null);
            }}
            className="mt-0.5 text-[var(--muted)]"
          >
            <ChevronRight size={14} className={`transition-transform ${expanded ? "rotate-90" : ""}`} />
          </button>
        )}
        {header}
        {resolved && (
          <span className="flex shrink-0 items-center gap-1 rounded-full bg-[var(--ok-bg)] px-2 py-0.5 text-[0.68rem] font-medium text-[var(--ok-ink)]">
            <Check size={11} /> {resolvedLabel(t)}
          </span>
        )}
        {onClose && (
          <button type="button" aria-label="Close thread" onClick={onClose} className="-mr-1 -mt-1 shrink-0 rounded p-1 text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]">
            <X size={14} />
          </button>
        )}
      </div>

      {!expanded && (
        <div className="mt-1 flex items-center pl-6 text-[0.72rem] text-[var(--muted)]">
          {t.messages.length} message{t.messages.length === 1 ? "" : "s"}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              actions.setState(t.id, "open");
            }}
            className="ml-auto flex items-center gap-1 rounded-md px-2 py-1 text-[0.75rem] font-medium text-[var(--ink-soft)] hover:bg-[var(--hover)]"
          >
            <RotateCcw size={12} />
            Reopen
          </button>
        </div>
      )}

      {expanded && (
        <>
          <ul className="mt-2.5 space-y-2.5">
            {t.messages.map((m, k) => (
              <MessageRow key={m.id} m={m} first={k === 0} pending={pending.has(m.id)} actions={actions} offline={offline} />
            ))}
          </ul>
          {waitingForAgent(t) && (
            <div className="mt-2.5 flex items-center gap-2 text-[0.75rem] text-[var(--agent)]">
              <span className="roast-dots" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              waiting for the agent…
            </div>
          )}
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
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setReplying(true)}
                  className="flex-1 rounded-md border border-[var(--line)] px-2.5 py-1.5 text-left text-[0.8rem] text-[var(--muted)] hover:border-[var(--ink-soft)]"
                >
                  Reply…
                </button>
                <button
                  type="button"
                  onClick={() => actions.setState(t.id, resolved ? "open" : "resolved")}
                  className="flex items-center gap-1 rounded-md px-2 py-1.5 text-[0.78rem] font-medium text-[var(--ink-soft)] hover:bg-[var(--hover)]"
                >
                  {resolved ? <RotateCcw size={13} /> : <Check size={13} />}
                  {resolved ? "Reopen" : "Resolve"}
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </article>
  );
}

export function ThreadsPanel({ kind, threads, spans, pending, focusId, onFocus, actions, offline }: Props) {
  const [writing, setWriting] = useState(false);
  const whole = threads.filter((t) => t.anchor === null);
  const placed = threads
    .filter((t) => t.anchor !== null && spans.get(t.id))
    .sort((a, b) => spans.get(a.id)!.start - spans.get(b.id)!.start);
  // Diffs: a thread whose lines the agent rewrote is "changed", listed apart from lost ones.
  const changed = threads.filter((t) => t.anchor !== null && t.changed && !t.lost && !spans.get(t.id));
  const lost = threads.filter((t) => t.anchor !== null && !spans.get(t.id) && !changed.includes(t));
  const wholeLabel = kind === "diff" ? "whole review" : "whole file";
  const openCount = threads.filter((t) => t.state === "open").length;
  const card = (t: Thread) => (
    <ThreadCard key={t.id} kind={kind} t={t} span={spans.get(t.id)} pending={pending} focused={focusId === t.id} onFocus={onFocus} actions={actions} offline={offline} />
  );

  return (
    <div className="space-y-3">
      <div className="flex items-baseline justify-between">
        <h2 className="text-[0.8rem] font-semibold uppercase tracking-wider text-[var(--ink-soft)]">Threads</h2>
        <span className="text-[0.72rem] text-[var(--muted)]">
          {openCount} open · {threads.length - openCount} resolved
        </span>
      </div>

      {writing ? (
        <div className="rounded-lg border border-[var(--line)] bg-[var(--surface)] p-3">
          <div className="mb-2 flex items-center gap-1.5 text-[0.78rem] font-medium text-[var(--ink-soft)]">
            <FileText size={13} /> {kind === "diff" ? "Whole review" : "Whole file"}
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
        <button
          type="button"
          onClick={() => setWriting(true)}
          className="flex w-full items-center gap-2 rounded-lg border border-dashed border-[var(--line)] px-3 py-2 text-[0.8rem] text-[var(--ink-soft)] hover:border-[var(--ink-soft)]"
        >
          <MessageSquarePlus size={14} /> Comment on the {wholeLabel}
        </button>
      )}

      {threads.length === 0 && (
        <p className="px-1 text-[0.8rem] leading-relaxed text-[var(--muted)]">
          {kind === "image"
            ? "Draw on the image to comment on an area."
            : kind === "pdf"
              ? "Select text, or mark an area, to comment on it."
              : kind === "diff"
                ? "Click or drag line numbers, or select code, to comment on lines. Comment on file covers a whole file."
                : "Select any passage in the file to comment on it."}
        </p>
      )}

      {whole.map(card)}
      {kind === "diff"
        ? groupByFile(placed).map((g) => (
            <section key={g.path} className="space-y-3 pt-1">
              <h3 className="truncate font-mono text-[0.72rem] font-medium text-[var(--ink-soft)]" title={g.path}>
                {g.path}
              </h3>
              {g.threads.map(card)}
            </section>
          ))
        : placed.map(card)}

      {changed.length > 0 && (
        <section className="space-y-3 pt-2">
          <h3 className="flex items-center gap-1.5 text-[0.75rem] font-semibold uppercase tracking-wider text-[var(--agent)]">
            <FileDiff size={12} /> Code changed · lines rewritten
          </h3>
          {changed.map(card)}
        </section>
      )}

      {lost.length > 0 && (
        <section className="space-y-3 pt-2">
          <h3 className="flex items-center gap-1.5 text-[0.75rem] font-semibold uppercase tracking-wider text-[var(--muted)]">
            <Unlink size={12} /> {kind === "diff" ? "Lost · file no longer in the diff" : "Lost · passage no longer in the file"}
          </h3>
          {lost.map(card)}
        </section>
      )}
    </div>
  );
}
