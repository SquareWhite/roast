// The browser tab's title: the reviewed file's name, or a diff's label. Written for roast.

import type { StateResponse } from "../../../src/shared/api.ts";

export function pageTitle(s: StateResponse | null | undefined): string {
  if (!s) return "roast";
  if (s.kind === "diff") return s.diff?.label ?? "roast";
  if (s.kind === "url") return s.displayPath || "roast";
  return s.displayPath.split(/[\\/]/).pop() || s.displayPath || "roast";
}
