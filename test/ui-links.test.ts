import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDocModel } from "../ui/src/lib/docModel.ts";
import { linkKind } from "../ui/src/lib/inline.ts";
import { decodeFragment, headingIds, resolveFragment, slugify } from "../ui/src/lib/slug.ts";

const idsOf = (md: string) => {
  const m = buildDocModel(md);
  return headingIds(m.blocks, m.bodies).filter((id) => id !== null);
};

test("slugify follows GitHub: lowercase, punctuation dropped, each space a dash", () => {
  assert.equal(slugify("Rollout"), "rollout");
  assert.equal(slugify("Rollout plan"), "rollout-plan");
  assert.equal(slugify("3. Rollout & risks"), "3-rollout--risks");
  assert.equal(slugify("CI / CD"), "ci--cd");
  assert.equal(slugify("What's next?"), "whats-next");
  assert.equal(slugify("snake_case and kebab-case"), "snake_case-and-kebab-case");
  assert.equal(slugify("Café résumé"), "café-résumé");
  assert.equal(slugify("  Padded  "), "padded");
  assert.equal(slugify("***"), "");
});

test("heading ids come from the rendered text: code spans, emphasis and link labels lose their markers", () => {
  assert.deepEqual(idsOf("# The `roast` CLI\n\n## **Bold** and _soft_\n\n## See [the docs](https://example.invalid)\n\n## Escaped \\*stars\\*"), [
    "the-roast-cli",
    "bold-and-soft",
    "see-the-docs",
    "escaped-stars",
  ]);
});

test("duplicate headings get -1, -2 like GitHub, skipping a suffix a heading already took", () => {
  assert.deepEqual(idsOf("# Notes\n\n## Notes\n\n### Notes"), ["notes", "notes-1", "notes-2"]);
  assert.deepEqual(idsOf("# A\n\n# A-1\n\n# A"), ["a", "a-1", "a-2"]);
});

test("only headings get ids, and a heading with no letters or digits gets none", () => {
  const m = buildDocModel("# Intro\n\nIntro\n\n# !!!\n\n- Intro");
  assert.deepEqual(headingIds(m.blocks, m.bodies), ["intro", null, null, null]);
});

test("ids leave the rendered text alone", () => {
  const md = "# The `roast` CLI\n\nBody text.";
  assert.equal(buildDocModel(md).text, "The roast CLIBody text.");
});

test("a fragment resolves to its heading: exact, decoded, or loosely (case, dash runs)", () => {
  const ids = ["rollout", "ci--cd", "café", null];
  assert.equal(resolveFragment("rollout", ids), "rollout");
  assert.equal(resolveFragment("Rollout", ids), "rollout");
  assert.equal(resolveFragment("ci-cd", ids), "ci--cd");
  assert.equal(resolveFragment(decodeFragment("#caf%C3%A9")!, ids), "café");
  assert.equal(resolveFragment("nowhere", ids), null);
  assert.equal(resolveFragment("-", ids), null);
  assert.equal(decodeFragment("#"), null);
  assert.equal(decodeFragment("#bad%E0"), "bad%E0");
});

test("links classify by what the tab does with them", () => {
  assert.deepEqual(linkKind("#rollout"), { kind: "anchor", fragment: "rollout" });
  assert.deepEqual(linkKind(" #rollout "), { kind: "anchor", fragment: "rollout" });
  assert.deepEqual(linkKind("https://example.invalid/a"), { kind: "external", href: "https://example.invalid/a" });
  assert.deepEqual(linkKind("HTTP://example.invalid"), { kind: "external", href: "HTTP://example.invalid" });
  assert.deepEqual(linkKind("mailto:someone@example.invalid"), { kind: "external", href: "mailto:someone@example.invalid" });
  assert.deepEqual(linkKind("./plan.md"), { kind: "file", href: "./plan.md" });
  assert.deepEqual(linkKind("../docs/a.md#setup"), { kind: "file", href: "../docs/a.md#setup" });
  assert.deepEqual(linkKind("/etc/notes.md"), { kind: "file", href: "/etc/notes.md" });
  assert.deepEqual(linkKind("plan.md"), { kind: "file", href: "plan.md" });
  assert.deepEqual(linkKind("javascript:alert(1)"), { kind: "blocked" });
  assert.deepEqual(linkKind("data:text/html,x"), { kind: "blocked" });
  assert.deepEqual(linkKind("//example.invalid/x"), { kind: "blocked" });
});
