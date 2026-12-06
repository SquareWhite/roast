// A markdown doc's Contents: a FloatingPanel at the stage's top left with
// the headings (h1 to h3), the section you're reading marked as the stage
// scrolls, and an amber count of each section's open threads. A click
// scrolls to the heading. About 300 px wide; drag its right edge to resize
// it (TextStage keeps the width). A heading keeps to one line: one that
// still doesn't fit ends in "…" and shows in full on hover. The list follows Plannotator's
// packages/ui/components/TableOfContents.tsx (a flat list, depth by indent,
// a count beside each heading), restyled for roast's HUD; the maths is in
// lib/contents.ts.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ListTree } from "lucide-react";
import { cn } from "@/lib/utils.ts";
import { activeSection, type ContentsItem } from "../../lib/contents.ts";
import { scrollStageBy, stageBox, stageScroller } from "../../lib/stage.ts";
import { FloatingPanel, ResizeHandle, useResizableWidth, type ResizableWidth } from "../hud/index.ts";

export interface ContentsProps {
  items: ContentsItem[];
  counts: number[];
  /** The element a heading is drawn as now (the rendered heading, or its source line). */
  headingEl: (item: ContentsItem) => HTMLElement | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The panel's width, and what its edge's drag does. */
  resize: ResizableWidth;
}

export function Contents({ items, counts, headingEl, open, onOpenChange, resize }: ContentsProps) {
  const [active, setActive] = useState(-1);
  const handle = useResizableWidth(resize);
  const navRef = useRef<HTMLElement>(null);
  /** The headings that don't fit their line: they get their full text as a tooltip. */
  const [clipped, setClipped] = useState("");
  const headingRef = useRef(headingEl);
  headingRef.current = headingEl;

  // The section being read: from the headings' tops in the stage, on each scroll frame.
  useEffect(() => {
    const scroller = stageScroller();
    if (!scroller || items.length === 0) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const box = scroller.getBoundingClientRect();
      const tops: number[] = [];
      const at: number[] = [];
      items.forEach((item, i) => {
        const el = headingRef.current(item);
        if (!el) return;
        tops.push(el.getBoundingClientRect().top - box.top + scroller.scrollTop);
        at.push(i);
      });
      const k = activeSection(tops, scroller.scrollTop, scroller.scrollHeight - scroller.clientHeight);
      setActive(k < 0 ? -1 : at[k]!);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    read();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [items]);

  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const measure = () => {
      const spans = [...nav.querySelectorAll<HTMLElement>("[data-contents-text]")];
      setClipped(spans.flatMap((s, i) => (s.scrollWidth > s.clientWidth + 1 ? [i] : [])).join(","));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(nav);
    return () => ro.disconnect();
  }, [items, counts, open]);
  const isClipped = new Set(clipped ? clipped.split(",").map(Number) : []);

  const go = (i: number) => {
    const el = headingRef.current(items[i]!);
    if (!el) return;
    setActive(i);
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    scrollStageBy(el.getBoundingClientRect().top - stageBox().top - 12, !still);
  };

  return (
    <FloatingPanel
      title="Contents"
      icon={<ListTree />}
      open={open}
      onOpenChange={onOpenChange}
      className="max-w-full"
      style={{ width: resize.width }}
      edge={<ResizeHandle label="Resize contents" width={resize.width} min={resize.min} max={resize.max} {...handle} />}
    >
      <nav ref={navRef} aria-label="Contents" data-contents className="flex flex-col gap-px">
        {items.map((item, i) => (
          <button
            key={`${item.block}:${item.line}`}
            type="button"
            data-contents-item={item.id ?? item.block}
            aria-current={i === active ? "location" : undefined}
            title={isClipped.has(i) ? item.text : undefined}
            onClick={() => go(i)}
            className={cn(
              "flex items-baseline justify-between gap-2 rounded-md py-1 pr-2 text-left text-[13px] leading-snug transition-colors duration-150",
              item.level <= 1 ? "pl-2" : item.level === 2 ? "pl-[18px]" : "pl-7",
              i === active ? "bg-muted font-semibold text-primary" : item.level <= 1 ? "text-foreground hover:bg-muted/60" : "text-soft-foreground hover:bg-muted/60",
            )}
          >
            <span data-contents-text className="min-w-0 truncate">
              {item.text}
            </span>
            {counts[i]! > 0 && (
              <span data-contents-count className="shrink-0 text-xs font-semibold text-highlight tabular-nums" aria-label={`${counts[i]} open thread${counts[i] === 1 ? "" : "s"}`}>
                {counts[i]}
              </span>
            )}
          </button>
        ))}
      </nav>
    </FloatingPanel>
  );
}
