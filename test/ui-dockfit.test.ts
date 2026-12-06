// How the bottom docks fit the stage (ui/src/lib/dockFit.ts): the steps'
// flags, what a level needs, the try-and-remember search for the level, the
// tool dock's place in the band, the band's left edge past a side panel, and the
// visible stage's middle the dock centres on.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BAND_MIN, DOCK_GAP, DOCK_LEVELS, MAX_DOCK_LEVEL, bandLeft, dockFit, dockLeft, dockNeed, nextLevel, stageMiddle } from "../ui/src/lib/dockFit.ts";

test("each level keeps the steps before it", () => {
  assert.deepEqual(DOCK_LEVELS, ["full", "icons", "compact", "swatch", "zoom", "stacked"]);
  assert.equal(MAX_DOCK_LEVEL, 5);
  assert.deepEqual(dockFit(0), { level: 0, icons: false, compact: false, swatch: false, foldZoom: false, stacked: false });
  assert.deepEqual(dockFit(1), { level: 1, icons: true, compact: false, swatch: false, foldZoom: false, stacked: false });
  assert.deepEqual(dockFit(3), { level: 3, icons: true, compact: true, swatch: true, foldZoom: false, stacked: false });
  assert.deepEqual(dockFit(5), { level: 5, icons: true, compact: true, swatch: true, foldZoom: true, stacked: true });
});

test("a level needs the tool dock, and the zoom dock beside it with the gap while it's its own", () => {
  assert.equal(dockNeed(700, null), 700);
  assert.equal(dockNeed(700, 0), 700);
  assert.equal(dockNeed(700, 250), 700 + DOCK_GAP + 250);
});

test("too wide: one step on; never past the last", () => {
  assert.equal(nextLevel(0, new Map([[0, 900]]), 800), 1);
  assert.equal(nextLevel(5, new Map([[5, 900]]), 800), 5);
});

test("it fits: back a step when that step fits or isn't known yet; stays when it's known not to", () => {
  // Level 2 fits, level 1 never measured: try it.
  assert.equal(nextLevel(2, new Map([[2, 600]]), 800), 1);
  // Level 1 known to fit: back to it.
  assert.equal(nextLevel(2, new Map([[1, 780], [2, 600]]), 800), 1);
  // Level 1 known too wide: stay.
  assert.equal(nextLevel(2, new Map([[1, 850], [2, 600]]), 800), 2);
  // At the first level, it stays.
  assert.equal(nextLevel(0, new Map([[0, 600]]), 800), 0);
  // The current level not measured: nothing to go by.
  assert.equal(nextLevel(3, new Map(), 800), 3);
});

test("the search settles: step on until it fits, then stay", () => {
  // What each level takes, as the stage would measure it.
  const widths = [1200, 1130, 1060, 990, 800, 420];
  const room = 900;
  const need = new Map<number, number>();
  let level = 0;
  const seen: number[] = [];
  for (let i = 0; i < 20; i++) {
    need.set(level, widths[level]!);
    const next = nextLevel(level, need, room);
    seen.push(next);
    if (next === level) break;
    level = next;
  }
  assert.equal(level, 4);
  assert.deepEqual(seen, [1, 2, 3, 4, 4]);
  // More room later: back one known step at a time, as far as fits.
  const back: number[] = [];
  for (let i = 0; i < 20; i++) {
    const next = nextLevel(level, need, 1100);
    back.push(next);
    if (next === level) break;
    level = next;
    need.set(level, widths[level]!);
  }
  assert.equal(level, 2);
  assert.deepEqual(back, [3, 2, 2]);
});

test("the tool dock: centred in the band, moved left just clear of the zoom dock, never past the band's left", () => {
  assert.equal(dockLeft(1000, 400, null), 300);
  // A zoom dock 250 wide at the right end: centred would end at 700 > 1000 - 250 - 12 = 738? It doesn't: stays centred.
  assert.equal(dockLeft(1000, 400, 250), 300);
  // A wider dock: centred (200..800) meets the zoom dock (738): moved to end at 738.
  assert.equal(dockLeft(1000, 600, 250), 1000 - 250 - DOCK_GAP - 600);
  // No room at all: the band's left.
  assert.equal(dockLeft(500, 600, 250), 0);
});

test("the band moves right of a side panel that reaches down to the docks' row, when that leaves room", () => {
  const right = 1000;
  // Above the row: no change.
  assert.equal(bandLeft(12, right, [{ right: 140, bottom: 600 }], 820), 12);
  // Down into the row: past it, with the gap.
  assert.equal(bandLeft(12, right, [{ right: 140, bottom: 850 }], 820), 140 + DOCK_GAP);
  // So wide that the band would be too narrow: ignored (a phone's overlay panel).
  assert.equal(bandLeft(12, 400, [{ right: 300, bottom: 850 }], 820), 12);
  assert.ok(400 - (300 + DOCK_GAP) < BAND_MIN);
});

test("the visible stage's middle: right of the open side panels, left of the pinned panel", () => {
  // No panel: the middle of what's left of the pinned panel.
  assert.equal(stageMiddle(1608, []), 804);
  // Contents open (16 in, 300 wide), however far down it reaches: the middle of what's beside it.
  assert.equal(stageMiddle(1608, [{ right: 316 }]), (316 + 1608) / 2);
  // The rightmost panel counts.
  assert.equal(stageMiddle(1608, [{ right: 128 }, { right: 316 }]), (316 + 1608) / 2);
  // A panel that leaves less than BAND_MIN beside it is an overlay (a phone): ignored.
  assert.equal(stageMiddle(390, [{ right: 228 }]), 195);
  assert.ok(390 - 228 < BAND_MIN);
});

test("the tool dock centres on the visible stage's middle, kept in the band and clear of the zoom dock", () => {
  // The reported case: a ~2000 px window, Contents open on the left, Threads pinned on the right. The band runs
  // from 12 to 1596 (the Contents panel stops above the docks' row); the stage between the panels is 316..1608.
  const left = 12;
  const band = 1596 - left;
  const middle = stageMiddle(1608, [{ right: 316 }]);
  const dock = 520;
  assert.equal(left + dockLeft(band, dock, null, middle - left) + dock / 2, middle, "the dock's centre is the visible stage's");
  // Without the middle: the band's (where it sat before, ~150 px left of the column).
  assert.equal(left + dockLeft(band, dock, null) + dock / 2, left + band / 2);
  // A middle so far right the dock would leave the band: it stops at the band's right end…
  assert.equal(dockLeft(1000, 400, null, 950), 600);
  // …or just clear of the zoom dock.
  assert.equal(dockLeft(1000, 400, 250, 700), 1000 - 250 - DOCK_GAP - 400);
  // So far left: the band's left.
  assert.equal(dockLeft(1000, 400, null, 100), 0);
});
