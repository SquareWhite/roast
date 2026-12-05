// shadcn/ui Collapsible (https://ui.shadcn.com, MIT), on Radix Collapsible.
//
// roast's change: the content opens and closes by its grid row (0fr to 1fr,
// 200 ms ease-out) and stays mounted only while open or closing, timed here
// rather than by Radix waiting for an animation's end: content that's closed
// is gone from the page right on time, whatever else animates around it.

import type * as React from "react";
import { Collapsible as CollapsiblePrimitive } from "radix-ui";
import { cn } from "@/lib/utils.ts";
import { useLinger } from "../../lib/linger.ts";

const CLOSE_MS = 200;

function Collapsible(props: React.ComponentProps<typeof CollapsiblePrimitive.Root>) {
  return <CollapsiblePrimitive.Root data-slot="collapsible" {...props} />;
}

function CollapsibleTrigger(props: React.ComponentProps<typeof CollapsiblePrimitive.Trigger>) {
  return <CollapsiblePrimitive.Trigger data-slot="collapsible-trigger" {...props} />;
}

/** Content that opens with a height animation. `open` must match the Collapsible's. */
function CollapsibleContent({ open, className, children, ...props }: Omit<React.ComponentProps<typeof CollapsiblePrimitive.Content>, "forceMount"> & { open: boolean }) {
  const mounted = useLinger(open ? true : null, CLOSE_MS);
  return (
    <CollapsiblePrimitive.Content
      data-slot="collapsible-content"
      forceMount
      className={cn(
        "grid transition-[grid-template-rows,opacity] duration-200 ease-out data-[state=closed]:grid-rows-[0fr] data-[state=closed]:opacity-0 data-[state=open]:grid-rows-[1fr]",
        className,
      )}
      {...props}
    >
      <div className="min-h-0 overflow-hidden">{mounted.value && children}</div>
    </CollapsiblePrimitive.Content>
  );
}

export { Collapsible, CollapsibleContent, CollapsibleTrigger };
