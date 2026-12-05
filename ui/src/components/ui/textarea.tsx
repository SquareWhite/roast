// shadcn/ui Textarea (https://ui.shadcn.com, MIT). Its look follows Plannotator's
// packages/ui/components/ui/textarea.tsx (MIT OR Apache-2.0): it grows with its
// text (`field-sizing: content`; CommentBox also sizes it for browsers without that).

import type * as React from "react";
import { cn } from "@/lib/utils.ts";

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-16 w-full resize-none rounded-md border border-input bg-card px-2.5 py-2 text-sm leading-snug text-foreground shadow-xs outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-muted-foreground",
        "focus-visible:border-ring/70 focus-visible:ring-[3px] focus-visible:ring-ring/15 disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
