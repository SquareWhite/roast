// The rendered markdown. Written for roast; the block set follows Plannotator's
// packages/ui/components/BlockRenderer.tsx and InlineMarkdown.tsx, cut down hard.
//
// Rule: inside a `[data-block]` element, draw exactly the model's text for that
// block (docModel.ts) and no other text. Markers, numbers and labels come from
// CSS or sit outside the block element. Figures (Figure.tsx) draw no text. A raw
// HTML block is `data-atomic` (see dom.ts): it draws its sanitised HTML.

import { createContext, createElement, Fragment, memo, useContext, useMemo, type ReactNode } from "react";
import { lineInBlock, type DocModel, type Body } from "../lib/docModel.ts";
import { highlightFences, type Piece } from "../lib/highlight.ts";
import { walkLeaves, type Inline } from "../lib/inline.ts";
import type { Block } from "../lib/markdown.ts";
import { headingIds } from "../lib/slug.ts";
import { isLongCell, isShortCell, widthsKey } from "../lib/tableWidths.ts";
import { useColumnResize } from "./columnResize.ts";
import { ImageFigure, MermaidBlock } from "./Figure.tsx";
import { htmlContent } from "./HtmlContent.tsx";
import { Link } from "./Link.tsx";
import { Pieces } from "./Pieces.tsx";

/** The block being drawn: an inline image's offsets are in its content. */
const BlockContext = createContext<Block | null>(null);

/** Inline HTML tags drawn as another element. */
const TAG_AS: Record<string, string> = { strike: "s", tt: "code", big: "span" };

/** A fence's lines, coloured, joined by plain newlines: the same text as the source. */
function FenceLines({ lines }: { lines: Piece[][] }): ReactNode {
  return lines.map((line, i) => (
    <Fragment key={i}>
      {i > 0 && "\n"}
      <Pieces pieces={line} />
    </Fragment>
  ));
}

function InlineNodes({ nodes }: { nodes: Inline[] }): ReactNode {
  return nodes.map((n, k) => {
    switch (n.t) {
      case "text":
        return n.text;
      case "code":
        return <code key={k}>{n.text}</code>;
      case "strong":
        return (
          <strong key={k}>
            <InlineNodes nodes={n.children} />
          </strong>
        );
      case "em":
        return (
          <em key={k}>
            <InlineNodes nodes={n.children} />
          </em>
        );
      case "del":
        return (
          <del key={k}>
            <InlineNodes nodes={n.children} />
          </del>
        );
      case "link":
        return (
          <Link key={k} href={n.href}>
            <InlineNodes nodes={n.children} />
          </Link>
        );
      case "tag":
        return createElement(TAG_AS[n.tag] ?? n.tag, { key: k, title: n.title }, <InlineNodes nodes={n.children} />);
      case "br":
        return <br key={k} />;
      case "image":
        return <InlineImage key={k} image={n} />;
    }
  });
}

function InlineImage({ image }: { image: Extract<Inline, { t: "image" }> }) {
  const block = useContext(BlockContext);
  const startLine = block ? lineInBlock(block, image.from) : 0;
  const endLine = block ? lineInBlock(block, image.to - 1) : 0;
  return (
    <ImageFigure
      src={image.src}
      alt={image.alt}
      title={image.title}
      width={image.width}
      height={image.height}
      startLine={startLine}
      endLine={endLine}
    />
  );
}

/**
 * A raw HTML block: its sanitised HTML, atomic for selections. A block that
 * draws nothing but a `<style>` (or script, link …) shows a muted chip, so its
 * lines can still take a comment; one that is only comments draws nothing.
 */
function HtmlBlockView({ block, body, common }: { block: Block; body: Extract<Body, { kind: "html" }>; common: Record<string, unknown> }) {
  const nodes = useMemo(
    () => (body.chip ? [] : htmlContent(block.content, body, (o) => lineInBlock(block, o), block.startLine, block.endLine)),
    [block, body],
  );
  if (body.chip) {
    return (
      <div className="doc-html-hidden">
        <span {...common} data-atomic="" className="doc-html-chip" title="Raw HTML roast doesn't apply">
          {body.chip}
        </span>
      </div>
    );
  }
  // Only comments, or nothing the sanitiser keeps: no gap in the doc.
  if (nodes.length === 0) return <div {...common} data-atomic="" hidden />;
  return (
    <div {...common} data-atomic="" className="doc-html">
      {nodes}
    </div>
  );
}

/** A cell's text, as drawn. */
function cellText(nodes: Inline[] | undefined): string {
  let text = "";
  if (nodes) walkLeaves(nodes, (t) => (text += t));
  return text;
}

/** Classes that size a cell by its text: short ones stay on one line, long ones get room before they wrap. */
function cellClass(nodes: Inline[] | undefined): string | undefined {
  const text = cellText(nodes);
  return isShortCell(text) ? "doc-cell-short" : isLongCell(text) ? "doc-cell-long" : undefined;
}

/**
 * A table. Each column's first cell carries a resize handle on its right edge
 * (drag to resize, double-click to fit); the handle is an empty element, so
 * the table's text stays exactly the model's.
 */
function TableBody({ body, index, storageKey }: { body: Extract<Body, { kind: "table" }>; index: number; storageKey: string | null }) {
  const cols = Math.max(body.head.length, ...body.rows.map((r) => r.length));
  const { tableRef, widths, handle } = useColumnResize(storageKey, cols);
  const style = (c: number) => (body.align[c] ? { textAlign: body.align[c]! } : undefined);
  const grip = (c: number) => <span className="doc-col-handle" aria-hidden="true" {...handle(c)} />;
  const hasHead = body.head.length > 0;
  return (
    <div className="doc-table-wrap">
      <table
        ref={tableRef}
        data-block={index}
        data-resized={widths ? "" : undefined}
        style={widths ? { tableLayout: "fixed", width: `${widths.reduce((a, b) => a + b, 0)}px` } : undefined}
      >
        <colgroup>
          {Array.from({ length: cols }, (_, c) => (
            <col key={c} style={widths?.[c] !== undefined ? { width: `${widths[c]}px` } : undefined} />
          ))}
        </colgroup>
        {hasHead && (
          <thead>
            <tr>
              {Array.from({ length: cols }, (_, c) => (
                <th key={c} style={style(c)} className={cellClass(body.head[c])}>
                  {body.head[c] && <InlineNodes nodes={body.head[c]!} />}
                  {grip(c)}
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {body.rows.map((row, r) => (
            <tr key={r}>
              {Array.from({ length: cols }, (_, c) => (
                <td key={c} style={style(c)} className={cellClass(row[c])}>
                  {row[c] && <InlineNodes nodes={row[c]!} />}
                  {!hasHead && r === 0 && grip(c)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface BlockViewProps {
  block: Block;
  body: Body;
  index: number;
  listIndex: number | null;
  fence: Piece[][] | null;
  headingId: string | null;
  /** Tables: where the column widths are kept. */
  tableKey: string | null;
}

function BlockView(props: BlockViewProps) {
  return (
    <BlockContext.Provider value={props.block}>
      <BlockBody {...props} />
    </BlockContext.Provider>
  );
}

function BlockBody({ block, body, index, listIndex, fence, headingId, tableKey }: BlockViewProps) {
  const lines = block.endLine > block.startLine ? `${block.startLine}–${block.endLine}` : `${block.startLine}`;
  const common = { "data-block": index, "data-lines": lines };
  switch (block.type) {
    case "heading": {
      const Tag = `h${Math.min(block.level ?? 1, 6)}` as "h1";
      return (
        <Tag {...common} id={headingId ?? undefined} data-heading="">
          {body.kind === "inline" && <InlineNodes nodes={body.inlines} />}
        </Tag>
      );
    }
    case "paragraph":
      return <p {...common}>{body.kind === "inline" && <InlineNodes nodes={body.inlines} />}</p>;
    case "list-item": {
      const marker = listIndex !== null ? `${listIndex}.` : (block.level ?? 0) % 2 === 0 ? "•" : "◦";
      return (
        <div className="doc-li" style={{ marginLeft: `${(block.level ?? 0) * 1.5}rem` }}>
          {block.checked !== undefined ? (
            <input type="checkbox" checked={block.checked} readOnly tabIndex={-1} aria-label={block.checked ? "done" : "not done"} />
          ) : (
            <span className="doc-li-marker" data-marker={marker} aria-hidden="true" />
          )}
          <div {...common} className="doc-li-body">
            {body.kind === "inline" && <InlineNodes nodes={body.inlines} />}
          </div>
        </div>
      );
    }
    case "blockquote":
      return (
        <blockquote {...common}>
          {body.kind === "paras" &&
            body.paras.map((p, k) => (
              <p key={k}>
                <InlineNodes nodes={p} />
              </p>
            ))}
        </blockquote>
      );
    case "html":
      return body.kind === "html" ? <HtmlBlockView block={block} body={body} common={common} /> : null;
    case "code":
    case "frontmatter": {
      const code = (
        <div className={`doc-code doc-${block.type}`}>
          {(block.language || block.type !== "code") && (
            <div className="doc-code-label" aria-hidden="true" data-label={block.type === "code" ? block.language : "frontmatter"} />
          )}
          <pre {...common}>
            <code>{fence ? <FenceLines lines={fence} /> : body.kind === "pre" ? body.text : null}</code>
          </pre>
        </div>
      );
      if (block.type === "code" && block.language?.toLowerCase() === "mermaid") {
        return (
          <MermaidBlock source={block.content} startLine={block.startLine} endLine={block.endLine}>
            {code}
          </MermaidBlock>
        );
      }
      return code;
    }
    case "table":
      return body.kind === "table" ? (
        <div {...{ "data-lines": lines }}>
          <TableBody body={body} index={index} storageKey={tableKey} />
        </div>
      ) : null;
    case "hr":
      return <hr {...common} />;
  }
}

/** `path`: the reviewed file, to remember table column widths under (null: not remembered). */
export const Doc = memo(function Doc({ model, path = null }: { model: DocModel; path?: string | null }) {
  const fences = useMemo(() => highlightFences(model.blocks), [model]);
  const ids = useMemo(() => headingIds(model.blocks, model.bodies), [model]);
  const tableKeys = useMemo(() => {
    let n = 0;
    return model.blocks.map((b) => (b.type === "table" && path !== null ? widthsKey(path, n++) : null));
  }, [model, path]);
  return (
    <>
      {model.blocks.map((block, i) => (
        <BlockView
          key={`${block.id}:${block.startLine}`}
          block={block}
          body={model.bodies[i]!}
          index={i}
          listIndex={model.listIndex[i] ?? null}
          fence={fences[i] ?? null}
          headingId={ids[i] ?? null}
          tableKey={tableKeys[i] ?? null}
        />
      ))}
    </>
  );
});
