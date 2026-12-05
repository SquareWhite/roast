// One highlighted line: each piece's text inside its highlight.js spans. Only
// spans, never extra text, so the line reads exactly as its source.

import type { ReactNode } from "react";
import type { Piece } from "../lib/highlight.ts";

export function Pieces({ pieces }: { pieces: Piece[] }): ReactNode {
  return pieces.map((p, k) => <span key={k}>{p.classes.reduceRight<ReactNode>((child, cls) => <span className={cls}>{child}</span>, p.text)}</span>);
}
