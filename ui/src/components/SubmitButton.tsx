// The Submit button, with what it will do in a tooltip (ui/tooltip.tsx, on
// Radix). Written for roast.
//
// The tooltip shows on mouse hover and on keyboard focus. On touch, a long
// press shows it (and doesn't submit), and so does tapping Submit while
// there's nothing to send. Submit greys out with aria-disabled, not
// `disabled`, so it stays focusable and the hint stays reachable: the button
// is described by the hint at all times (a hidden copy), and the tooltip
// draws it. A press that sends plays a short ring.

import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils.ts";
import { Button } from "./ui/button.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx";

interface Props {
  label: string;
  disabled: boolean;
  hint: string;
  onSubmit: () => void;
  /** Its size and shape where it sits (the dock's: 36 px, rounded 10). */
  className?: string;
  /** Where the hint goes: above in the dock at the bottom. */
  tipSide?: "top" | "bottom";
}

const LONG_PRESS_MS = 450;
const TOUCH_SHOW_MS = 2500;
const PRESSED_MS = 600;

export function SubmitButton({ label, disabled, hint, onSubmit, className, tipSide = "bottom" }: Props) {
  const hintId = useId();
  const [shown, setShown] = useState(false);
  const [pressed, setPressed] = useState(false);
  const press = useRef<{ timer: number; long: boolean } | null>(null);
  const hideTimer = useRef(0);
  const pressTimer = useRef(0);

  useEffect(
    () => () => {
      window.clearTimeout(hideTimer.current);
      window.clearTimeout(pressTimer.current);
      if (press.current) window.clearTimeout(press.current.timer);
    },
    [],
  );

  /** Shows the tooltip for a while: touch has no hover to end it. */
  const flash = () => {
    setShown(true);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setShown(false), TOUCH_SHOW_MS);
  };
  const endPress = () => {
    if (press.current) window.clearTimeout(press.current.timer);
  };

  return (
    <Tooltip open={shown} onOpenChange={setShown}>
      {/* The tooltip hangs off a wrapper, so the button's own description stays the hint alone. */}
      <TooltipTrigger asChild>
        <span className="inline-flex shrink-0">
          <Button
            data-submit
            aria-disabled={disabled || undefined}
            aria-describedby={hintId}
            onPointerDown={(e) => {
              if (e.pointerType === "mouse") return;
              endPress();
              const p = { timer: 0, long: false };
              p.timer = window.setTimeout(() => {
                p.long = true;
                flash();
              }, LONG_PRESS_MS);
              press.current = p;
            }}
            onPointerUp={endPress}
            onPointerCancel={endPress}
            onContextMenu={(e) => press.current?.long && e.preventDefault()}
            onClick={(e) => {
              const long = press.current?.long ?? false;
              press.current = null;
              // A long press, or a tap on a greyed Submit, shows the hint: keep it open.
              if (long) return e.preventDefault();
              if (disabled) {
                e.preventDefault();
                return flash();
              }
              setPressed(false);
              requestAnimationFrame(() => setPressed(true));
              window.clearTimeout(pressTimer.current);
              pressTimer.current = window.setTimeout(() => setPressed(false), PRESSED_MS);
              onSubmit();
            }}
            className={cn("px-3.5 font-semibold", className, pressed && "roast-pressed")}
          >
            {label}
          </Button>
          <span id={hintId} hidden={!shown} className="sr-only">
            {hint}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent side={tipSide} align="end">
        {hint}
      </TooltipContent>
    </Tooltip>
  );
}
