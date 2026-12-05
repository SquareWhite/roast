// Dev only: a `roast diff` review for the mock server (mockServer.ts). A
// fictional repo's branch, both sides of each file, patches made from them,
// and seeded threads. Never built. Fictional content only.

import { randomBytes } from "node:crypto";
import type { DiffFile, DiffSidesResponse } from "../../src/shared/api.ts";
import { STATE_VERSION, type Anchor, type Message, type ReviewState, type Thread } from "../../src/shared/types.ts";
import { patchSideLines, readAnchor, reattachThreads } from "../../src/diff/anchor.ts";

export const DIFF_LABEL = "feature/cooldown: changes since main";
export const DIFF_HEALTH_PATH = "/demo/kiln-scheduler/.roast/diff/feature~cooldown@main.json";

const SCHEDULE_OLD = `import { Kiln, Slot } from "./types";
import { addMinutes } from "./time";

/** The first free slot on a kiln that fits a roast profile. */
export function nextSlot(kiln: Kiln, profile: Slot["profile"], now: Date): Slot {
  const busy = kiln.slots.filter((s) => s.endsAt > now);
  let start = busy.length ? busy[busy.length - 1].endsAt : now;
  // Kilns 3 and 4 share an exhaust.
  if (kiln.id === 3 || kiln.id === 4) start = addMinutes(start, 15);
  return { kiln: kiln.id, startsAt: start, endsAt: addMinutes(start, 12), profile };
}

export function describe(slot: Slot): string {
  return \`Kiln \${slot.kiln} at \${slot.startsAt.toISOString()}\`;
}
`;

const SCHEDULE_NEW = `import { Kiln, Slot } from "./types";
import { addMinutes } from "./lib/time";
import { COOLDOWN_MINUTES, cooledAt } from "./cooldown";

/** The first free slot on a kiln that fits a roast profile. */
export function nextSlot(kiln: Kiln, profile: Slot["profile"], now: Date): Slot {
  const busy = kiln.slots.filter((s) => s.endsAt > now);
  let start = busy.length ? cooledAt(busy[busy.length - 1]) : now;
  // Kilns 3 and 4 share an exhaust: never hot at the same time.
  if (kiln.id === 3 || kiln.id === 4) start = addMinutes(start, COOLDOWN_MINUTES);
  return { kiln: kiln.id, startsAt: start, endsAt: addMinutes(start, 12), profile };
}

export function describe(slot: Slot): string {
  return \`Kiln \${slot.kiln} at \${slot.startsAt.toISOString()}\`;
}
`;

/** After the agent's round: the line you asked about is rewritten (that thread's code changed). */
const SCHEDULE_V2 = SCHEDULE_NEW.replace(
  "  let start = busy.length ? cooledAt(busy[busy.length - 1]) : now;",
  "  const last = busy.at(-1);\n  let start = last ? cooledAt(last) : now;",
);

const COOLDOWN = `import type { Slot } from "./types";
import { addMinutes } from "./lib/time";

/** Batches cool for ten minutes before the next one may start. */
export const COOLDOWN_MINUTES = 10;

export function cooledAt(slot: Slot): Date {
  return addMinutes(slot.endsAt, COOLDOWN_MINUTES);
}
`;

const TIME_OLD = `export function addMinutes(at: Date, minutes: number): Date {
  return new Date(at.getTime() + minutes * 60 * 1000);
}
`;
const TIME_NEW = `const MINUTE_MS = 60 * 1000;

export function addMinutes(at: Date, minutes: number): Date {
  return new Date(at.getTime() + minutes * MINUTE_MS);
}
`;

const WHITEBOARD = `#!/bin/sh
# Prints the whiteboard rota for the morning shift.
cat rota.txt | head -n 3
`;

// ---------------------------------------------------------------- patches

type Op = { op: " " | "-" | "+"; text: string };

const linesOf = (text: string) => {
  const l = text.split("\n");
  if (l[l.length - 1] === "") l.pop();
  return l;
};

/** Line ops by longest common subsequence: small files only. */
function lineOps(a: string[], b: string[]): Op[] {
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  }
  const out: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ op: " ", text: a[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) out.push({ op: "-", text: a[i++]! });
    else out.push({ op: "+", text: b[j++]! });
  }
  while (i < a.length) out.push({ op: "-", text: a[i++]! });
  while (j < b.length) out.push({ op: "+", text: b[j++]! });
  return out;
}

/** The `@@` hunks between two texts, three lines of context, as git prints them. */
function hunks(oldText: string, newText: string): string {
  const ops = lineOps(linesOf(oldText), linesOf(newText));
  // Line numbers before each op.
  const at: { o: number; n: number }[] = [];
  let o = 1;
  let n = 1;
  for (const x of ops) {
    at.push({ o, n });
    if (x.op !== "+") o++;
    if (x.op !== "-") n++;
  }
  const changes = ops.map((x, k) => (x.op === " " ? -1 : k)).filter((k) => k >= 0);
  const groups: [number, number][] = [];
  for (const k of changes) {
    const from = Math.max(0, k - 3);
    const to = Math.min(ops.length - 1, k + 3);
    const last = groups[groups.length - 1];
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else groups.push([from, to]);
  }
  let out = "";
  for (const [from, to] of groups) {
    const part = ops.slice(from, to + 1);
    const oc = part.filter((x) => x.op !== "+").length;
    const nc = part.filter((x) => x.op !== "-").length;
    const os = oc === 0 ? at[from]!.o - 1 : at[from]!.o;
    const ns = nc === 0 ? at[from]!.n - 1 : at[from]!.n;
    out += `@@ -${os},${oc} +${ns},${nc} @@\n` + part.map((x) => x.op + x.text + "\n").join("");
  }
  return out;
}

const hex = (bytes: number) => randomBytes(bytes).toString("hex");

interface Change {
  path: string;
  oldPath?: string;
  status: DiffFile["status"];
  old: string | null;
  new: string | null;
  language?: string;
  binary?: boolean;
}

function toFile(c: Change): DiffFile {
  if (c.binary) return { path: c.path, status: c.status, additions: 0, deletions: 0, patch: "", binary: true };
  const a = c.oldPath ?? c.path;
  let head = `diff --git a/${a} b/${c.path}\n`;
  if (c.status === "added") head += `new file mode 100644\nindex 0000000..${hex(4).slice(0, 7)}\n--- /dev/null\n+++ b/${c.path}\n`;
  else if (c.status === "deleted") head += `deleted file mode 100644\nindex ${hex(4).slice(0, 7)}..0000000\n--- a/${a}\n+++ /dev/null\n`;
  else if (c.status === "renamed") head += `similarity index 80%\nrename from ${a}\nrename to ${c.path}\nindex ${hex(4).slice(0, 7)}..${hex(4).slice(0, 7)} 100644\n--- a/${a}\n+++ b/${c.path}\n`;
  else head += `index ${hex(4).slice(0, 7)}..${hex(4).slice(0, 7)} 100644\n--- a/${a}\n+++ b/${c.path}\n`;
  const body = hunks(c.old ?? "", c.new ?? "");
  const ops = body.split("\n").filter((l) => !l.startsWith("@@"));
  return {
    path: c.path,
    ...(c.oldPath ? { oldPath: c.oldPath } : {}),
    status: c.status,
    additions: ops.filter((l) => l.startsWith("+")).length,
    deletions: ops.filter((l) => l.startsWith("-")).length,
    patch: head + body,
    binary: false,
    language: c.language,
  };
}

export interface MockDiff {
  files: DiffFile[];
  sides: Map<string, DiffSidesResponse>;
}

/** The branch as `roast diff` sees it: round 1, or after the agent's edit (2). */
export function mockDiff(version: 1 | 2): MockDiff {
  const changes: Change[] = [
    { path: "src/schedule.ts", status: "modified", old: SCHEDULE_OLD, new: version === 1 ? SCHEDULE_NEW : SCHEDULE_V2, language: "typescript" },
    { path: "src/cooldown.ts", status: "added", old: null, new: COOLDOWN, language: "typescript" },
    { path: "src/lib/time.ts", oldPath: "src/time.ts", status: "renamed", old: TIME_OLD, new: TIME_NEW, language: "typescript" },
    { path: "scripts/whiteboard.sh", status: "deleted", old: WHITEBOARD, new: null, language: "bash" },
    { path: "docs/kiosk.png", status: "added", old: null, new: null, binary: true },
  ];
  return {
    files: changes.map(toFile),
    sides: new Map(changes.filter((c) => !c.binary).map((c) => [c.path, { old: c.old, new: c.new }])),
  };
}

/** A line comment's anchor as the server stores it: the quote and context read from the patch. Null when the lines aren't in it. */
export function fillDiffAnchor(files: readonly DiffFile[], anchor: Anchor): Anchor | null {
  const file = files.find((f) => f.path === anchor.path);
  if (!file) return null;
  if (!anchor.side || anchor.startLine === 0) return { quote: "", startLine: 0, endLine: 0, path: file.path };
  const reading = readAnchor(patchSideLines(file.patch, anchor.side), anchor.startLine, anchor.endLine);
  if (!reading) return null;
  return { quote: reading.text, startLine: anchor.startLine, endLine: anchor.endLine, path: file.path, side: anchor.side, context: reading.context };
}

const now = () => new Date().toISOString();
function msg(author: "you" | "agent", text: string, status: Message["status"], round?: number): Message {
  return { id: `m_${hex(4)}`, author, text, createdAt: now(), status, mentionsAgent: false, round };
}

export function seedDiffState(files: readonly DiffFile[]): ReviewState {
  const at = (path: string, side: "old" | "new", a: number, b = a) => fillDiffAnchor(files, { quote: "", path, side, startLine: a, endLine: b })!;
  const threads: Thread[] = [
    {
      id: "c_51a0",
      anchor: at("src/schedule.ts", "new", 8),
      state: "open",
      lost: false,
      messages: [msg("you", "busy[busy.length - 1] twice in a row reads badly. Pull it into a const?", "draft")],
    },
    {
      id: "c_6b22",
      anchor: at("src/schedule.ts", "old", 9),
      state: "open",
      lost: false,
      messages: [
        msg("you", "Why was the shared-exhaust gap 15 minutes before?", "sent", 1),
        msg("agent", "A guess from the first kiosk trial. The manual says ten, so it now uses COOLDOWN_MINUTES.", "sent", 1),
      ],
    },
    {
      id: "c_7c13",
      anchor: at("src/cooldown.ts", "new", 4, 5),
      state: "resolved",
      resolvedBy: "agent",
      lost: false,
      messages: [msg("you", "Name the source of the ten minutes.", "sent", 1), msg("agent", "Added the comment above it.", "sent", 1)],
    },
    {
      id: "c_8d04",
      anchor: { quote: "", startLine: 0, endLine: 0, path: "scripts/whiteboard.sh" },
      state: "open",
      lost: false,
      messages: [msg("you", "Keep this one week longer, as a fallback?", "draft")],
    },
    {
      id: "c_9e55",
      anchor: null,
      state: "open",
      lost: false,
      messages: [msg("you", "Split the time.ts move into its own commit.", "draft")],
    },
  ];
  return { version: STATE_VERSION, file: "feature~cooldown@main", diff: { target: { kind: "base", ref: "main" }, branch: "feature/cooldown" }, round: 2, finished: false, threads };
}

/** What `roast diff` does on start: re-attach every thread to the diff as it is now. */
export function reattachDiff(state: ReviewState, files: readonly DiffFile[]): void {
  reattachThreads(state.threads, files);
}
