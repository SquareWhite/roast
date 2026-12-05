// A `roast diff` review: the changed files, then every file's diff on one
// page, unified (old and new lines interleaved), with old and new line numbers
// and hunk headers. Written for roast; the rows follow CodeView.tsx (a row per
// line, numbers from CSS so they're never selected or quoted, gutter picks
// through lib/gutterDrag.ts), the file-row pieces come from Plannotator
// (DiffBits.tsx). Plannotator's own viewer runs on @pierre/diffs; roast
// doesn't take it (docs/code-review.md).
//
// Comments: click or drag in the gutter, or select text: removed lines count on
// the old side, added and unchanged lines on the new. Each file header has a
// Comment button for the whole file. The tab sends `{ path, side, startLine,
// endLine, quote }`; the server fills the quote and context from the diff.
//
// Highlighting: each side of a file is fetched whole (`GET /api/diff/sides`)
// and highlighted at once, so a hunk that starts inside a comment or a string
// still colours right. Without it (binary, too big, roast away) lines stay plain.

import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ArrowDownRight, ChevronRight, MessageSquare, MessageSquarePlus } from "lucide-react";
import type { DiffFile } from "../../../src/shared/api.ts";
import type { Anchor, Thread } from "../../../src/shared/types.ts";
import { getDiffSides } from "../lib/client.ts";
import {
  diffAnchor,
  diffRows,
  highlightSide,
  isDiffAnchor,
  isLineAnchor,
  openByPath,
  rowPieces,
  rowsOn,
  smallestThread,
  threadsByRow,
  totals,
  wholeFileAnchor,
  type DiffRow,
  type LineRow,
} from "../lib/diffModel.ts";
import { isCut } from "../lib/cut.ts";
import { rowOf, useGutterDrag } from "../lib/gutterDrag.ts";
import { canHighlight, type Piece } from "../lib/highlight.ts";
import { BinaryNotice, ChangeLetter, Counts, FilePath } from "./DiffBits.tsx";
import { Pieces } from "./Pieces.tsx";
import { Button } from "./ui/button.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible.tsx";
import { Tip } from "./ui/tooltip.tsx";
import "./diff.css";

export interface DiffViewProps {
  diff: { label: string; files: DiffFile[] };
  /** Changes when a new `roast diff` starts: sides that failed to load are fetched again. */
  session: string;
  threads: Thread[];
  focusId: string | null;
  onFocus: (id: string | null, point?: { x: number; y: number }) => void;
  /** The comment being written, to mark its rows (or its file). */
  pending: Anchor | null;
  /** Lines picked in the gutter, or a file's Comment button: open the comment box at `at`. */
  onLines: (anchor: Anchor, at: DOMRect) => void;
  /** Text selected in the diff: offer a Comment button at `at`. */
  onSelect: (anchor: Anchor, at: DOMRect) => void;
}

const fileId = (i: number) => `diff-file-${i}`;

type Sides = { old: Piece[][] | null; new: Piece[][] | null };
/** Highlighted sides by path and patch: a reload of the same diff doesn't fetch them again. */
const sideCache = new Map<string, Sides>();

export function DiffView({ diff, session, threads, focusId, onFocus, pending, onLines, onSelect }: DiffViewProps) {
  const files = diff.files;
  const rows = useMemo(() => files.map((f) => diffRows(f.patch)), [files]);
  const open = useMemo(() => openByPath(threads), [threads]);
  const rootRef = useRef<HTMLDivElement>(null);
  const [listOpen, setListOpen] = useState(false);

  const jump = (i: number) => {
    setListOpen(false);
    document.getElementById(fileId(i))?.scrollIntoView({ block: "start", behavior: "smooth" });
  };

  // Selected text offers a comment on the lines it covers (one file, one hunk, the side it starts on).
  const readSelection = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    const a = rowOf(range.startContainer);
    const b = rowOf(range.endContainer);
    const file = a?.closest<HTMLElement>("[data-file-index]");
    if (!a || !b || !file || file !== b.closest("[data-file-index]") || !rootRef.current?.contains(file)) return;
    const i = Number(file.dataset.fileIndex);
    const from = Number(a.dataset.row);
    let to = Number(b.dataset.row);
    if (to > from && atRowStart(b, range)) to -= 1; // a drag down to the start of the next line doesn't take it
    const anchor = rows[i] ? diffAnchor(files[i]!.path, rows[i]!, from, to) : null;
    if (!anchor) return;
    const rects = range.getClientRects();
    onSelect(anchor, rects[rects.length - 1] ?? range.getBoundingClientRect());
  };

  const sum = totals(files);
  const list = <FileList files={files} open={open} onJump={jump} />;

  return (
    <div ref={rootRef} className="diff-review min-w-0 xl:grid xl:grid-cols-[minmax(0,230px)_minmax(0,1fr)] xl:gap-6">
      <nav className="hidden xl:block" aria-label="Changed files">
        <div className="sticky top-[72px] max-h-[calc(100vh-88px)] overflow-y-auto pb-6">
          <h2 className="mb-2 flex items-baseline justify-between px-2 text-[13px] font-semibold text-foreground">
            Files <Counts additions={sum.additions} deletions={sum.deletions} className="text-[11px] font-normal" />
          </h2>
          {list}
        </div>
      </nav>
      <div className="min-w-0 space-y-5" onMouseUp={() => requestAnimationFrame(readSelection)} onKeyUp={(e) => e.shiftKey && readSelection()}>
        <Collapsible open={listOpen} onOpenChange={setListOpen} className="diff-filelist rounded-lg border border-border bg-card shadow-xs xl:hidden">
          <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] text-soft-foreground outline-none hover:bg-accent/60 focus-visible:ring-[3px] focus-visible:ring-ring/45">
            <ChevronRight className={`size-3.5 transition-transform duration-200 ease-out ${listOpen ? "rotate-90" : ""}`} />
            <span className="font-medium text-foreground">
              {files.length} file{files.length === 1 ? "" : "s"} changed
            </span>
            <Counts additions={sum.additions} deletions={sum.deletions} className="ml-auto text-xs" />
          </CollapsibleTrigger>
          <CollapsibleContent open={listOpen}>
            <div className="border-t border-border p-1.5">{list}</div>
          </CollapsibleContent>
        </Collapsible>
        {files.map((file, i) => (
          <DiffFileCard
            key={file.path}
            index={i}
            file={file}
            rows={rows[i] ?? null}
            session={session}
            threads={threads}
            open={open.get(file.path) ?? 0}
            focusId={focusId}
            onFocus={onFocus}
            pending={pending?.path === file.path ? pending : null}
            onLines={onLines}
          />
        ))}
      </div>
    </div>
  );
}

/** True when `range` ends at the very start of `row`'s text. */
function atRowStart(row: HTMLElement, range: Range): boolean {
  const before = document.createRange();
  before.setStart(row, 0);
  try {
    before.setEnd(range.endContainer, range.endOffset);
  } catch {
    return false;
  }
  return before.toString() === "";
}

function FileList({ files, open, onJump }: { files: DiffFile[]; open: Map<string, number>; onJump: (i: number) => void }) {
  return (
    <ul className="space-y-px">
      {files.map((f, i) => {
        const n = open.get(f.path) ?? 0;
        return (
          <li key={f.path}>
            <button
              type="button"
              onClick={() => onJump(i)}
              title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[12px] text-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/45"
            >
              <ChangeLetter file={f} />
              <span className="flex min-w-0 flex-1 font-mono">
                <FilePath path={f.path} />
              </span>
              {n > 0 && (
                <span className="flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-highlight" title={`${n} open thread${n === 1 ? "" : "s"}`}>
                  <MessageSquare className="size-3" />
                  {n}
                </span>
              )}
              <Counts additions={f.additions} deletions={f.deletions} className="text-[11px]" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

interface CardProps {
  index: number;
  file: DiffFile;
  rows: DiffRow[] | null;
  session: string;
  threads: Thread[];
  open: number;
  focusId: string | null;
  onFocus: (id: string | null, point?: { x: number; y: number }) => void;
  pending: Anchor | null;
  onLines: (anchor: Anchor, at: DOMRect) => void;
}

function useSides(file: DiffFile, session: string, drawn: boolean): Sides | null {
  const key = `${file.path}\0${file.patch}`;
  const [sides, setSides] = useState<Sides | null>(() => sideCache.get(key) ?? null);
  useEffect(() => {
    const cached = sideCache.get(key);
    setSides(cached ?? null);
    if (cached || !drawn || file.binary || !canHighlight(file.language)) return;
    let live = true;
    getDiffSides(file.path).then(
      (s) => {
        const got = { old: highlightSide(s.old, file.language), new: highlightSide(s.new, file.language) };
        sideCache.set(key, got);
        if (live) setSides(got);
      },
      () => {}, // too big, or roast is away: plain lines
    );
    return () => {
      live = false;
    };
  }, [key, session, drawn, file.path, file.binary, file.language]);
  return sides;
}

function DiffFileCard({ index, file, rows, session, threads, open, focusId, onFocus, pending, onLines }: CardProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const drawn = !file.binary && rows !== null && rows.length > 0;
  const sides = useSides(file, session, drawn);
  const onRow = useMemo(() => threadsByRow(rows ?? [], file.path, threads), [rows, file.path, threads]);

  const { drag, onMouseDown, onClick } = useGutterDrag(bodyRef, ".diff-ln", (d) => {
    if (!rows) return;
    const anchor = diffAnchor(file.path, rows, d.from, d.to);
    if (!anchor) return;
    const last = rowsOn(rows, anchor.side!, anchor.startLine, anchor.endLine).at(-1);
    const el = bodyRef.current?.querySelector(`[data-row="${last}"] .diff-ln`);
    if (el) onLines(anchor, el.getBoundingClientRect());
  });

  // Rows to mark: the gutter pick in progress, else the comment being written.
  const marked = useMemo(() => {
    if (!rows) return new Set<number>();
    const picked = drag ? diffAnchor(file.path, rows, drag.from, drag.to) : isLineAnchor(pending) ? pending : null;
    return new Set(picked ? rowsOn(rows, picked.side!, picked.startLine, picked.endLine) : []);
  }, [rows, drag, pending, file.path]);

  const digits = useMemo(() => {
    let max = 0;
    for (const r of rows ?? []) if (r.kind !== "hunk") max = Math.max(max, r.oldLine ?? 0, r.newLine ?? 0);
    return String(max).length;
  }, [rows]);

  const wholePending = pending !== null && !isLineAnchor(pending);
  const fileFocused = threads.some((t) => t.id === focusId && isDiffAnchor(t.anchor) && t.anchor.path === file.path && !isLineAnchor(t.anchor));

  return (
    <section
      id={fileId(index)}
      data-diff-path={file.path}
      className={`diff-file rounded-lg border bg-card shadow-xs transition-[border-color,box-shadow] duration-200 ease-out ${wholePending || fileFocused ? "border-highlight shadow-[0_0_0_3px_var(--highlight-glow)]" : "border-border"}`}
    >
      <header className="diff-file-head flex min-h-11 items-center gap-2 border-b border-border bg-muted/40 px-3 py-1.5">
        <ChangeLetter file={file} />
        <span className="flex min-w-0 flex-1 items-center gap-1.5 font-mono text-[12.5px] text-foreground" title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}>
          {file.oldPath && (
            <span className="hidden min-w-0 items-center gap-1.5 sm:flex">
              <span className="flex min-w-0 text-muted-foreground line-through decoration-border">
                <FilePath path={file.oldPath} />
              </span>
              <span className="shrink-0 text-muted-foreground">→</span>
            </span>
          )}
          <FilePath path={file.path} />
        </span>
        {open > 0 && (
          <span className="flex shrink-0 items-center gap-0.5 text-[11.5px] font-medium text-highlight" title={`${open} open thread${open === 1 ? "" : "s"}`}>
            <MessageSquare className="size-3" />
            {open}
          </span>
        )}
        <Counts additions={file.additions} deletions={file.deletions} className="text-xs" />
        <Tip label="Comment on the whole file">
          <Button variant="ghost" size="sm" aria-label={`Comment on ${file.path}`} onClick={(e) => onLines(wholeFileAnchor(file.path), e.currentTarget.getBoundingClientRect())} className="-mr-1 px-2">
            <MessageSquarePlus />
            <span className="hidden sm:inline">Comment on file</span>
          </Button>
        </Tip>
      </header>
      {file.binary ? (
        <BinaryNotice />
      ) : rows === null ? (
        <div className="px-4 py-3 text-[13px] text-muted-foreground">roast can't draw this file's patch. Comment on the whole file instead.</div>
      ) : rows.length === 0 ? (
        <div className="px-4 py-3 text-[13px] text-muted-foreground">No line changes.</div>
      ) : (
        <div
          ref={bodyRef}
          className="code-view diff-body"
          data-file-index={index}
          data-language={file.language ?? "text"}
          style={{ "--ln-digits": digits } as CSSProperties}
          onMouseDown={onMouseDown}
          onClick={(e) => {
            onClick(e);
            if (e.isPropagationStopped()) return;
            const s = window.getSelection();
            if (s && !s.isCollapsed) return;
            const row = rowOf(e.target);
            const t = row ? smallestThread(onRow.get(Number(row.dataset.row))) : null;
            if (t) onFocus(t.id, { x: e.clientX, y: e.clientY });
          }}
        >
          {rows.map((row, i) => {
            if (row.kind === "hunk") return <HunkRow key={i} index={i} label={row.label} />;
            const here = onRow.get(i);
            // Open threads amber, resolved ones faint (as on a file's page), the focused one strong; cuts struck through.
            const open = here?.some((t) => t.state === "open");
            const cut = here?.some((t) => isCut(t) && t.state === "open") ? "is-cut" : here?.some(isCut) ? "is-cut-resolved" : "";
            const mark = marked.has(i) ? "is-marked" : "";
            const cls = [mark, open ? "is-thread" : here ? "is-resolved" : "", cut, here?.some((t) => t.id === focusId) ? "is-focus" : ""].join(" ");
            return <LineRowView key={i} index={i} row={row} pieces={rowPieces(row, sides)} cls={cls} />;
          })}
        </div>
      )}
    </section>
  );
}

const HunkRow = memo(function HunkRow({ index, label }: { index: number; label: string }) {
  return (
    <div className="diff-hunk" data-row={index}>
      <span className="diff-hunk-label">{label}</span>
    </div>
  );
});

const LineRowView = memo(function LineRowView({ index, row, pieces, cls }: { index: number; row: LineRow; pieces: Piece[] | null; cls: string }) {
  const where = row.kind === "del" ? `old line ${row.oldLine}` : `line ${row.newLine}`;
  return (
    <div
      className={`diff-row diff-${row.kind} ${cls}`}
      data-row={index}
      data-old={row.oldLine ?? undefined}
      data-new={row.newLine ?? undefined}
    >
      <span className="diff-ln" data-ln={row.oldLine ?? ""} title={`Comment on ${where} (drag for more)`} aria-hidden="true" />
      <span className="diff-ln" data-ln={row.newLine ?? ""} title={`Comment on ${where} (drag for more)`} aria-hidden="true" />
      <span className="diff-sign" aria-hidden="true" />
      <span className="code-text">{pieces ? <Pieces pieces={pieces} /> : row.text}</span>
      <span className="code-nl">{"\n"}</span>
    </div>
  );
});

/** The element a diff anchor points at: its first row on its side, or its file. */
const fileElement = (path: string) => [...document.querySelectorAll<HTMLElement>("[data-diff-path]")].find((el) => el.dataset.diffPath === path) ?? null;

function anchorElement(anchor: Anchor): HTMLElement | null {
  const file = fileElement(anchor.path ?? "");
  if (!file) return null;
  if (!isLineAnchor(anchor)) return file;
  const attr = anchor.side === "old" ? "data-old" : "data-new";
  const rows = [...file.querySelectorAll<HTMLElement>(`.diff-row[${attr}]`)];
  // The line itself, else the first one after it, else the file's last on that side.
  return rows.find((r) => Number(r.getAttribute(attr)) >= anchor.startLine) ?? rows.at(-1) ?? file;
}

/**
 * Where a diff thread sits on screen now, for the tab's popover and for
 * picking it in the list: its rows, or its file's header for a whole-file
 * comment. A changed thread (its lines are gone) points at the same file,
 * side and line in the diff as it is now, or the nearest line after it.
 * Null when its file left the diff.
 */
export function locateInDiff(t: Thread | null): { rects: DOMRect[]; exact: boolean } | null {
  if (!t || !isDiffAnchor(t.anchor) || t.lost) return null;
  const file = fileElement(t.anchor.path);
  if (!file) return null;
  if (!isLineAnchor(t.anchor)) {
    const head = file.querySelector<HTMLElement>(".diff-file-head") ?? file;
    return { rects: [head.getBoundingClientRect()], exact: true };
  }
  const attr = t.anchor.side === "old" ? "old" : "new";
  const own = t.changed
    ? []
    : [...file.querySelectorAll<HTMLElement>(`.diff-row[data-${attr}]`)].filter((r) => {
        const n = Number(r.dataset[attr]);
        return n >= t.anchor!.startLine && n <= t.anchor!.endLine && r.classList.contains("diff-del") === (attr === "old");
      });
  const els = own.length > 0 ? own : [anchorElement(t.anchor)].filter((e): e is HTMLElement => e !== null);
  return els.length > 0 ? { rects: els.map((e) => e.getBoundingClientRect()), exact: true } : null;
}

/**
 * The link on a "Code changed" thread card: flashes the same file, side and
 * line in the diff as it is now, and picks the thread (`onPick`): the page
 * goes there (`locateInDiff`), as for any thread picked in the list.
 */
export function ShowCurrentCode({ anchor, onPick }: { anchor: Anchor; onPick: () => void }) {
  return (
    <Button
      variant="link"
      size="xs"
      onClick={() => {
        flashInDiff(anchor);
        onPick();
      }}
      className="mt-1 ml-1.5 h-5 px-1 text-agent underline decoration-dotted underline-offset-2 hover:decoration-solid"
    >
      <ArrowDownRight className="size-3" /> Show the code now
    </Button>
  );
}

/** A short flash where an anchor points in the diff as it is now. */
function flashInDiff(anchor: Anchor): void {
  const el = anchorElement(anchor);
  if (!el) return;
  el.classList.remove("is-flash");
  void el.offsetWidth; // restart the animation
  el.classList.add("is-flash");
  window.setTimeout(() => el.classList.remove("is-flash"), 1800);
}
