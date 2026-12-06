// Margin cards: each open thread of a text view (markdown, code) as a card in
// the right margin, beside its passage, when the Threads panel isn't pinned
// and the stage is wide enough (TextStage.tsx decides). A card folds to its
// gist: where it is, your first message and the agent's last reply; a draft
// is in the draft yellow; a cut draft is one line with "Add note". Click a
// card to focus it: it opens to the whole thread (ThreadCard's popover
// variant), at the same width. Cards stack without overlapping
// (lib/margin.ts `stackCards`). A cut just made opens its card asking for
// the note (`noting`): the card does what CutNote's popover does elsewhere.
// Written for roast from the approved mockup.

import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Scissors } from "lucide-react";
import type { FileKind } from "../../../../src/shared/fileKinds.ts";
import type { Thread } from "../../../../src/shared/types.ts";
import { cn } from "@/lib/utils.ts";
import { lineLabel, type Span } from "../../lib/anchor.ts";
import { isCut } from "../../lib/cut.ts";
import { figureWhere, isFigureAnchor } from "../../lib/figures.ts";
import { CARD_WIDTH, noteCardKey, STACK_GAP, stackCards, type NoteCard } from "../../lib/margin.ts";
import { lastAgentMessage, threadCategory } from "../../lib/threadsModel.ts";
import { CommentBox } from "../CommentBox.tsx";
import type { Located } from "../../lib/locate.ts";
import { ThreadCard, waitingForAgent, Working, type CutNoting, type ThreadActions } from "../threads/ThreadCard.tsx";
import { Button } from "../ui/button.tsx";

export interface MarginCardsProps {
  kind: FileKind | undefined;
  /** The threads that get a card (open, on a passage), in reading order. */
  threads: Thread[];
  spans: ReadonlyMap<string, Span | null>;
  /** Where a thread's passage is on screen now (viewport pixels). */
  located: (id: string) => Located | null;
  /** The box the cards are placed in (its top is their 0). */
  frame: RefObject<HTMLElement | null>;
  /** The cards' left edge in that box. */
  left: number;
  focusId: string | null;
  onFocus: (id: string | null) => void;
  pending: Set<string>;
  actions: ThreadActions;
  offline: boolean;
  /** The ids that have a card on screen now (App opens those here, not in a popover). */
  onShown: (ids: ReadonlySet<string>) => void;
  /** A cut just made: its card opens asking for the note. */
  noting?: MarginNoting | null;
}

/** A cut just made, whose card asks for its note. */
export type MarginNoting = NoteCard & CutNoting;

const sameTops = (a: Map<string, number>, b: Map<string, number>) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);

export function MarginCards({ kind, threads: given, spans, located, frame, left, focusId, onFocus, pending, actions, offline, onShown, noting = null }: MarginCardsProps) {
  const [tops, setTops] = useState<Map<string, number>>(() => new Map());
  const els = useRef(new Map<string, HTMLElement>());
  const observer = useRef<ResizeObserver | null>(null);

  // The cut whose note is asked for, as last seen, and where its passage was: when the queue has sent it
  // and the server's copy isn't loaded yet, the view lacks it for a moment; its card stays, with what you typed.
  const noted = useRef<{ t: Thread; want: number | null } | null>(null);
  const notedNow = given.find((t) => noteCardKey(t.id, noting) !== null);
  if (notedNow) noted.current = { t: notedNow, want: noted.current?.want ?? null };
  else if (!noting || (noted.current && noteCardKey(noted.current.t.id, noting) === null)) noted.current = null;
  const ghost = !notedNow && noted.current ? noted.current.t : null;
  const threads = ghost ? [...given, ghost] : given;
  /** The card asking for a cut's note is open, even the moment its id swaps (focus follows the new id a render later). */
  const openId = notedNow?.id ?? ghost?.id ?? focusId;

  // Where each card goes: by its passage, stacked. Read after every render (the
  // doc may have moved), and again when the doc or a card changes size.
  const measure = () => {
    const box = frame.current;
    if (!box) return;
    const base = box.getBoundingClientRect().top;
    const spots: { id: string; want: number; height: number; order: number }[] = [];
    threads.forEach((t, order) => {
      const rects = located(t.id)?.rects ?? [];
      const r = rects.find((x) => x.width > 0 || x.height > 0) ?? rects[0];
      const note = noted.current && noted.current.t.id === t.id ? noted.current : null;
      if (note && r) note.want = r.top - base;
      const want = r ? r.top - base : note?.want;
      if (want === null || want === undefined) return;
      spots.push({ id: t.id, want, height: els.current.get(t.id)?.offsetHeight ?? 72, order });
    });
    spots.sort((a, b) => a.want - b.want || a.order - b.order);
    const next = stackCards(spots, openId, STACK_GAP, 8);
    setTops((prev) => (sameTops(prev, next) ? prev : next));
  };
  const measureRef = useRef(measure);
  measureRef.current = measure;
  useLayoutEffect(() => measureRef.current());

  useLayoutEffect(() => {
    const box = frame.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    let frameId = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(() => measureRef.current());
    });
    ro.observe(box);
    for (const el of els.current.values()) ro.observe(el);
    observer.current = ro;
    return () => {
      cancelAnimationFrame(frameId);
      ro.disconnect();
      observer.current = null;
    };
  }, [frame]);

  const shownKey = [...tops.keys()].join("\n");
  useLayoutEffect(() => {
    onShown(new Set(shownKey ? shownKey.split("\n") : []));
  }, [shownKey, onShown]);

  // One ref callback per card, kept, so a card isn't dropped and observed again on every render.
  const refs = useRef(new Map<string, (el: HTMLElement | null) => void>());
  const setEl = (id: string) => {
    let ref = refs.current.get(id);
    if (!ref) {
      ref = (el: HTMLElement | null) => {
        const before = els.current.get(id);
        if (before && before !== el) observer.current?.unobserve(before);
        if (el) {
          els.current.set(id, el);
          observer.current?.observe(el);
        } else {
          els.current.delete(id);
          refs.current.delete(id);
        }
      };
      refs.current.set(id, ref);
    }
    return ref;
  };

  return (
    <div data-margin-cards className="absolute top-0" style={{ left, width: CARD_WIDTH }}>
      {threads.map((t) => {
        const noteKey = noteCardKey(t.id, noting);
        // Its top under the other id, until the next measure.
        const top = tops.get(t.id) ?? (noting && noteKey !== null ? (tops.get(noting.threadId) ?? tops.get(noting.madeAs)) : undefined);
        if (top === undefined) return null;
        const focused = t.id === openId;
        return (
          <div
            key={noteKey ?? t.id}
            ref={setEl(t.id)}
            data-margin-card={t.id}
            data-focused={focused ? "" : undefined}
            className={cn("absolute left-0 w-full transition-[top] duration-200 ease-out", focused && "z-10")}
            style={{ top }}
          >
            {focused ? (
              <div className="roast-hud-in overflow-hidden rounded-xl border border-highlight bg-card shadow-[0_0_0_3px_var(--highlight-glow),0_8px_22px_rgb(40_44_52/0.1)]">
                <ThreadCard
                  variant="popover"
                  kind={kind}
                  t={t}
                  span={spans.get(t.id)}
                  pending={pending}
                  focused
                  onFocus={() => {}}
                  actions={actions}
                  offline={offline}
                  onClose={() => onFocus(null)}
                  noting={noteKey !== null ? (noting ?? undefined) : undefined}
                />
              </div>
            ) : (
              <FoldedCard t={t} onOpen={() => onFocus(t.id)} actions={actions} offline={offline} />
            )}
          </div>
        );
      })}
    </div>
  );
}

/** "line 6", "lines 4–6", or a figure's name. */
function where(t: Thread): string {
  if (!t.anchor) return "";
  return isFigureAnchor(t.anchor) ? figureWhere(t.anchor) : lineLabel(t.anchor);
}

/** A card folded to its gist. */
function FoldedCard({ t, onOpen, actions, offline }: { t: Thread; onOpen: () => void; actions: ThreadActions; offline: boolean }) {
  const [noting, setNoting] = useState(false);
  const cut = isCut(t);
  const draft = threadCategory(t) === "drafts";
  const first = t.messages[0];
  const note = first && !(cut && first.text.trim() === "") ? first.text : null;
  const agent = lastAgentMessage(t);
  const waiting = waitingForAgent(t);
  const open = (e: { target: EventTarget }) => {
    if ((e.target as Element).closest("button, textarea")) return;
    onOpen();
  };

  // A cut draft with no note yet: one line, "Add note" on it.
  if (cut && draft && !note) {
    return (
      <article
        data-margin-folded
        data-cut-card
        tabIndex={0}
        aria-label={`Cut, ${where(t)}: draft`}
        onClick={open}
        onKeyDown={(e) => e.key === "Enter" && e.target === e.currentTarget && onOpen()}
        className="roast-hud-in cursor-pointer rounded-xl border border-draft-foreground/20 bg-draft px-3 py-1.5 text-[13px] text-draft-foreground shadow-hud outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {noting ? (
          <div className="py-1.5" onClick={(e) => e.stopPropagation()}>
            <CommentBox
              mode="edit"
              optional
              placeholder="Add a note (optional)"
              autoFocus
              offline={offline}
              onSend={(text) => {
                if (first) actions.edit(first.id, text);
                setNoting(false);
              }}
              onCancel={() => setNoting(false)}
            />
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <Scissors className="size-[15px] shrink-0" />
            <span className="truncate">Cut · draft</span>
            <span className="truncate text-xs opacity-75">{where(t)}</span>
            <Button variant="ghost" size="xs" onClick={() => setNoting(true)} className="-my-0.5 ml-auto text-draft-foreground hover:bg-draft-foreground/10 hover:text-draft-foreground">
              Add note
            </Button>
          </div>
        )}
      </article>
    );
  }

  return (
    <article
      data-margin-folded
      tabIndex={0}
      aria-label={`${cut ? "Cut" : "Thread"}, ${where(t)}${draft ? ": draft" : ""}`}
      onClick={open}
      onKeyDown={(e) => e.key === "Enter" && e.target === e.currentTarget && onOpen()}
      className={cn(
        "roast-hud-in cursor-pointer rounded-xl border px-3 py-2.5 text-[13.5px] leading-snug shadow-hud outline-none transition-[border-color] duration-150 focus-visible:ring-2 focus-visible:ring-ring",
        draft ? "border-draft-foreground/20 bg-draft hover:border-draft-foreground/40" : "border-border bg-card hover:border-foreground/20",
      )}
    >
      <div className={cn("mb-1 flex items-center gap-1.5 text-xs", draft ? "text-draft-foreground" : "text-muted-foreground")}>
        {cut ? <Scissors className="size-3 shrink-0" /> : <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", waiting ? "bg-agent" : "bg-highlight")} />}
        <span className="truncate">
          {cut ? "Cut · " : ""}
          {where(t)}
          {draft ? " · draft" : ""}
        </span>
      </div>
      {note && <p className="line-clamp-3 break-words whitespace-pre-wrap text-foreground">{note}</p>}
      {waiting ? (
        <Working className="mt-2 text-[12.5px]">waiting for the agent…</Working>
      ) : (
        agent && (
          <p className="mt-2 line-clamp-3 rounded-[9px] bg-agent/10 px-2.5 py-1.5 text-[13px] break-words text-foreground">
            <strong className="font-semibold text-agent">agent</strong> {agent}
          </p>
        )
      )}
    </article>
  );
}
