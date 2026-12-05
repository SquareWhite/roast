// pdf.js, loaded only for PDF reviews (import this module with `import()`),
// with its worker bundled by Vite: no CDN. Written for roast.
//
// One document per roast session: a new session may bring a new version of
// the file. The tab's re-attach (reattach.ts) and the page view share it.

import { getDocument, GlobalWorkerOptions, TextLayer, type PDFDocumentProxy, type PDFPageProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = workerUrl;

export { TextLayer };
export type { PDFDocumentProxy, PDFPageProxy };

export interface LoadedPdf {
  doc: PDFDocumentProxy;
  /** Each page's text, its items joined, a newline after an item that ends a line. */
  texts: () => Promise<string[]>;
}

let cached: { session: string; pdf: Promise<LoadedPdf> } | null = null;

/** The reviewed PDF for this session (`GET /api/file`). */
export function loadPdf(session: string): Promise<LoadedPdf> {
  if (cached?.session === session) return cached.pdf;
  const previous = cached;
  const pdf = (async () => {
    const res = await fetch(`/api/file?session=${encodeURIComponent(session)}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`couldn't load the PDF (${res.status})`);
    const data = new Uint8Array(await res.arrayBuffer());
    const doc = await getDocument({ data }).promise;
    let texts: Promise<string[]> | null = null;
    return {
      doc,
      texts: () => (texts ??= Promise.all(Array.from({ length: doc.numPages }, (_, i) => doc.getPage(i + 1).then(pageText)))),
    };
  })();
  cached = { session, pdf };
  pdf.catch(() => {
    if (cached?.pdf === pdf) cached = null;
  });
  void previous?.pdf.then((p) => p.doc.loadingTask.destroy()).catch(() => {});
  return pdf;
}

async function pageText(page: PDFPageProxy): Promise<string> {
  const content = await page.getTextContent();
  let text = "";
  for (const item of content.items) {
    if (!("str" in item)) continue;
    text += item.str + (item.hasEOL ? "\n" : "");
  }
  return text;
}
