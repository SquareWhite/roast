// Figures in a markdown doc: images and mermaid diagrams. Written for roast
// (Plannotator's DiagramBlock carries a canvas, comments and a popout roast
// doesn't want; the runtime and its safety settings come from lib/mermaid.ts).
//
// Every drawn figure is wrapped in an element that carries
//   data-figure-kind="image" | "diagram", data-figure-src (images: the src as
//   written in the doc), data-start-line / data-end-line (its source lines)
//   and tabindex="0",
// for the figure viewer to find. A placeholder (a remote image not loaded
// yet, a broken one, a diagram still drawing) has no `data-figure-kind`.
// A figure draws no text in a `[data-block]` element (labels come from CSS),
// so the doc's text model stays exact.

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { imageSource } from "../lib/imageSource.ts";
import { renderMermaid, type MermaidResult } from "../lib/mermaid.ts";

interface ImageFigureProps {
  src: string;
  alt: string;
  title?: string;
  width?: string;
  height?: string;
  startLine: number;
  endLine: number;
}

/**
 * An image. Local: from the server. Remote: a placeholder with its alt text
 * and a "Load image" button; nothing is fetched until the user asks. A
 * percentage width sizes the wrapper (the column), so `width="100%"` fills it.
 */
export function ImageFigure({ src, alt, title, width, height, startLine, endLine }: ImageFigureProps): ReactNode {
  const source = useMemo(() => imageSource(src), [src]);
  const [asked, setAsked] = useState(false);
  const [broken, setBroken] = useState(false);
  const percent = width && /%\s*$/.test(width) ? width.trim() : undefined;
  const url = source.kind === "blocked" ? null : source.kind === "remote" && !asked ? null : source.url;
  const wrapper = {
    "data-figure-src": src,
    "data-start-line": startLine,
    "data-end-line": endLine,
    title,
    style: percent ? { width: percent } : undefined,
  };

  if (!url || broken) {
    const note = broken
      ? "image not found"
      : source.kind === "remote"
        ? `remote image · ${source.host}`
        : "image not shown: unsupported address";
    return (
      // Not a figure yet (no `data-figure-kind`): there's no picture to open.
      <span {...wrapper} className="doc-figure doc-figure-placeholder" data-figure-pending="" data-alt={alt || src}>
        <span className="doc-figure-note" data-note={note} aria-hidden="true" />
        {source.kind === "remote" && !asked && (
          <button
            type="button"
            className="doc-figure-load"
            data-label="Load image"
            aria-label={`Load image from ${source.host}`}
            onClick={(e) => {
              e.stopPropagation();
              setAsked(true);
            }}
          />
        )}
      </span>
    );
  }
  return (
    <span {...wrapper} data-figure-kind="image" tabIndex={0} className="doc-figure doc-figure-image">
      <img
        src={url}
        alt={alt}
        width={percent ? "100%" : width}
        height={height}
        draggable={false}
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
      />
    </span>
  );
}

const darkQuery = () => window.matchMedia("(prefers-color-scheme: dark)");
const subscribeDark = (fn: () => void) => {
  const q = darkQuery();
  q.addEventListener("change", fn);
  return () => q.removeEventListener("change", fn);
};
/** True while the system is in dark mode; follows changes. */
function usePrefersDark(): boolean {
  return useSyncExternalStore(subscribeDark, () => darkQuery().matches);
}

interface MermaidBlockProps {
  source: string;
  startLine: number;
  endLine: number;
  /** The fence's code block (its `[data-block]` element): shown on "Source", or when the diagram can't be drawn. */
  children: ReactNode;
}

/**
 * A ```mermaid fence drawn as a diagram. The runtime loads on the first
 * diagram (a separate chunk); the theme follows light and dark. A render
 * error shows the code with a short note. "Source" shows the code under the
 * diagram, where text selections comment on its lines like any fence.
 */
export function MermaidBlock({ source, startLine, endLine, children }: MermaidBlockProps): ReactNode {
  const dark = usePrefersDark();
  const [result, setResult] = useState<MermaidResult | null>(null);
  const [showSource, setShowSource] = useState(false);
  const holder = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    void renderMermaid(source, dark).then((r) => live && setResult(r));
    return () => {
      live = false;
    };
  }, [source, dark]);

  useLayoutEffect(() => {
    holder.current?.replaceChildren(...(result?.ok ? [result.svg] : []));
  }, [result]);

  const failed = result !== null && !result.ok;
  return (
    <div className="doc-diagram">
      {failed ? (
        <div className="doc-diagram-error" role="note">
          Couldn't draw this diagram: {result.message}
        </div>
      ) : (
        <div
          ref={holder}
          className="doc-figure doc-figure-diagram"
          // A figure once drawn: while it loads there's nothing to open.
          data-figure-kind={result ? "diagram" : undefined}
          data-start-line={startLine}
          data-end-line={endLine}
          data-loading={result ? undefined : ""}
          tabIndex={result ? 0 : undefined}
          role="img"
          aria-label="Mermaid diagram"
        />
      )}
      {!failed && (
        <button type="button" className="doc-diagram-toggle" aria-expanded={showSource} onClick={() => setShowSource((s) => !s)}>
          {showSource ? "Hide source" : "Source"}
        </button>
      )}
      <div hidden={!(showSource || failed)}>{children}</div>
    </div>
  );
}
