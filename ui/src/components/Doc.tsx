// The rendered markdown. Written for roast; the block set follows Plannotator's
// packages/ui/components/BlockRenderer.tsx and InlineMarkdown.tsx, cut down hard.
//
// Rule: inside a `[data-block]` element, draw exactly the model's text for that
// block (docModel.ts) and no other text. Markers, numbers and labels come from
// CSS or sit outside the block element.

import { Fragment, memo, useMemo, type ReactNode } from "react";
import type { DocModel, Body } from "../lib/docModel.ts";
import { highlightFences, type Piece } from "../lib/highlight.ts";
import { safeHref, type Inline } from "../lib/inline.ts";
import type { Block } from "../lib/markdown.ts";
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
      case "link": {
        const href = safeHref(n.href);
        const external = href !== null && /^https?:/i.test(href);
        return (
          <a key={k} href={href ?? undefined} target={external ? "_blank" : undefined} rel={external ? "noopener noreferrer" : undefined}>
            <InlineNodes nodes={n.children} />
          </a>
        );
      }
    }
  });
}

function TableBody({ body, index }: { body: Extract<Body, { kind: "table" }>; index: number }) {
  const cols = Math.max(body.head.length, ...body.rows.map((r) => r.length));
  const style = (c: number) => (body.align[c] ? { textAlign: body.align[c]! } : undefined);
  return (
    <div className="doc-table-wrap">
      <table data-block={index}>
        {body.head.length > 0 && (
          <thead>
            <tr>
              {Array.from({ length: cols }, (_, c) => (
                <th key={c} style={style(c)}>
                  {body.head[c] && <InlineNodes nodes={body.head[c]!} />}
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {body.rows.map((row, r) => (
            <tr key={r}>
              {Array.from({ length: cols }, (_, c) => (
                <td key={c} style={style(c)}>
                  {row[c] && <InlineNodes nodes={row[c]!} />}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BlockView({ block, body, index, listIndex, fence }: { block: Block; body: Body; index: number; listIndex: number | null; fence: Piece[][] | null }) {
  const lines = block.endLine > block.startLine ? `${block.startLine}–${block.endLine}` : `${block.startLine}`;
  const common = { "data-block": index, "data-lines": lines };
  switch (block.type) {
    case "heading": {
      const Tag = `h${Math.min(block.level ?? 1, 6)}` as "h1";
      return <Tag {...common}>{body.kind === "inline" && <InlineNodes nodes={body.inlines} />}</Tag>;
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
          <TableBody body={body} index={index} />
        </div>
      ) : null;
    case "hr":
      return <hr {...common} />;
  }
}

export const Doc = memo(function Doc({ model }: { model: DocModel }) {
  const fences = useMemo(() => highlightFences(model.blocks), [model]);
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
        />
      ))}
    </>
  );
});
