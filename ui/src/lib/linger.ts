// Keeps the last value shown a moment after it goes away, so a popover can
// play its exit animation with the content it had. Written for roast.

import { useEffect, useRef, useState } from "react";

/** The exit animations are 100 ms; a little more lets them end on a slow frame. */
export const EXIT_MS = 180;

/**
 * `value`, or for `ms` after it turns null the last non-null one. `open` is
 * false from the moment it turns null.
 */
export function useLinger<T>(value: T | null, ms = EXIT_MS): { value: T | null; open: boolean } {
  const last = useRef<T | null>(value);
  const [, setTick] = useState(0);
  if (value !== null) last.current = value;
  useEffect(() => {
    if (value !== null) return;
    const t = window.setTimeout(() => {
      last.current = null;
      setTick((n) => n + 1);
    }, ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return { value: value ?? last.current, open: value !== null };
}
