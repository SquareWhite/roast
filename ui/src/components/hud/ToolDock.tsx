// The tool dock: a dark pill at the bottom of the stage with a view's tools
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

import { createContext, useContext, type ComponentProps, type ReactNode } from "react";
import { ToggleGroup as ToggleGroupPrimitive } from "radix-ui";
import { cn } from "@/lib/utils.ts";
import { Kbd } from "../ui/kbd.tsx";
import { Tip } from "../ui/tooltip.tsx";

/** The dock's surface: also for a dock-coloured piece that isn't a ToolDock (a minimap). */
export const dockSurface = "pointer-events-auto rounded-[14px] bg-dock text-dock-foreground shadow-dock backdrop-blur-md";

/** A dock button: 36 px, rounded 10, a faint fill on hover, the accent when pressed or on. */
export const dockItem =
  "inline-flex h-9 min-w-9 shrink-0 items-center justify-center gap-1.5 rounded-[10px] px-0 text-[13px] text-dock-foreground outline-none select-none transition-[background-color,color,transform,box-shadow] duration-150 ease-out active:scale-95 hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white/50 disabled:pointer-events-none disabled:opacity-40 aria-disabled:opacity-40 data-[state=on]:bg-dock-active data-[state=on]:text-dock-active-foreground aria-pressed:bg-dock-active aria-pressed:text-dock-active-foreground [&_svg]:size-[18px] [&_svg]:shrink-0 [&_svg]:stroke-[1.75]";

export interface ToolDockProps extends ComponentProps<"div"> {
  /** Its name for a screen reader ("Marking tools"). */
  label: string;
  /** Ends with the review's own group (DockEnd: theme, Threads, Submit). A zoom dock doesn't. */
  end?: boolean;
}

/**
 * What every view's tool dock ends with: App's right-hand group (the theme,
 * Threads and Submit). Provided round the stage, so a dock in a dialog (the
 * figure lightbox) has none.
 */
const DockEndContext = createContext<ReactNode>(null);
export const DockEnd = DockEndContext.Provider;

/** The dark pill. Its children: DockTools, DockButton, DockSeparator, DockText, or anything dock-styled; then DockEnd's group. Wraps on a narrow screen. */
export function ToolDock({ label, className, children, end = true, ...props }: ToolDockProps) {
  const tail = useContext(DockEndContext);
  return (
    <div
      role="toolbar"
      aria-label={label}
      data-tool-dock
      className={cn(dockSurface, "roast-hud-in flex max-w-[min(100%,calc(100vw-24px))] flex-wrap items-center justify-center gap-0.5 p-[5px]", className)}
      {...props}
    >
      {children}
      {end && tail}
    </div>
  );
}

/** A thin rule between groups in the dock. */
export function DockSeparator({ className }: { className?: string }) {
  return <span aria-hidden="true" className={cn("mx-1 h-5 w-px shrink-0 bg-white/18", className)} />;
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

/** A text switch in the dock: one of two or three words pressed (Split / Unified, Rendered / Source). */
export function DockSegments<T extends string>({ value, onChange, options, label, className, ...props }: DockSegmentsProps<T>) {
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
        <ToggleGroupPrimitive.Item key={o.value} value={o.value} data-view={o.value} className={cn(dockItem, "px-2.5 data-[state=on]:bg-white/15 data-[state=on]:text-white")}>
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

/** Colour swatches: one picked (a ring round it). */
export function DockSwatches({ value, onChange, colors, name = (c) => c, tipSide = "top" }: DockSwatchesProps) {
  return (
    <ToggleGroupPrimitive.Root type="single" value={value} onValueChange={(v) => v && onChange(v)} aria-label="Colour" className="flex items-center gap-0.5 px-0.5">
      {colors.map((c) => (
        <Tip key={c} label={name(c)} side={tipSide}>
          <ToggleGroupPrimitive.Item
            value={c}
            aria-label={`Colour: ${name(c)}`}
            className={cn(dockItem, "group/swatch w-8 data-[state=on]:bg-transparent aria-checked:bg-transparent hover:bg-white/10")}
          >
            <span
              className="size-4 rounded-full ring-offset-2 ring-offset-dock-solid transition-[box-shadow,transform] duration-150 ease-out group-data-[state=on]/swatch:scale-110 group-data-[state=on]/swatch:ring-2 group-data-[state=on]/swatch:ring-white/80 group-aria-checked/swatch:scale-110 group-aria-checked/swatch:ring-2 group-aria-checked/swatch:ring-white/80"
              style={{ backgroundColor: c }}
            />
          </ToggleGroupPrimitive.Item>
        </Tip>
      ))}
    </ToggleGroupPrimitive.Root>
  );
}
