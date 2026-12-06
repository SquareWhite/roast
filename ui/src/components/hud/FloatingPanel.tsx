// A light floating panel on the stage: a PDF's page thumbnails, a doc's
// contents, a diff's file tree. It folds to a small button (its title) and
// opens again from it. Written for roast from the approved mockups.
//
//   <HudSlot at="top-left">
//     <FloatingPanel title="Contents" open={open} onOpenChange={setOpen} style={{ width }} edge={<ResizeHandle … />}>…</FloatingPanel>
//   </HudSlot>

import { useState, type CSSProperties, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils.ts";
import { hudButton, hudSurface } from "./HudPill.tsx";

export interface FloatingPanelProps {
  title: string;
  /** Shown before the title on the folded button. */
  icon?: ReactNode;
  /** Open or folded; uncontrolled when unset (starts at `defaultOpen`). */
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Which side of the stage it sits on: its fold arrow points that way. */
  side?: "left" | "right";
  /** Width and such, on the open panel. */
  className?: string;
  /** Inline style on the open panel (a width you set). */
  style?: CSSProperties;
  /** On the open panel's edge, outside its scrolling list (a ResizeHandle). */
  edge?: ReactNode;
  /** It scrolls past this height (CSS length); default: the stage less room for the docks. */
  maxHeight?: string;
  /** The view keeps a gutter as wide on the other side too (a PDF's Pages): the dock stays centred on the whole stage, not right of the panel. */
  gutter?: boolean;
  children: ReactNode;
}

export function FloatingPanel({ title, icon, open: controlled, defaultOpen = true, onOpenChange, side = "left", className, style, edge, gutter = false, maxHeight = "calc(var(--stage-h, 100dvh) - var(--dock-room, 76px) - 48px)", children }: FloatingPanelProps) {
  const [own, setOwn] = useState(defaultOpen);
  const open = controlled ?? own;
  const set = (next: boolean) => {
    if (controlled === undefined) setOwn(next);
    onOpenChange?.(next);
  };
  const Fold = side === "left" ? ChevronLeft : ChevronRight;
  if (!open) {
    return (
      <button type="button" data-floating-panel={title} data-state="closed" onClick={() => set(true)} className={cn(hudSurface, hudButton, "roast-hud-in h-9 rounded-xl px-3 text-foreground")}>
        {icon}
        {title}
      </button>
    );
  }
  return (
    <section aria-label={title} data-floating-panel={title} data-state="open" data-panel-gutter={gutter ? "" : undefined}className={cn(hudSurface, "roast-hud-in relative flex min-h-0 flex-col rounded-[14px] p-2", className)} style={{ ...style, maxHeight }}>
      <div className="flex items-center justify-between gap-2 px-1 pb-1 text-xs text-muted-foreground">
        <span className="truncate">{title}</span>
        <button type="button" aria-label={`Hide ${title.toLowerCase()}`} onClick={() => set(false)} className={cn(hudButton, "h-[22px] min-w-[22px] px-0")}>
          <Fold />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-width:thin]">{children}</div>
      {edge}
    </section>
  );
}
