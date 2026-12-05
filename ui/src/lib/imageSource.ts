// Where an image in a markdown doc comes from, and so how the tab loads it.
// Written for roast (Plannotator resolves images through its own
// `ImageResolverContext`; roast's rules are simpler and privacy-first).
//
// - local: a path next to the doc; the server serves it (`GET /api/asset`).
// - remote: http(s); never loaded until the user asks (it tells the host you're reading).
// - data: an inline `data:image/…` picture; loads nothing from anywhere.
// - blocked: any other scheme (`javascript:`, `file:`, `blob:` …); never loaded.

export type ImageSource =
  | { kind: "local"; url: string }
  | { kind: "remote"; url: string; host: string }
  | { kind: "data"; url: string }
  | { kind: "blocked" };

const DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp|svg\+xml|avif|bmp)[;,]/i;

export function imageSource(src: string): ImageSource {
  const s = src.trim();
  if (!s) return { kind: "blocked" };
  if (/^https?:\/\//i.test(s) || s.startsWith("//")) {
    try {
      const url = new URL(s.startsWith("//") ? `https:${s}` : s);
      return { kind: "remote", url: url.href, host: url.host };
    } catch {
      return { kind: "blocked" };
    }
  }
  if (/^data:/i.test(s)) return DATA_IMAGE.test(s) ? { kind: "data", url: s } : { kind: "blocked" };
  // A Windows drive (`C:\…`) is a path; any other `scheme:` is not.
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[a-z]:[\\/]/i.test(s)) return { kind: "blocked" };
  return { kind: "local", url: `/api/asset?src=${encodeURIComponent(s)}` };
}
