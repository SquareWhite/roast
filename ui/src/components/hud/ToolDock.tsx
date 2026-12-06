// The tool dock: a pill (light or dark, as the theme) at the bottom of the stage with a view's tools
// and its own controls (page or file steps, a view switch). Written for
// roast from the approved mockups; its buttons are shadcn/ui-style (Radix
// Toggle Group for a set of tools, Radix Tooltip for every label), as the
// marks toolbar was (marks/Toolbar.tsx, after Plannotator's
// packages/ui/components/ImageAnnotator/Toolbar.tsx).
//
//   <HudSlot at="bottom-center">
//     <ToolDock label="Marking tools">
//       <DockTools value={tool} onChange={setTool} tools={dockTools(["box", "arrow"])} />
//       <DockSeparator />
//       <DockButton label="Undo" onClick={undo} disabled={!canUndo}><Undo2 /></DockButton>
//       <DockText>3 / 12</DockText>
//     </ToolDock>
//   </HudSlot>

import { createContext, useContext, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from "react";
import { Popover as PopoverPrimitive, ToggleGroup as ToggleGroupPrimitive } from "radix-ui";
import { cn } from "@/lib/utils.ts";
import { Kbd } from "../ui/kbd.tsx";
import { Tip } from "../ui/tooltip.tsx";
import { useDockFit } from "./DockFit.tsx";

/** The dock's surface: also for a dock-coloured piece that isn't a ToolDock (a minimap). */
export const dockSurface = "pointer-events-auto rounded-[14px] bg-dock text-dock-foreground shadow-dock backdrop-blur-md";

/** A dock button: 36 px, rounded 10, a faint fill on hover, the accent when pressed or on. */
export const dockItem =
  "inline-flex h-9 min-w-9 shrink-0 items-center justify-center gap-1.5 rounded-[10px] px-0 text-[13px] text-dock-foreground outline-none select-none transition-[background-color,color,transform,box-shadow] duration-150 ease-out active:scale-95 hover:bg-dock-hover focus-visible:ring-2 focus-visible:ring-dock-ring disabled:pointer-events-none disabled:opacity-40 aria-disabled:opacity-40 data-[state=on]:bg-dock-active data-[state=on]:text-dock-active-foreground aria-pressed:bg-dock-active aria-pressed:text-dock-active-foreground [&_svg]:size-[18px] [&_svg]:shrink-0 [&_svg]:stroke-[1.75]";

export interface ToolDockProps extends ComponentProps<"div"> {
  /** Its name for a screen reader ("Marking tools"). */
  label: string;
  /** Ends with the review's own group (DockEnd: theme, Threads, Submit). A zoom dock doesn't. */
  end?: boolean;
  /** Before the view's parts, and a row of its own when the dock is on rows (a web page's address above its tools). */
  lead?: ReactNode;
}

/**
 * What every view's tool dock ends with: App's right-hand group (the theme,
 * Threads and Submit). Provided round the stage, so a dock in a dialog (the
 * figure lightbox) has none.
 */
const DockEndContext = createContext<ReactNode>(null);
export const DockEnd = DockEndContext.Provider;

/**
 * The pill. Its children: DockTools, DockButton, DockSeparator, DockText, or anything dock-styled; then DockEnd's group.
 * One row that never wraps: the stage fits it (lib/dockFit.ts, Stage.tsx), so its parts give things up instead. At the last
 * level it's tidy rows, centred: `lead` (if any), the view's own parts, then a folded zoom dock and DockEnd's group; never
 * wider than its slot (a row too long for a phone wraps, as a last resort). The rows are always there (`display: contents`
 * on one row), so nothing remounts when the level changes.
 */
export function ToolDock({ label, className, children, end = true, lead, ...props }: ToolDockProps) {
  const tail = useContext(DockEndContext);
  const fit = useDockFit();
  const main = end && fit.setZoomSlot !== null;
  const row = fit.stacked ? "flex max-w-full flex-wrap items-center justify-center gap-0.5" : "contents";
  return (
    <div
      role="toolbar"
      aria-label={label}
      data-tool-dock
      data-dock-level={fit.level}
      data-dock-stacked={fit.stacked ? "" : undefined}
      className={cn(dockSurface, "roast-hud-in flex w-max shrink-0 flex-nowrap items-center gap-0.5 p-[5px]", fit.stacked && "max-w-full flex-col", className)}
      {...props}
    >
      {lead !== undefined && (
        <div data-dock-row className={row}>
          {lead}
        </div>
      )}
      <div data-dock-row className={row}>
        {children}
      </div>
      <div data-dock-row className={row}>
        {main && <span data-dock-zoom ref={fit.setZoomSlot} className="contents" />}
        {end && tail}
      </div>
    </div>
  );
}

/** A thin rule between groups in the dock. */
export function DockSeparator({ className }: { className?: string }) {
  return <span aria-hidden="true" data-dock-sep className={cn("mx-1 h-5 w-px shrink-0 bg-dock-rule", className)} />;
}

/** Plain text in the dock: a page count, a zoom level. */
export function DockText({ className, children, ...props }: ComponentProps<"span">) {
  return (
    <span className={cn("min-w-11 px-1 text-center text-[13px] text-dock-foreground tabular-nums", className)} {...props}>
      {children}
    </span>
  );
}

/** A tooltip's label with its key, as the dock shows it. */
export function tipWithKey(label: ReactNode, keys?: string): ReactNode {
  if (!keys) return label;
  return (
    <span className="inline-flex items-center gap-1.5">
      {label}
      <Kbd className="border-background/25 bg-background/15 text-background">{keys}</Kbd>
    </span>
  );
}

export interface DockButtonProps extends Omit<ComponentProps<"button">, "children"> {
  /** Its name (aria-label) and tooltip. */
  label: string;
  /** Its key, shown in the tooltip (and as aria-keyshortcuts). */
  keys?: string;
  /** Pressed (a toggle that's on). */
  active?: boolean;
  /** A text button (Fit, Split) instead of an icon: wider, with padding. */
  text?: boolean;
  /** Where the tooltip goes; the dock sits at the bottom, so above by default. */
  tipSide?: "top" | "bottom" | "left" | "right";
  children: ReactNode;
}

/** An icon (or short text) button in the dock, with a tooltip. */
export function DockButton({ label, keys, active, text = false, tipSide = "top", className, children, ...props }: DockButtonProps) {
  return (
    <Tip label={tipWithKey(label, keys)} side={tipSide}>
      <button
        type="button"
        aria-label={text ? undefined : label}
        aria-pressed={active === undefined ? undefined : active}
        aria-keyshortcuts={keys}
        className={cn(dockItem, text ? "px-2.5" : "w-9", className)}
        {...props}
      >
        {children}
      </button>
    </Tip>
  );
}

export interface DockTool<T extends string> {
  id: T;
  label: string;
  icon: ReactNode;
  /** Its key, shown in the tooltip. */
  keys?: string;
}

export interface DockToolsProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  tools: DockTool<T>[];
  /** The group's name ("Tool"). */
  label?: string;
  tipSide?: "top" | "bottom";
}

/**
 * One pressed tool out of a set (Radix Toggle Group: arrow keys move, the pressed one is aria-checked).
 * The pressed look keys off aria-checked: each item's tooltip trigger sets its own data-state over the item's.
 */
export function DockTools<T extends string>({ value, onChange, tools, label = "Tool", tipSide = "top" }: DockToolsProps<T>) {
  return (
    <ToggleGroupPrimitive.Root type="single" value={value} onValueChange={(v) => v && onChange(v as T)} aria-label={label} className="flex items-center gap-0.5">
      {tools.map((t) => (
        <Tip key={t.id} label={tipWithKey(t.label, t.keys)} side={tipSide}>
          <ToggleGroupPrimitive.Item value={t.id} aria-label={t.label} aria-keyshortcuts={t.keys} className={cn(dockItem, "w-9 aria-checked:bg-dock-active aria-checked:text-dock-active-foreground")}>
            {t.icon}
          </ToggleGroupPrimitive.Item>
        </Tip>
      ))}
    </ToggleGroupPrimitive.Root>
  );
}

export interface DockSegmentsProps<T extends string> extends Omit<ComponentProps<"div">, "onChange" | "defaultValue" | "dir"> {
  value: T;
  onChange: (value: T) => void;
  /** Each option: its value and the word on its button. */
  options: { value: T; label: string }[];
  /** The group's name ("Show the page"). */
  label: string;
}

/**
 * A text switch in the dock: one of two or three words pressed (Split / Unified, Rendered / Source).
 * A compact dock (lib/dockFit.ts) shows a two-word switch as one button with the word it's on; a click flips it.
 */
export function DockSegments<T extends string>({ value, onChange, options, label, className, ...props }: DockSegmentsProps<T>) {
  const fit = useDockFit();
  if (fit.compact && options.length === 2) {
    const now = options.find((o) => o.value === value) ?? options[0]!;
    const other = options.find((o) => o.value !== now.value)!;
    return (
      <div role="group" aria-label={label} className={cn("flex items-center", className)} {...props}>
        <Tip label={`${label}: ${now.label} · click for ${other.label}`}>
          <button
            type="button"
            data-view={now.value}
            data-segments-flip=""
            aria-label={`${label}: ${now.label}, switch to ${other.label}`}
            className={cn(dockItem, "bg-dock-on px-2.5 text-dock-on-foreground")}
            onClick={() => onChange(other.value)}
          >
            {now.label}
          </button>
        </Tip>
      </div>
    );
  }
  return (
    <ToggleGroupPrimitive.Root
      type="single"
      value={value}
      onValueChange={(v) => v && onChange(v as T)}
      aria-label={label}
      className={cn("flex items-center gap-0.5", className)}
      {...props}
    >
      {options.map((o) => (
        <ToggleGroupPrimitive.Item key={o.value} value={o.value} data-view={o.value} className={cn(dockItem, "px-2.5 data-[state=on]:bg-dock-on data-[state=on]:text-dock-on-foreground")}>
          {o.label}
        </ToggleGroupPrimitive.Item>
      ))}
    </ToggleGroupPrimitive.Root>
  );
}

export interface DockSwatchesProps {
  value: string;
  onChange: (value: string) => void;
  colors: readonly string[];
  /** A colour's name, for its label. */
  name?: (color: string) => string;
  tipSide?: "top" | "bottom";
}

const swatchDot =
  "size-4 rounded-full ring-offset-2 ring-offset-dock-solid transition-[box-shadow,transform] duration-150 ease-out group-data-[state=on]/swatch:scale-110 group-data-[state=on]/swatch:ring-2 group-data-[state=on]/swatch:ring-dock-swatch-ring group-aria-checked/swatch:scale-110 group-aria-checked/swatch:ring-2 group-aria-checked/swatch:ring-dock-swatch-ring";

/** The swatches themselves: one picked (a ring round it). */
function SwatchGroup({ value, onChange, colors, name = (c) => c, tipSide = "top", onPicked }: DockSwatchesProps & { onPicked?: () => void }) {
  return (
    <ToggleGroupPrimitive.Root
      type="single"
      value={value}
      onValueChange={(v) => {
        if (!v) return;
        onChange(v);
        onPicked?.();
      }}
      aria-label="Colour"
      className="flex items-center gap-0.5 px-0.5"
    >
      {colors.map((c) => (
        <Tip key={c} label={name(c)} side={tipSide}>
          <ToggleGroupPrimitive.Item
            value={c}
            aria-label={`Colour: ${name(c)}`}
            className={cn(dockItem, "group/swatch w-8 data-[state=on]:bg-transparent aria-checked:bg-transparent hover:bg-dock-hover")}
          >
            <span className={swatchDot} style={{ backgroundColor: c }} />
          </ToggleGroupPrimitive.Item>
        </Tip>
      ))}
    </ToggleGroupPrimitive.Root>
  );
}

/** A small dock that opens from a dock button (the folded colours, a folded zoom dock). */
export const dockPop =
  "z-50 flex items-center gap-0.5 p-[5px] outline-none origin-(--radix-popover-content-transform-origin) data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.97] data-[state=open]:slide-in-from-bottom-1 data-[state=open]:duration-150 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:duration-100";

/** How far above its button a dock's popover goes: 10 px over the dock's top, clear of the whole dock (on rows, a phone's). */
export function dockPopOffset(trigger: HTMLElement | null): number {
  const dock = trigger?.closest("[data-tool-dock]");
  if (!trigger || !dock) return 10;
  return Math.max(10, Math.round(trigger.getBoundingClientRect().top - dock.getBoundingClientRect().top + 5));
}

/** A dock popover's open state, and its offset measured as it opens. */
export function useDockPop(): { open: boolean; onOpenChange: (open: boolean) => void; offset: number; triggerRef: RefObject<HTMLButtonElement | null> } {
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(10);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const onOpenChange = (next: boolean) => {
    if (next) setOffset(dockPopOffset(triggerRef.current));
    setOpen(next);
  };
  return { open, onOpenChange, offset, triggerRef };
}

/**
 * Colour swatches: one picked (a ring round it). When the dock is short of
 * room (lib/dockFit.ts) they fold into one swatch, the colour picked, that
 * opens the others in a small dock above it.
 */
export function DockSwatches(props: DockSwatchesProps) {
  const fit = useDockFit();
  const { open, onOpenChange, offset, triggerRef } = useDockPop();
  if (!fit.swatch) return <SwatchGroup {...props} />;
  const { value, name = (c) => c, tipSide = "top" } = props;
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <Tip label={`Colour: ${name(value)}`} side={tipSide} hidden={open}>
        <PopoverPrimitive.Trigger asChild>
          <button ref={triggerRef} type="button" data-swatch-fold="" aria-label={`Colour: ${name(value)}, pick another`} className={cn(dockItem, "w-8", open && "bg-dock-hover")}>
            <span className="size-4 rounded-full ring-2 ring-dock-swatch-ring ring-offset-2 ring-offset-dock-solid" style={{ backgroundColor: value }} />
          </button>
        </PopoverPrimitive.Trigger>
      </Tip>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content side={tipSide} sideOffset={offset} collisionPadding={8} data-swatch-pop="" aria-label="Colour" className={cn(dockSurface, dockPop)}>
          <SwatchGroup {...props} onPicked={() => onOpenChange(false)} />
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
