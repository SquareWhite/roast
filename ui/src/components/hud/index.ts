// The HUD primitives (docs/ui-layout.md): the stage and its slots, the dark
// tool and zoom docks, light floating panels and pills.

export { HudSlot, LocalHud, Stage, STAGE_HEIGHT, type HudArea, type StageProps } from "./Stage.tsx";
export { DockLabel, useDockFit, type DockFitValue } from "./DockFit.tsx";
export {
  DockButton,
  DockEnd,
  DockSegments,
  DockSeparator,
  DockSwatches,
  DockText,
  DockTools,
  ToolDock,
  dockItem,
  dockPop,
  dockSurface,
  tipWithKey,
  type DockButtonProps,
  type DockTool,
  type ToolDockProps,
} from "./ToolDock.tsx";
export { DEFAULT_PRESETS, ZoomDock, type ZoomDockProps, type ZoomPreset } from "./ZoomDock.tsx";
export { FloatingPanel, type FloatingPanelProps } from "./FloatingPanel.tsx";
export { ResizeHandle, useResizableWidth, type ResizableWidth, type ResizeHandleProps } from "./ResizeHandle.tsx";
export { HudPill, hudButton, hudSurface } from "./HudPill.tsx";
