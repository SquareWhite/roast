// The rendered markdown. Written for roast; the block set follows Plannotator's
// packages/ui/components/BlockRenderer.tsx and InlineMarkdown.tsx, cut down hard.
//
// Rule: inside a `[data-block]` element, draw exactly the model's text for that
// block (docModel.ts) and no other text. Markers, numbers and labels come from
// CSS or sit outside the block element.

import { Fragment, memo, useMemo, type ReactNode } from "react";
import type { DocModel, Body } from "../lib/docModel.ts";
import { highlightFences, type Piece } from "../lib/highlight.ts";
import { linkKind, walkLeaves, type Inline } from "../lib/inline.ts";
import type { Block } from "../lib/markdown.ts";
import { decodeFragment, headingIds, resolveFragment } from "../lib/slug.ts";
import { isLongCell, isShortCell, widthsKey } from "../lib/tableWidths.ts";
import { useColumnResize } from "./columnResize.ts";
import { Pieces } from "./Pieces.tsx";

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
    }
  });
}

/** Where the last press on a link went down. */
let pressedAt: { x: number; y: number } | null = null;
const press = (e: MouseEvent) => {
  pressedAt = { x: e.clientX, y: e.clientY };
};

/**
 * True when this click ends a drag rather than a click: text got selected, or
 * the pointer moved since the press (Chrome won't start a selection inside a
 * link, but the drag still ends in a click). The user meant to select, to
 * comment, not to follow.
 */
function endsDrag(e: MouseEvent): boolean {
  const s = window.getSelection();
  if (s && !s.isCollapsed) return true;
  const from = pressedAt;
  pressedAt = null;
  return !!from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > 4;
}

/**
 * A link: only attributes and handlers around its text, never extra text.
 * In-page links scroll to their heading, web and mail links open a new tab,
 * links to other files show their target and stay put (roast serves one file).
 * Not draggable: a drag on a link's text is a selection, never a link drag.
 */
function Link({ href, children }: { href: string; children: ReactNode }) {
  const link = linkKind(href);
  switch (link.kind) {
    case "anchor":
      return (
        <a
          href={`#${link.fragment}`}
          draggable={false}
          onMouseDown={(e) => press(e.nativeEvent)}
          onClick={(e) => {
            const drag = endsDrag(e.nativeEvent);
            if (!drag && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) return;
            e.preventDefault();
            if (!drag) goToHeading(link.fragment);
          }}
        >
          {children}
        </a>
      );
    case "external":
      return (
        <a
          href={link.href}
          target="_blank"
          rel="noopener noreferrer"
          draggable={false}
          onMouseDown={(e) => press(e.nativeEvent)}
          onClick={(e) => endsDrag(e.nativeEvent) && e.preventDefault()}
        >
          {children}
        </a>
      );
    case "file":
      return <a title={link.href}>{children}</a>;
    case "blocked":
      return <a>{children}</a>;
  }
}

/** The headings of the doc on screen, by id. */
function headingsOnPage(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("[data-heading]")];
}

/**
 * Scrolls smoothly to the heading `fragment` names, clear of the sticky
 * header, and puts the fragment in the address bar without a navigation (no
 * reload, no hashchange, nothing re-renders). Unknown fragment: nothing.
 */
function goToHeading(fragment: string): void {
  const decoded = decodeFragment(fragment);
  if (!decoded) return;
  const headings = headingsOnPage();
  const id = resolveFragment(decoded, headings.map((h) => h.id));
  const target = id === null ? undefined : headings.find((h) => h.id === id);
  if (!target) return;
  const header = document.querySelector("header");
  const covered = header && getComputedStyle(header).position === "sticky" ? header.getBoundingClientRect().height : 0;
  const top = target.getBoundingClientRect().top + window.scrollY - covered - 12;
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  window.scrollTo({ top: Math.max(0, top), behavior: still ? "auto" : "smooth" });
  const url = new URL(window.location.href);
  url.hash = id!;
  history.replaceState(history.state, "", url);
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

function BlockView({ block, body, index, listIndex, fence, headingId, tableKey }: BlockViewProps) {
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
    case "code":
    case "html":
    case "frontmatter":
      return (
        <div className={`doc-code doc-${block.type}`}>
          {(block.language || block.type !== "code") && (
            <div className="doc-code-label" aria-hidden="true" data-label={block.type === "code" ? block.language : block.type === "html" ? "html" : "frontmatter"} />
          )}
          <pre {...common}>
            <code>{fence ? <FenceLines lines={fence} /> : body.kind === "pre" ? body.text : null}</code>
          </pre>
        </div>
      );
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
