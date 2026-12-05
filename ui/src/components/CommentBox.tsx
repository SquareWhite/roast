// The one comment box: new comments, replies and draft edits. Written for roast.
// Without @agent the text becomes (or stays) a draft; with @agent it goes to
// the agent at once, and the send button says so before you press it.
// Enter sends, Shift+Enter is a new line (lib/submitKey.ts).

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { AtSign, Send } from "lucide-react";
import { mentionsAgent } from "../../../src/shared/types.ts";
import { isImeCompositionKey, isSubmitKey } from "../lib/submitKey.ts";

interface Props {
  /** Any mode can ask the agent: an edit that adds @agent sends the draft. */
  mode: "comment" | "reply" | "edit";
  initial?: string;
  placeholder?: string;
  autoFocus?: boolean;
  onSend: (text: string) => void;
  onCancel?: () => void;
  /** The agent is away: say that an ask waits for it. */
  offline?: boolean;
}

/** `@` or `@ag…` right before the caret, at a word start. */
function mentionAt(text: string, caret: number): number | null {
  const m = /(^|[^\w@])@(\w*)$/.exec(text.slice(0, caret));
  if (!m || !"agent".startsWith(m[2]!.toLowerCase()) || m[2]!.toLowerCase() === "agent") return null;
  return caret - m[2]!.length - 1;
}

export function CommentBox({ mode, initial = "", placeholder, autoFocus, onSend, onCancel, offline }: Props) {
  const [text, setText] = useState(initial);
  const [caret, setCaret] = useState(initial.length);
  const ref = useRef<HTMLTextAreaElement>(null);
  // An edit that adds @agent sends the draft at once, like a new @agent message.
  const asks = mentionsAgent(text);
  const mention = mentionAt(text, caret);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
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
    if (!t) return;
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
    asks ? (offline ? "Ask agent when back" : "Ask agent now") : mode === "edit" ? "Save draft" : mode === "reply" ? "Add reply draft" : "Add draft";

  return (
    <div className="relative">
      <textarea
        ref={ref}
        value={text}
        rows={2}
        placeholder={placeholder ?? (mode === "reply" ? "Reply… (@agent to ask now)" : "Comment… (@agent to ask now)")}
        onChange={(e) => {
          setText(e.target.value);
          setCaret(e.target.selectionStart);
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onKeyDown={onKey}
        className={`block w-full resize-none rounded-md border bg-[var(--surface)] px-2.5 py-2 text-[0.9rem] leading-snug text-[var(--ink)] outline-none placeholder:text-[var(--muted)] focus:ring-2 ${
          asks ? "border-[var(--agent)] focus:ring-[var(--agent-soft)]" : "border-[var(--line)] focus:ring-[var(--ring)]"
        }`}
      />
      {mention !== null && (
        <button
          type="button"
          onMouseDown={(e) => {
            e.preventDefault();
            pickMention();
          }}
          className="absolute left-2 top-full z-20 mt-1 flex items-center gap-1.5 rounded-md border border-[var(--line)] bg-[var(--surface)] px-2 py-1 text-xs shadow-md"
        >
          <AtSign size={12} className="text-[var(--agent)]" />
          <span className="font-medium">agent</span>
          <span className="text-[var(--muted)]">ask now · Tab</span>
        </button>
      )}
      <div className="mt-1.5 flex items-center justify-between gap-2">
        <span className="flex min-w-0 flex-col text-[0.7rem] leading-snug text-[var(--muted)]">
          <span>{asks ? "Goes to the agent right away" : mode === "edit" ? "Still a draft until Submit" : "Waits as a draft until Submit"}</span>
          <span data-keys-hint className="text-[0.65rem] opacity-80">Enter to send · Shift+Enter for a new line</span>
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          {onCancel && (
            <button type="button" onClick={onCancel} className="rounded px-2 py-1 text-xs text-[var(--muted)] hover:text-[var(--ink)]">
              Cancel
            </button>
          )}
          <button
            type="button"
            onClick={send}
            disabled={!text.trim()}
            title="Enter"
            className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium disabled:opacity-40 ${
              asks ? "bg-[var(--agent)] text-[var(--on-agent)]" : "bg-[var(--accent)] text-[var(--on-accent)]"
            }`}
          >
            {asks ? <AtSign size={12} /> : <Send size={12} />}
            {label}
          </button>
        </div>
      </div>
    </div>
  );
}
