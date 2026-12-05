// The threads panel as a drawer, for screens too narrow for the sidebar: a
// shadcn/ui Sheet (Radix Dialog) from the right. The layout (a dimmed page
// that closes it, the panel on the right edge, a close button in its header)
// follows Plannotator's packages/ui/components/AnnotationPanel.tsx (the
// mobile panel). Copyright (c) backnotprop and Plannotator contributors.
// Licence: MIT OR Apache-2.0.

import type { ReactNode } from "react";
import { useLinger } from "../lib/linger.ts";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "./ui/sheet.tsx";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** "3 open · 2 resolved". */
  counts: string;
  children: ReactNode;
}

export function ThreadsDrawer({ open, onOpenChange, counts, children }: Props) {
  // Mounted while open and while it slides out: gone on time, whatever else animates.
  const mounted = useLinger(open ? true : null, 200);
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      {mounted.value && (
        <SheetContent data-drawer forceMount closeLabel="Close threads">
          <SheetHeader>
            <SheetTitle>Threads</SheetTitle>
            <SheetDescription className="tabular-nums">{counts}</SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">{children}</div>
        </SheetContent>
      )}
    </Sheet>
  );
}
