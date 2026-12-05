// The tab's Submit button: always labelled "Submit"; the hint says what it does.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Message, ReviewState, Thread } from "../src/shared/types.ts";
import { submitButton } from "../ui/src/lib/submit.ts";

const AT = "2026-01-01T00:00:00Z";
const msg = (id: string, status: Message["status"]): Message => ({
  id,
  author: "you",
  text: "x",
  createdAt: AT,
  status,
  mentionsAgent: false,
  ...(status === "sent" ? { round: 1 } : {}),
});
const thread = (id: string, state: Thread["state"], messages: Message[]): Thread => ({ id, anchor: null, state, lost: false, messages });
const review = (threads: Thread[], finished = false): ReviewState => ({ version: 1, file: "spec.md", round: 2, finished, threads });
const opts = { queued: false, finished: false, offline: false };

test("Submit with drafts: label stays Submit, hint counts the drafts", () => {
  const s = review([thread("c_0001", "open", [msg("m_00000001", "draft"), msg("m_00000002", "draft")]), thread("c_0002", "open", [msg("m_00000003", "draft")])]);
  assert.deepEqual(submitButton({ ...opts, state: s }), {
    label: "Submit",
    disabled: false,
    hint: "Sends 3 drafts: the agent replies and edits the file",
  });
  const one = review([thread("c_0001", "open", [msg("m_00000001", "draft")])]);
  assert.equal(submitButton({ ...opts, state: one, offline: true }).hint, "Sends 1 draft when the agent is back");
  assert.equal(submitButton({ ...opts, state: one, offline: true }).label, "Submit");
  const diff: ReviewState = { ...one, file: "feature~login@main", diff: { target: { kind: "base", ref: "main" }, branch: "feature/login" } };
  assert.equal(submitButton({ ...opts, state: diff }).hint, "Sends 1 draft: the agent replies and edits the code", "a diff review: the agent edits code");
});

test("every thread resolved: Submit finishes, label still Submit", () => {
  const s = review([thread("c_0001", "resolved", [msg("m_00000001", "sent")])]);
  assert.deepEqual(submitButton({ ...opts, state: s }), { label: "Submit", disabled: false, hint: "Everything's resolved: Submit finishes the review" });
});

test("nothing new with open threads, a queued Submit, no state: disabled Submit", () => {
  const open = review([thread("c_0001", "open", [msg("m_00000001", "sent")])]);
  assert.deepEqual(submitButton({ ...opts, state: open }), { label: "Submit", disabled: true, hint: "Nothing new to send" });
  const drafts = review([thread("c_0001", "open", [msg("m_00000001", "draft")])]);
  assert.deepEqual(submitButton({ ...opts, state: drafts, queued: true }), { label: "Submit", disabled: true, hint: "Submit queued" });
  assert.equal(submitButton({ ...opts, state: null }).disabled, true);
});

test("after the review finishes: disabled Submit, hint says it's finished", () => {
  const s = review([thread("c_0001", "resolved", [msg("m_00000001", "sent")])], true);
  assert.deepEqual(submitButton({ ...opts, state: s, finished: true }), { label: "Submit", disabled: true, hint: "Review finished" });
});
