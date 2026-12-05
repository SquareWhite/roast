// The page after the review finishes: a short animated "Review finished",
// then the tab closes itself. When the browser won't let it (it didn't open
// the tab by script), a calm full page says you can close the tab.
//
// Adapted from Plannotator's packages/ui/components/CompletionOverlay.tsx (the
// full-page done screen: check badge, title, close-tab line), cut down and
// restyled: one state, no links or settings.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.

import { useEffect, useState } from "react";
import { closeAfterFinish, type FinishPhase } from "../lib/closeTab.ts";
import { Kbd, KbdGroup } from "./ui/kbd.tsx";

/** The close sequence while `finished` (this tab's Submit finished the review); null otherwise. */
export function useFinishClose(finished: boolean): FinishPhase | null {
  const [phase, setPhase] = useState<FinishPhase | null>(null);
  useEffect(() => {
    if (!finished) {
      setPhase(null);
      return;
    }
    return closeAfterFinish(
      {
        close: () => window.close(),
        closed: () => window.closed,
        setTimeout: (fn, ms) => window.setTimeout(fn, ms),
        clearTimeout: (t) => window.clearTimeout(t as number),
      },
      setPhase,
    );
  }, [finished]);
  return finished ? phase : null;
}

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

export function FinishedScreen({ phase, file }: { phase: FinishPhase; file?: string }) {
  const stayed = phase === "stayed";
  return (
    <main data-finished-screen={phase} className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="roast-arrive flex max-w-[44ch] flex-col items-center gap-4 text-center" role="status" aria-live="polite">
        <span className="roast-done-badge relative flex size-14 items-center justify-center rounded-full bg-ok text-ok-foreground">
          <svg viewBox="0 0 24 24" className="size-7" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path className="roast-done-check" d="M5 12.5l4.5 4.5L19 7.5" pathLength={1} />
          </svg>
        </span>
        <h1 className="font-serif text-[1.5rem] leading-tight font-semibold tracking-tight text-foreground">Review finished</h1>
        {file && <p className="max-w-full truncate font-mono text-[12.5px] text-soft-foreground">{file}</p>}
        <p className="text-[13.5px] leading-relaxed text-muted-foreground">
          {stayed ? (
            <span className="roast-arrive inline-flex flex-wrap items-center justify-center gap-1.5">
              You can close this tab
              <KbdGroup>
                <Kbd>{isMac() ? "⌘" : "Ctrl"}</Kbd>
                <Kbd>W</Kbd>
              </KbdGroup>
            </span>
          ) : (
            "Closing this tab…"
          )}
        </p>
      </div>
    </main>
  );
}
