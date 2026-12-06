// The web page's tool dock: one dark pill at the bottom of the stage, so
// nothing of roast covers the page's own top bar. Left to right: the frame's
// back, forward, reload and the page it's on (click it to type another, in
// `roast url`); the tools (comment on text T, mark an area R, arrow A, pen
// P); Interact (I) and Hide marks (H); while drawing, the colours and undo;
// then the view's own controls (an HTML file's Rendered/Source).
// The tools, colours and undo are the marks toolbar's (marks/Toolbar.tsx),
// adapted from Plannotator: packages/ui/components/ImageAnnotator/Toolbar.tsx.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
// The address part, Interact and Hide marks are written for roast from the
// approved mockup.

import { useState, type ReactNode } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight, Eye, EyeOff, MessageSquare, MousePointer2, Pen, RotateCw, Square, Undo2 } from "lucide-react";
import { cn } from "@/lib/utils.ts";
import { HIDE_KEY, INTERACT_KEY, typedPath, WEB_TOOL_KEYS, WEB_TOOLS, type WebTool } from "../lib/web.ts";
import { DockButton, DockSeparator, DockSwatches, DockTools, ToolDock, dockItem } from "./hud/index.ts";
import { COLOR_NAMES, COLORS } from "./marks/types.ts";
import { Tip } from "./ui/tooltip.tsx";

const TOOL_LABEL: Record<WebTool, string> = { text: "Comment on text", box: "Mark an area", arrow: "Arrow", pen: "Pen" };
const TOOL_ICON: Record<WebTool, ReactNode> = { text: <MessageSquare />, box: <Square />, arrow: <ArrowUpRight />, pen: <Pen /> };

export interface WebDockProps {
  /** The page the frame is on (path and query), or what to say until it's known. */
  path: string;
  /** Its whole address, for the tooltip (`localhost:3000/settings`). */
  where: string;
  /** `roast url`: the app's host and port; the path is clickable to type another. Absent: an HTML file (it just shows). */
  host?: string;
  canBack: boolean;
  canForward: boolean;
  canReload: boolean;
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
  /** A typed page (a path on the frame's origin). */
  onGo: (path: string) => void;
  tool: WebTool;
  interact: boolean;
  hidden: boolean;
  color: string;
  canUndo: boolean;
  onTool: (tool: WebTool) => void;
  onInteract: () => void;
  onHide: () => void;
  onColor: (color: string) => void;
  onUndo: () => void;
  /** What the picked tool does: for a screen reader. */
  hint: string;
  /** The view's own controls, at the end (an HTML file's Rendered/Source switch). */
  children?: ReactNode;
}

export function WebDock(p: WebDockProps) {
  const drawing = !p.interact && p.tool !== "text";
  return (
    <ToolDock label="Marking tools" data-web-dock>
      {/* On a phone the page's part is a row of its own, the tools under it. */}
      <div role="group" aria-label="The page" className="flex min-w-0 items-center gap-0.5 max-sm:w-full max-sm:justify-center">
        <DockButton label="Back" onClick={p.onBack} disabled={!p.canBack}>
          <ChevronLeft />
        </DockButton>
        <DockButton label="Forward" onClick={p.onForward} disabled={!p.canForward}>
          <ChevronRight />
        </DockButton>
        <DockButton label="Reload the page" onClick={p.onReload} disabled={!p.canReload}>
          <RotateCw />
        </DockButton>
        <Address path={p.path} where={p.where} host={p.host} onGo={p.onGo} />
      </div>
      <DockSeparator className="max-sm:hidden" />
      <DockTools<WebTool>
        value={(p.interact ? "" : p.tool) as WebTool}
        onChange={p.onTool}
        tools={WEB_TOOLS.map((id) => ({ id, label: TOOL_LABEL[id], icon: TOOL_ICON[id], keys: WEB_TOOL_KEYS[id] }))}
      />
      <DockSeparator />
      <DockButton label="Interact with the page" keys={INTERACT_KEY} active={p.interact} onClick={p.onInteract} data-interact>
        <MousePointer2 />
      </DockButton>
      <DockButton label="Hide marks" keys={HIDE_KEY} active={p.hidden} onClick={p.onHide} data-hide-marks>
        {p.hidden ? <EyeOff /> : <Eye />}
      </DockButton>
      {drawing && (
        <>
          <DockSeparator />
          <DockSwatches value={p.color} onChange={p.onColor} colors={COLORS} name={(c) => COLOR_NAMES[c] ?? c} />
          <DockButton label="Undo" onClick={p.onUndo} disabled={!p.canUndo} className="disabled:pointer-events-auto disabled:cursor-not-allowed">
            <Undo2 />
          </DockButton>
        </>
      )}
      {p.children && <DockSeparator />}
      {p.children}
      <span className="sr-only">{p.hint}</span>
    </ToolDock>
  );
}

const pathText = "min-w-0 max-w-[min(260px,36vw)] max-sm:max-w-[55vw] truncate font-mono text-[12.5px]";

/** The page the frame is on; in `roast url`, a button that turns into a box to type another page. */
function Address({ path, where, host, onGo }: { path: string; where: string; host?: string; onGo: (path: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  if (host === undefined) {
    return (
      <span data-frame-path title={where} className={cn(pathText, "px-2 text-dock-foreground/90")}>
        {path}
      </span>
    );
  }
  if (draft !== null) {
    const go = () => {
      const to = typedPath(draft, host);
      if (to === null) return setBad(true);
      setDraft(null);
      onGo(to);
    };
    return (
      <input
        data-frame-address
        aria-label="Go to a page"
        aria-invalid={bad || undefined}
        autoFocus
        spellCheck={false}
        autoComplete="off"
        value={draft}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          setDraft(e.target.value);
          setBad(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            go();
          } else if (e.key === "Escape") {
            e.preventDefault();
            setDraft(null);
          }
        }}
        onBlur={() => setDraft(null)}
        className="mx-0.5 h-8 w-[min(260px,44vw)] rounded-[9px] bg-white/10 px-2.5 font-mono text-[12.5px] text-white ring-1 ring-white/30 outline-none placeholder:text-white/50 aria-invalid:ring-red-400"
        placeholder="/path"
      />
    );
  }
  return (
    <Tip label={`${where} · go to another page`} side="top">
      <button type="button" data-frame-path className={cn(dockItem, pathText, "block px-2.5 leading-9")} onClick={() => setDraft(path)}>
        {path}
      </button>
    </Tip>
  );
}
