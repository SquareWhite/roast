// A small light pill floating on the stage: a web page's address bar, a
// "1 thread" button, a hint. Written for roast from the approved mockups.
//
//   <HudSlot at="top-left"><HudPill>…</HudPill></HudSlot>
//   <HudSlot at="top-right"><HudPill asButton onClick={open}>1 thread</HudPill></HudSlot>

import type { ComponentProps } from "react";
import { cn } from "@/lib/utils.ts";

/** The light HUD surface: floating panels and pills share it. */
export const hudSurface = "pointer-events-auto border border-border bg-hud text-foreground shadow-hud backdrop-blur-md";

/** A light HUD button (inside a pill or a panel): 32 px, rounded 8, a quiet fill on hover. */
export const hudButton =
  "inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2 text-[13px] text-soft-foreground outline-none transition-[background-color,color] duration-150 ease-out hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/45 disabled:pointer-events-none disabled:opacity-45 aria-pressed:bg-accent aria-pressed:text-primary [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]";

type PillProps = ComponentProps<"div"> & { asButton?: false };
type PillButtonProps = ComponentProps<"button"> & { asButton: true };

const pill = cn(hudSurface, "roast-hud-in flex h-9 max-w-full min-w-0 items-center gap-0.5 rounded-xl p-1 text-[13px]");

/** A pill (a div), or with `asButton` a pill that's a button. */
export function HudPill(props: PillProps | PillButtonProps) {
  if (props.asButton) {
    const { asButton: _, className, ...rest } = props;
    return <button type="button" className={cn(pill, "gap-2 px-3 outline-none transition-colors hover:bg-card focus-visible:ring-[3px] focus-visible:ring-ring/45", className)} {...rest} />;
  }
  const { asButton: _, className, ...rest } = props;
  return <div className={cn(pill, className)} {...rest} />;
}
