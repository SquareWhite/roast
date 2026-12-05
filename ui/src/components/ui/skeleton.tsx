// shadcn/ui Skeleton (https://ui.shadcn.com, MIT): a placeholder while loading,
// with roast's shimmer (styles.css) in place of a pulse.

import type * as React from "react";
import { cn } from "@/lib/utils.ts";

function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="skeleton" aria-hidden="true" className={cn("roast-shimmer-bg rounded-md bg-muted", className)} {...props} />;
}

export { Skeleton };
