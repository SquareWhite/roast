// A `roast diff` review: every changed file's diff, one after another, full
// width on the stage. Written for roast (docs/ui-layout.md, docs/code-review.md).
//
// - Each file has a sticky header: a fold chevron, its path (the file name
//   bold), a new/deleted/renamed badge, +/− counts, its open threads, a
//   Comment button for the whole file, and a Viewed tick that folds it.
// - Split (old and new side by side, hatched filler where a side has no
//   line) or Unified (interleaved), from the dock; remembered per viewer.
//   A phone always gets Unified.
// - Word-level highlights inside a changed pair (lib/wordDiff.ts), over the
//   syntax colours: each side of a file is fetched whole (`GET /api/diff/sides`)
//   and highlighted at once, so a hunk inside a comment or a string colours right.
// - The Files panel (a FloatingPanel, top left): the files as a tree, open
//   threads and Viewed ticks, "N of M viewed"; a click goes to the file.
// - The dock: previous / next file, Split | Unified, Wrap lines, next open
//   thread, a comment on the whole change.
// - Long lines don't wrap by default (a phone wraps them): in Split each side
//   scrolls sideways on its own, in Unified the file scrolls as one, rows stay
//   level and cards stay put (only the code moves; lib/diffScroll.ts). Wrap
//   lines in the dock wraps them instead; remembered per viewer.
// - Room after the last file (`tailRoom`), so a step or a tree jump brings
//   any file's header to the stage's top, also in a short diff.
// - Threads show as cards under their last line (and a file's at its top),
//   with Reply and Resolve; resolved ones fold to a line.
//
// Comments: click or drag in the gutter, or select text: removed lines count
// on the old side, added and unchanged lines on the new. The rows follow
// CodeView.tsx (a row per line, numbers from CSS so they're never selected or
// quoted, gutter picks through lib/gutterDrag.ts). The tree is Plannotator's
// (lib/diffTree.ts); the rest is written here: Plannotator's own viewer runs
// on @pierre/diffs, which roast doesn't take.

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from "react";
import { ArrowDownRight, Check, ChevronDown, ChevronLeft, ChevronRight, FolderTree, MessageSquarePlus, WrapText } from "lucide-react";
import type { DiffFile } from "../../../src/shared/api.ts";
import type { Anchor, Thread } from "../../../src/shared/types.ts";
import { cn } from "@/lib/utils.ts";
import { getDiffSides } from "../lib/client.ts";
import {
  diffAnchor,
  diffRows,
  diffWhere,
  highlightSide,
  inlineThreads,
  isDiffAnchor,
  isLineAnchor,
  openByPath,
  pairRows,
  rowPieces,
  rowsOn,
  smallestThread,
  splitRows,
  threadsByRow,
  wholeFileAnchor,
  type DiffRow,
  type LineRow,
} from "../lib/diffModel.ts";
import { useLayout, useViewed, useWrap, viewedKey, type DiffLayout } from "../lib/diffPrefs.ts";
import { tailRoom, wheelDx } from "../lib/diffScroll.ts";
import { fileTree, inTreeOrder, treeRows } from "../lib/diffTree.ts";
import { isCut } from "../lib/cut.ts";
import { rowOf, useGutterDrag } from "../lib/gutterDrag.ts";
import { canHighlight, type Piece } from "../lib/highlight.ts";
import { useMedia, WIDE_QUERY } from "../lib/popover.ts";
import { scrollStageBy, scrollStageTo, stageBox, stageScroller } from "../lib/stage.ts";
import { markPieces, wordDiff, type CharRange } from "../lib/wordDiff.ts";
import { BinaryNotice, Counts } from "./DiffBits.tsx";
import { DockButton, DockSegments, DockSeparator, DockText, FloatingPanel, HudSlot, ToolDock } from "./hud/index.ts";
import { Pieces } from "./Pieces.tsx";
import { ThreadCard, type ThreadActions } from "./threads/ThreadCard.tsx";
import { useThreadsUi } from "./threads/ThreadsUi.tsx";
import { Button } from "./ui/button.tsx";
import { Tip } from "./ui/tooltip.tsx";
import "./diff.css";

export interface DiffViewProps {
  diff: { label: string; files: DiffFile[] };
  /** Changes when a new `roast diff` starts: sides that failed to load are fetched again, folds start again. */
  session: string;
  threads: Thread[];
  focusId: string | null;
  /** A click on a commented row or on a card: focus its thread (its card shows it; no popover). */
  onFocus: (id: string | null, point?: { x: number; y: number }) => void;
  /** The comment being written, to mark its rows (or its file). */
  pending: Anchor | null;
  /** Lines picked in the gutter, or a file's Comment button: open the comment box at `at`. */
  onLines: (anchor: Anchor, at: DOMRect) => void;
  /** Text selected in the diff: offer a Comment button at `at`. */
  onSelect: (anchor: Anchor, at: DOMRect) => void;
  /** The cards' Reply, Resolve, edit and delete. */
  actions: ThreadActions;
  /** Message ids still queued (roast away). */
  pendingIds: Set<string>;
  offline: boolean;
}

/** Phones: Unified only, the Files panel from the dock. */
export const PHONE_QUERY = "(max-width: 639px)";
/** The Files panel's room on a wide screen, when it's open: the diff starts right of it. */
const TREE_ROOM = 240;
/** The folded Files button's room at the top left: a file header's path starts after it. */
const TREE_BUTTON_ROOM = 104;

const fileId = (i: number) => `diff-file-${i}`;

type Sides = { old: Piece[][] | null; new: Piece[][] | null };
/** Highlighted sides by path and patch: a reload of the same diff doesn't fetch them again. */
const sideCache = new Map<string, Sides>();

export function DiffView(props: DiffViewProps) {
  const { diff, session, threads, focusId, onFocus, pending, onLines, onSelect } = props;
  const phone = useMedia(PHONE_QUERY);
  const wide = useMedia(WIDE_QUERY);
  const [pref, setPref] = useLayout();
  const layout: DiffLayout = phone ? "unified" : pref;
  const [wrapPref, setWrap] = useWrap();
  // Not chosen yet: a phone wraps long lines, a wider screen scrolls them sideways.
  const wrap = wrapPref ?? phone;
  // The page, the tree and the Threads list all go in the tree's order.
  const files = useMemo(() => inTreeOrder(diff.files), [diff.files]);
  const tree = useMemo(() => treeRows(fileTree(files)), [files]);
  const rows = useMemo(() => files.map((f) => diffRows(f.patch)), [files]);
  const keys = useMemo(() => files.map((f) => viewedKey(f.path, f.patch)), [files]);
  const open = useMemo(() => openByPath(threads), [threads]);
  const [viewed, setViewed] = useViewed();
  const foldViewed = () => new Set(files.filter((_, i) => viewed.has(keys[i]!)).map((f) => f.path));
  const [folded, setFolded] = useState<Set<string>>(foldViewed);
  const rootRef = useRef<HTMLDivElement>(null);
  const [treeOpen, setTreeOpen] = useState(() => typeof window !== "undefined" && window.matchMedia(WIDE_QUERY).matches);
  // Crossing the wide width: the panel opens beside the diff, or folds away (it would cover it).
  const wideRef = useRef(wide);
  useEffect(() => {
    if (wideRef.current === wide) return;
    wideRef.current = wide;
    setTreeOpen(wide);
  }, [wide]);
  const [current, setCurrent] = useState(0);
  /** Until then (or until the scroll ends), scrolling doesn't change the current file: a step's smooth scroll is on its way. */
  const lockRef = useRef(0);

  // A new round: viewed files start folded again (a changed file's tick is gone).
  const sessionRef = useRef(session);
  useEffect(() => {
    if (sessionRef.current === session) return;
    sessionRef.current = session;
    setFolded(foldViewed());
    // `foldViewed` reads this round's files.
  }, [session]);

  const fold = (path: string, on: boolean) =>
    setFolded((s) => {
      if (s.has(path) === on) return s;
      const next = new Set(s);
      if (on) next.add(path);
      else next.delete(path);
      return next;
    });

  const tick = (i: number, on: boolean) => {
    setViewed(keys[i]!, on);
    fold(files[i]!.path, on);
  };

  const sections = () => [...(rootRef.current?.querySelectorAll<HTMLElement>("section[data-diff-path]") ?? [])];

  // The current file: the last one whose top has reached the stage's top.
  useEffect(() => {
    const s = stageScroller();
    if (!s) return;
    let frame = 0;
    const run = () => {
      frame = 0;
      if (Date.now() < lockRef.current) return;
      const top = s.getBoundingClientRect().top + 56;
      let at = 0;
      sections().forEach((el, i) => {
        if (el.getBoundingClientRect().top <= top) at = i;
      });
      setCurrent(at);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(run);
    };
    // A step's scroll ends where it ends (the last file may not reach the top): it stays the current one.
    const onEnd = () => {
      lockRef.current = 0;
    };
    run();
    s.addEventListener("scroll", onScroll, { passive: true });
    s.addEventListener("scrollend", onEnd);
    return () => {
      s.removeEventListener("scroll", onScroll);
      s.removeEventListener("scrollend", onEnd);
      cancelAnimationFrame(frame);
    };
  }, [files.length]);

  /** Goes to file `i`: its header at the stage's top. */
  const jumpTo = (i: number) => {
    const el = sections()[i];
    if (!el) return;
    const dy = el.getBoundingClientRect().top - stageBox().top;
    setCurrent(i);
    if (Math.abs(dy) < 1) return;
    lockRef.current = Date.now() + 3000;
    scrollStageBy(dy, true);
  };

  // A thread picked (in the list, by N) in a folded file: unfold it and bring its lines on screen.
  useEffect(() => {
    const t = threads.find((x) => x.id === focusId);
    const path = t?.anchor?.path;
    if (!t || !path || !folded.has(path)) return;
    fold(path, false);
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const r = locateInDiff(t)?.rects[0];
        const b = stageBox();
        if (r && (r.top < b.top + 48 || r.bottom > b.bottom - 80)) scrollStageTo(r.top, 1 / 3, false);
      });
    });
    return () => cancelAnimationFrame(frame);
    // Only when the focus moves.
  }, [focusId]);

  // Selected text offers a comment on the lines it covers (one file, one hunk, the side it starts on).
  const readSelection = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    const a = rowOf(range.startContainer);
    const b = rowOf(range.endContainer);
    const body = a?.closest<HTMLElement>("[data-file-index]");
    if (!a || !b || !body || body !== b.closest("[data-file-index]") || !rootRef.current?.contains(body)) return;
    const i = Number(body.dataset.fileIndex);
    const from = Number(a.dataset.row);
    let to = Number(b.dataset.row);
    if (to > from && atRowStart(b, range)) to -= 1; // a drag down to the start of the next line doesn't take it
    const anchor = rows[i] ? diffAnchor(files[i]!.path, rows[i]!, from, to) : null;
    if (!anchor) return;
    const rects = range.getClientRects();
    onSelect(anchor, rects[rects.length - 1] ?? range.getBoundingClientRect());
  };

  // Room after the last file, so its header (and every one before it) can reach the stage's top.
  const filesRef = useRef<HTMLDivElement>(null);
  const [tail, setTail] = useState(0);
  // An effect, not a layout effect: the stage registers its scroller in its own layout effect, after ours.
  useEffect(() => {
    const s = stageScroller();
    const box = filesRef.current;
    const root = rootRef.current;
    if (!s || !box || !root) return;
    let frame = 0;
    const run = () => {
      frame = 0;
      const last = box.lastElementChild;
      if (!last) return setTail(0);
      const pad = parseFloat(getComputedStyle(root).paddingBottom) || 0;
      setTail(tailRoom(s.clientHeight, box.getBoundingClientRect().bottom - last.getBoundingClientRect().top + pad));
    };
    run();
    if (typeof ResizeObserver === "undefined") return;
    // The stage resized, or a file folded, unfolded, wrapped or switched layout.
    const ro = new ResizeObserver(() => {
      if (!frame) frame = requestAnimationFrame(run);
    });
    ro.observe(s);
    ro.observe(box);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [files.length]);

  const viewedCount = keys.filter((k) => viewed.has(k)).length;
  const inset = !phone && !treeOpen ? TREE_BUTTON_ROOM : 0;

  return (
    <div
      ref={rootRef}
      className="diff-review min-w-0 pb-28"
      data-layout={layout}
      data-wrap={wrap ? "on" : "off"}
      style={{ paddingLeft: wide && treeOpen ? TREE_ROOM : undefined, "--diff-head-inset": `${inset}px` } as CSSProperties}
    >
      <HudSlot at="top-left">
        {!(phone && !treeOpen) && (
          <FloatingPanel title="Files" icon={<FolderTree className="size-3.5" />} open={treeOpen} onOpenChange={setTreeOpen} className="w-[212px]">
            <FileTree
              tree={tree}
              files={files}
              current={current}
              open={open}
              viewed={(i) => viewed.has(keys[i]!)}
              onJump={(i) => {
                if (!wide) setTreeOpen(false);
                jumpTo(i);
              }}
            />
            <div data-viewed-count className="mt-2 border-t border-border px-1 pt-1.5 text-xs text-muted-foreground tabular-nums">
              {viewedCount} of {files.length} viewed
            </div>
          </FloatingPanel>
        )}
      </HudSlot>
      <HudSlot at="bottom-center">
        <DiffDock
          phone={phone}
          current={current}
          count={files.length}
          onStep={(d) => jumpTo(current + d)}
          layout={layout}
          onLayout={setPref}
          wrap={wrap}
          onWrap={setWrap}
          treeOpen={treeOpen}
          onTree={() => setTreeOpen((o) => !o)}
        />
      </HudSlot>
      <div ref={filesRef} className="diff-files" onMouseUp={() => requestAnimationFrame(readSelection)} onKeyUp={(e) => e.shiftKey && readSelection()}>
        {files.map((file, i) => (
          <DiffFileSection
            key={file.path}
            index={i}
            file={file}
            rows={rows[i] ?? null}
            layout={layout}
            wrap={wrap}
            session={session}
            threads={threads}
            open={open.get(file.path) ?? 0}
            focusId={focusId}
            onFocus={onFocus}
            pending={pending?.path === file.path ? pending : null}
            onLines={onLines}
            folded={folded.has(file.path)}
            onFold={(on) => fold(file.path, on)}
            viewed={viewed.has(keys[i]!)}
            onViewed={(on) => tick(i, on)}
            actions={props.actions}
            pendingIds={props.pendingIds}
            offline={props.offline}
          />
        ))}
      </div>
      {tail > 0 && <div data-diff-tail="" aria-hidden="true" style={{ height: tail }} />}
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

// --- The dock and the Files panel

/** A speech bubble with an arrow down: the next open thread. */
function NextThreadIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      <path d="M12 7.5v5.5" />
      <path d="m9.5 10.5 2.5 2.5 2.5-2.5" />
    </svg>
  );
}

interface DiffDockProps {
  phone: boolean;
  current: number;
  count: number;
  onStep: (d: 1 | -1) => void;
  layout: DiffLayout;
  onLayout: (l: DiffLayout) => void;
  wrap: boolean;
  onWrap: (on: boolean) => void;
  treeOpen: boolean;
  onTree: () => void;
}

function DiffDock({ phone, current, count, onStep, layout, onLayout, wrap, onWrap, treeOpen, onTree }: DiffDockProps) {
  const ui = useThreadsUi();
  return (
    <ToolDock label="Code changes" data-diff-dock="">
      {phone && (
        <>
          <DockButton label="Files" active={treeOpen} onClick={onTree}>
            <FolderTree />
          </DockButton>
          <DockSeparator className="mx-0.5" />
        </>
      )}
      <DockButton label="Previous file" onClick={() => onStep(-1)} disabled={current <= 0}>
        <ChevronLeft />
      </DockButton>
      <DockText data-file-step="" className={phone ? "min-w-9" : undefined}>
        {Math.min(current + 1, count)} / {count}
      </DockText>
      <DockButton label="Next file" onClick={() => onStep(1)} disabled={current >= count - 1}>
        <ChevronRight />
      </DockButton>
      {!phone && (
        <>
          <DockSeparator />
          <DockSegments
            label="Layout"
            value={layout}
            onChange={onLayout}
            data-diff-layout=""
            options={[
              { value: "split", label: "Split" },
              { value: "unified", label: "Unified" },
            ]}
          />
        </>
      )}
      <DockButton label="Wrap lines" active={wrap} onClick={() => onWrap(!wrap)} data-diff-wrap="">
        <WrapText />
      </DockButton>
      <DockSeparator className={phone ? "mx-0.5" : undefined} />
      <DockButton label="Next open thread" keys="N" onClick={() => ui.step(1)} disabled={ui.openCount === 0}>
        <NextThreadIcon />
      </DockButton>
      <DockButton label="Comment on the whole change" onClick={ui.writeWhole}>
        <MessageSquarePlus />
      </DockButton>
    </ToolDock>
  );
}

const STATUS_INK: Record<DiffFile["status"], string> = {
  added: "text-ok-foreground",
  deleted: "text-destructive line-through decoration-destructive/40",
  renamed: "text-agent",
  modified: "text-foreground",
};

function FileTree({ tree, files, current, open, viewed, onJump }: { tree: ReturnType<typeof treeRows>; files: DiffFile[]; current: number; open: Map<string, number>; viewed: (i: number) => boolean; onJump: (i: number) => void }) {
  return (
    <ul className="flex flex-col gap-px font-mono text-xs" data-file-tree="">
      {tree.map((n) => {
        const pad = { paddingLeft: 8 + n.depth * 10 };
        if (n.type === "folder") {
          return (
            <li key={`d:${n.path}`} className="truncate py-0.5 pr-2 text-muted-foreground" style={pad} title={n.path}>
              {n.name}
            </li>
          );
        }
        const i = n.fileIndex!;
        const f = files[i]!;
        const count = open.get(f.path) ?? 0;
        const seen = viewed(i);
        return (
          <li key={f.path}>
            <button
              type="button"
              data-tree-file={f.path}
              aria-current={i === current ? "true" : undefined}
              onClick={() => onJump(i)}
              title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}
              style={{ paddingLeft: pad.paddingLeft + 10 }}
              className={cn(
                "flex w-full items-center gap-2 rounded-md py-[5px] pr-2 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/45",
                i === current && "bg-accent",
              )}
            >
              <span className={cn("min-w-0 flex-1 truncate", seen ? "text-muted-foreground" : i === current ? "text-primary" : STATUS_INK[f.status] ?? "text-foreground")}>{n.name}</span>
              {count > 0 && (
                <span data-tree-open="" className="shrink-0 font-sans font-medium text-highlight tabular-nums" title={`${count} open thread${count === 1 ? "" : "s"}`}>
                  {count}
                </span>
              )}
              {seen && <Check data-tree-viewed="" aria-label="Viewed" className="size-3.5 shrink-0 stroke-[2.25] text-ok-foreground" />}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// --- A file

interface SectionProps {
  index: number;
  file: DiffFile;
  rows: DiffRow[] | null;
  layout: DiffLayout;
  /** Long lines wrap; off: they stay on one line and the code scrolls sideways. */
  wrap: boolean;
  session: string;
  threads: Thread[];
  open: number;
  focusId: string | null;
  onFocus: (id: string | null, point?: { x: number; y: number }) => void;
  pending: Anchor | null;
  onLines: (anchor: Anchor, at: DOMRect) => void;
  folded: boolean;
  onFold: (on: boolean) => void;
  viewed: boolean;
  onViewed: (on: boolean) => void;
  actions: ThreadActions;
  pendingIds: Set<string>;
  offline: boolean;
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

const BADGE: Partial<Record<DiffFile["status"], { label: string; className: string }>> = {
  added: { label: "new", className: "bg-ok text-ok-foreground" },
  deleted: { label: "deleted", className: "bg-destructive/10 text-destructive" },
  renamed: { label: "renamed", className: "bg-agent/12 text-agent" },
};

/** A path with its file name bold; the folder part takes the ellipsis. */
function HeadPath({ path }: { path: string }) {
  const slash = path.lastIndexOf("/");
  return (
    <span className="flex min-w-0 items-center">
      {slash >= 0 && <span className="truncate text-soft-foreground">{path.slice(0, slash + 1)}</span>}
      <strong className="max-w-full shrink-0 truncate font-semibold">{path.slice(slash + 1)}</strong>
    </span>
  );
}

function DiffFileSection(p: SectionProps) {
  const { index, file, rows, layout, threads, focusId, onFocus, pending, onLines } = p;
  const bodyRef = useRef<HTMLDivElement>(null);
  const drawn = !file.binary && rows !== null && rows.length > 0;
  const sides = useSides(file, p.session, drawn && !p.folded);
  const onRow = useMemo(() => threadsByRow(rows ?? [], file.path, threads), [rows, file.path, threads]);
  const inline = useMemo(() => inlineThreads(rows ?? [], file.path, threads), [rows, file.path, threads]);
  const pairs = useMemo(() => pairRows(rows ?? []), [rows]);
  const split = useMemo(() => (layout === "split" && rows ? splitRows(rows) : null), [layout, rows]);

  // Each line's pieces: its syntax colours, and the changed words of a pair marked over them.
  const pieces = useMemo(() => {
    const words = new Map<number, CharRange[]>();
    for (const [del, add] of pairs) {
      if (rows?.[del]?.kind !== "del") continue;
      const d = wordDiff(plain(rows[del] as LineRow), plain(rows[add] as LineRow));
      if (!d) continue;
      words.set(del, d.old);
      words.set(add, d.new);
    }
    return (rows ?? []).map((row, i) => {
      if (row.kind === "hunk") return null;
      const base = rowPieces(row, sides) ?? [{ text: plain(row), classes: [] }];
      const marks = words.get(i);
      return marks ? markPieces(base, marks) : base;
    });
  }, [rows, sides, pairs]);

  const { drag, onMouseDown, onClick } = useGutterDrag(bodyRef, ".diff-ln", (d) => {
    if (!rows) return;
    const anchor = diffAnchor(file.path, rows, d.from, d.to);
    if (!anchor) return;
    const last = rowsOn(rows, anchor.side!, anchor.startLine, anchor.endLine).at(-1);
    const body = bodyRef.current;
    const el = body?.querySelector(`[data-row="${last}"][data-side="${anchor.side}"] .diff-ln`) ?? body?.querySelector(`[data-row="${last}"] .diff-ln`);
    if (el) onLines(anchor, el.getBoundingClientRect());
  });

  // Rows to mark: the gutter pick in progress, else the comment being written.
  const marked = useMemo(() => {
    if (!rows) return null;
    const picked = drag ? diffAnchor(file.path, rows, drag.from, drag.to) : isLineAnchor(pending) ? pending : null;
    return picked ? { side: picked.side!, rows: new Set(rowsOn(rows, picked.side!, picked.startLine, picked.endLine)) } : null;
  }, [rows, drag, pending, file.path]);

  const digits = useMemo(() => {
    let max = 0;
    for (const r of rows ?? []) if (r.kind !== "hunk") max = Math.max(max, r.oldLine ?? 0, r.newLine ?? 0);
    return String(max).length;
  }, [rows]);

  /** The classes for row `i` (on one side of the split layout, or both in Unified). */
  const rowClass = (i: number, side?: "old" | "new"): string => {
    const row = rows![i] as LineRow;
    const mine = (s: string | undefined) => !side || row.kind !== "context" || s === side;
    const here = onRow.get(i)?.filter((t) => mine(t.anchor?.side));
    const open = here?.some((t) => t.state === "open");
    // Open threads amber, resolved ones faint (as on a file's page), the focused one strong; cuts struck through.
    const cut = here?.some((t) => isCut(t) && t.state === "open") ? "is-cut" : here?.some(isCut) ? "is-cut-resolved" : "";
    const mark = marked?.rows.has(i) && mine(marked.side) ? "is-marked" : "";
    return [mark, open ? "is-thread" : here?.length ? "is-resolved" : "", cut, here?.some((t) => t.id === focusId) ? "is-focus" : ""].join(" ");
  };

  const onBodyClick = (e: ReactMouseEvent) => {
    onClick(e);
    if (e.isPropagationStopped()) return;
    if ((e.target as Element).closest("[data-inline-thread]")) return;
    const s = window.getSelection();
    if (s && !s.isCollapsed) return;
    const row = rowOf(e.target);
    if (!row) return;
    const side = row.dataset.side as "old" | "new" | undefined;
    const i = Number(row.dataset.row);
    const kind = rows?.[i]?.kind;
    const t = smallestThread(onRow.get(i)?.filter((x) => !side || kind !== "context" || x.anchor?.side === side));
    if (t) onFocus(t.id, { x: e.clientX, y: e.clientY });
  };

  // Split: a selection stays on the side it starts on.
  const onBodyMouseDown = (e: ReactMouseEvent) => {
    onMouseDown(e);
    const body = bodyRef.current;
    if (!body) return;
    const half = (e.target as Element).closest<HTMLElement>("[data-side]");
    if (half) body.dataset.selectSide = half.dataset.side;
    else delete body.dataset.selectSide;
  };

  // Lines that don't wrap: how far each side's widest line runs past its room, and the wheel's sideways part.
  const over = useOverflow(bodyRef, !p.wrap && drawn && !p.folded, split !== null, [rows, pieces, layout]);
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || p.wrap) return;
    const onWheel = (e: WheelEvent) => {
      const dx = wheelDx(e);
      if (dx === 0) return;
      const target = e.target as Element;
      if (!target.closest?.(".diff-row")) return; // a card or a hunk header: the stage's
      const side = split ? target.closest<HTMLElement>("[data-side]")?.dataset.side : "new";
      const bar = side ? body.querySelector<HTMLElement>(`[data-xbar-side="${side}"] .diff-xscroll`) : null;
      if (!bar) return;
      e.preventDefault(); // also at either end: no swipe back through the history
      bar.scrollLeft += dx;
    };
    body.addEventListener("wheel", onWheel, { passive: false });
    return () => body.removeEventListener("wheel", onWheel);
  }, [p.wrap, split, drawn, p.folded]);

  const cards = (list: readonly Thread[] | undefined) =>
    list?.map((t) => <InlineThread key={t.id} t={t} focused={t.id === focusId} onFocus={onFocus} actions={p.actions} pendingIds={p.pendingIds} offline={p.offline} />);

  const wholePending = pending !== null && !isLineAnchor(pending);
  const fileFocused = threads.some((t) => t.id === focusId && isDiffAnchor(t.anchor) && t.anchor.path === file.path && !isLineAnchor(t.anchor));
  const badge = BADGE[file.status];

  let body: ReactNode;
  if (file.binary) body = <BinaryNotice />;
  else if (rows === null) body = <div className="px-4 py-3 text-[13px] text-muted-foreground">roast can't draw this file's patch. Comment on the whole file instead.</div>;
  else if (rows.length === 0) body = <div className="px-4 py-3 text-[13px] text-muted-foreground">No line changes.</div>;
  else {
    const out: ReactNode[] = [];
    if (split) {
      split.forEach((sr, k) => {
        if (sr.kind === "hunk") {
          out.push(<HunkRow key={`h${k}`} index={sr.row} label={(rows[sr.row] as { label: string }).label} />);
          return;
        }
        out.push(
          <div key={`r${k}`} className="diff-split-row">
            {sr.left !== null ? <LineCells index={sr.left} row={rows[sr.left] as LineRow} pieces={pieces[sr.left] ?? null} cls={rowClass(sr.left, "old")} side="old" /> : <span className="diff-filler" aria-hidden="true" />}
            {sr.right !== null ? <LineCells index={sr.right} row={rows[sr.right] as LineRow} pieces={pieces[sr.right] ?? null} cls={rowClass(sr.right, "new")} side="new" /> : <span className="diff-filler" aria-hidden="true" />}
          </div>,
        );
        const olds = sr.left !== null ? inline.after.get(sr.left)?.filter((t) => t.anchor?.side === "old") : undefined;
        const news = sr.right !== null ? inline.after.get(sr.right)?.filter((t) => t.anchor?.side !== "old") : undefined;
        if (olds?.length || news?.length) {
          out.push(
            <div key={`c${k}`} className="diff-split-cards">
              <div className={cn("diff-cards", !olds?.length && "diff-filler")}>{cards(olds)}</div>
              <div className={cn("diff-cards", !news?.length && "diff-filler")}>{cards(news)}</div>
            </div>,
          );
        }
      });
    } else {
      rows.forEach((row, i) => {
        if (row.kind === "hunk") {
          out.push(<HunkRow key={`h${i}`} index={i} label={row.label} />);
          return;
        }
        out.push(<LineCells key={`r${i}`} index={i} row={row} pieces={pieces[i] ?? null} cls={rowClass(i)} />);
        const here = inline.after.get(i);
        if (here?.length) out.push(<div key={`c${i}`} className="diff-cards diff-cards-unified">{cards(here)}</div>);
      });
    }
    body = (
      <div
        ref={bodyRef}
        className="code-view diff-body"
        data-file-index={index}
        data-language={file.language ?? "text"}
        style={{ "--ln-digits": digits } as CSSProperties}
        onMouseDown={onBodyMouseDown}
        onClick={onBodyClick}
      >
        {out}
        {!p.wrap && (over.old > 0 || over.new > 0) && <ScrollBars body={bodyRef} over={over} split={split !== null} />}
      </div>
    );
  }

  return (
    <section
      id={fileId(index)}
      data-diff-path={file.path}
      data-folded={p.folded ? "" : undefined}
      data-viewed={p.viewed ? "" : undefined}
      className={cn("diff-file", (wholePending || fileFocused) && "is-file-focus")}
    >
      <header className="diff-file-head">
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={p.folded ? `Show ${file.path}` : `Fold ${file.path}`}
          aria-expanded={!p.folded}
          onClick={() => p.onFold(!p.folded)}
          className="-ml-1.5 text-muted-foreground"
        >
          <ChevronDown className={cn("size-3.5 transition-transform duration-200 ease-out", p.folded && "-rotate-90")} />
        </Button>
        <span className="flex min-w-0 items-center gap-1.5" title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}>
          {file.oldPath && (
            <span className="hidden min-w-0 items-center gap-1.5 md:flex">
              <span className="flex min-w-0 text-muted-foreground line-through decoration-border">
                <HeadPath path={file.oldPath} />
              </span>
              <span className="shrink-0 text-muted-foreground">→</span>
            </span>
          )}
          <HeadPath path={file.path} />
        </span>
        {badge && <span data-file-badge="" className={cn("shrink-0 rounded-full px-[7px] py-px font-sans text-[11px]", badge.className)}>{badge.label}</span>}
        <Counts additions={file.additions} deletions={file.deletions} />
        <span className="ml-auto flex shrink-0 items-center gap-1 font-sans text-xs text-muted-foreground">
          {p.open > 0 && (
            <span data-open-threads="" className="mr-1 flex items-center gap-1.5 tabular-nums" title={`${p.open} open thread${p.open === 1 ? "" : "s"}`}>
              <span aria-hidden="true" className="size-2 rounded-full bg-highlight" />
              {p.open} open
            </span>
          )}
          <Tip label="Comment on the whole file">
            <Button variant="ghost" size="icon-xs" aria-label={`Comment on ${file.path}`} onClick={(e) => onLines(wholeFileAnchor(file.path), e.currentTarget.getBoundingClientRect())} className="text-muted-foreground">
              <MessageSquarePlus className="size-3.5" />
            </Button>
          </Tip>
          <label className="ml-1 flex cursor-pointer items-center gap-1.5 select-none hover:text-foreground">
            <input type="checkbox" data-viewed-tick="" checked={p.viewed} onChange={(e) => p.onViewed(e.currentTarget.checked)} className="size-3.5 cursor-pointer accent-[var(--primary)]" />
            Viewed
          </label>
        </span>
      </header>
      {!p.folded && (
        <>
          {inline.file.length > 0 && <div className="diff-cards diff-cards-file">{cards(inline.file)}</div>}
          {body}
        </>
      )}
    </section>
  );
}

/** A line's text without a Windows line end. */
const plain = (row: LineRow) => row.text.replace(/\r$/, "");

const HunkRow = memo(function HunkRow({ index, label }: { index: number; label: string }) {
  return (
    <div className="diff-hunk" data-row={index}>
      <span className="diff-hunk-label">{label}</span>
    </div>
  );
});

/**
 * One line: Unified, both numbers, the sign and the text; Split (`side`),
 * one half of a row, with that side's number.
 */
const LineCells = memo(function LineCells({ index, row, pieces, cls, side }: { index: number; row: LineRow; pieces: Piece[] | null; cls: string; side?: "old" | "new" }) {
  const where = row.kind === "del" ? `old line ${row.oldLine}` : `line ${row.newLine}`;
  const title = `Comment on ${where} (drag for more)`;
  // `.diff-code` is what moves when the line doesn't wrap and its side scrolls sideways.
  const text = (
    <span className="code-text">
      <span className="diff-code">{pieces ? <Pieces pieces={pieces} /> : row.text}</span>
    </span>
  );
  if (side) {
    const n = side === "old" ? row.oldLine : row.newLine;
    return (
      <div
        className={`diff-row diff-half diff-${row.kind} ${cls}`}
        data-row={index}
        data-side={side}
        data-old={side === "old" ? (row.oldLine ?? undefined) : undefined}
        data-new={side === "new" ? (row.newLine ?? undefined) : undefined}
      >
        <span className="diff-ln" data-ln={n ?? ""} title={title} aria-hidden="true" />
        <span className="diff-sign" aria-hidden="true" />
        {text}
        <span className="code-nl">{"\n"}</span>
      </div>
    );
  }
  return (
    <div className={`diff-row diff-${row.kind} ${cls}`} data-row={index} data-old={row.oldLine ?? undefined} data-new={row.newLine ?? undefined}>
      <span className="diff-ln" data-ln={row.oldLine ?? ""} title={title} aria-hidden="true" />
      <span className="diff-ln" data-ln={row.newLine ?? ""} title={title} aria-hidden="true" />
      <span className="diff-sign" aria-hidden="true" />
      {text}
      <span className="code-nl">{"\n"}</span>
    </div>
  );
});

// --- Sideways scrolling, when lines don't wrap

type Over = { old: number; new: number };
const NO_OVER: Over = { old: 0, new: 0 };

/**
 * How far the widest line on each side runs past the room its side has (px),
 * measured after each render and when the file's box resizes. Unified counts
 * as one side ("new"). All 0 while lines wrap.
 */
function useOverflow(bodyRef: RefObject<HTMLDivElement | null>, on: boolean, split: boolean, deps: unknown[]): Over {
  const [over, setOver] = useState<Over>(NO_OVER);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!on || !body) {
      setOver(NO_OVER);
      return;
    }
    const side = (sel: string): number => {
      const texts = body.querySelectorAll<HTMLElement>(sel);
      if (texts.length === 0) return 0;
      const cs = getComputedStyle(texts[0]!);
      const room = texts[0]!.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
      let widest = 0;
      for (const t of texts) widest = Math.max(widest, (t.firstElementChild as HTMLElement | null)?.offsetWidth ?? 0);
      return Math.max(0, Math.ceil(widest - room));
    };
    const measure = () => {
      const next = split ? { old: side('.diff-half[data-side="old"] > .code-text'), new: side('.diff-half[data-side="new"] > .code-text') } : { old: 0, new: side(".diff-row > .code-text") };
      setOver((prev) => (prev.old === next.old && prev.new === next.new ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    ro.observe(body);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
    };
    // `deps`: the rows, their pieces and the layout, as the caller passes them.
  }, [on, split, ...deps]);
  return over;
}

/**
 * The sideways scrollbars at the foot of a file (sticky to the stage's
 * bottom while the file shows): one per side in Split, one in Unified. Each
 * is a real scroller over an empty strip `over` px wider than itself; its
 * scroll moves that side's code (`--x-old` / `--x-new` on the file's body).
 * A wheel or trackpad move over the code scrolls it too (DiffFileSection).
 */
function ScrollBars({ body, over, split }: { body: RefObject<HTMLDivElement | null>; over: Over; split: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  // In step with the bars after every render: a bar that went (or shrank) leaves its side at its new place.
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    for (const side of ["old", "new"] as const) {
      const bar = ref.current?.querySelector<HTMLElement>(`[data-xbar-side="${side}"] .diff-xscroll`);
      el.style.setProperty(`--x-${side}`, String(bar?.scrollLeft ?? 0));
    }
  });
  useEffect(
    () => () => {
      body.current?.style.removeProperty("--x-old");
      body.current?.style.removeProperty("--x-new");
    },
    [body],
  );
  const cell = (side: "old" | "new") =>
    over[side] > 0 ? (
      <div className="diff-xcell" data-xbar-side={side}>
        <div
          className="diff-xscroll"
          onScroll={(e) => body.current?.style.setProperty(`--x-${side}`, String(e.currentTarget.scrollLeft))}
        >
          <div className="diff-xstrip" style={{ width: `calc(100% + ${over[side]}px)` }} />
        </div>
      </div>
    ) : (
      <div className="diff-xcell" aria-hidden="true" />
    );
  return (
    <div ref={ref} className="diff-xbar" data-xbar="" data-split={split ? "" : undefined}>
      {split ? (
        <>
          {cell("old")}
          {cell("new")}
        </>
      ) : (
        cell("new")
      )}
    </div>
  );
}

/** A thread's card under its lines. A resolved one folds to a line until you open it. */
function InlineThread({ t, focused, onFocus, actions, pendingIds, offline }: { t: Thread; focused: boolean; onFocus: (id: string | null) => void; actions: ThreadActions; pendingIds: Set<string>; offline: boolean }) {
  const [unfolded, setUnfolded] = useState(false);
  const resolved = t.state === "resolved";
  const first = t.messages.find((m) => m.text.trim() !== "")?.text ?? "";
  if (resolved && !unfolded && !focused) {
    return (
      <button
        type="button"
        data-inline-thread={t.id}
        data-folded=""
        onClick={() => {
          setUnfolded(true);
          onFocus(t.id);
        }}
        className="flex w-full max-w-[560px] min-w-0 items-center gap-1.5 rounded-lg border border-border bg-card/70 px-2.5 py-1 text-left font-sans text-xs text-muted-foreground transition-colors hover:text-foreground"
      >
        <Check className="size-3 shrink-0 text-ok-foreground" />
        <span className="shrink-0">Resolved</span>
        <span className="shrink-0 font-mono">· {diffWhere(t.anchor!, false) || "whole file"}</span>
        {first && <span className="min-w-0 truncate">· {first}</span>}
      </button>
    );
  }
  return (
    <div data-inline-thread={t.id} data-focused={focused ? "" : undefined} className="max-w-[560px] font-sans">
      <ThreadCard
        variant="inline"
        kind="diff"
        t={t}
        span={undefined}
        pending={pendingIds}
        focused={focused}
        onFocus={(id) => onFocus(id)}
        actions={actions}
        offline={offline}
        onClose={
          resolved
            ? () => {
                setUnfolded(false);
                if (focused) onFocus(null);
              }
            : undefined
        }
      />
    </div>
  );
}

// --- Where a thread is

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
