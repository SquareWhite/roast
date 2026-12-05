// The review state roast keeps next to the reviewed file, at
// `<dir>/.roast/<basename>.json`. The CLI, the server and the tab all read
// this shape; change it only together with every side.

export const STATE_VERSION = 1;

export type Author = "you" | "agent";

/** Where a thread sits in the file. `null` on a thread means the whole file. */
export interface Anchor {
  /** The selected text, as rendered in the tab. */
  quote: string;
  /** 1-based source lines of the quote in the markdown file. */
  startLine: number;
  endLine: number;
  /** Opaque data the tab uses to restore the exact highlight. The CLI and server never read it. */
  hint?: unknown;
}

export interface Message {
  /** `m_` + 8 hex chars. */
  id: string;
  author: Author;
  text: string;
  /** ISO 8601. */
  createdAt: string;
  /**
   * "draft": written by you, not yet sent to the agent. Only your messages
   * without @agent are ever drafts; Submit turns them into "sent".
   * "sent": the agent has been given it, or wrote it.
   */
  status: "draft" | "sent";
  /** Your message tags @agent (see `mentionsAgent`). Always false for the agent's messages. */
  mentionsAgent: boolean;
  /** The round the message went out in. Unset while a draft. */
  round?: number;
}

export interface Thread {
  /** `c_` + 4 hex chars. Shown to the agent, used by `roast reply`. */
  id: string;
  anchor: Anchor | null;
  state: "open" | "resolved";
  /** Who resolved it. Unset while open; cleared on reopen. */
  resolvedBy?: Author;
  /** The tab couldn't find the anchor's quote in the current file. The thread keeps its old anchor. */
  lost: boolean;
  messages: Message[];
}

export interface ReviewState {
  version: typeof STATE_VERSION;
  /** Basename of the reviewed file. */
  file: string;
  /**
   * The round in progress, from 1. Submit closes it: every draft is sent with
   * this round number, the agent gets the round's output, and `round` goes up by one.
   * @agent messages and agent replies are stamped with the round in progress.
   */
  round: number;
  /** A Submit with nothing new and every thread resolved ended the review. The next `roast` run reopens it. */
  finished: boolean;
  threads: Thread[];
}

/** True when the text tags @agent. */
export function mentionsAgent(text: string): boolean {
  return /(^|[^\w@])@agent\b/i.test(text);
}
