// A raw HTML block, drawn. Written for roast: Plannotator injects its
// sanitised HTML with innerHTML (packages/ui/components/Viewer.tsx); roast
// turns the sanitised fragment into React elements instead, so images and
// links go through roast's own components (ImageFigure, Link) and nothing
// the author wrote is ever handed to the page as markup.

import { createElement, Fragment, type ReactNode } from "react";
import type { HtmlBlockInfo } from "../lib/htmlBlock.ts";
import { sanitizeHtml } from "../lib/sanitize.ts";
import { ImageFigure } from "./Figure.tsx";
import { Link } from "./Link.tsx";

/** Parents whose white-space text children React refuses (and HTML ignores). */
const NO_TEXT = new Set(["table", "thead", "tbody", "tfoot", "tr", "colgroup", "ul", "ol", "dl", "picture"]);
const VOID = new Set(["br", "hr", "col", "img", "wbr"]);
const PROPS: Record<string, string> = { colspan: "colSpan", rowspan: "rowSpan", datetime: "dateTime", valign: "vAlign" };
const BOOLEAN = new Set(["open", "reversed"]);

interface Ctx {
  images: HtmlBlockInfo["images"];
  /** Next unmatched source image. */
  next: number;
  lineAt: (offset: number) => number;
  startLine: number;
  endLine: number;
}

/** The source lines of the image `src`: the next `<img>` in the source with that src, else the block's. */
function imageLines(ctx: Ctx, src: string): [number, number] {
  for (let k = ctx.next; k < ctx.images.length; k++) {
    const img = ctx.images[k]!;
    if (img.src === src) {
      ctx.next = k + 1;
      return [ctx.lineAt(img.from), ctx.lineAt(img.to - 1)];
    }
  }
  return [ctx.startLine, ctx.endLine];
}

function convert(nodes: NodeListOf<ChildNode>, parent: string, ctx: Ctx): ReactNode[] {
  const out: ReactNode[] = [];
  nodes.forEach((node, key) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent ?? "";
      if (!(NO_TEXT.has(parent) && text.trim() === "")) out.push(text);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const tag = el.localName;
    if (tag === "img") {
      const src = el.getAttribute("src");
      if (!src) return;
      const [startLine, endLine] = imageLines(ctx, src);
      out.push(
        <ImageFigure
          key={key}
          src={src}
          alt={el.getAttribute("alt") ?? ""}
          title={el.getAttribute("title") ?? undefined}
          width={el.getAttribute("width") ?? undefined}
          height={el.getAttribute("height") ?? undefined}
          startLine={startLine}
          endLine={endLine}
        />,
      );
      return;
    }
    const children = convert(el.childNodes, tag, ctx);
    if (tag === "a") {
      const href = el.getAttribute("href");
      out.push(href ? <Link key={key} href={href}>{children}</Link> : <Fragment key={key}>{children}</Fragment>);
      return;
    }
    const props: Record<string, unknown> = { key };
    for (const attr of Array.from(el.attributes)) {
      props[PROPS[attr.name] ?? attr.name] = BOOLEAN.has(attr.name) ? true : attr.value;
    }
    out.push(VOID.has(tag) ? createElement(tag, props) : createElement(tag, props, ...children));
  });
  return out;
}

/** The block's HTML, sanitised, as React elements. `lineAt`: the source line of an offset in `html`. */
export function htmlContent(html: string, info: HtmlBlockInfo, lineAt: (offset: number) => number, startLine: number, endLine: number): ReactNode[] {
  const nodes = convert(sanitizeHtml(html).childNodes, "div", { images: info.images, next: 0, lineAt, startLine, endLine });
  // White space between top-level tags draws nothing; a block of only that is empty.
  return nodes.every((n) => typeof n === "string" && n.trim() === "") ? [] : nodes;
}
