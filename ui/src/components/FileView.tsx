// The reviewed file, drawn by kind. Written for roast. Text kinds (markdown,
// code) render from their source model (lib/fileModel.ts); PDFs render as
// pages (pdf/PdfView), images on a canvas that pans and zooms (image/ImageView),
// each loaded on demand; a `roast diff` review renders
// its files' patches (DiffView) in the text view's place. A rendered web page
// (an HTML file shown rendered, a `roast url` app) runs in a frame (WebView);
// an HTML file's source is a code view.

import { lazy, Suspense, type MutableRefObject, type ReactNode } from "react";
import type { DiffFile, StateResponse } from "../../../src/shared/api.ts";
import type { FileKind } from "../../../src/shared/fileKinds.ts";
import type { Anchor, Thread } from "../../../src/shared/types.ts";
import type { Span } from "../lib/anchor.ts";
import type { PagePatch } from "../lib/web.ts";
import { diffSpans } from "../lib/diffModel.ts";
import type { DocModel } from "../lib/docModel.ts";
import { CodeView } from "./CodeView.tsx";
import { DiffView, type DiffViewProps } from "./DiffView.tsx";
import { Doc } from "./Doc.tsx";
import type { Locate } from "./PagedView.tsx";
import { PageSkeleton } from "./PageSkeleton.tsx";

// Loaded on demand: a markdown or code review never downloads the page view (or pdf.js, which it loads in turn).
const PdfView = lazy(() => import("./pdf/PdfView.tsx").then((m) => ({ default: m.PdfView })));
const WebView = lazy(() => import("./WebView.tsx").then((m) => ({ default: m.WebView })));
const ImageView = lazy(() => import("./image/ImageView.tsx").then((m) => ({ default: m.ImageView })));

const loading = <PageSkeleton />;

// --- Text kinds: markdown and code

export interface TextFileViewProps {
  /** Unset in a state cached before file kinds existed: markdown. */
  kind: FileKind | undefined;
  /** The reviewed file: the key a markdown table's column widths are kept under. */
  path?: string;
  model: DocModel;
  /** The lines the comment being written covers, to mark them. Diffs: its file and side too. */
  pending: Anchor | null;
  /** Code and diffs: lines picked in the gutter (diffs: or a file's Comment button), and where to put the comment box. */
  onLines: (anchor: Anchor, at: DOMRect) => void;
  /** kind "diff": the changed files, the threads, and what a text selection does. */
  diffView?: Omit<DiffViewProps, "pending" | "onLines">;
}

export function TextFileView({ kind, path, model, pending, onLines, diffView }: TextFileViewProps) {
  switch (kind) {
    case "code":
    case "html":
      return <CodeView model={model} marked={pending} onLines={onLines} />;
    case "diff":
      return diffView ? <DiffView {...diffView} pending={pending} onLines={onLines} /> : null;
    default:
      return <Doc model={model} path={path ?? null} />;
  }
}

/** Classes for the element that holds a text view. */
export function viewClass(kind: FileKind | undefined): string {
  if (kind === "diff") return "min-w-0";
  return kind === "code" || kind === "html" ? "doc doc-code min-w-0" : "doc min-w-0";
}

/** How wide a scrolling view's column gets on the stage: a diff uses more of a wide screen (its file list sits on the left). */
export function mainWidth(kind: FileKind | undefined): string {
  return kind === "diff" ? "max-w-[1680px]" : "max-w-[1040px]";
}
// --- Paged kinds: PDF and images

/** True when this kind renders as pages (PagedFileView), not as text. */
export function hasFileView(kind: FileKind): boolean {
  return kind === "pdf" || kind === "image";
}

/** How an HTML file shows: the page itself (its scripts run), or its source. */
export type HtmlView = "rendered" | "source";

/** True when the review shows a live web page (PagedFileView's WebView): an app, or an HTML file shown rendered. */
export function showsPage(kind: FileKind, htmlView: HtmlView): boolean {
  return kind === "url" || (kind === "html" && htmlView === "rendered");
}

/** True when `fileViewSpans` places this kind's threads (not the text model's quote search). */
export function ownsSpans(kind: FileKind): boolean {
  return hasFileView(kind) || kind === "diff";
}

/**
 * Where each anchored thread sits, for the threads panel's order and its Lost
 * section (null: lost). PDF and images: the re-attach on load sets `lost`, and
 * threads sort by page, then by a marked area's top. Diffs: the server
 * re-attaches; threads sort by file, then line (lib/diffModel.ts).
 */
export function fileViewSpans(kind: FileKind, threads: readonly Thread[], files: readonly DiffFile[] = []): Map<string, Span | null> {
  if (kind === "diff") return diffSpans(threads, files);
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
  /** PDF text: cut the passage now; `at` (page pixels) is where its note box goes. */
  onCut?: (anchor: Anchor, at: { top: number; left: number }) => void;
  /** You moved a mark of your draft region comment: its new anchor and picture. */
  onMoveMarks?: (threadId: string, anchor: Anchor, picture?: string) => void;
  offline: boolean;
  /** Web pages and images: filled with what shows a thread picked in the list (see WebView, image/ImageView). */
  reveal?: MutableRefObject<((id: string) => boolean) | null>;
  /** Web pages: what the page's re-attach found, to record. */
  onPatches?: (patches: PagePatch[]) => void;
  /** Web pages: in the tool dock, after the marks (an HTML file's Rendered/Source switch). */
  lead?: ReactNode;
}

export function PagedFileView(props: PagedFileViewProps) {
  switch (props.loaded.kind) {
    case "html":
    case "url":
      return (
        <Suspense fallback={loading}>
          <WebView
            loaded={props.loaded}
            threads={props.threads}
            focusId={props.focusId}
            onFocus={props.onFocus}
            locate={props.locate}
            reveal={props.reveal}
            onCreate={(a, text, picture) => props.onCreate(a, text, picture)}
            onCut={props.onCut}
            onMoveMarks={props.onMoveMarks}
            onPatches={props.onPatches ?? (() => {})}
            offline={props.offline}
            lead={props.lead}
          />
        </Suspense>
      );
    case "pdf":
      return (
        <Suspense fallback={loading}>
          <PdfView {...props} />
        </Suspense>
      );
    case "image":
      // An image fills the stage, to pan and zoom (image/ImageView.tsx).
      return (
        <Suspense fallback={loading}>
          <ImageView
            loaded={props.loaded}
            threads={props.threads}
            focusId={props.focusId}
            onFocus={props.onFocus}
            locate={props.locate}
            onCreate={props.onCreate}
            onMoveMarks={props.onMoveMarks}
            offline={props.offline}
            reveal={props.reveal}
          />
        </Suspense>
      );
    default:
      return null;
  }
}
