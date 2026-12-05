// roast's popover: the surface and motion of shadcn/ui's PopoverContent
// (https://ui.shadcn.com, MIT) and Plannotator's packages/ui/components/Popover.tsx
// (MIT OR Apache-2.0): fade and scale from its anchor, 150 ms in, 100 ms out,
// ease-out.
//
// It isn't Radix Popover: roast places its popovers itself (by a selection, a
// passage or a marked area, lib/popover.ts) in page coordinates, so they move
// with the page, with no lag while it scrolls, and scrolling the page brings
// them into view. Radix positions content with `position: fixed`, which does
// neither. So this is an absolutely placed box, with Radix's manners where
// they matter: it never takes the focus on open, and a dismissible one closes
// on Escape or a press outside it (not one in a dialog it opened).

import { useEffect, useRef, type ComponentProps } from "react";
import { cn } from "@/lib/utils.ts";

export const popoverSurface =
  "rounded-lg border border-border bg-popover text-popover-foreground shadow-[0_12px_32px_-8px_rgb(40_30_20/0.22),0_2px_6px_rgb(40_30_20/0.08)] outline-none dark:shadow-[0_12px_32px_-8px_rgb(0_0_0/0.6),0_2px_6px_rgb(0_0_0/0.3)]";

const motion =
  "animate-in fade-in-0 zoom-in-[0.97] duration-150 ease-out data-[side=bottom]:slide-in-from-top-1 data-[side=top]:slide-in-from-bottom-1 data-[state=closed]:pointer-events-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-[0.97] data-[state=closed]:duration-100 data-[state=closed]:fill-mode-forwards";

interface AnchoredPopoverProps extends ComponentProps<"div"> {
  /** Where its top-left corner goes (its bottom-left with `above`), in the positioned parent's pixels. */
  at: { top: number; left: number };
  above?: boolean;
  /** False plays the exit animation; keep it mounted that long (lib/linger.ts). */
  open?: boolean;
  /** Escape, or a press outside it, closes it. Off: only its own buttons (and the box's Escape) do. */
  dismissible?: boolean;
  onClose?: () => void;
}

/** Presses in these belong to a layer the popover opened (the delete-draft dialog), not to the page. */
const LAYERS = '[data-slot^="alert-dialog"], [data-slot="tooltip-content"]';

export function AnchoredPopover({ at, above = false, open = true, dismissible = false, onClose, className, style, children, ...props }: AnchoredPopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open || !dismissible) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (!target || ref.current?.contains(target) || target.closest?.(LAYERS)) return;
      closeRef.current?.();
    };
    const onKey = (e: KeyboardEvent) => {
      // Escape in a text box belongs to the box first (it cancels the reply or edit).
      if (e.key === "Escape" && !e.defaultPrevented) closeRef.current?.();
    };
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, dismissible]);

  return (
    <div
      ref={ref}
      data-slot="popover-content"
      data-state={open ? "open" : "closed"}
      data-side={above ? "top" : "bottom"}
      className={cn("absolute z-40", above ? "origin-bottom-left" : "origin-top-left", popoverSurface, motion, className)}
      // `translate`, not `transform`: the enter and exit animations own `transform`.
      style={{ top: at.top, left: at.left, translate: above ? "0 -100%" : undefined, ...style }}
      {...props}
    >
      {children}
    </div>
  );
}
