// Margin cards: a text view (markdown, code) shows each open thread as a card
// in the right margin, beside its passage, when the Threads panel isn't
// pinned and the stage is wide enough. Two pure parts, so tests can check
// them: where the column and the cards go on a stage of a given width
// (`marginLayout`), and where each card goes so none overlaps the next
// (`stackCards`). Written for roast (Plannotator has no margin cards).

/** Every margin card's width, in CSS pixels: they're all the same. */
export const CARD_WIDTH = 300;
/** Between the column and the cards. */
export const CARD_GAP = 28;
/** Between two stacked cards. */
export const STACK_GAP = 10;
/** The stage's edge, either side. */
export const EDGE = 24;

export interface ColumnSpec {
  /** The column's widest (markdown ~680, code ~1100). */
  max: number;
  /** Narrower than this and the cards go: the column comes first. */
  min: number;
  /** Room to keep clear on the left (the Contents panel, open or folded), when the cards show. */
  reserveLeft?: number;
  /**
   * An open panel takes `reserveLeft`: with no cards too, the column keeps
   * clear of it, centred in what it leaves (while that holds the column's `min`).
   */
  panelLeft?: boolean;
}

export interface MarginLayout {
  /** The column's left edge and width, in the stage content's pixels. */
  left: number;
  width: number;
  /** The cards' left edge; null: no cards (no room). */
  cardsLeft: number | null;
}

/**
 * Where the column and the cards go on a stage `width` wide. With cards, the
 * column stays centred while the cards fit to its right; otherwise it moves
 * left (never into `reserveLeft`) and narrows down to `min`. Too narrow for
 * that: no cards, and the column centred as before; beside an open panel
 * (`panelLeft`), centred in the room right of it instead, when that room
 * holds the column's `min`.
 */
export function marginLayout(width: number, spec: ColumnSpec, cards = true): MarginLayout {
  const reserve = Math.max(EDGE, spec.reserveLeft ?? EDGE);
  if (cards) {
    const w = Math.min(spec.max, width - reserve - CARD_GAP - CARD_WIDTH - EDGE);
    if (w >= spec.min) {
      const centred = (width - w) / 2;
      const left = Math.round(Math.max(reserve, Math.min(centred, width - w - CARD_GAP - CARD_WIDTH - EDGE)));
      return { left, width: w, cardsLeft: left + w + CARD_GAP };
    }
  }
  if (spec.panelLeft && reserve > EDGE) {
    const rest = width - reserve - EDGE;
    const w = Math.min(spec.max, rest);
    if (w >= spec.min) return { left: Math.round(reserve + (rest - w) / 2), width: w, cardsLeft: null };
  }
  const w = Math.max(0, Math.min(spec.max, width - 2 * EDGE));
  return { left: Math.round((width - w) / 2), width: w, cardsLeft: null };
}

export interface CardSpot {
  id: string;
  /** Where the card would like its top: its passage's top. */
  want: number;
  height: number;
}

/**
 * The cards' tops, in the order given (sort by `want` first): each at its
 * passage unless the card above is in the way, then just under it. A
 * focused card (it opened, so it's taller) stays by its passage, and the
 * cards above it move up out of its way, as far as `minTop`; if there's no
 * room up there, everything goes down from `minTop` instead.
 */
export function stackCards(cards: readonly CardSpot[], focusId: string | null = null, gap = STACK_GAP, minTop = 0): Map<string, number> {
  const tops: number[] = cards.map((c) => c.want);
  /** From card `start` down: each at its passage, or just under the card above. */
  const down = (start: number) => {
    for (let i = start; i < cards.length; i++) {
      const floor = i === 0 ? minTop : tops[i - 1]! + cards[i - 1]!.height + gap;
      tops[i] = Math.max(cards[i]!.want, floor);
    }
  };
  const f = focusId === null ? -1 : cards.findIndex((c) => c.id === focusId);
  if (f < 0) down(0);
  else {
    tops[f] = Math.max(cards[f]!.want, minTop);
    for (let i = f - 1; i >= 0; i--) tops[i] = Math.min(cards[i]!.want, tops[i + 1]! - gap - cards[i]!.height);
    if (tops[0]! < minTop) down(0);
    else down(f + 1);
  }
  return new Map(cards.map((c, i) => [c.id, Math.round(tops[i]!)]));
}

/** A cut just made whose margin card asks for its note: its thread by the id it goes by now, and the one it was made with (temporary until the server's comes). */
export interface NoteCard {
  threadId: string;
  madeAs: string;
}

/**
 * The card a cut's note goes in: the thread with either id, so the card (and
 * what you type in it) stays put while the cut swaps its temporary id for
 * the server's. Its React key: the id it was made with, all along.
 */
export function noteCardKey(id: string, note: NoteCard | null): string | null {
  if (!note || (id !== note.threadId && id !== note.madeAs)) return null;
  return note.madeAs;
}
