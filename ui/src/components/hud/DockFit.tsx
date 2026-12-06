// What the bottom docks' parts read to fit the stage (lib/dockFit.ts): the
// level the stage measured, as flags, and where a folded zoom dock goes in
// the tool dock. Written for roast. Stage.tsx (and a dialog's local HUD)
// provides it; without one, everything shows in full.

import { createContext, useContext, type ReactNode } from "react";
import { dockFit, type DockFit } from "../../lib/dockFit.ts";

export interface DockFitValue extends DockFit {
  /** The tool dock's place for a folded zoom dock ("100%"), once it's there. */
  zoomSlot: HTMLElement | null;
  /** The tool dock hands its zoom place over (null when it goes). */
  setZoomSlot: ((el: HTMLElement | null) => void) | null;
}

const FULL: DockFitValue = { ...dockFit(0), zoomSlot: null, setZoomSlot: null };

const DockFitContext = createContext<DockFitValue>(FULL);

export function DockFitProvider({ value, children }: { value: DockFitValue; children: ReactNode }) {
  return <DockFitContext.Provider value={value}>{children}</DockFitContext.Provider>;
}

/** The level the docks are at, as flags (full outside a stage). */
export function useDockFit(): DockFitValue {
  return useContext(DockFitContext);
}

/** A dock button's word: gone once the dock is down to icons (the button keeps its aria-label and tooltip). */
export function DockLabel({ children }: { children: ReactNode }) {
  const fit = useDockFit();
  return fit.icons ? null : <span data-dock-label>{children}</span>;
}
