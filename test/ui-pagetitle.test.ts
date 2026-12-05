import { test } from "node:test";
import assert from "node:assert/strict";
import { pageTitle } from "../ui/src/lib/pageTitle.ts";
import type { StateResponse } from "../src/shared/api.ts";

const state = (over: Partial<StateResponse>): StateResponse =>
  ({ session: "s", rev: 1, displayPath: "docs/plan.md", kind: "markdown", text: "# Overview\n", state: { version: 1, file: "plan.md", round: 1, finished: false, threads: [] }, ...over }) as StateResponse;

test("page title: the file name, or a diff's label", () => {
  assert.equal(pageTitle(null), "roast");
  assert.equal(pageTitle(state({})), "plan.md");
  assert.equal(pageTitle(state({ kind: "code", displayPath: "src/app.ts" })), "app.ts");
  assert.equal(pageTitle(state({ kind: "pdf", displayPath: "out/report.pdf" })), "report.pdf");
  assert.equal(pageTitle(state({ kind: "diff", displayPath: "", diff: { label: "feature/x: changes since main", files: [] } })), "feature/x: changes since main");
});
