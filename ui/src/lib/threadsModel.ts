// What the Threads component (components/threads/Threads.tsx) lists, and in
// what order: its tabs (Open, Drafts, Resolved, All), their counts, the
// groups threads fall in (a diff's files, a web review's pages, a PDF's
// pages), and the next or previous open thread for N / Shift+N. Pure, so
// tests can check it. Written for roast.

import type { FileKind } from "../../../src/shared/fileKinds.ts";
import type { Thread } from "../../../src/shared/types.ts";
import type { Span } from "./anchor.ts";

export type ThreadsTab = "open" | "drafts" | "resolved" | "all";

export const TABS: { id: ThreadsTab; label: string }[] = [
  { id: "open", label: "Open" },
  { id: "drafts", label: "Drafts" },
  { id: "resolved", label: "Resolved" },
  { id: "all", label: "All" },
];

/**
 * The one tab a thread belongs to besides All: resolved; a draft (all its
 * messages are drafts: the agent hasn't seen it yet); or open.
 */
export function threadCategory(t: Pick<Thread, "state" | "messages">): Exclude<ThreadsTab, "all"> {
  if (t.state === "resolved") return "resolved";
  return t.messages.length > 0 && t.messages.every((m) => m.status === "draft") ? "drafts" : "open";
}

/** Whether a thread shows in a tab. Drafts also lists an open thread with a draft reply waiting. */
export function inTab(t: Pick<Thread, "state" | "messages">, tab: ThreadsTab): boolean {
  if (tab === "all") return true;
  if (tab === "drafts") return t.messages.some((m) => m.status === "draft");
  return threadCategory(t) === tab;
}

export function tabCounts(threads: readonly Thread[]): Record<ThreadsTab, number> {
  const c: Record<ThreadsTab, number> = { open: 0, drafts: 0, resolved: 0, all: threads.length };
  for (const t of threads) {
    if (inTab(t, "open")) c.open++;
    if (inTab(t, "drafts")) c.drafts++;
    if (inTab(t, "resolved")) c.resolved++;
  }
  return c;
}

/** Draft messages waiting to go out with Submit. */
export function draftCount(threads: readonly Thread[]): number {
  return threads.reduce((n, t) => n + t.messages.filter((m) => m.status === "draft").length, 0);
}

/** "3 resolved · 2 by the agent". */
export function resolvedSummary(threads: readonly Thread[]): string {
  const resolved = threads.filter((t) => t.state === "resolved");
  const byAgent = resolved.filter((t) => t.resolvedBy === "agent").length;
  const head = `${resolved.length} resolved`;
  if (byAgent === 0) return head;
  return byAgent === 1 && resolved.length === 1 ? `${head} · by the agent` : `${head} · ${byAgent} by the agent`;
}

/**
 * The threads in reading order, in four runs: whole-file ones, the placed
 * ones (by where they sit), then changed (diffs: lines rewritten) and lost.
 */
export function listOrder(threads: readonly Thread[], spans: ReadonlyMap<string, Span | null>): { whole: Thread[]; placed: Thread[]; changed: Thread[]; lost: Thread[] } {
  const whole = threads.filter((t) => t.anchor === null);
  const placed = threads.filter((t) => t.anchor !== null && spans.get(t.id)).sort((a, b) => spans.get(a.id)!.start - spans.get(b.id)!.start);
  const changed = threads.filter((t) => t.anchor !== null && t.changed && !t.lost && !spans.get(t.id));
  const lost = threads.filter((t) => t.anchor !== null && !spans.get(t.id) && !changed.includes(t));
  return { whole, placed, changed, lost };
}

/** All of them, in that order. */
export function ordered(threads: readonly Thread[], spans: ReadonlyMap<string, Span | null>): Thread[] {
  const o = listOrder(threads, spans);
  return [...o.whole, ...o.placed, ...o.changed, ...o.lost];
}

/** The group a placed thread falls in, as a key and a heading; null: this kind isn't grouped. */
export function groupOf(t: Thread, kind: FileKind | undefined): { key: string; label: string } | null {
  const a = t.anchor;
  if (!a) return null;
  if (kind === "diff") return { key: `f:${a.path ?? ""}`, label: a.path ?? "" };
  if (a.dom && (kind === "url" || kind === "html")) return { key: `u:${a.dom.url}`, label: a.dom.url };
  if (kind === "pdf" && a.page !== undefined) return { key: `p:${a.page}`, label: `Page ${a.page}` };
  return null;
}

/** Consecutive threads in the same group, together (the list is already in reading order). */
export function groupRuns(threads: readonly Thread[], kind: FileKind | undefined): { key: string; label: string | null; threads: Thread[] }[] {
  const runs: { key: string; label: string | null; threads: Thread[] }[] = [];
  for (const t of threads) {
    const g = groupOf(t, kind);
    const key = g?.key ?? "";
    const last = runs[runs.length - 1];
    if (last && last.key === key) last.threads.push(t);
    else runs.push({ key, label: g?.label ?? null, threads: [t] });
  }
  return runs;
}

/**
 * N / Shift+N: the next (dir 1) or previous (-1) open thread after `fromId`
 * in reading order, wrapping round; the first (or last) when nothing is
 * focused or the focused one isn't open. Null when none is open.
 */
export function stepOpen(order: readonly Thread[], fromId: string | null, dir: 1 | -1): string | null {
  const open = order.filter((t) => t.state === "open");
  if (open.length === 0) return null;
  const at = fromId ? order.findIndex((t) => t.id === fromId) : -1;
  if (at < 0) return (dir === 1 ? open[0] : open[open.length - 1])!.id;
  for (let k = 1; k <= order.length; k++) {
    const t = order[(at + dir * k + order.length * 2) % order.length]!;
    if (t.state === "open") return t.id;
  }
  return null;
}

/** The last message from the agent, for a card's preview. */
export function lastAgentMessage(t: Thread): string | null {
  for (let i = t.messages.length - 1; i >= 0; i--) if (t.messages[i]!.author === "agent") return t.messages[i]!.text;
  return null;
}

/** You asked the agent (@agent) and it hasn't answered yet. */
export function askedAgent(t: Thread): boolean {
  const last = t.messages[t.messages.length - 1];
  return t.state === "open" && last?.author === "you" && last.status === "sent" && last.mentionsAgent;
}
