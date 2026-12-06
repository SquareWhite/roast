// The theme choice: the dock's button cycles System → Light → Dark, kept per
// viewer, shown as data-theme on <html>; index.html applies a saved one
// before the app runs; styles.css keys every dark rule off the same choice.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { applyTheme, isDark, loadTheme, nextTheme, saveTheme, THEME_KEY, THEME_LABEL, THEME_ORDER, type ThemeStore } from "../ui/src/lib/theme.ts";
import { faviconHref } from "../ui/src/lib/favicon.ts";

const memory = (): ThemeStore & { m: Map<string, string> } => {
  const m = new Map<string, string>();
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
};

test("the button cycles System → Light → Dark → System, each with its label", () => {
  assert.deepEqual(THEME_ORDER, ["system", "light", "dark"]);
  assert.equal(nextTheme("system"), "light");
  assert.equal(nextTheme("light"), "dark");
  assert.equal(nextTheme("dark"), "system");
  assert.deepEqual(THEME_ORDER.map((c) => THEME_LABEL[c]), ["System", "Light", "Dark"]);
});

test("the choice is kept per viewer: System by default, which keeps nothing", () => {
  const s = memory();
  assert.equal(loadTheme(s), "system");
  saveTheme("light", s);
  assert.equal(s.m.get(THEME_KEY), "light");
  assert.equal(loadTheme(s), "light");
  saveTheme("dark", s);
  assert.equal(loadTheme(s), "dark");
  saveTheme("system", s);
  assert.equal(s.m.has(THEME_KEY), false);
  assert.equal(loadTheme(s), "system");
  s.m.set(THEME_KEY, "sepia");
  assert.equal(loadTheme(s), "system", "nonsense reads as System");
});

test("storage that throws (a private window, blocked storage) just forgets", () => {
  const broken: ThemeStore = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
    removeItem: () => {
      throw new Error("blocked");
    },
  };
  assert.equal(loadTheme(broken), "system");
  assert.doesNotThrow(() => saveTheme("dark", broken));
  assert.doesNotThrow(() => saveTheme("system", broken));
  assert.equal(loadTheme(null), "system");
});

test("data-theme on <html>: light or dark when chosen, none under System", () => {
  const root = { dataset: {} as DOMStringMap };
  applyTheme("dark", root);
  assert.equal(root.dataset.theme, "dark");
  applyTheme("light", root);
  assert.equal(root.dataset.theme, "light");
  applyTheme("system", root);
  assert.equal("theme" in root.dataset, false);
});

test("dark on screen: chosen, or the system's under System", () => {
  assert.equal(isDark("dark", false), true);
  assert.equal(isDark("light", true), false);
  assert.equal(isDark("system", true), true);
  assert.equal(isDark("system", false), false);
});

test("index.html applies a saved choice before the app's script, with the same key", () => {
  const html = fs.readFileSync(new URL("../ui/index.html", import.meta.url), "utf8");
  const inline = html.indexOf(`localStorage.getItem("${THEME_KEY}")`);
  const app = html.indexOf('<script type="module"');
  assert.ok(inline > 0, "an inline script reads the saved choice");
  assert.ok(inline < app, "it runs before the app");
  assert.match(html, /dataset\.theme\s*=/);
});

test("styles.css: one dark variant for the choice and the system, Atom One's grounds", () => {
  const css = fs.readFileSync(new URL("../ui/src/styles.css", import.meta.url), "utf8");
  assert.match(css, /@custom-variant dark \{[\s\S]*\[data-theme="dark"\][\s\S]*prefers-color-scheme: dark[\s\S]*:not\(\[data-theme="light"\]\)/);
  assert.match(css, /--background: #fafafa;/);
  assert.match(css, /--background: #282c34;/);
  assert.doesNotMatch(css, /@media \(prefers-color-scheme: dark\) \{\s*:root \{/, "no dark block that ignores the choice");
});

test("the tab's icon: the fire, with a dot while drafts wait", () => {
  const plain = decodeURIComponent(faviconHref(false));
  const dot = decodeURIComponent(faviconHref(true));
  assert.ok(plain.startsWith("data:image/svg+xml,") && plain.includes("🔥") && !plain.includes("<circle"));
  assert.ok(dot.includes("🔥") && dot.includes("<circle"));
});
