// Serves the built tab (`dist/ui/`), or a placeholder page when it isn't built.

import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".wasm": "application/wasm",
  ".avif": "image/avif",
  ".otf": "font/otf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".csv": "text/csv; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".pdf": "application/pdf",
};

export function contentTypeFor(file: string): string {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}

/**
 * The folder holding the built tab: `ROAST_UI_DIR` if set, else next to the
 * running script (`dist/cli.js` → `dist/ui`, `src/...` → `../../dist/ui`).
 * Returns null when no built tab is found.
 */
export function resolveUiDir(env = process.env, moduleUrl = import.meta.url): string | null {
  if (env.ROAST_UI_DIR) return path.resolve(env.ROAST_UI_DIR);
  const here = path.dirname(fileURLToPath(moduleUrl));
  for (const candidate of [path.join(here, "ui"), path.join(here, "..", "..", "dist", "ui")]) {
    if (fs.existsSync(path.join(candidate, "index.html"))) return candidate;
  }
  return null;
}

export const PLACEHOLDER_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>roast</title></head>
<body style="font-family: system-ui, sans-serif; max-width: 36rem; margin: 4rem auto; padding: 0 1rem; line-height: 1.5">
<h1>roast</h1>
<p>The review tab isn't built yet. Run <code>npm run build:ui</code> in the roast folder, then reload this page.</p>
</body>
</html>
`;

/** Serves a GET/HEAD for a non-API path. */
export function serveStatic(uiDir: string | null, pathname: string, req: http.IncomingMessage, res: http.ServerResponse): void {
  const head = req.method === "HEAD";
  const send = (status: number, type: string, body: string | Buffer) => {
    res.writeHead(status, {
      "content-type": type,
      "content-length": Buffer.byteLength(body),
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
    });
    res.end(head ? undefined : body);
  };

  const indexPath = uiDir ? path.join(uiDir, "index.html") : null;
  if (pathname === "/" || pathname === "/index.html") {
    if (indexPath && fs.existsSync(indexPath)) send(200, CONTENT_TYPES[".html"]!, fs.readFileSync(indexPath));
    else send(200, CONTENT_TYPES[".html"]!, PLACEHOLDER_HTML);
    return;
  }
  if (!uiDir) {
    send(404, "text/plain; charset=utf-8", "not found\n");
    return;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    send(400, "text/plain; charset=utf-8", "bad path\n");
    return;
  }
  const root = path.resolve(uiDir);
  const file = path.resolve(root, "." + decoded);
  if (decoded.includes("\0") || !file.startsWith(root + path.sep)) {
    send(404, "text/plain; charset=utf-8", "not found\n");
    return;
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    send(404, "text/plain; charset=utf-8", "not found\n");
    return;
  }
  if (!stat.isFile()) {
    send(404, "text/plain; charset=utf-8", "not found\n");
    return;
  }
  send(200, contentTypeFor(file), fs.readFileSync(file));
}
