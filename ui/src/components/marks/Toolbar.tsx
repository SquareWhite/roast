// Adapted from Plannotator: packages/ui/components/ImageAnnotator/Toolbar.tsx
// (tool buttons, colour swatches, undo, their icons), cut down: no stroke
// size, redo, clear or save. roast adds the box tool and, for PDFs, a text
// tool that leaves the page to plain text selection. The bar is the mode
// switch: the pressed tool stays until you pick another, by click or by its
// key (keys.ts), and each tooltip shows that key.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.
// Built from shadcn/ui pieces: the tools and the colours are toggle groups
// (one pressed, arrow keys move), each with a tooltip.

import type { FC } from "react";
import { Button } from "../ui/button.tsx";
import { Kbd } from "../ui/kbd.tsx";
import { Separator } from "../ui/separator.tsx";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group.tsx";
import { Tip } from "../ui/tooltip.tsx";
import { TOOL_KEYS } from "./keys.ts";
import { COLORS, COLOR_NAMES, type PageTool } from "./types.ts";

export type { PageTool };

const icon = "size-4";

const TextIcon = () => (
  <svg className={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
    <path d="M9 4h6M12 4v16M9 20h6" />
  </svg>
);

const BoxIcon = () => (
  <svg className={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
    <rect x="4" y="5" width="16" height="14" rx="1" />
  </svg>
);

const PenIcon = () => (
  <svg className={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
    <path d="M12 19l7-7 3 3-7 7-3-3z" />
    <path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z" />
    <path d="M2 2l7.586 7.586" />
    <circle cx="11" cy="11" r="2" />
  </svg>
);

const ArrowIcon = () => (
  <svg className={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
    <line x1="5" y1="12" x2="19" y2="12" />
    <polyline points="12 5 19 12 12 19" />
  </svg>
);

const CircleIcon = () => (
  <svg className={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
    <circle cx="12" cy="12" r="10" />
  </svg>
);

const UndoIcon = () => (
  <svg className={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
    <path d="M3 7v6h6" />
    <path d="M21 17a9 9 0 00-9-9 9 9 0 00-6 2.3L3 13" />
  </svg>
);

const TOOLS: { id: PageTool; icon: FC; label: string }[] = [
  { id: "text", icon: TextIcon, label: "Select text" },
  { id: "box", icon: BoxIcon, label: "Box" },
  { id: "arrow", icon: ArrowIcon, label: "Arrow" },
  { id: "circle", icon: CircleIcon, label: "Circle" },
  { id: "pen", icon: PenIcon, label: "Pen" },
];

interface Props {
  tool: PageTool;
  /** Images have no text to select. */
  withText: boolean;
  color: string;
  canUndo: boolean;
  onToolChange: (tool: PageTool) => void;
  onColorChange: (color: string) => void;
  onUndo: () => void;
  /** What the picked tool does, in the bar's last slot. */
  hint?: string;
  /** Hide the hint on a narrow screen (a bar that sticks to the top there). */
  wideHint?: boolean;
}

export function Toolbar({ tool, withText, color, canUndo, onToolChange, onColorChange, onUndo, hint, wideHint }: Props) {
  return (
    <div className="flex w-fit max-w-full flex-wrap items-center gap-1.5 rounded-lg border border-border bg-card/95 p-1 shadow-sm backdrop-blur" role="toolbar" aria-label="Marking tools">
      <ToggleGroup type="single" value={tool} onValueChange={(v) => v && onToolChange(v as PageTool)} aria-label="Tool">
        {TOOLS.filter((t) => withText || t.id !== "text").map(({ id, icon: Icon, label }) => (
          <Tip
            key={id}
            label={
              <span className="inline-flex items-center gap-1.5">
                {label}
                <Kbd className="border-background/25 bg-background/15 text-background">{TOOL_KEYS[id]}</Kbd>
              </span>
            }
            side="bottom"
          >
            <ToggleGroupItem value={id} aria-label={label} aria-keyshortcuts={TOOL_KEYS[id]}>
              <Icon />
            </ToggleGroupItem>
          </Tip>
        ))}
      </ToggleGroup>

      <Separator orientation="vertical" className="!h-5" />

      <ToggleGroup type="single" value={color} onValueChange={(v) => v && onColorChange(v)} aria-label="Colour" className="px-0.5">
        {COLORS.map((c) => (
          <Tip key={c} label={COLOR_NAMES[c] ?? c} side="bottom">
            <ToggleGroupItem
              value={c}
              aria-label={`Colour: ${COLOR_NAMES[c] ?? c}`}
              className="group/swatch size-7 data-[state=on]:bg-transparent data-[state=on]:shadow-none hover:bg-accent"
            >
              <span
                className="size-4 rounded-full ring-offset-2 ring-offset-card transition-[box-shadow,transform] duration-150 ease-out group-data-[state=on]/swatch:scale-110 group-data-[state=on]/swatch:ring-2 group-data-[state=on]/swatch:ring-foreground/70"
                style={{ backgroundColor: c }}
              />
            </ToggleGroupItem>
          </Tip>
        ))}
      </ToggleGroup>

      <Separator orientation="vertical" className="!h-5" />

      <Tip label="Undo the last mark" side="bottom">
        <Button variant="ghost" size="icon" onClick={onUndo} disabled={!canUndo} aria-label="Undo" className="disabled:pointer-events-auto disabled:cursor-not-allowed">
          <UndoIcon />
        </Button>
      </Tip>

      {hint && <span className={`max-w-[44ch] px-2 py-1 text-xs leading-snug text-muted-foreground ${wideHint ? "hidden sm:inline" : ""}`}>{hint}</span>}
    </div>
  );
}
