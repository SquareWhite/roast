// shadcn/ui Badge (https://ui.shadcn.com, MIT), with roast's tones: a draft
// waiting for Submit, a resolved thread, the agent, quiet counts.

import type * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils.ts";

const badgeVariants = cva(
  "inline-flex w-fit shrink-0 items-center gap-1 whitespace-nowrap rounded-[5px] border border-transparent px-1.5 py-px text-[11px] leading-4 font-medium [&>svg]:pointer-events-none [&>svg]:size-3",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground",
        secondary: "bg-secondary text-soft-foreground",
        outline: "border-border text-soft-foreground",
        draft: "bg-draft text-draft-foreground",
        ok: "rounded-full bg-ok px-2 text-ok-foreground",
        agent: "bg-agent/12 text-agent",
        cut: "bg-destructive/10 text-destructive",
        thumbs: "bg-ok text-ok-foreground",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

function Badge({ className, variant, ...props }: React.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return <span data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
