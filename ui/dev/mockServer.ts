// Dev only: an in-memory roast server for `vite` (ui/vite.config.ts). Never built.
// Follows src/shared/api.ts. Fictional content only.
//
// It also plays the agent, so the whole loop can be tried in the tab:
//   - Submit or an @agent message ends the wait: changes get 503, then the
//     server goes away, then comes back as a new session with the agent's
//     replies (and, after the first Submit, an edited file).
// Manual controls (POST):
//   /__mock/agent-reply   the agent answers every thread waiting on it
//   /__mock/down          the server goes away (connections are dropped)
//   /__mock/up?edit=1     back as a new session; edit=1 applies the edited file
//   /__mock/auto?on=0     stop (or restart) playing the agent on its own
//   /__mock/reset         back to the seeded review
//   /__mock/mode?kind=diff   a `roast diff` review instead (kind=file: back to the
//                         markdown file); starts there with ROAST_MOCK=diff. The
//                         agent's edit rewrites a commented line (a "Code changed" thread).

import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import { mentionsAgent, STATE_VERSION, type Anchor, type Message, type ReviewState, type Thread } from "../../src/shared/types.ts";
import {
  canSubmit,
  type AgentReplyRequest,
  type CreateThreadRequest,
  type EditMessageRequest,
  type HealthResponse,
  type ReplyRequest,
  type StateResponse,
  type SubmitResponse,
  type UpdateThreadRequest,
} from "../../src/shared/api.ts";
import { DIFF_HEALTH_PATH, DIFF_LABEL, fillDiffAnchor, mockDiff, reattachDiff, seedDiffState } from "./mockDiff.ts";

const SAMPLE = `# Kiln scheduler: spec

The kiln scheduler books roast slots for each kiln at the Northside roastery, one batch at a time. It replaces the shared whiteboard and the "who's next" chat thread.

## Goals

- Every batch has a slot before green beans leave the store room.
- Operators see the next three batches per kiln at a glance.
- The kiosk answers with p95 latency under 200 ms, even on the café Wi-Fi.

## How a batch is booked

1. The operator picks a kiln and a bean lot.
2. The scheduler suggests the first free slot that fits the roast profile.
3. Batches cool for ten minutes before the next one may start.

> Kilns 3 and 4 share an exhaust, so they never run hot at the same time.

\`\`\`ts
interface Slot {
  kiln: number;
  startsAt: string; // ISO 8601
  profile: "light" | "medium" | "dark";
}
\`\`\`

| Kiln | Capacity | Notes |
| --- | ---: | --- |
| 1 | 12 kg | Drum, oldest |
| 2 | 12 kg | Drum |
| 3 | 25 kg | Fluid bed, shares exhaust |
| 4 | 25 kg | Fluid bed, shares exhaust |

## Rollout

Kiosks go live at the Northside roastery first, then at the two café sites. The whiteboard stays up for one week as a fallback.

## Open questions

- Do we need a night-shift view?
- Who owns the bean lot list: purchasing or the roasters?
`;

/** The file after the agent's first round of edits: a new section above (anchors move) and Rollout renamed (that thread is lost). */
function editedFile(md: string): string {
  return md
    .replace(
      "## Goals",
      "## Status\n\nDraft 2. Changed after review round 1: latency target sourced, rollout fallback added.\n\n## Goals",
    )
    .replace(
      "## Rollout\n\nKiosks go live at the Northside roastery first, then at the two café sites. The whiteboard stays up for one week as a fallback.",
      "## Launch plan\n\nKiosks go live at the Northside roastery first, then at the two café sites. If the beta slips, the whiteboard stays the source of truth until the kiosks have run clean for a full week.",
    );
}

const hex = (bytes: number) => randomBytes(bytes).toString("hex");
const now = () => new Date().toISOString();

function anchorOn(md: string, quote: string): Anchor {
  const lines = md.split("\n");
  const k = lines.findIndex((l) => l.includes(quote));
  return { quote, startLine: k + 1, endLine: k + 1 };
}

function msg(author: "you" | "agent", text: string, status: Message["status"], round?: number): Message {
  return { id: `m_${hex(4)}`, author, text, createdAt: now(), status, mentionsAgent: author === "you" && mentionsAgent(text), round };
}

function seed(md: string): ReviewState {
  const threads: Thread[] = [
    {
      id: "c_4d10",
      anchor: anchorOn(md, "p95 latency under 200 ms"),
      state: "open",
      lost: false,
      messages: [
        msg("you", "@agent where does the 200 ms target come from?", "sent", 1),
        msg("agent", "From the kiosk vendor's guidance: their touch UI feels laggy past about 250 ms, so 200 ms leaves some headroom on the café Wi-Fi.", "sent", 1),
      ],
    },
    {
      id: "c_2e88",
      anchor: anchorOn(md, "Batches cool for ten minutes"),
      state: "resolved",
      lost: false,
      messages: [
        msg("you", "Is twelve minutes right? The kiln manual says ten.", "sent", 1),
        msg("agent", "Changed to ten, matching the manual.", "sent", 1),
      ],
    },
    {
      id: "c_9b21",
      anchor: anchorOn(md, "The whiteboard stays up for one week as a fallback."),
      state: "open",
      lost: false,
      messages: [msg("you", "Rollout needs a real fallback if the beta slips, not just the whiteboard.", "draft")],
    },
    {
      id: "c_7f3a",
      anchor: null,
      state: "open",
      lost: false,
      messages: [msg("you", "Tone is a bit salesy in the intro. Keep it plain.", "draft")],
    },
  ];
  return { version: STATE_VERSION, file: "kiln-spec.md", round: 2, finished: false, threads };
}

const AGENT_LINES = [
  "Done. Updated in this version.",
  "Good catch. Reworded it to be plainer.",
  "Kept this one: the roasters asked for it. Happy to drop it if you disagree.",
];

export function roastMock(): Plugin {
  let md = SAMPLE;
  let session = hex(6);
  let rev = 1;
  /** "diff": a `roast diff` review (mockDiff.ts) instead of the markdown file. */
  let mode: "file" | "diff" = process.env.ROAST_MOCK === "diff" ? "diff" : "file";
  let diff = mockDiff(1);
  let state = mode === "diff" ? seedDiffState(diff.files) : seed(md);
  let down = false;
  /** The wait ended (Submit or @agent): changes get 503 until the "process" exits. */
  let ended: "submitted" | "finished" | "asked" | null = null;
  let auto = true;
  let edited = false;
  let timers: NodeJS.Timeout[] = [];
  let lineNo = 0;

  const bump = () => void rev++;

  const agentAnswers = () => {
    for (const t of state.threads) {
      const last = t.messages[t.messages.length - 1];
      if (t.state !== "open" || last?.author !== "you" || last.status !== "sent") continue;
      let text = AGENT_LINES[lineNo++ % AGENT_LINES.length]!;
      if (last.mentionsAgent) text = "Short answer: yes, that's covered in the Goals section. I haven't changed the file.";
      if (t.id === "c_9b21") text = "Renamed the section to Launch plan and spelled out the fallback: the whiteboard stays the source of truth until the kiosks run clean for a week.";
      t.messages.push(msg("agent", text, "sent", state.round));
    }
    bump();
  };

  const comeBack = (edit: boolean) => {
    if (edit && !edited) {
      md = editedFile(md);
      if (mode === "diff") {
        diff = mockDiff(2);
        reattachDiff(state, diff.files);
      }
      edited = true;
    }
    if (ended === "finished") state.finished = false;
    session = hex(6);
    rev = 1;
    down = false;
    ended = null;
  };

  /** Play the agent: the wait ended, the process exits, the agent works, then runs `roast` again. */
  const endWait = (why: "submitted" | "finished" | "asked") => {
    ended = why;
    if (!auto) return;
    timers.push(setTimeout(() => (down = true), 1200));
    if (why === "finished") return;
    timers.push(
      setTimeout(() => {
        agentAnswers();
        comeBack(why === "submitted");
      }, 5000),
    );
  };

  const reset = () => {
    timers.forEach(clearTimeout);
    timers = [];
    md = SAMPLE;
    diff = mockDiff(1);
    state = mode === "diff" ? seedDiffState(diff.files) : seed(md);
    session = hex(6);
    rev = 1;
    down = false;
    ended = null;
    edited = false;
  };

  const find = (id: string) => state.threads.find((t) => t.id === id);
  const findMsg = (id: string) => {
    for (const t of state.threads) {
      const m = t.messages.find((x) => x.id === id);
      if (m) return { t, m };
    }
    return null;
  };

  const yourMessage = (text: string) => {
    const m = msg("you", text, "draft");
    if (m.mentionsAgent) {
      m.status = "sent";
      m.round = state.round;
    }
    return m;
  };

  async function body<T>(req: IncomingMessage): Promise<T> {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    return (raw ? JSON.parse(raw) : {}) as T;
  }

  function send(res: ServerResponse, status: number, data: unknown) {
    res.statusCode = status;
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "no-store");
    res.end(JSON.stringify(data));
  }

  async function api(req: IncomingMessage, res: ServerResponse, path: string, url: URL): Promise<void> {
    const method = req.method ?? "GET";

    if (path.startsWith("/__mock/")) {
      const what = path.slice("/__mock/".length);
      if (what === "agent-reply") agentAnswers();
      else if (what === "down") down = true;
      else if (what === "up") comeBack(url.searchParams.get("edit") === "1");
      else if (what === "auto") auto = url.searchParams.get("on") !== "0";
      else if (what === "reset") reset();
      else if (what === "mode") {
        mode = url.searchParams.get("kind") === "diff" ? "diff" : "file";
        reset();
      }
      else return send(res, 404, { error: "unknown mock control" });
      return send(res, 200, { ok: true, session, rev, down, ended, auto });
    }

    if (down) {
      // Like a stopped process: no answer at all.
      req.socket.destroy();
      return;
    }

    if (method === "GET" && path === "/api/health") {
      return send(res, 200, { session, rev, path: mode === "diff" ? DIFF_HEALTH_PATH : "/demo/docs/kiln-spec.md" } satisfies HealthResponse);
    }
    if (mode === "diff" && method === "GET" && path === "/api/state") {
      const body: StateResponse = { session, rev, displayPath: DIFF_LABEL, kind: "diff", text: "", state, diff: { label: DIFF_LABEL, files: diff.files } };
      return send(res, 200, body);
    }
    if (mode === "diff" && method === "GET" && path === "/api/diff/sides") {
      const sides = diff.sides.get(url.searchParams.get("path") ?? "");
      return sides ? send(res, 200, sides) : send(res, 404, { error: "binary, too big, or not in this diff" });
    }
    if (method === "GET" && path === "/api/state") {
      return send(res, 200, { session, rev, displayPath: "docs/kiln-spec.md", kind: "markdown", text: md, state } satisfies StateResponse);
    }
    if (method === "GET") return send(res, 404, { error: "not found" });
    if (ended) return send(res, 503, { error: "the agent is working; try again when roast runs" });

    if (method === "POST" && path === "/api/threads") {
      const b = await body<CreateThreadRequest>(req);
      if (typeof b.text !== "string" || !b.text.trim()) return send(res, 400, { error: "text is required" });
      let anchor = b.anchor ?? null;
      if (mode === "diff" && anchor) {
        anchor = fillDiffAnchor(diff.files, anchor); // the server fills quote and context
        if (!anchor) return send(res, 400, { error: "those lines aren't all in the diff" });
      }
      const thread: Thread = { id: `c_${hex(2)}`, anchor, state: "open", lost: false, messages: [yourMessage(b.text)] };
      state.threads.push(thread);
      bump();
      if (thread.messages[0]!.mentionsAgent) endWait("asked");
      return send(res, 200, { rev, thread });
    }

    let m = path.match(/^\/api\/threads\/([^/]+)\/messages$/);
    if (method === "POST" && m) {
      const t = find(decodeURIComponent(m[1]!));
      if (!t) return send(res, 404, { error: "no such thread" });
      const b = await body<ReplyRequest>(req);
      const message = yourMessage(b.text);
      t.messages.push(message);
      t.state = "open";
      bump();
      if (message.mentionsAgent) endWait("asked");
      return send(res, 200, { rev, thread: t });
    }

    m = path.match(/^\/api\/threads\/([^/]+)$/);
    if (method === "PATCH" && m) {
      const t = find(decodeURIComponent(m[1]!));
      if (!t) return send(res, 404, { error: "no such thread" });
      const b = await body<UpdateThreadRequest>(req);
      if (mode === "diff" && (b.anchor !== undefined || b.lost !== undefined || "changed" in b)) {
        return send(res, 400, { error: "roast re-attaches diff threads itself: send only state" });
      }
      if (b.state) t.state = b.state;
      if (b.anchor) t.anchor = b.anchor;
      if (typeof b.lost === "boolean") t.lost = b.lost;
      bump();
      return send(res, 200, { rev, thread: t });
    }

    m = path.match(/^\/api\/messages\/([^/]+)$/);
    if ((method === "PATCH" || method === "DELETE") && m) {
      const hit = findMsg(decodeURIComponent(m[1]!));
      if (!hit) return send(res, 404, { error: "no such message" });
      if (hit.m.status !== "draft") return send(res, 409, { error: "only drafts can change" });
      if (method === "DELETE") {
        hit.t.messages = hit.t.messages.filter((x) => x !== hit.m);
        bump();
        if (hit.t.messages.length === 0) {
          state.threads = state.threads.filter((x) => x !== hit.t);
          return send(res, 200, { rev, thread: null });
        }
        return send(res, 200, { rev, thread: hit.t });
      }
      const b = await body<EditMessageRequest>(req);
      hit.m.text = b.text;
      bump();
      if (mentionsAgent(b.text)) {
        hit.m.status = "sent";
        hit.m.mentionsAgent = true;
        hit.m.round = state.round;
        endWait("asked");
      }
      return send(res, 200, { rev, thread: hit.t });
    }

    if (method === "POST" && path === "/api/submit") {
      if (!canSubmit(state)) return send(res, 409, { error: "nothing to send" });
      const drafts = state.threads.flatMap((t) => t.messages.filter((x) => x.status === "draft"));
      let outcome: SubmitResponse["outcome"];
      if (drafts.length > 0) {
        for (const d of drafts) {
          d.status = "sent";
          d.round = state.round;
        }
        state.round++;
        outcome = "submitted";
      } else {
        state.finished = true;
        outcome = "finished";
      }
      bump();
      endWait(outcome);
      return send(res, 200, { rev, outcome } satisfies SubmitResponse);
    }

    if (method === "POST" && path === "/api/agent-replies") {
      const b = await body<AgentReplyRequest>(req);
      const t = find(b.threadId);
      if (!t) return send(res, 404, { error: "no such thread" });
      t.messages.push(msg("agent", b.text, "sent", state.round));
      bump();
      return send(res, 200, { rev, thread: t });
    }

    return send(res, 404, { error: "not found" });
  }

  return {
    name: "roast-mock-server",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url ?? "/", "http://mock.invalid");
        if (!url.pathname.startsWith("/api/") && !url.pathname.startsWith("/__mock/")) return next();
        api(req, res, url.pathname, url).catch((err: unknown) => send(res, 500, { error: String(err) }));
      });
    },
  };
}
