// Where the Threads component shows: a dropdown from the header's Threads
// button (Radix Popover, as shadcn/ui's, https://ui.shadcn.com, MIT), or
// pinned as a floating side panel on the right of the stage. The narrow
// screen's sheet is ThreadsSheet.tsx. Written for roast from the approved
// mockups (the menu is 420 px, the panel 380 px, both 16 px from the edge).

import { useRef, type ReactNode } from "react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { useLinger } from "../../lib/linger.ts";

/** The pinned panel's width, and the room it takes on the stage's right (with its margin and a gap). */
export const PINNED_WIDTH = 380;
export const PINNED_INSET = PINNED_WIDTH + 32;

const surface = "border border-border bg-background text-foreground shadow-menu";

/**
 * The Threads component pinned on the right of the stage (wide screens).
 * `top`: how far down the stage it starts (CSS pixels; 16 by default; a web
 * page keeps its own top bar clear with more).
 */
export function ThreadsPinned({ children, top = 16 }: { children: ReactNode; top?: number }) {
  return (
    <aside
      data-threads-pinned
      aria-label="Threads"
      className={`${surface} roast-hud-in absolute right-4 bottom-4 z-[25] flex flex-col overflow-hidden rounded-2xl`}
      style={{ width: PINNED_WIDTH, top }}
    >
      {children}
    </aside>
  );
}

interface DropdownProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The header's Threads button: it opens and closes the menu. */
  trigger: ReactNode;
  children: ReactNode;
}

/** The Threads component as a dropdown under the header's Threads button (wide screens, unpinned). */
export function ThreadsDropdown({ open, onOpenChange, trigger, children }: DropdownProps) {
  // Mounted while open and while it fades out: gone on time, whatever else animates.
  const mounted = useLinger(open ? true : null, 160);
  const contentRef = useRef<HTMLDivElement>(null);
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <PopoverPrimitive.Trigger asChild>{trigger}</PopoverPrimitive.Trigger>
      {mounted.value && (
        <PopoverPrimitive.Portal forceMount>
          <PopoverPrimitive.Content
            ref={contentRef}
            forceMount
            data-threads-menu
            align="end"
            sideOffset={6}
            collisionPadding={8}
            aria-label="Threads"
            // The menu itself takes the focus (not its first button): Tab goes on from there.
            onOpenAutoFocus={(e) => {
              e.preventDefault();
              contentRef.current?.focus();
            }}
            tabIndex={-1}
            className={`${surface} z-50 flex w-[420px] max-w-[calc(100vw-16px)] origin-(--radix-popover-content-transform-origin) flex-col overflow-hidden rounded-2xl outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.97] data-[state=open]:slide-in-from-top-1 data-[state=open]:duration-150 data-[state=closed]:pointer-events-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-[0.97] data-[state=closed]:duration-100 data-[state=closed]:fill-mode-forwards`}
          >
            {children}
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      )}
    </PopoverPrimitive.Root>
  );
}
