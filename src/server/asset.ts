// GET /api/asset?src=: the images a markdown doc refers to (see `shared/api.ts`).
//
// Written for roast. The response headers follow Plannotator's
// packages/shared/local-image.ts (`LOCAL_IMAGE_CSP`, nosniff, same-origin
// resource policy). Copyright (c) backnotprop and Plannotator contributors.
// Licence: MIT OR Apache-2.0. Plannotator's own route serves any image path;
// roast keeps to the doc's folder or its repository, follows no symlink out of
// them and never fetches a remote URL.

import fs from "node:fs";
import path from "node:path";

export const MAX_ASSET_BYTES = 20 * 1024 * 1024;

const TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

/**
 * Sent with every asset. An SVG opened on its own (a new tab, a frame) is a
 * document that could run script on roast's origin: `sandbox` gives it an
 * opaque origin and `default-src 'none'` no script. As an `<img>` nothing changes.
 */
export const ASSET_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:";

export interface Asset {
  /** The real path of the image file. */
  file: string;
  contentType: string;
  size: number;
}

const inside = (dir: string, p: string) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

/** The nearest folder at or above `dir` that holds a `.git` (folder, or file in a worktree), or null. */
export function repoRootOf(dir: string): string | null {
  for (let d = dir; ; ) {
    if (fs.existsSync(path.join(d, ".git"))) return d;
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

const realOrNull = (p: string): string | null => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};

/**
 * The image file `src` (as written in the doc) names, or null when it isn't
 * one roast serves: a remote or other-scheme URL, a type outside png, jpg,
 * jpeg, gif, webp and svg, a path (symlinks followed) outside the doc's folder
 * and its repository root, not a regular file, or over 20 MB.
 */
export function resolveAsset(docPath: string, src: string): Asset | null {
  // `img.png?raw=true`, `diagram.svg#layer`: the path is what comes before.
  const bare = src.trim().replace(/[?#].*$/s, "");
  if (!bare || bare.includes("\0")) return null;
  // `https://`, `data:`, `file:`, `//host/x`: never a local path roast reads.
  if (/^[a-z][a-z0-9+.-]*:/i.test(bare) && !/^[a-z]:[\\/]/i.test(bare)) return null;
  if (bare.startsWith("//") || bare.startsWith("\\\\")) return null;

  const docDir = realOrNull(path.dirname(docPath));
  if (!docDir) return null;
  const roots = [docDir];
  const repo = repoRootOf(docDir);
  if (repo && repo !== docDir) roots.push(repo);

  const candidates = [bare];
  if (bare.includes("%")) {
    try {
      const decoded = decodeURIComponent(bare);
      if (decoded !== bare && !decoded.includes("\0")) candidates.push(decoded);
    } catch {
      // not percent-encoded after all
    }
  }
  for (const candidate of candidates) {
    const resolved = path.resolve(docDir, candidate);
    const type = TYPES[path.extname(resolved).toLowerCase()];
    if (!type) continue;
    const real = realOrNull(resolved);
    if (!real) continue;
    // The real file must be an image too: `a.png` may link to `notes.txt`.
    const realType = TYPES[path.extname(real).toLowerCase()];
    if (!realType || !roots.some((root) => inside(root, real))) continue;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(real);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size > MAX_ASSET_BYTES) continue;
    return { file: real, contentType: realType, size: stat.size };
  }
  return null;
}
