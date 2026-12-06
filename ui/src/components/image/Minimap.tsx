// The image's minimap: a thumbnail in a dark card, the part on screen framed.
// A click on it brings that spot to the middle; a drag pans (from outside the
// frame, the view first jumps there).
// Written for roast from the approved mockup (the zoomed image review).

import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import { cn } from "@/lib/utils.ts";
import { visibleRect, type Size, type View } from "../../lib/zoom.ts";
import { dockSurface } from "../hud/ToolDock.tsx";

interface Props {
  url: string;
  image: Size;
  view: View;
  /** The canvas's size (CSS pixels). */
  box: Size;
  background?: string;
  /** The thumbnail's room: 160 x 100 on a wide screen. */
  room: Size;
  /** Puts this image point (its own pixels) in the middle of the view. */
  onCentre: (ix: number, iy: number) => void;
  /** Moves the view by this much of the image (its own pixels). */
  onPan: (dix: number, diy: number) => void;
}

export function Minimap({ url, image, view, box, background, room, onCentre, onPan }: Props) {
  const k = Math.min(room.width / image.width, room.height / image.height);
  const w = Math.max(1, Math.round(image.width * k));
  const h = Math.max(1, Math.round(image.height * k));
  const seen = visibleRect(view, image, box);
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);

  const local = (e: ReactPointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = local(e);
    const inFrame = seen && p.x >= seen.x * k && p.x <= (seen.x + seen.w) * k && p.y >= seen.y * k && p.y <= (seen.y + seen.h) * k;
    if (!inFrame) onCentre(p.x / k, p.y / k);
    drag.current = { id: e.pointerId, x: p.x, y: p.y, moved: !inFrame };
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const p = local(e);
    if (!d.moved && Math.hypot(p.x - d.x, p.y - d.y) < 2) return;
    onPan((p.x - d.x) / k, (p.y - d.y) / k);
    drag.current = { ...d, x: p.x, y: p.y, moved: true };
  };
  const onUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (d?.id !== e.pointerId) return;
    drag.current = null;
    // A click in the frame (no drag): that spot to the middle too.
    if (!d.moved && e.type === "pointerup") {
      const p = local(e);
      onCentre(p.x / k, p.y / k);
    }
  };

  return (
    <div className={cn(dockSurface, "roast-hud-in p-2")} data-minimap>
      <div
        role="img"
        aria-label="Minimap: the part of the image on screen. Click or drag to move the view."
        className="relative cursor-pointer touch-none overflow-hidden rounded-[4px] select-none"
        style={{ width: w, height: h, background: background ?? "#ffffff" }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      >
        <img src={url} alt="" draggable={false} className="pointer-events-none absolute inset-0 h-full w-full" />
        {seen && (
          <div
            data-minimap-frame
            className="pointer-events-none absolute rounded-[3px] border-2 border-dock-active bg-dock-active/10"
            style={{ left: seen.x * k, top: seen.y * k, width: Math.max(4, seen.w * k), height: Math.max(4, seen.h * k) }}
          />
        )}
      </div>
    </div>
  );
}
