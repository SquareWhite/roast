// Where you were in each reviewed file (the scroll, a PDF's zoom, an image's
// zoom and pan, a web page's scroll), kept per browser tab in sessionStorage,
// so a reload of the tab or the next `roast` puts you back. Per file: the
// absolute path `/api/health` reports, as the outbox is (tabStore.ts).
// Written for roast. Storage that's missing, full or blocked just means
// starting at the top.

let file: string | null = null;

/** useReview says which file the tab shows. */
export function setViewFile(path: string | null): void {
  file = path;
}

export function viewFile(): string | null {
  return file;
}

function store(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

const key = (what: string, path: string) => `roast:view:${location.host}:${path}:${what}`;

/** What was kept under `what` for the file shown (or `path`), or null. */
export function readView(what: string, path: string | null = file): unknown {
  if (path === null) return null;
  try {
    const raw = store()?.getItem(key(what, path));
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

export function saveView(what: string, value: unknown, path: string | null = file): void {
  if (path === null) return;
  try {
    store()?.setItem(key(what, path), JSON.stringify(value));
  } catch {
    // full or blocked: the next visit starts at the top
  }
}
