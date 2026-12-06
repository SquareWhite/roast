// What a selection (or a gutter pick) offers: Comment, 👍 and Cut. Comment
// opens the box for the comment; 👍 and Cut are made at once, then offer
// their optional note (CutNote). Shared by the text views (App), PDF text
// (pdf/PdfView) and web pages (WebView).
// The Cut button sits beside Comment as Plannotator's selection toolbar puts
// Delete (packages/ui/components/AnnotationToolbar.tsx, the DELETION button);
// the 👍 is that toolbar's 👍 "Looks good" button (THUMBS_UP_LABEL).
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.

import type { ReactNode } from "react";
import { MessageSquare, Scissors, Undo2 } from "lucide-react";
import { cn } from "@/lib/utils.ts";
import { THUMBS_UP } from "../lib/thumbs.ts";
import { CommentBox } from "./CommentBox.tsx";
import { Badge } from "./ui/badge.tsx";
import { Button } from "./ui/button.tsx";

/** The emoji as an icon, sized like the lucide ones beside it. */
function ThumbsUpIcon({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cn("block text-center leading-none", className)}>
      {THUMBS_UP}
    </span>
  );
}

const THUMBS_TITLE = "Thumbs up: tell the agent you like this passage";

/** The buttons over a fresh selection. No `onCut` / `onThumbsUp`: that button isn't offered (a cut needs text it can strike). */
export function SelectionButtons({ onComment, onThumbsUp, onCut }: { onComment: () => void; onThumbsUp?: () => void; onCut?: () => void }) {
  return (
    <div className="flex items-center gap-0.5">
      <Button variant="ghost" size="sm" onMouseDown={(e) => e.preventDefault()} onClick={onComment} className="text-foreground">
        <MessageSquare className="size-3.5" /> Comment
      </Button>
      {onThumbsUp && (
        <Button
          variant="ghost"
          size="icon-sm"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onThumbsUp}
          aria-label="Thumbs up"
          title={THUMBS_TITLE}
          data-thumbs-up
          className="hover:bg-ok"
        >
          <ThumbsUpIcon className="size-3.5 text-[13px]" />
        </Button>
      )}
      {onCut && (
        <Button
          variant="ghost"
          size="sm"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onCut}
          title="Ask the agent to remove this passage"
          className="text-destructive hover:bg-destructive/10 hover:text-destructive"
        >
          <Scissors className="size-3.5" /> Cut
        </Button>
      )}
    </div>
  );
}

interface FormProps {
  /** The passage, or a label for it (a diff's whole file). */
  quote: string;
  offline: boolean;
  onSend: (text: string) => void;
  onCancel: () => void;
  /** Gives the passage a 👍 instead, at once. Unset: no 👍 button. */
  onThumbsUp?: () => void;
  /** Cuts the passage instead, at once. Unset: this passage can't be cut. */
  onCut?: () => void;
}

/** The box for a new comment, with 👍 and Cut buttons beside Comment when the passage can take them. */
export function NewThreadForm({ quote, offline, onSend, onCancel, onThumbsUp, onCut }: FormProps) {
  return (
    <>
      {(onThumbsUp || onCut) && (
        <div role="group" aria-label={onCut ? "Comment, thumbs up or cut" : "Comment or thumbs up"} className="mb-2 inline-flex rounded-md bg-muted p-0.5 text-[12px]">
          <ModeButton on>
            <MessageSquare className="size-3" /> Comment
          </ModeButton>
          {onThumbsUp && (
            <ModeButton onClick={onThumbsUp} title={THUMBS_TITLE} label="Thumbs up">
              <ThumbsUpIcon className="size-3 text-[11px]" />
            </ModeButton>
          )}
          {onCut && (
            <ModeButton cut onClick={onCut} title="Cut it now: ask the agent to remove this passage">
              <Scissors className="size-3" /> Cut
            </ModeButton>
          )}
        </div>
      )}
      <blockquote className="mb-2.5 line-clamp-2 border-l-2 border-highlight pl-2 text-[12.5px] leading-snug text-soft-foreground italic">{quote}</blockquote>
      <CommentBox mode="comment" autoFocus offline={offline} onSend={onSend} onCancel={onCancel} />
    </>
  );
}

function ModeButton({ on = false, cut, onClick, title, label, children }: { on?: boolean; cut?: boolean; onClick?: () => void; title?: string; label?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      title={title}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cn(
        "flex items-center gap-1 rounded-[5px] px-2 py-0.5 font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/45",
        on ? "cursor-default bg-card text-foreground shadow-xs" : cut ? "text-destructive/85 hover:bg-destructive/10 hover:text-destructive" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

/**
 * Right after Cut (or 👍): the cut is made (struck through, a draft), or the
 * 👍 is (a draft comment). Here you may add a note, Enter saves it (Enter
 * with nothing just closes), Esc or a click outside closes and keeps the cut
 * or 👍, Undo drops it.
 */
export function CutNote({ kind = "cut", offline, onSave, onClose, onUndo }: { kind?: "cut" | "thumbs"; offline: boolean; onSave: (note: string) => void; onClose: () => void; onUndo: () => void }) {
  return (
    // A press on the box's blank parts (the second click of a fast double-click on Cut) keeps the focus in the note.
    <div data-cut-note data-note-kind={kind} onMouseDown={(e) => !(e.target as Element).closest("textarea") && e.preventDefault()}>
      <div className="mb-2 flex items-center justify-between gap-2">
        {kind === "thumbs" ? (
          <Badge variant="thumbs">
            <ThumbsUpIcon /> Thumbs up
          </Badge>
        ) : (
          <Badge variant="cut">
            <Scissors /> Cut
          </Badge>
        )}
        <Button variant="ghost" size="xs" onMouseDown={(e) => e.preventDefault()} onClick={onUndo} className="-my-1 text-muted-foreground">
          <Undo2 className="size-3" /> Undo
        </Button>
      </div>
      <CommentBox
        mode={kind}
        autoFocus
        offline={offline}
        onSend={(note) => {
          if (note) onSave(note);
          onClose();
        }}
        onCancel={onClose}
      />
    </div>
  );
}
