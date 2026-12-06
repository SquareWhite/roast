// The one comment box: new comments, replies and draft edits. Written for roast.
// Without @agent the text becomes (or stays) a draft; with @agent it goes to
// the agent at once, and the send button says so before you press it.
// Enter sends, Shift+Enter is a new line (lib/submitKey.ts); ⌘↵ (Ctrl+Enter
// off a Mac) sends what's typed and lets App submit the review. A cut's note
// ("cut" mode, or an edit of one with `optional`) may be empty. In "cut" mode
// the cut is already made: the box only adds its note, Esc skips it. "thumbs"
// mode is the same for a 👍 just made.

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { AtSign, Send } from "lucide-react";
import { mentionsAgent } from "../../../src/shared/types.ts";
import { cn } from "@/lib/utils.ts";
import { isImeCompositionKey, isSubmitKey } from "../lib/submitKey.ts";
import { isSubmitChord, MAC_KEYS } from "../lib/submitShortcut.ts";
import { Button } from "./ui/button.tsx";
import { Kbd } from "./ui/kbd.tsx";
import { Textarea } from "./ui/textarea.tsx";

interface Props {
  /** Any mode can ask the agent: an edit that adds @agent sends the draft. "cut" / "thumbs": the note of a cut or a 👍 just made, optional. */
  mode: "comment" | "reply" | "edit" | "cut" | "thumbs";
  /** The text may be empty (a cut's note). On in "cut" and "thumbs" modes. */
  optional?: boolean;
  initial?: string;
  placeholder?: string;
  autoFocus?: boolean;
  onSend: (text: string) => void;
  onCancel?: () => void;
  /** The agent is away: say that an ask waits for it. */
  offline?: boolean;
  /** The line under the box when it doesn't ask the agent (each mode has its own). */
  hint?: string;
}

/** `@` or `@ag…` right before the caret, at a word start. */
function mentionAt(text: string, caret: number): number | null {
  const m = /(^|[^\w@])@(\w*)$/.exec(text.slice(0, caret));
  if (!m || !"agent".startsWith(m[2]!.toLowerCase()) || m[2]!.toLowerCase() === "agent") return null;
  return caret - m[2]!.length - 1;
}

export function CommentBox({ mode, optional = mode === "cut" || mode === "thumbs", initial = "", placeholder, autoFocus, onSend, onCancel, offline, hint }: Props) {
  const [text, setText] = useState(initial);
  /** The note of a cut or a 👍 already made. */
  const note = mode === "cut" || mode === "thumbs";
  const [caret, setCaret] = useState(initial.length);
  const ref = useRef<HTMLTextAreaElement>(null);
  // An edit that adds @agent sends the draft at once, like a new @agent message.
  const asks = mentionsAgent(text);
  const mention = mentionAt(text, caret);

  // Grows with the text (for browsers without `field-sizing: content`), up to 320px.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || CSS.supports?.("field-sizing", "content")) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 320)}px`;
  }, [text]);

  useEffect(() => {
    const el = ref.current;
    if (!autoFocus || !el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, [autoFocus]);

  const send = () => {
    const t = text.trim();
    if (!t && !optional) return;
    onSend(t);
    setText("");
  };

  const pickMention = () => {
    if (mention === null) return;
    const next = text.slice(0, mention) + "@agent " + text.slice(caret);
    const at = mention + "@agent ".length;
    setText(next);
    setCaret(at);
    requestAnimationFrame(() => ref.current?.setSelectionRange(at, at));
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeCompositionKey(e)) return;
    if (isSubmitChord(e, MAC_KEYS)) {
      // ⌘↵ / Ctrl+Enter: what's typed is saved as Enter would save it, then
      // App's window listener submits the review (lib/submitShortcut.ts). A
      // held-down repeat saves nothing more.
      e.preventDefault();
      if (!e.repeat && text.trim()) send();
      return;
    }
    if (mention !== null && (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey))) {
      e.preventDefault();
      pickMention();
    } else if (isSubmitKey(e)) {
      e.preventDefault();
      send();
    } else if (e.key === "Escape" && onCancel) {
      e.preventDefault();
      onCancel();
    }
  };

  const label =
    asks ? (offline ? "Ask agent when back" : "Ask agent now") : mode === "edit" ? "Save draft" : mode === "reply" ? "Add reply draft" : note ? "Save note" : "Add draft";

  return (
    <div className="relative" data-comment-box>
      <Textarea
        ref={ref}
        value={text}
        rows={2}
        aria-label={mode === "reply" ? "Reply" : mode === "edit" ? "Edit draft" : mode === "cut" ? "Note on the cut" : mode === "thumbs" ? "Note on the thumbs up" : "Comment"}
        placeholder={placeholder ?? (mode === "reply" ? "Reply… (@agent to ask now)" : note ? "Add a note (optional)" : "Comment… (@agent to ask now)")}
        onChange={(e) => {
          setText(e.target.value);
          setCaret(e.target.selectionStart);
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onKeyDown={onKey}
        className={cn("max-h-80 min-h-[3.75rem]", asks && "border-agent/70 focus-visible:border-agent focus-visible:ring-agent/25")}
      />
      {mention !== null && (
        <button
          type="button"
          onMouseDown={(e) => {
            e.preventDefault();
            pickMention();
          }}
          className="roast-arrive absolute top-full left-2 z-20 mt-1 flex items-center gap-1.5 rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md outline-none hover:bg-accent"
        >
          <AtSign className="size-3 text-agent" />
          <span className="font-medium">agent</span>
          <span className="text-muted-foreground">ask now</span>
          <Kbd>Tab</Kbd>
        </button>
      )}
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className={cn("min-w-0 text-[11.5px] leading-snug text-muted-foreground transition-colors duration-150", asks && "text-agent")}>
          {asks ? "Goes to the agent right away" : (hint ?? (mode === "edit" ? "Still a draft until Submit" : mode === "cut" ? "The cut waits as a draft until Submit" : mode === "thumbs" ? "The 👍 waits as a draft until Submit" : "Waits as a draft until Submit"))}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          {onCancel && !note && (
            <Button variant="ghost" size="xs" onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button variant={asks ? "agent" : "default"} size="xs" onClick={send} disabled={!text.trim() && !optional} className="px-2.5">
            {asks ? <AtSign className="size-3" /> : <Send className="size-3" />}
            {label}
          </Button>
        </div>
      </div>
      <p data-keys-hint className="mt-1.5 text-[11px] leading-snug text-muted-foreground/90">
        {note ? (
          <>
            <Kbd>Enter</Kbd> to save · <Kbd>Esc</Kbd> to skip the note
          </>
        ) : (
          <>
            <Kbd>Enter</Kbd> to send · <Kbd>Shift+Enter</Kbd> for a new line
          </>
        )}
      </p>
    </div>
  );
}
