// `roast url`: absolute addresses of the app itself inside what it serves
// (`http://localhost:3000/about` in a link, a stylesheet, a script), pointed
// at the proxy instead, so following them keeps you in the review. Written
// for roast: Plannotator's live proxy rewrites only redirects
// (rewriteLoopbackLocation, see frame.ts).
//
// Only exact origins count: `http:`, `ws:` or no scheme (`//host:port`),
// then a loopback host (localhost, 127.x.x.x, [::1]) and the app's port, as
// in rewriteLocation. Slashes may be JSON-escaped (`http:\/\/localhost:3000`
// inside an inline script's data). https and wss are left alone: the app
// is http, so those aren't it.
//
// Bodies stream: the rewriter holds back a few bytes across chunks, so an
// origin split between two chunks is still found. It works on latin1
// strings, byte for byte: the pattern is ASCII, so UTF-8 passes unchanged.

/** The longest match is about 40 bytes (`http:\/\/127.255.255.255:65535`); hold back more than that. */
const HOLDBACK = 64;

/** Content types whose bodies get rewritten: pages, style sheets, scripts, SVG. */
export function isRewritableType(type: string | null | undefined): boolean {
  const t = (type ?? "").toLowerCase().split(";")[0]!.trim();
  return t === "text/html" || t === "text/css" || t === "image/svg+xml" || /^(text|application)\/(x-)?(javascript|ecmascript)$/.test(t);
}

/** The pattern for the app's own origin: groups 1 the scheme (or none), 2 the slashes. */
export function selfOriginPattern(target: URL): RegExp {
  const port = target.port || "80";
  // Port 80 may be written or not; any other port must be, and end there.
  const portPart = target.port ? `:${port}(?![0-9])` : `(?::80)?(?![0-9A-Za-z.:-])`;
  const host = String.raw`(?:localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])`;
  return new RegExp(String.raw`(?<![\w:\\/.+-])((?:http|ws):)?(\\?/\\?/)${host}${portPart}`, "gi");
}

/** `text` with every absolute address of the app pointed at the proxy (`proxyHost`: e.g. `localhost:54321`). */
export function rewriteSelfUrls(text: string, target: URL, proxyHost: string): string {
  return text.replace(selfOriginPattern(target), (_m, scheme: string | undefined, slashes: string) => `${scheme ?? ""}${slashes}${proxyHost}`);
}

/** A streaming `rewriteSelfUrls` over byte chunks. */
export function createSelfUrlRewriter(target: URL, proxyHost: string): { push(chunk: Buffer): Buffer; flush(): Buffer } {
  const re = selfOriginPattern(target);
  /** Bytes not sent yet, after `skip` bytes already sent (kept so the pattern sees what comes before a match). */
  let carry = "";
  let skip = 0;
  const run = (text: string, final: boolean): Buffer => {
    // Matches that start before the hold-back line are whole (their end and the character after are here).
    const safe = final ? text.length : Math.max(skip, text.length - HOLDBACK);
    let out = "";
    let at = skip;
    re.lastIndex = skip;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (m.index >= safe) break;
      out += text.slice(at, m.index) + (m[1] ?? "") + m[2] + proxyHost;
      at = m.index + m[0].length;
    }
    const cut = Math.max(at, safe);
    out += text.slice(at, cut);
    skip = cut > 0 ? 1 : 0;
    carry = text.slice(cut - skip);
    return Buffer.from(out, "latin1");
  };
  return {
    push: (chunk) => run(carry + chunk.toString("latin1"), false),
    flush: () => run(carry, true),
  };
}
