// A CSS selector that picks exactly one element of the page, for a web page
// anchor: the element's id, a telling attribute or class when one is unique,
// else a path of tags (with :nth-of-type) up to an ancestor that has one.
//
// Adapted from Plannotator: packages/ui/components/html-viewer/bridge-script.ts
// (uniquelySelects, isLikelyGeneratedClass, semanticSelectorFor,
// buildAnchorSelector, ANCHOR_IDENTITY_ATTRS), ported from a script string to
// TypeScript and cut down: no structural anchors.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.

const IDENTITY_ATTRS = ["data-testid", "data-test", "data-test-id", "data-cy", "data-qa", "aria-label", "name", "role", "href", "alt"];

/** Past this many levels the selector is dropped (each level runs a document-wide query). */
const MAX_DEPTH = 40;

function uniquelySelects(doc: Document, selector: string, el: Element): boolean {
  try {
    const all = doc.querySelectorAll(selector);
    return all.length === 1 && all[0] === el;
  } catch {
    return false;
  }
}

/** Class names a build tool made up (hashes, CSS modules): useless after the next build. */
export function isLikelyGeneratedClass(name: string): boolean {
  if (name.length > 36) return true;
  if (/^[a-f0-9]{8,}$/i.test(name)) return true;
  if (/[A-Za-z]+[_-][A-Za-z]*[0-9]{4,}/.test(name)) return true;
  return false;
}

const quoteAttr = (v: string) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

function semanticSelectorFor(doc: Document, el: Element): string | null {
  const tag = el.tagName.toLowerCase();
  if (el.id) {
    const byId = `#${CSS.escape(el.id)}`;
    if (uniquelySelects(doc, byId, el)) return byId;
  }
  for (const name of IDENTITY_ATTRS) {
    const value = el.getAttribute(name)?.trim();
    if (!value || value.length > 240 || value.includes("\n")) continue;
    const byAttr = `${tag}[${name}=${quoteAttr(value)}]`;
    if (uniquelySelects(doc, byAttr, el)) return byAttr;
  }
  const classes = [...el.classList].filter((c) => !isLikelyGeneratedClass(c)).slice(0, 2);
  if (classes.length) {
    const byClass = tag + classes.map((c) => `.${CSS.escape(c)}`).join("");
    if (uniquelySelects(doc, byClass, el)) return byClass;
  }
  return null;
}

/** A selector that picks `el` alone, or "" when none does (the quote is then all that finds it again). */
export function buildSelector(el: Element): string {
  const doc = el.ownerDocument;
  if (el === doc.body) return "body";
  if (el === doc.documentElement) return "html";
  const path: string[] = [];
  let current: Element | null = el;
  for (let depth = 0; current && current !== doc.body && current !== doc.documentElement; depth++) {
    if (depth >= MAX_DEPTH) return "";
    const semantic = semanticSelectorFor(doc, current);
    if (semantic) {
      path.unshift(semantic);
      return path.join(" > ");
    }
    let segment = current.tagName.toLowerCase();
    const parent: Element | null = current.parentElement;
    if (parent) {
      const same = [...parent.children].filter((c) => c.tagName === current!.tagName);
      if (same.length > 1) segment += `:nth-of-type(${same.indexOf(current) + 1})`;
    }
    path.unshift(segment);
    const candidate = path.join(" > ");
    if (uniquelySelects(doc, candidate, el)) return candidate;
    current = parent;
  }
  const fromBody = `body > ${path.join(" > ")}`;
  return uniquelySelects(doc, fromBody, el) ? fromBody : "";
}

/** The element a selector picks, or null (none, or a selector this browser can't read). */
export function selectOne(doc: Document, selector: string): Element | null {
  if (!selector) return null;
  try {
    return doc.querySelector(selector);
  } catch {
    return null;
  }
}
