// Re-attaching threads to the version of the file a new session serves, per
// kind of file. Written for roast. Text kinds use their source model
// (anchor.ts); PDFs their pages' text (pages.ts, pdf.js loaded on demand);
// images have one page. Diffs: nothing here, `roast diff` does it.

import type { StateResponse } from "../../../src/shared/api.ts";
import { reanchor, type ThreadPatch } from "./anchor.ts";
import type { DocModel } from "./docModel.ts";
import { reanchorPages } from "./pages.ts";

export async function reattach(s: StateResponse, textModel: () => DocModel): Promise<ThreadPatch[]> {
  if (s.kind === "diff") return []; // the server re-attaches diff threads; it refuses anchor, lost and changed from the tab
  if (s.kind === "image") return reanchorPages([""], s.state.threads);
  if (s.kind === "pdf") {
    if (!s.state.threads.some((t) => t.anchor)) return [];
    try {
      const { loadPdf } = await import("./pdf.ts");
      return reanchorPages(await (await loadPdf(s.session)).texts(), s.state.threads);
    } catch {
      return []; // can't read the PDF: leave every thread where it was
    }
  }
  return reanchor(textModel(), s.state.threads);
}
