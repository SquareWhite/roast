// The web page's tool dock: one pill at the bottom of the stage, so
// nothing of roast covers the page's own top bar. Left to right: the frame's
// back, forward, reload and the page it's on (click it to type another, in
// `roast url`); the tools (select text T, area R, arrow A, pen P); Interact
// (I) and Hide marks (H); while drawing, the colours and undo; then the
// view's own controls (an HTML file's Rendered/Source). The tools' icons,
// labels and keys are every dock's (hud/tools.tsx, lib/toolKeys.ts).
// The colours and undo are the marks toolbar's (marks/Toolbar.tsx),
// adapted from Plannotator: packages/ui/components/ImageAnnotator/Toolbar.tsx.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
// The address part, Interact and Hide marks are written for roast from the
// approved mockup.

import { useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, MousePointer2, RotateCw } from "lucide-react";
import { cn } from "@/lib/utils.ts";
import { INTERACT_KEY, WEB_TOOLS, type WebTool } from "../lib/toolKeys.ts";
import { typedPath } from "../lib/web.ts";
import { DockButton, DockSeparator, DockSwatches, DockTools, ToolDock, dockItem, useDockFit } from "./hud/index.ts";
import { dockTools, HideMarksButton, UndoButton } from "./hud/tools.tsx";
import { COLOR_NAMES, COLORS } from "./marks/types.ts";
import { Tip } from "./ui/tooltip.tsx";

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
    <ToolDock
      label="Marking tools"
      data-web-dock
      // On rows (a phone, lib/dockFit.ts) the page's part is a row of its own, the tools under it.
      lead={
        <div role="group" aria-label="The page" className="flex min-w-0 items-center gap-0.5">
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
      }
    >
      <DockSeparator />
      <DockTools<WebTool>
        value={(p.interact ? "" : p.tool) as WebTool}
        onChange={p.onTool}
        tools={dockTools(WEB_TOOLS)}
      />
      <DockSeparator />
      <DockButton label="Interact with the page" keys={INTERACT_KEY} active={p.interact} onClick={p.onInteract} data-interact>
        <MousePointer2 />
      </DockButton>
      <HideMarksButton hidden={p.hidden} onHide={p.onHide} />
      {drawing && (
        <>
          <DockSeparator />
          <DockSwatches value={p.color} onChange={p.onColor} colors={COLORS} name={(c) => COLOR_NAMES[c] ?? c} />
          <UndoButton canUndo={p.canUndo} onUndo={p.onUndo} />
        </>
      )}
      {p.children && <DockSeparator />}
      {p.children}
      <span className="sr-only">{p.hint}</span>
    </ToolDock>
  );
}

const pathText = "min-w-0 truncate font-mono text-[12.5px]";
/** How wide the page's path may get: shorter on a compact dock (lib/dockFit.ts). */
const pathWidth = (compact: boolean) => (compact ? "max-w-[min(140px,40vw)]" : "max-w-[min(260px,36vw)]");

/** The page the frame is on; in `roast url`, a button that turns into a box to type another page. */
function Address({ path, where, host, onGo }: { path: string; where: string; host?: string; onGo: (path: string) => void }) {
  const width = pathWidth(useDockFit().compact);
  const [draft, setDraft] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  if (host === undefined) {
    return (
      <span data-frame-path title={where} className={cn(pathText, width, "px-2 text-dock-foreground/90")}>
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
        className="mx-0.5 h-8 w-[min(260px,44vw)] rounded-[9px] bg-dock-field px-2.5 font-mono text-[12.5px] text-dock-on-foreground ring-1 ring-dock-field-ring outline-none placeholder:text-dock-field-placeholder focus:ring-dock-field-ring-focus aria-invalid:ring-destructive"
        placeholder="/path"
      />
    );
  }
  return (
    <Tip label={`${where} · go to another page`} side="top">
      <button type="button" data-frame-path className={cn(dockItem, pathText, width, "block px-2.5 leading-9")} onClick={() => setDraft(path)}>
        {path}
      </button>
    </Tip>
  );
}
