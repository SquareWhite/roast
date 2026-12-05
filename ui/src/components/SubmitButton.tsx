// The Submit button, with what it will do in a tooltip. Written for roast
// (Plannotator's Tooltip wraps a Base UI dependency roast doesn't carry).
//
// The tooltip shows on mouse hover and on keyboard focus. On touch, a long
// press shows it (and doesn't submit), and so does tapping Submit while
// there's nothing to send. Submit greys out with aria-disabled, not
// `disabled`, so it stays focusable and the hint stays reachable.

import { useEffect, useId, useRef, useState } from "react";

interface Props {
  label: string;
  disabled: boolean;
  hint: string;
  onSubmit: () => void;
}

const LONG_PRESS_MS = 450;
const TOUCH_SHOW_MS = 2500;

export function SubmitButton({ label, disabled, hint, onSubmit }: Props) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const press = useRef<{ timer: number; long: boolean } | null>(null);
  const hideTimer = useRef(0);

  useEffect(() => () => {
    window.clearTimeout(hideTimer.current);
    if (press.current) window.clearTimeout(press.current.timer);
  }, []);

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
    <span
      className="relative inline-flex shrink-0"
      onPointerEnter={(e) => e.pointerType === "mouse" && setShown(true)}
      onPointerLeave={(e) => e.pointerType === "mouse" && setShown(false)}
    >
      <button
        type="button"
        data-submit
        aria-disabled={disabled || undefined}
        aria-describedby={id}
        onFocus={(e) => e.currentTarget.matches(":focus-visible") && setShown(true)}
        onBlur={() => setShown(false)}
        onKeyDown={(e) => e.key === "Escape" && setShown(false)}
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
        onClick={() => {
          const long = press.current?.long ?? false;
          press.current = null;
          if (long) return; // a long press shows the hint, it doesn't submit
          if (disabled) return flash();
          setShown(false);
          onSubmit();
        }}
        className="rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-[0.82rem] font-semibold whitespace-nowrap text-[var(--on-accent)] shadow-sm transition-opacity select-none aria-disabled:cursor-not-allowed aria-disabled:opacity-35"
      >
        {label}
      </button>
      <span
        id={id}
        role="tooltip"
        hidden={!shown}
        className="absolute top-full right-0 z-50 mt-2 w-max max-w-[min(18rem,calc(100vw-2rem))] rounded-md border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-[0.75rem] leading-snug text-[var(--ink-soft)] shadow-lg"
      >
        {hint}
      </span>
    </span>
  );
}
