// A rendered web page under review: an HTML file, or a `roast url` app. It
// runs in an iframe from the frame server (another origin: its scripts can't
// reach roast), and the bridge inside it does the page's side (selections,
// marks, highlights; see ../bridge). This view does the tab's side: the
// toolbar, the comment popovers by what you selected or marked, and turning
// what the bridge reports into threads, re-attaches and thread positions.
// Written for roast; the popovers and toolbar are the PDF view's (PagedView).

import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { RotateCw } from "lucide-react";
import type { StateResponse } from "../../../src/shared/api.ts";
import type { Anchor, Thread } from "../../../src/shared/types.ts";
import { BRIDGE_TAG, isFromBridge, type Box, type PageAnchor, type ToBridge } from "../bridge/protocol.ts";
import { canCut } from "../lib/cut.ts";
import { useLinger } from "../lib/linger.ts";
import { anchorFromPage, bridgeThreads, pagePatches, type PagePatch } from "../lib/web.ts";
import { CommentBox } from "./CommentBox.tsx";
import { toolForKey } from "./marks/keys.ts";
import { Toolbar } from "./marks/Toolbar.tsx";
import { COLORS, type PageTool } from "./marks/types.ts";
import { NewThreadForm, SelectionButtons } from "./NewThread.tsx";
import type { Locate } from "./PagedView.tsx";
import { Button } from "./ui/button.tsx";
import { AnchoredPopover } from "./ui/popover.tsx";
import { Tip } from "./ui/tooltip.tsx";

export interface WebViewProps {
  loaded: StateResponse;
  threads: Thread[];
  focusId: string | null;
  /** A click on a thread's highlight or marked area, with where it landed (tab viewport pixels). */
  onFocus: (id: string | null, at?: { x: number; y: number }) => void;
  /** Filled with where a thread sits on screen (for the narrow screen's thread popover). */
  locate?: MutableRefObject<Locate | null>;
  /**
   * Filled with a function that shows a thread picked in the list: it scrolls
   * the page to it, or first opens its page when it's on another. True when
   * it's on the page shown now.
   */
  reveal?: MutableRefObject<((id: string) => boolean) | null>;
  onCreate: (anchor: Anchor, text: string, picture?: string) => void;
  /** You dragged a mark of your draft marked-area comment: its new anchor (and picture). */
  onMoveMarks?: (threadId: string, anchor: Anchor, picture?: string) => void;
  /** Cut the selected passage now; `at` (page pixels) is where its note box goes. */
  onCut?: (anchor: Anchor, at: { top: number; left: number }) => void;
  /** What the bridge found (and didn't) on the page shown, to record. */
  onPatches: (patches: PagePatch[]) => void;
  offline: boolean;
  /** First in the tool bar: an HTML file's Rendered/Source toggle. */
  lead?: ReactNode;
  /** The tool bar sticks this far from the top (under the tab's header). */
  stickyTop?: number;
}

interface Pending {
  anchor: PageAnchor;
  box: Box;
  /** A selection: its comment box is open (not just the Comment button). */
  writing: boolean;
  area: boolean;
  /** A marked area: which drawing of it this is, and its picture once the page took one. */
  seq?: number;
  picture?: string;
}

/** Popover width, to keep it inside the frame. */
const POP_W = 330;

export function WebView({ loaded, threads, focusId, onFocus, locate, reveal, onCreate, onCut, onMoveMarks, onPatches, offline, lead, stickyTop = 0 }: WebViewProps) {
  const frame = loaded.frame;
  const origin = frame?.origin ?? "";
  const boxRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  /** The page the frame shows (path and query), as the bridge last said. */
  const pathRef = useRef<string | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  /** Goes up with every page the bridge starts on (a load, not a pushState): each needs the threads and the tool. */
  const [loads, setLoads] = useState(0);
  const [tool, setTool] = useState<PageTool>("text");
  const [color, setColor] = useState<string>(COLORS[0]);
  const [pending, setPending] = useState<Pending | null>(null);
  const shown = useLinger(pending);
  const rectsRef = useRef<Record<string, Box[]>>({});
  /** A thread picked in the list on another page: shown once that page has it. */
  const revealAfterLoad = useRef<string | null>(null);
  const threadsRef = useRef(threads);
  threadsRef.current = threads;

  const post = useCallback(
    (msg: ToBridge) => {
      const w = frameRef.current?.contentWindow;
      if (w && origin) w.postMessage({ roast: BRIDGE_TAG, ...msg }, origin); // dropped when the frame is on another origin
    },
    [origin],
  );

  // The frame's first page: where it was (a new session reloads it there), else where the review starts.
  const src = useMemo(() => (frame ? origin + (pathRef.current ?? frame.path) : null), [frame?.origin, frame?.path, loaded.session]);
  useEffect(() => setReady(false), [src]);

  const sendThreads = useCallback(() => post({ type: "threads", threads: bridgeThreads(threadsRef.current), focusId }), [post, focusId]);
  useEffect(() => {
    if (ready) sendThreads();
  }, [ready, loads, threads, focusId, sendThreads]);
  useEffect(() => {
    if (ready) post({ type: "tool", tool, color });
  }, [ready, loads, tool, color, post]);

  const toolRef = useRef(tool);
  toolRef.current = tool;
  const busyRef = useRef(false);
  busyRef.current = pending !== null && (pending.writing || pending.area);

  const pickTool = useCallback((key: { key: string; code?: string; target?: EventTarget | null }) => {
    const next = toolForKey({ key: key.key, code: key.code, target: (key.target as HTMLElement | null) ?? null }, { withText: true, busy: busyRef.current });
    if (next) setTool(next);
    return next;
  }, []);

  const clearPending = useCallback(() => {
    setPending(null);
    post({ type: "clear-pending" });
  }, [post]);

  // The bridge's reports. Only from this frame, on the frame server's origin.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const w = frameRef.current?.contentWindow;
      if (!w || e.source !== w || e.origin !== origin || !isFromBridge(e.data)) return;
      const m = e.data;
      switch (m.type) {
        case "ready":
        case "nav":
          pathRef.current = m.url;
          setPath(m.url);
          setPending(null);
          rectsRef.current = {};
          if (m.type === "ready") {
            setReady(true);
            setLoads((n) => n + 1);
          }
          return;
        case "selection":
          if (toolRef.current === "text") setPending({ anchor: m.anchor, box: m.box, writing: false, area: false });
          return;
        case "selection-clear":
          setPending((p) => (p && !p.writing && !p.area ? null : p));
          return;
        case "area":
          setPending({ anchor: m.anchor, box: m.box, writing: true, area: true, seq: m.seq });
          return;
        case "picture":
          // The picture of the area as it is now (not of an earlier drawing of it).
          setPending((p) => (p?.area && p.seq === m.seq ? { ...p, picture: m.picture } : p));
          return;
        case "area-clear":
          setPending((p) => (p?.area ? null : p));
          return;
        case "attached": {
          const patches = pagePatches(threadsRef.current, m);
          if (patches.length) onPatches(patches);
          const want = revealAfterLoad.current;
          if (want && m.found.includes(want)) {
            revealAfterLoad.current = null;
            post({ type: "reveal", id: want });
          }
          return;
        }
        case "rects":
          rectsRef.current = m.rects;
          if (m.pending) {
            const box = m.pending;
            setPending((p) => (p && (p.writing || p.area) ? { ...p, box } : p));
          }
          return;
        case "open": {
          const at = frameRef.current!.getBoundingClientRect();
          onFocus(m.id, { x: at.left + m.x, y: at.top + m.y });
          return;
        }
        case "moved": {
          const t = threadsRef.current.find((x) => x.id === m.id);
          // Only your comment that's still all drafts (the bridge offers no others to drag).
          if (t?.anchor?.dom && t.anchor.rect && t.messages.every((x) => x.status === "draft")) onMoveMarks?.(m.id, anchorFromPage(m.anchor), m.picture);
          return;
        }
        case "key":
          if (m.key === "Escape" && busyRef.current) return clearPending();
          pickTool({ key: m.key, code: m.code });
          return;
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [origin, onFocus, onPatches, onMoveMarks, post, pickTool, clearPending]);

  // A tool's key typed in the tab (not in the page): the same as in the page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = (e.composedPath()[0] ?? e.target) as HTMLElement | null;
      if (target instanceof Element && target.closest('[role="dialog"],[role="alertdialog"],[data-popover]')) return;
      if (e.key === "Escape" && busyRef.current) return clearPending();
      if (pickTool({ key: e.key, code: e.code, target }) && e.key !== "Escape") e.preventDefault();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [pickTool, clearPending]);

  // Leaving the text tool drops a selection's Comment button; leaving the marks drops nothing.
  useEffect(() => {
    if (tool !== "text") setPending((p) => (p && !p.area && !p.writing ? null : p));
  }, [tool]);

  useEffect(() => {
    if (!locate) return;
    const find: Locate = (id) => {
      const boxes = rectsRef.current[id];
      const el = frameRef.current;
      if (!boxes?.length || !el) return null;
      const f = el.getBoundingClientRect();
      return { rects: boxes.map((b) => new DOMRect(f.left + b.x, f.top + b.y, b.w, b.h)), exact: true };
    };
    locate.current = find;
    return () => {
      if (locate.current === find) locate.current = null;
    };
  });

  useEffect(() => {
    if (!reveal) return;
    const show = (id: string): boolean => {
      const t = threadsRef.current.find((x) => x.id === id);
      const url = t?.anchor?.dom?.url;
      if (!url || !frameRef.current) return false;
      if (url !== pathRef.current) {
        // Another page: open it; the thread shows once the page has it.
        revealAfterLoad.current = id;
        frameRef.current.src = origin + url;
        return false;
      }
      post({ type: "reveal", id });
      return !!rectsRef.current[id];
    };
    reveal.current = show;
    return () => {
      if (reveal.current === show) reveal.current = null;
    };
  });

  /** Where a popover goes in the frame's box: under the box, kept inside. */
  const popAt = (box: Box) => {
    const width = boxRef.current?.clientWidth ?? 800;
    const height = frameRef.current?.clientHeight ?? 600;
    return { top: Math.max(0, Math.min(box.y + box.h + 8, height - 60)), left: Math.max(0, Math.min(box.x + box.w - 40, width - POP_W)) };
  };

  const write = () => {
    if (!pending) return;
    setPending({ ...pending, writing: true });
    post({ type: "hold-selection" });
  };
  const cut = () => {
    const box = boxRef.current?.getBoundingClientRect();
    if (!pending || !onCut || !box) return;
    const at = popAt(pending.box);
    onCut(anchorFromPage(pending.anchor), { top: box.top + window.scrollY + at.top, left: box.left + window.scrollX + at.left });
    clearPending();
  };
  const send = (text: string) => {
    if (!pending) return;
    onCreate(anchorFromPage(pending.anchor), text, pending.area ? pending.picture : undefined);
    clearPending();
  };

  /** Stops a press in a popover from reaching the page under it. */
  const keep = { onPointerDown: (e: { stopPropagation(): void }) => e.stopPropagation(), onMouseUp: (e: { stopPropagation(): void }) => e.stopPropagation() };

  // An app: its own address (as `roast url` was given it), with the page the frame is on.
  const where = loaded.kind === "url" ? `${loaded.displayPath.split("/")[0]}${path ?? frame?.path ?? ""}` : (path ?? frame?.path ?? "");
  const shownPending = shown.value;

  return (
    <div className="min-w-0" data-web-view>
      {/* Sticks under the tab's header: the tools (and an HTML file's toggle) stay at hand however far down the tab is. */}
      <div className="sticky z-20 -mt-2 mb-1 flex flex-wrap items-center gap-2 bg-background/88 py-2 backdrop-blur-md" style={{ top: stickyTop }} data-sticky-bar>
        {lead}
        <Toolbar
          tool={tool}
          withText
          color={color}
          canUndo={pending?.area === true}
          onToolChange={setTool}
          onColorChange={setColor}
          onUndo={() => post({ type: "undo" })}
          wideHint
          hint={tool === "text" ? "Select text to comment, or pick a tool (B, A, C, P) to mark an area" : "Draw on the page; V goes back to selecting text"}
        />
        <div className="flex min-w-0 items-center gap-1 rounded-md border border-border bg-card px-2 py-1 font-mono text-[12px] text-soft-foreground" data-frame-path>
          <span className="truncate" title={where}>
            {ready ? where : frame ? "Loading the page…" : "The page shows when roast is running."}
          </span>
          {frame && (
            <Tip label="Reload the page" side="bottom">
              <Button variant="ghost" size="icon-xs" aria-label="Reload the page" onClick={() => frameRef.current && (frameRef.current.src = origin + (pathRef.current ?? frame.path))}>
                <RotateCw className="size-3" />
              </Button>
            </Tip>
          )}
        </div>
      </div>
      <div ref={boxRef} className="relative">
        {src && (
          <iframe
            key={loaded.session}
            ref={frameRef}
            src={src}
            title="The page under review"
            data-review-frame
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
            className="block h-[calc(100vh-150px)] min-h-[420px] w-full rounded-md border-0 bg-white shadow-[0_1px_3px_rgb(0_0_0/0.15),0_0_0_1px_rgb(0_0_0/0.06)]"
          />
        )}
        {shownPending && (
          <AnchoredPopover
            data-popover
            data-comment-popover
            data-area-picture={shownPending.area && shownPending.picture ? "" : undefined}
            open={shown.open}
            at={popAt(shownPending.box)}
            className={shownPending.writing ? "w-80 max-w-[calc(100vw-16px)] p-3" : "p-1"}
            {...keep}
          >
            {shownPending.area ? (
              <>
                <div className="mb-2.5 border-l-2 border-highlight pl-2 text-[12.5px] leading-snug text-soft-foreground">Marked area — keep drawing to add marks</div>
                <CommentBox mode="comment" autoFocus offline={offline} onSend={send} onCancel={clearPending} />
              </>
            ) : shownPending.writing ? (
              <NewThreadForm
                quote={shownPending.anchor.quote}
                offline={offline}
                onCut={onCut && canCut(anchorFromPage(shownPending.anchor)) ? cut : undefined}
                onSend={send}
                onCancel={clearPending}
              />
            ) : (
              <SelectionButtons onComment={write} onCut={onCut && canCut(anchorFromPage(shownPending.anchor)) ? cut : undefined} />
            )}
          </AnchoredPopover>
        )}
      </div>
    </div>
  );
}
