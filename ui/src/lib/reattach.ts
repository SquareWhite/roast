// Re-attaching threads to the version of the file a new session serves, per
// kind of file. Written for roast. Text kinds use their source model
// (anchor.ts), markdown figures their figure (figures.ts); PDFs their pages' text (pages.ts, pdf.js loaded on demand);
// images have one page. Diffs: nothing here, `roast diff` does it.

import type { StateResponse } from "../../../src/shared/api.ts";
import { reanchor, type ThreadPatch } from "./anchor.ts";
import type { DocModel } from "./docModel.ts";
import { contentKey } from "./fileModel.ts";
import { reanchorFigures } from "./figures.ts";
import { reanchorPages } from "./pages.ts";

export async function reattach(s: StateResponse, textModel: () => DocModel): Promise<ThreadPatch[]> {
  if (s.kind === "diff") return []; // the server re-attaches diff threads; it refuses anchor, lost and changed from the tab
  if (s.kind === "url") return []; // an app's threads re-attach in the page, through the bridge (WebView)
  if (s.kind === "image") return reanchorPages([""], s.state.threads);
  if (s.kind === "pdf") {
    if (!s.state.threads.some((t) => t.anchor)) return [];
    try {
      const { loadPdf } = await import("./pdf.ts");
      return reanchorPages(await (await loadPdf(contentKey(s))).texts(), s.state.threads);
    } catch {
      return []; // can't read the PDF: leave every thread where it was
    }
  }
  const patches = reanchor(textModel(), s.state.threads);
  // Markdown: a thread on a figure goes to the same figure, wherever its lines went.
  return s.kind === "markdown" ? [...patches, ...reanchorFigures(s.text, s.state.threads)] : patches;
}
