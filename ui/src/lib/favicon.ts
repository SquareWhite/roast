// The tab's icon: the 🔥 (index.html sets it before the app runs), with a
// blue dot in its corner while drafts wait for Submit, so a tab in the
// background says there's something to send. Written for roast.

import { useEffect } from "react";

/** The icon as an SVG data URL: the 🔥, and the dot when `dot`. */
export function faviconHref(dot: boolean): string {
  const fire = "<text y='.9em' font-size='90'>🔥</text>";
  // Atom's blue, ringed in white so it reads on a light or a dark tab strip.
  const mark = dot ? "<circle cx='78' cy='22' r='19' fill='#4078f2' stroke='#fff' stroke-width='6'/>" : "";
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'>${fire}${mark}</svg>`)}`;
}

/** Keeps the tab's icon in step: the dot while `dot`. */
export function useFavicon(dot: boolean): void {
  useEffect(() => {
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      document.head.append(link);
    }
    link.href = faviconHref(dot);
    link.dataset.drafts = dot ? "1" : "0";
  }, [dot]);
}
