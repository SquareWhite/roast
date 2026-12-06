// The Submit button at the right end of the tool dock. Pure, so tests can check it.
//
// The button always reads "Submit"; the hint beside it says what Submit will
// do (send N drafts, or finish the review). After the review finishes, the
// button is just disabled and the hint says so.

import { canSubmit } from "../../../src/shared/api.ts";
import type { ReviewState } from "../../../src/shared/types.ts";
import { applyOps, type Op } from "./queue.ts";

export interface SubmitButton {
  label: "Submit";
  disabled: boolean;
  hint: string;
}

export function submitButton(opts: {
  /** The review as the tab shows it (queued changes applied), or null before it loads. */
  state: ReviewState | null;
  /** A Submit is waiting in the outbox. */
  queued: boolean;
  /** The review is finished (this tab's Submit finished it, or the state says so). */
  finished: boolean;
  /** The agent is working: no `roast` server is up. */
  offline: boolean;
}): SubmitButton {
  const { state, queued, finished, offline } = opts;
  const drafts = state ? state.threads.reduce((n, t) => n + t.messages.filter((m) => m.status === "draft").length, 0) : 0;
  const disabled = !state || !canSubmit(state) || queued || (finished && drafts === 0);
  const count = `${drafts} draft${drafts === 1 ? "" : "s"}`;
  const hint = queued
    ? "Submit queued"
    : finished && drafts === 0
      ? "Review finished"
      : disabled
        ? "Nothing new to send"
        : drafts > 0
          ? offline
            ? `Sends ${count} when the agent is back`
            : `Sends ${count}: the agent replies and edits the ${state?.diff ? "code" : "file"}`
          : "Everything's resolved: Submit finishes the review";
  return { label: "Submit", disabled, hint };
}

/**
 * Submit as it would be this instant: the review as stored with the outbox
 * applied (a comment box's text saved a moment ago counts; a Submit already
 * queued greys it out, so ⌘↵ held or pressed twice never submits twice).
 */
export function submitNow(base: ReviewState, ops: readonly Op[], opts: { outcomeFinished: boolean; offline: boolean }): SubmitButton {
  const now = applyOps(base, ops);
  return submitButton({ state: now.state, queued: now.submitQueued, finished: opts.outcomeFinished || now.state.finished, offline: opts.offline });
}
