import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatFinished,
  formatQuestion,
  formatRound,
  formatTimeout,
  flatQuote,
  shellArg,
} from "../src/output/format.ts";
import type { Message, ReviewState, Thread } from "../src/shared/types.ts";

let n = 0;
function msg(author: "you" | "agent", text: string, round: number | undefined, extra: Partial<Message> = {}): Message {
  const m: Message = {
    id: `m_${(n++).toString(16).padStart(8, "0")}`,
    author,
    text,
    createdAt: "2026-01-01T00:00:00.000Z",
    status: round === undefined ? "draft" : "sent",
    mentionsAgent: author === "you" && /@agent/.test(text),
    ...extra,
  };
  if (round !== undefined) m.round = round;
  return m;
}

function thread(id: string, anchor: Thread["anchor"], messages: Message[], extra: Partial<Thread> = {}): Thread {
  return { id, anchor, state: "open", lost: false, messages, ...extra };
}

function state(threads: Thread[], round: number): ReviewState {
  return { version: 1, file: "spec.md", round, finished: false, threads };
}

test("round output: PRD example shape, file order, whole history", () => {
  const s = state(
    [
      thread("c_9b21", { quote: "## Rollout", startLine: 88, endLine: 90 }, [
        msg("you", "Rollout needs a fallback if the beta slips.", 2),
      ]),
      thread("c_7f3a", { quote: "revenue grew 40% year on year", startLine: 42, endLine: 43 }, [
        msg("you", "Is 40% right?", 1),
        msg("agent", "Changed to 31%, matching the appendix.", 2),
        msg("you", "Good. Also cite the appendix here.", 2),
      ]),
      // the agent replied this round, but you didn't: not listed
      thread("c_0001", { quote: "intro", startLine: 3, endLine: 3 }, [msg("you", "Shorter?", 1), msg("agent", "Done.", 2)]),
    ],
    3,
  );
  assert.equal(
    formatRound(s, 2, "spec.md"),
    `Review of spec.md: round 2 submitted, 2 open threads

[c_7f3a] lines 42-43: "revenue grew 40% year on year"
  you: Is 40% right?
  agent: Changed to 31%, matching the appendix.
  you: Good. Also cite the appendix here.

[c_9b21] lines 88-90: "## Rollout"
  you: Rollout needs a fallback if the beta slips.

Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked, edit the file, then run \`roast spec.md\` again.`,
  );
});

test("round output: whole-file first, single line, lost, multi-line, already answered, resolved, lost section", () => {
  const s = state(
    [
      thread("c_2222", { quote: "p95 latency under 200 ms", startLine: 17, endLine: 17 }, [
        msg("you", "@agent where does the 200 ms target come from?", 1),
        msg("agent", "From the SLO doc.", 1),
      ]),
      thread("c_3333", { quote: "old passage", startLine: 30, endLine: 31 }, [msg("you", "Cut this.", 1)], { lost: true }),
      thread("c_1111", null, [msg("you", "Overall too long.\nAim for two pages.\n\nAnd fix the title.", 1)]),
      thread("c_4444", { quote: "done bit", startLine: 50, endLine: 50 }, [msg("you", "Thanks", 1)], { state: "resolved" }),
      thread("c_5555", { quote: "gone earlier", startLine: 5, endLine: 6 }, [msg("you", "x", 0)], { lost: true }),
      thread("c_6666", { quote: "gone and resolved", startLine: 7, endLine: 7 }, [msg("you", "y", 0)], {
        lost: true,
        state: "resolved",
      }),
    ],
    2,
  );
  assert.equal(
    formatRound(s, 1, "docs/spec.md"),
    `Review of docs/spec.md: round 1 submitted, 4 threads

[c_1111] whole file
  you: Overall too long.
       Aim for two pages.

       And fix the title.

[c_2222] line 17: "p95 latency under 200 ms" (already answered)
  you: @agent where does the 200 ms target come from?
  agent: From the SLO doc.

[c_3333] lost, was lines 30-31: "old passage"
  you: Cut this.

[c_4444] line 50: "done bit" (resolved)
  you: Thanks

Lost: 1 open thread's passage is gone from the file. Reply to say where it went, or ask.
[c_5555] lost, was lines 5-6: "gone earlier"

Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked, edit the file, then run \`roast docs/spec.md\` again.`,
  );
});

test("round output: an unanswered @agent message isn't marked answered; one thread is singular", () => {
  const s = state(
    [thread("c_aaaa", { quote: "q", startLine: 1, endLine: 2 }, [msg("you", "@agent why?", 1), msg("agent", "multi\nline", 1), msg("you", "@agent and?", 1)])],
    2,
  );
  assert.equal(
    formatRound(s, 1, "my spec.md"),
    `Review of my spec.md: round 1 submitted, 1 open thread

[c_aaaa] lines 1-2: "q"
  you: @agent why?
  agent: multi
         line
  you: @agent and?

Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked, edit the file, then run \`roast 'my spec.md'\` again.`,
  );
});

test("question output: one thread, sent messages only", () => {
  const t = thread("c_4d10", { quote: "p95 latency under 200 ms", startLine: 17, endLine: 17 }, [
    msg("you", "Hmm, a draft", undefined),
    msg("you", "@agent where does the 200 ms target come from?", 1),
  ]);
  assert.equal(
    formatQuestion(t, "spec.md"),
    `Question on spec.md: answer now, don't edit the file

[c_4d10] line 17: "p95 latency under 200 ms"
  you: @agent where does the 200 ms target come from?

Next: reply with \`roast reply c_4d10 "..."\`, then run \`roast spec.md\` to keep waiting.`,
  );
});

test("question output: whole-file thread with history", () => {
  const t = thread("c_beef", null, [msg("you", "Tone?", 1), msg("agent", "Neutral.", 2), msg("you", "@agent too neutral?", 2)]);
  assert.equal(
    formatQuestion(t, "a/b.md"),
    `Question on a/b.md: answer now, don't edit the file

[c_beef] whole file
  you: Tone?
  agent: Neutral.
  you: @agent too neutral?

Next: reply with \`roast reply c_beef "..."\`, then run \`roast a/b.md\` to keep waiting.`,
  );
});

test("timeout and finished lines", () => {
  assert.equal(formatTimeout("spec.md"), "Nothing new on spec.md yet: run `roast spec.md` again to keep waiting.");
  assert.equal(formatFinished("spec.md"), "The review of spec.md is finished: every thread is resolved. Carry on with your task.");
});

test("long quotes come out whole, whitespace collapsed, in every output", () => {
  const long = "The rollout plan assumes the beta ships on time,\n  and the fallback   is a manual switch that ops flips by hand when the error rate tops 2% for ten minutes.";
  const flat =
    "The rollout plan assumes the beta ships on time, and the fallback is a manual switch that ops flips by hand when the error rate tops 2% for ten minutes.";
  assert.equal(flatQuote(long), flat);
  assert.equal(flatQuote("  a\n  b\t"), "a b");

  const listed = thread("c_1234", { quote: long, startLine: 1, endLine: 9 }, [msg("you", "x", 1)]);
  const lost = thread("c_5678", { quote: long, startLine: 20, endLine: 21 }, [msg("you", "y", 0)], { lost: true });
  const round = formatRound(state([listed, lost], 2), 1, "x.md").split("\n");
  assert.equal(round[2], `[c_1234] lines 1-9: "${flat}"`);
  assert.ok(round.includes(`[c_5678] lost, was lines 20-21: "${flat}"`), round.join("\n"));

  const question = thread("c_9abc", { quote: long, startLine: 3, endLine: 4 }, [msg("you", "@agent quote it back?", 1)]);
  assert.equal(formatQuestion(question, "x.md").split("\n")[2], `[c_9abc] lines 3-4: "${flat}"`);
});

test("round output: a thread the agent resolved and you resolved again keeps the (resolved) note", () => {
  const s = state(
    [
      thread("c_7777", { quote: "q", startLine: 4, endLine: 4 }, [msg("you", "Fix", 1), msg("agent", "Fixed.", 2), msg("you", "Thanks", 2)], {
        state: "resolved",
        resolvedBy: "you",
      }),
    ],
    3,
  );
  assert.equal(formatRound(s, 2, "x.md").split("\n")[2], `[c_7777] line 4: "q" (resolved)`);
});

test("shellArg quotes only when needed", () => {
  assert.equal(shellArg("docs/spec.md"), "docs/spec.md");
  assert.equal(shellArg("it's here.md"), `'it'\\''s here.md'`);
});

function pdfState(threads: Thread[], round: number, file = "report.pdf"): ReviewState {
  return { version: 1, file, round, finished: false, threads };
}

const PDF_NEXT = (cmd: string) =>
  `Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked. If you made this file from a source, edit the source and regenerate the file. Then run \`roast ${cmd}\` again.`;

test("round output, PDF: text on a page, marked areas with pictures, page order, lost pages", () => {
  const rect = { x: 0.1, y: 0.5, w: 0.3, h: 0.2 };
  const s = pdfState(
    [
      thread("c_3333", { quote: "", startLine: 0, endLine: 0, page: 3, rect, picture: ".roast/report.pdf.pictures/c_3333.png" }, [msg("you", "Bars need labels.", 1)]),
      thread("c_1111", { quote: "Revenue  grew\n40%", startLine: 0, endLine: 0, page: 1 }, [msg("you", "Source?", 1)]),
      thread(
        "c_2222",
        { quote: "Q3 total", startLine: 0, endLine: 0, page: 3, rect: { ...rect, y: 0.1 }, picture: ".roast/report.pdf.pictures/c_2222.png" },
        [msg("you", "Is this to scale?", 1)],
        { state: "resolved" },
      ),
      thread("c_4444", { quote: "Appendix B", startLine: 0, endLine: 0, page: 9 }, [msg("you", "x", 0)], { lost: true }),
      thread("c_5555", { quote: "", startLine: 0, endLine: 0, page: 7, rect }, [msg("you", "y", 0)], { lost: true }),
    ],
    2,
  );
  assert.equal(
    formatRound(s, 1, "report.pdf"),
    `Review of report.pdf: round 1 submitted, 3 threads

[c_1111] page 1: "Revenue grew 40%"
  you: Source?

[c_2222] page 3, marked area (picture: .roast/report.pdf.pictures/c_2222.png) (resolved)
  you: Is this to scale?

[c_3333] page 3, marked area (picture: .roast/report.pdf.pictures/c_3333.png)
  you: Bars need labels.

Lost: 2 open threads' passages are gone from the file. Reply to each to say where it went, or ask.
[c_5555] lost, was page 7, marked area
[c_4444] lost, was page 9: "Appendix B"

${PDF_NEXT("report.pdf")}`,
  );
});

test("round output, image in a subfolder: no page, picture path from the agent's folder", () => {
  const s = pdfState(
    [
      thread("c_1a2b", { quote: "", startLine: 0, endLine: 0, page: 1, rect: { x: 0, y: 0, w: 0.5, h: 0.5 }, picture: ".roast/chart.png.pictures/c_1a2b.png" }, [
        msg("you", "Wrong colour.", 1),
      ]),
    ],
    2,
    "chart.png",
  );
  assert.equal(
    formatRound(s, 1, "out/chart.png"),
    `Review of out/chart.png: round 1 submitted, 1 open thread

[c_1a2b] marked area (picture: out/.roast/chart.png.pictures/c_1a2b.png)
  you: Wrong colour.

${PDF_NEXT("out/chart.png")}`,
  );
});

test("question output, PDF: the page header", () => {
  const t = thread("c_9f00", { quote: "Net margin", startLine: 0, endLine: 0, page: 4 }, [msg("you", "@agent which year?", 1)]);
  assert.equal(
    formatQuestion(t, "report.pdf"),
    `Question on report.pdf: answer now, don't edit the file

[c_9f00] page 4: "Net margin"
  you: @agent which year?

Next: reply with \`roast reply c_9f00 "..."\`, then run \`roast report.pdf\` to keep waiting.`,
  );
});
