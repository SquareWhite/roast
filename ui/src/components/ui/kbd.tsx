// shadcn/ui Kbd (https://ui.shadcn.com, MIT): a key or a key combination.

import type * as React from "react";
import { cn } from "@/lib/utils.ts";

function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        "pointer-events-none inline-flex h-[17px] min-w-[17px] items-center justify-center rounded-[4px] border border-border bg-muted px-1 align-[1px] font-sans text-[10.5px] leading-none font-medium text-soft-foreground select-none",
        className,
      )}
      {...props}
    />
  );
}

function KbdGroup({ className, ...props }: React.ComponentProps<"kbd">) {
  return <kbd data-slot="kbd-group" className={cn("inline-flex items-center gap-0.5 font-sans", className)} {...props} />;
}

export { Kbd, KbdGroup };
