// What a selection (or a gutter pick) offers: Comment and Cut. Comment opens
// the box for the comment; Cut cuts at once, then offers the cut's optional
// note (CutNote). Shared by the text views (App) and PDF text (pdf/PdfView).
// The Cut button sits beside Comment as Plannotator's selection toolbar puts
// Delete (packages/ui/components/AnnotationToolbar.tsx, the DELETION button).
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.

import type { ReactNode } from "react";
import { MessageSquare, Scissors, Undo2 } from "lucide-react";
import { cn } from "@/lib/utils.ts";
import { CommentBox } from "./CommentBox.tsx";
import { Badge } from "./ui/badge.tsx";
import { Button } from "./ui/button.tsx";

/** The buttons over a fresh selection. No `onCut`: only Comment (a cut needs text it can strike). */
export function SelectionButtons({ onComment, onCut }: { onComment: () => void; onCut?: () => void }) {
  return (
    <div className="flex items-center gap-0.5">
      <Button variant="ghost" size="sm" onMouseDown={(e) => e.preventDefault()} onClick={onComment} className="text-foreground">
        <MessageSquare className="size-3.5" /> Comment
      </Button>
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
  /** Cuts the passage instead, at once. Unset: this passage can't be cut. */
  onCut?: () => void;
}

/** The box for a new comment, with a Cut button beside Comment when the passage can be cut. */
export function NewThreadForm({ quote, offline, onSend, onCancel, onCut }: FormProps) {
  return (
    <>
      {onCut && (
        <div role="group" aria-label="Comment or cut" className="mb-2 inline-flex rounded-md bg-muted p-0.5 text-[12px]">
          <ModeButton on>
            <MessageSquare className="size-3" /> Comment
          </ModeButton>
          <ModeButton cut onClick={onCut} title="Cut it now: ask the agent to remove this passage">
            <Scissors className="size-3" /> Cut
          </ModeButton>
        </div>
      )}
      <blockquote className="mb-2.5 line-clamp-2 border-l-2 border-highlight pl-2 text-[12.5px] leading-snug text-soft-foreground italic">{quote}</blockquote>
      <CommentBox mode="comment" autoFocus offline={offline} onSend={onSend} onCancel={onCancel} />
    </>
  );
}

function ModeButton({ on = false, cut, onClick, title, children }: { on?: boolean; cut?: boolean; onClick?: () => void; title?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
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
 * Right after Cut: the cut is made (struck through, a draft). Here you may
 * add a note, Enter saves it (Enter with nothing just closes), Esc or a
 * click outside closes and keeps the cut, Undo drops it.
 */
export function CutNote({ offline, onSave, onClose, onUndo }: { offline: boolean; onSave: (note: string) => void; onClose: () => void; onUndo: () => void }) {
  return (
    // A press on the box's blank parts (the second click of a fast double-click on Cut) keeps the focus in the note.
    <div data-cut-note onMouseDown={(e) => !(e.target as Element).closest("textarea") && e.preventDefault()}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <Badge variant="cut">
          <Scissors /> Cut
        </Badge>
        <Button variant="ghost" size="xs" onMouseDown={(e) => e.preventDefault()} onClick={onUndo} className="-my-1 text-muted-foreground">
          <Undo2 className="size-3" /> Undo
        </Button>
      </div>
      <CommentBox
        mode="cut"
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
