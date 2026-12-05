// A link in the rendered doc. Moved out of Doc.tsx (written for roast) so raw
// HTML blocks (HtmlContent.tsx) draw their links the same way.

import type { ReactNode } from "react";
import { linkKind } from "../lib/inline.ts";
import { decodeFragment, resolveFragment } from "../lib/slug.ts";

/** Where the last press on a link went down. */
let pressedAt: { x: number; y: number } | null = null;
const press = (e: MouseEvent) => {
  pressedAt = { x: e.clientX, y: e.clientY };
};

/**
 * True when this click ends a drag rather than a click: text got selected, or
 * the pointer moved since the press (Chrome won't start a selection inside a
 * link, but the drag still ends in a click). The user meant to select, to
 * comment, not to follow.
 */
function endsDrag(e: MouseEvent): boolean {
  const s = window.getSelection();
  if (s && !s.isCollapsed) return true;
  const from = pressedAt;
  pressedAt = null;
  return !!from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > 4;
}

/**
 * A link: only attributes and handlers around its text, never extra text.
 * In-page links scroll to their heading, web and mail links open a new tab,
 * links to other files show their target and stay put (roast serves one file).
 * Not draggable: a drag on a link's text is a selection, never a link drag.
 */
export function Link({ href, children }: { href: string; children: ReactNode }) {
  const link = linkKind(href);
  switch (link.kind) {
    case "anchor":
      return (
        <a
          href={`#${link.fragment}`}
          draggable={false}
          onMouseDown={(e) => press(e.nativeEvent)}
          onClick={(e) => {
            const drag = endsDrag(e.nativeEvent);
            if (!drag && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) return;
            e.preventDefault();
            if (!drag) goToHeading(link.fragment);
          }}
        >
          {children}
        </a>
      );
    case "external":
      return (
        <a
          href={link.href}
          target="_blank"
          rel="noopener noreferrer"
          draggable={false}
          onMouseDown={(e) => press(e.nativeEvent)}
          onClick={(e) => endsDrag(e.nativeEvent) && e.preventDefault()}
        >
          {children}
        </a>
      );
    case "file":
      return <a title={link.href}>{children}</a>;
    case "blocked":
      return <a>{children}</a>;
  }
}

/** The headings of the doc on screen, by id. */
function headingsOnPage(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("[data-heading]")];
}

/**
 * Scrolls smoothly to the heading `fragment` names, clear of the sticky
 * header, and puts the fragment in the address bar without a navigation (no
 * reload, no hashchange, nothing re-renders). Unknown fragment: nothing.
 */
function goToHeading(fragment: string): void {
  const decoded = decodeFragment(fragment);
  if (!decoded) return;
  const headings = headingsOnPage();
  const id = resolveFragment(decoded, headings.map((h) => h.id));
  const target = id === null ? undefined : headings.find((h) => h.id === id);
  if (!target) return;
  const header = document.querySelector("header");
  const covered = header && getComputedStyle(header).position === "sticky" ? header.getBoundingClientRect().height : 0;
  const top = target.getBoundingClientRect().top + window.scrollY - covered - 12;
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  window.scrollTo({ top: Math.max(0, top), behavior: still ? "auto" : "smooth" });
  const url = new URL(window.location.href);
  url.hash = id!;
  history.replaceState(history.state, "", url);
}
