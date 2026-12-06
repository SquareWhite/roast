// ⌘↵ (Ctrl+Enter off a Mac) submits the review: which keys count, and
// whether Submit would do something with the outbox as it is that instant.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Anchor, Message, ReviewState, Thread } from "../src/shared/types.ts";
import type { Op } from "../ui/src/lib/queue.ts";
import { submitNow } from "../ui/src/lib/submit.ts";
import { isApple, isSubmitChord, isSubmitShortcut, submitKeysLabel, submitShortcut } from "../ui/src/lib/submitShortcut.ts";

const enter = { key: "Enter" };

test("⌘↵ on a Mac, Ctrl+Enter elsewhere; not both, not with Shift or Alt", () => {
  assert.equal(isSubmitShortcut({ ...enter, metaKey: true }, true), true);
  assert.equal(isSubmitShortcut({ ...enter, ctrlKey: true }, true), false);
  assert.equal(isSubmitShortcut({ ...enter, ctrlKey: true }, false), true);
  assert.equal(isSubmitShortcut({ ...enter, metaKey: true }, false), false);
  assert.equal(isSubmitShortcut({ ...enter, metaKey: true, ctrlKey: true }, true), false);
  assert.equal(isSubmitShortcut({ ...enter, metaKey: true, shiftKey: true }, true), false);
  assert.equal(isSubmitShortcut({ ...enter, metaKey: true, altKey: true }, true), false);
  assert.equal(isSubmitShortcut(enter, true), false);
  assert.equal(isSubmitShortcut({ key: "s", metaKey: true }, true), false);
  assert.equal(submitKeysLabel(true), "⌘↵");
  assert.equal(submitKeysLabel(false), "Ctrl↵");
  assert.equal(isApple("MacIntel"), true);
  assert.equal(isApple("Win32"), false);
});

test("never in an input method's composition, never on key repeat", () => {
  assert.equal(isSubmitShortcut({ ...enter, metaKey: true, isComposing: true }, true), false);
  assert.equal(isSubmitShortcut({ ...enter, metaKey: true, keyCode: 229 }, true), false);
  assert.equal(isSubmitShortcut({ ...enter, metaKey: true, nativeEvent: { isComposing: true } }, true), false);
  assert.equal(isSubmitShortcut({ ...enter, metaKey: true, repeat: true }, true), false);
  // A box still keeps a held-down chord's key to itself (no new line), and saves nothing more.
  assert.equal(isSubmitChord({ ...enter, metaKey: true, repeat: true }, true), true);
  assert.equal(isSubmitChord({ ...enter, metaKey: true, isComposing: true }, true), false);
});

test("submitShortcut: submits when Submit would do something, else refused; not the shortcut, nothing asked", () => {
  let asked = 0;
  const can = (ok: boolean) => () => {
    asked++;
    return ok;
  };
  assert.equal(submitShortcut({ ...enter, metaKey: true }, true, can(true)), "submitted");
  assert.equal(submitShortcut({ ...enter, metaKey: true }, true, can(false)), "refused");
  assert.equal(asked, 2);
  assert.equal(submitShortcut({ ...enter, metaKey: true, repeat: true }, true, can(true)), null);
  assert.equal(submitShortcut({ ...enter, ctrlKey: true }, true, can(true)), null);
  assert.equal(asked, 2);
});

const AT = "2026-01-01T00:00:00Z";
const msg = (id: string, status: Message["status"]): Message => ({ id, author: "you", text: "x", createdAt: AT, status, mentionsAgent: false, ...(status === "sent" ? { round: 1 } : {}) });
const thread = (id: string, state: Thread["state"], messages: Message[]): Thread => ({ id, anchor: null, state, lost: false, messages });
const review = (threads: Thread[]): ReviewState => ({ version: 1, file: "spec.md", round: 1, finished: false, threads });
const opts = { outcomeFinished: false, offline: false };
const ANCHOR: Anchor = { quote: "Lanterns", startLine: 3, endLine: 3 };
const create = (text: string): Op => ({ kind: "create", opId: "tmp_o1", threadId: "tmp_c1", messageId: "tmp_m1", anchor: ANCHOR, text, at: AT });

test("submitNow: a comment box's text saved a moment ago counts; a queued Submit greys it out", () => {
  // An open thread, nothing to send: refused.
  const base = review([thread("c_0001", "open", [msg("m_00000001", "sent")])]);
  assert.equal(submitNow(base, [], opts).disabled, true);
  // The box's text, just queued as a draft: now Submit sends it.
  assert.equal(submitNow(base, [create("Shorter, please.")], opts).disabled, false);
  // An @agent message isn't a draft: still nothing for Submit.
  assert.equal(submitNow(base, [create("@agent which one?")], opts).disabled, true);
  // Pressed twice (or held): the second finds a Submit queued.
  assert.equal(submitNow(base, [create("x"), { kind: "submit", opId: "tmp_o2" }], opts).disabled, true);
  // Everything resolved: Submit finishes the review; once finished, nothing.
  const done = review([thread("c_0001", "resolved", [msg("m_00000001", "sent")])]);
  assert.equal(submitNow(done, [], opts).disabled, false);
  assert.equal(submitNow(done, [], { ...opts, outcomeFinished: true }).disabled, true);
});
