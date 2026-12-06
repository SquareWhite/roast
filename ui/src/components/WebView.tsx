// A rendered web page under review: an HTML file, or a `roast url` app. It
// runs in an iframe from the frame server (another origin: its scripts can't
// reach roast), and the bridge inside it does the page's side (selections,
// marks, highlights; see ../bridge). This view does the tab's side: the
// tool dock (WebDock: back, forward, reload and the page's path, the tools,
// Interact, Hide marks), the comment popovers by what you selected or
// marked, and turning what the bridge reports into threads, re-attaches and
// thread positions. The frame fills the stage edge to edge
// (docs/ui-layout.md); the one dock floats at the bottom, so nothing of
// roast covers the page's top bar. Written for roast; the popovers are the
// PDF view's (pdf/PdfView).

import { useCallback, useEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import type { StateResponse } from "../../../src/shared/api.ts";
import type { Anchor, Thread } from "../../../src/shared/types.ts";
import { BRIDGE_TAG, isFromBridge, type Box, type PageAnchor, type ToBridge } from "../bridge/protocol.ts";
import { canCut } from "../lib/cut.ts";
import { canThumbsUp } from "../lib/thumbs.ts";
import { contentKey } from "../lib/fileModel.ts";
import { readView, saveView } from "../lib/viewStore.ts";
import { useLinger } from "../lib/linger.ts";
import { toStage } from "../lib/stage.ts";
import { toolKey, WEB_TOOLS, type WebTool } from "../lib/toolKeys.ts";
import { anchorFromPage, bridgeThreads, pagePatches, type PagePatch } from "../lib/web.ts";
import { CommentBox } from "./CommentBox.tsx";
import { HudSlot } from "./hud/index.ts";
import { COLORS } from "./marks/types.ts";
import { NewThreadForm, SelectionButtons } from "./NewThread.tsx";
import type { Locate } from "../lib/locate.ts";
import { AnchoredPopover } from "./ui/popover.tsx";
import { WebDock } from "./WebDock.tsx";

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
  /** Give the selected passage a 👍 now; `at` as for `onCut`. */
  onThumbsUp?: (anchor: Anchor, at: { top: number; left: number }) => void;
  /** What the bridge found (and didn't) on the page shown, to record. */
  onPatches: (patches: PagePatch[]) => void;
  offline: boolean;
  /** In the tool dock, at its end: an HTML file's Rendered/Source switch. */
  lead?: ReactNode;
}

/** Whether the frame's history has a page before and after (null: the browser can't tell). */
type History = { back: boolean; forward: boolean } | null;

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

/** Under what viewStore keeps each page's scroll (by its path on the frame server). */
const SCROLL_VIEW = "web-scroll";
type Scrolls = Record<string, { x: number; y: number }>;

function keptScrolls(): Scrolls {
  const v = readView(SCROLL_VIEW);
  return typeof v === "object" && v !== null ? (v as Scrolls) : {};
}

function keepPageScroll(url: string, x: number, y: number): void {
  const all = keptScrolls();
  if (x === 0 && y === 0) delete all[url];
  else all[url] = { x, y };
  // Only the last few pages: an app has many.
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - 20))) delete all[k];
  saveView(SCROLL_VIEW, all);
}

export function WebView({ loaded, threads, focusId, onFocus, locate, reveal, onCreate, onCut, onThumbsUp, onMoveMarks, onPatches, offline, lead }: WebViewProps) {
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
  /** The tool picked last: Interact sits over it, and leaving Interact goes back to it. */
  const [tool, setTool] = useState<WebTool>("text");
  const [interact, setInteract] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [history, setHistory] = useState<History>(null);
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

  // The frame loads again for a new session (its port may change) and a new version of the page (live reload:
  // the HTML file or a file it loaded changed), on the page it was on, else where the review starts. Not while
  // a comment is being written on the page: then once it's sent or dropped.
  const writing = pending !== null && (pending.writing || pending.area);
  const wantKey = contentKey(loaded);
  const [framed, setFramed] = useState(() => ({ key: wantKey, src: frame ? origin + frame.path : null }));
  useEffect(() => {
    if (writing || framed.key === wantKey) return;
    setFramed({ key: wantKey, src: frame ? origin + (pathRef.current ?? frame.path) : null });
  }, [writing, wantKey, framed.key, frame, origin]);
  const src = framed.src;
  /** The frame was loaded again: its first page gets its scroll back. */
  const restoreNext = useRef(true);
  useEffect(() => {
    setReady(false);
    restoreNext.current = true;
  }, [framed.key]);

  const sendThreads = useCallback(() => post({ type: "threads", threads: bridgeThreads(threadsRef.current), focusId }), [post, focusId]);
  useEffect(() => {
    if (ready) sendThreads();
  }, [ready, loads, threads, focusId, sendThreads]);
  useEffect(() => {
    if (ready) post({ type: "tool", tool, color, interact, hidden });
  }, [ready, loads, tool, color, interact, hidden, post]);

  const toolRef = useRef(tool);
  toolRef.current = tool;
  const interactRef = useRef(interact);
  interactRef.current = interact;
  const busyRef = useRef(false);
  busyRef.current = pending !== null && (pending.writing || pending.area);

  const pickTool = useCallback((next: WebTool) => {
    setInteract(false);
    setTool(next);
  }, []);

  const canUndoRef = useRef(false);
  canUndoRef.current = pending?.area === true;

  /** A key for the dock (T R A P, I, H, Escape, Cmd/Ctrl+Z; lib/toolKeys.ts): does it, and says whether it was one. */
  const dockKey = useCallback(
    (key: { key: string; code?: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; target?: EventTarget | null }) => {
      const a = toolKey(
        { key: key.key, code: key.code, metaKey: key.metaKey, ctrlKey: key.ctrlKey, altKey: key.altKey, shiftKey: key.shiftKey, target: (key.target as HTMLElement | null) ?? null },
        { tools: WEB_TOOLS, initial: "text", busy: busyRef.current, interact: interactRef.current, hide: true, canUndo: canUndoRef.current },
      );
      if (!a) return false;
      if ("tool" in a) pickTool(a.tool);
      else if ("interact" in a) setInteract((v) => !v);
      else if ("hide" in a) setHidden((v) => !v);
      else post({ type: "undo" });
      return true;
    },
    [pickTool, post],
  );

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
            setHistory(null); // until the page says (a browser without the Navigation API never does)
            // Loaded again by roast (live reload, the next `roast`, a reload of the tab): back to where it was.
            // Opened any other way (a link, the address box): it starts where it starts.
            const kept = restoreNext.current ? keptScrolls()[m.url] : undefined;
            restoreNext.current = false;
            if (kept) post({ type: "scroll-to", x: kept.x, y: kept.y });
            else if (m.scroll) keepPageScroll(m.url, m.scroll.x, m.scroll.y);
          }
          return;
        case "scroll":
          if (typeof m.url === "string" && Number.isFinite(m.x) && Number.isFinite(m.y)) keepPageScroll(m.url, m.x, m.y);
          return;
        case "history":
          setHistory({ back: m.back === true, forward: m.forward === true });
          return;
        case "selection":
          if (toolRef.current === "text" && !interactRef.current) setPending({ anchor: m.anchor, box: m.box, writing: false, area: false });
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
          // Not the dock's: the tab's own keys (N / Shift+N for the next open thread) get it, as if typed here.
          // ⌘↵ / Ctrl+Enter goes to App's Submit shortcut the same way.
          const mods = { metaKey: m.metaKey === true, ctrlKey: m.ctrlKey === true };
          if (!dockKey({ key: m.key, code: m.code, ...mods }) && m.key !== "Escape") {
            window.dispatchEvent(new KeyboardEvent("keydown", { key: m.key, code: m.code, shiftKey: m.key.length === 1 && m.key !== m.key.toLowerCase(), ...mods }));
          }
          return;
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [origin, onFocus, onPatches, onMoveMarks, post, dockKey, clearPending]);

  // A dock's key typed in the tab (not in the page): the same as in the page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = (e.composedPath()[0] ?? e.target) as HTMLElement | null;
      if (target instanceof Element && target.closest('[role="dialog"],[role="alertdialog"],[data-popover],[data-frame-address]')) return;
      if (e.key === "Escape" && busyRef.current) return clearPending();
      if (dockKey({ key: e.key, code: e.code, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, target }) && e.key !== "Escape") e.preventDefault();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [dockKey, clearPending]);

  // Leaving the text tool (for a mark or Interact) drops a selection's Comment button; leaving the marks drops nothing.
  useEffect(() => {
    if (tool !== "text" || interact) setPending((p) => (p && !p.area && !p.writing ? null : p));
  }, [tool, interact]);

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

  /** Where a popover goes in the frame's box: under the box, kept inside and clear of the pinned Threads panel. */
  const popAt = (box: Box) => {
    const el = boxRef.current;
    const width = el?.clientWidth ?? 800;
    const height = frameRef.current?.clientHeight ?? 600;
    const inset = el ? parseFloat(getComputedStyle(el).getPropertyValue("--threads-inset")) || 0 : 0;
    return { top: Math.max(0, Math.min(box.y + box.h + 8, height - 60)), left: Math.max(0, Math.min(box.x + box.w - 40, width - inset - POP_W)) };
  };

  /** Opens a page of the site (or the app) in the frame: a new entry in its history. */
  const open = (to: string) => {
    if (frameRef.current) frameRef.current.src = origin + to;
  };

  const write = () => {
    if (!pending) return;
    setPending({ ...pending, writing: true });
    post({ type: "hold-selection" });
  };
  const cut = () => quick(onCut);
  /** 👍: as Cut, made now, its note box where this popover was. */
  const thumbsUp = () => quick(onThumbsUp);
  const quick = (make: WebViewProps["onCut"]) => {
    const box = boxRef.current?.getBoundingClientRect();
    if (!pending || !make || !box) return;
    const at = popAt(pending.box);
    make(anchorFromPage(pending.anchor), toStage(box.left + at.left, box.top + at.top));
    clearPending();
  };
  const send = (text: string) => {
    if (!pending) return;
    onCreate(anchorFromPage(pending.anchor), text, pending.area ? pending.picture : undefined);
    clearPending();
  };

  /** Stops a press in a popover from reaching the page under it. */
  const keep = { onPointerDown: (e: { stopPropagation(): void }) => e.stopPropagation(), onMouseUp: (e: { stopPropagation(): void }) => e.stopPropagation() };

  // An app: its host and port (as `roast url` was given it); the page's path shows in the dock.
  const host = loaded.kind === "url" ? loaded.displayPath.split("/")[0] : undefined;
  const pagePath = path ?? frame?.path ?? "";
  const shownPending = shown.value;

  return (
    <div className="relative h-full min-w-0" data-web-view>
      <HudSlot at="bottom-center">
        <WebDock
          path={ready ? pagePath : frame ? "Loading…" : "Not running"}
          where={`${host ?? ""}${pagePath}`}
          host={ready ? host : undefined}
          canBack={ready && history?.back !== false}
          canForward={ready && history?.forward !== false}
          canReload={!!frame}
          onBack={() => post({ type: "go", step: -1 })}
          onForward={() => post({ type: "go", step: 1 })}
          onReload={() => frame && open(pathRef.current ?? frame.path)}
          onGo={open}
          tool={tool}
          interact={interact}
          hidden={hidden}
          color={color}
          canUndo={pending?.area === true}
          onTool={pickTool}
          onInteract={() => setInteract((v) => !v)}
          onHide={() => setHidden((v) => !v)}
          onColor={setColor}
          onUndo={() => post({ type: "undo" })}
          hint={
            interact
              ? "Interact: the page works as on its own; I goes back to the last tool"
              : tool === "text"
                ? "Select text to comment (T), or pick a tool (R, A, P) to mark an area"
                : "Draw on the page; T goes back to commenting on text"
          }
        >
          {lead}
        </WebDock>
      </HudSlot>
      <div ref={boxRef} className="relative h-full">
        {src && (
          <iframe
            key={framed.key}
            ref={frameRef}
            src={src}
            title="The page under review"
            data-review-frame
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
            className="absolute inset-0 block h-full w-full border-0 bg-white"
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
                onThumbsUp={onThumbsUp && canThumbsUp(anchorFromPage(shownPending.anchor)) ? thumbsUp : undefined}
                onCut={onCut && canCut(anchorFromPage(shownPending.anchor)) ? cut : undefined}
                onSend={send}
                onCancel={clearPending}
              />
            ) : (
              <SelectionButtons
                onComment={write}
                onThumbsUp={onThumbsUp && canThumbsUp(anchorFromPage(shownPending.anchor)) ? thumbsUp : undefined}
                onCut={onCut && canCut(anchorFromPage(shownPending.anchor)) ? cut : undefined}
              />
            )}
          </AnchoredPopover>
        )}
      </div>
    </div>
  );
}
