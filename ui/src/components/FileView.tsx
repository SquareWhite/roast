// The reviewed file, drawn by kind. Written for roast. Text kinds (markdown,
// code) render from their source model (lib/fileModel.ts); PDFs and images
// render as pages (PagedView, loaded on demand).

import { lazy, Suspense, type MutableRefObject } from "react";
import type { StateResponse } from "../../../src/shared/api.ts";
import type { FileKind } from "../../../src/shared/fileKinds.ts";
import type { Anchor, Thread } from "../../../src/shared/types.ts";
import type { Span } from "../lib/anchor.ts";
import type { DocModel } from "../lib/docModel.ts";
import { CodeView, type LineRange } from "./CodeView.tsx";
import { Doc } from "./Doc.tsx";
import type { Locate } from "./PagedView.tsx";

// Loaded on demand: a markdown or code review never downloads the page view (or pdf.js, which it loads in turn).
const PagedView = lazy(() => import("./PagedView.tsx").then((m) => ({ default: m.PagedView })));

const loading = <div className="py-16 text-center text-[var(--ink-soft)]">Loading…</div>;

// --- Text kinds: markdown and code

export interface TextFileViewProps {
  /** Unset in a state cached before file kinds existed: markdown. */
  kind: FileKind | undefined;
  model: DocModel;
  /** The lines the comment being written covers, to mark them. */
  pending: LineRange | null;
  /** Code: lines picked in the gutter, and where to put the comment box. */
  onLines: (anchor: Anchor, at: DOMRect) => void;
}

export function TextFileView({ kind, model, pending, onLines }: TextFileViewProps) {
  switch (kind) {
    case "code":
      return <CodeView model={model} marked={pending} onLines={onLines} />;
    default:
      return <Doc model={model} />;
  }
}

/** Classes for the element that holds a text view. */
export function viewClass(kind: FileKind | undefined): string {
  return kind === "code" ? "doc doc-code min-w-0" : "doc min-w-0";
}

// --- Paged kinds: PDF and images

/** True when this kind renders as pages (PagedFileView), not as text. */
export function hasFileView(kind: FileKind): boolean {
  return kind === "pdf" || kind === "image";
}

/**
 * Where each anchored thread sits, for the threads panel's order and its Lost
 * section (null: lost). PDF and images: the re-attach on load sets `lost`, and
 * threads sort by page, then by a marked area's top.
 */
export function fileViewSpans(kind: FileKind, threads: readonly Thread[]): Map<string, Span | null> {
  const m = new Map<string, Span | null>();
  if (kind === "pdf" || kind === "image") {
    for (const t of threads) {
      if (!t.anchor) continue;
      const start = (t.anchor.page ?? 1) * 1e6 + Math.round((t.anchor.rect?.y ?? 0) * 1e5);
      m.set(t.id, t.lost ? null : { start, end: start + 1 });
    }
  }
  return m;
}

export interface PagedFileViewProps {
  loaded: StateResponse;
  threads: Thread[];
  focusId: string | null;
  /** A click on a thread's highlight or marked area, with where it landed. */
  onFocus: (id: string | null, at?: { x: number; y: number }) => void;
  /** Filled with the view's thread locator (where a thread sits on screen). */
  locate?: MutableRefObject<Locate | null>;
  onCreate: (anchor: Anchor, text: string, picture?: string) => void;
  /** You moved a mark of your draft region comment: its new anchor and picture. */
  onMoveMarks?: (threadId: string, anchor: Anchor, picture?: string) => void;
  offline: boolean;
}

export function PagedFileView(props: PagedFileViewProps) {
  switch (props.loaded.kind) {
    case "pdf":
    case "image":
      return (
        <Suspense fallback={loading}>
          <PagedView {...props} />
        </Suspense>
      );
    default:
      return null;
  }
}
