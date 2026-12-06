// The frame server (see `FrameInfo` in src/shared/api.ts): a second
// 127.0.0.1 port that serves the page the tab shows rendered in an iframe,
// on an origin of its own, so the page's scripts can't reach roast's API.
// Two modes:
//
// - files: an HTML file's folder, or its repository: inside that root only,
//   no `..`, no symlink out, no dot-folders (.git, .env, .roast);
// - proxy (`roast url`): a reverse proxy to a local app, WebSockets (HMR)
//   included. A down app gets a page that says so and retries.
//
// Both answer only to a Host that names them, serve the bridge script under
// /__roast__/, and add it to every HTML page. HTML pages carry a
// frame-ancestors policy naming roast's tab, and lose any CSP or
// X-Frame-Options that would block the frame or the bridge.
//
// The proxy is adapted from Plannotator: packages/shared/live-proxy-node.ts
// (the node:http transport: streaming injection, the WebSocket handshake
// replayed over a raw socket, hop-by-hop headers) and
// packages/shared/live-proxy-core.ts (isAllowedProxyHost, the WebSocket Origin
// gate, rewriteLoopbackLocation, isDocumentIntentRequest,
// applyHtmlFramingHeaders), cut down: no tokens, port registry or Bun
// transport. Copyright (c) backnotprop and Plannotator contributors.
// Licence: MIT OR Apache-2.0. The file mode and the down page are roast's own.

import fs from "node:fs";
import http, { type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import net, { type Socket } from "node:net";
import path from "node:path";
import { pipeline, Transform } from "node:stream";
import { FRAME_BRIDGE_PATH, FRAME_PROXY_HEADER, FRAME_RESERVED_PREFIX } from "../shared/api.ts";
import { candidatePorts, parseEnvPort } from "./port.ts";
import { createHtmlInjector } from "./htmlInject.ts";
import { createSelfUrlRewriter, isRewritableType, rewriteSelfUrls } from "./selfUrls.ts";
import { contentTypeFor } from "./static.ts";

export const BRIDGE_TAG = `<script src="${FRAME_BRIDGE_PATH}"></script>`;
/** Largest file the file mode serves. */
export const MAX_FRAME_FILE_BYTES = 50 * 1024 * 1024;
/** Header on the page the proxy answers with while the app is down. */
export const DOWN_HEADER = "x-roast-down";

export interface FrameServerOptions {
  /**
   * The origins that may frame these pages: roast's tab, both spellings.
   * Read on every request (roast's port is known only once it listens).
   */
  parents: () => string[];
  /** The bridge script, ready to serve. */
  bridgeJs: () => string;
  /** File mode: serve files under this folder (a real path). */
  root?: string;
  /** File mode: called with each file served (live reload watches them). */
  onServe?: (file: string) => void;
  /** Proxy mode: the app, e.g. http://localhost:3000. Loopback, http only. */
  target?: URL;
}

export interface FrameServer {
  server: http.Server;
  /** The port it listens on (0 before it does). */
  port(): number;
  close(): Promise<void>;
}

/** RFC 7230 hop-by-hop headers, stripped both ways. (Plannotator's HOP_BY_HOP_HEADERS.) */
const HOP_BY_HOP = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"];

const first = (v: string | string[] | undefined): string | null => (v === undefined ? null : Array.isArray(v) ? (v[0] ?? null) : v);

/** True when the Host header names this server on loopback. (Plannotator's isAllowedProxyHost.) */
export function isAllowedFrameHost(host: string | null | undefined, port: number): boolean {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`;
}

/** True when an Origin header names this server itself. */
function isOwnOrigin(origin: string, port: number): boolean {
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}` || origin === `http://[::1]:${port}`;
}

/** A host name that is this machine: localhost, ::1, or a literal 127.x.x.x. (Plannotator's isLoopbackHostname.) */
export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host === "::1" || host === "[::1]") return true;
  const octets = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  return !!octets && Number(octets[1]) <= 255 && Number(octets[2]) <= 255 && Number(octets[3]) <= 255;
}

/**
 * An absolute redirect to the app, pointed back at the proxy; null leaves the
 * Location as it is. Matched by loopback host and the app's port, so
 * 127.0.0.1:3000 counts for localhost:3000 and localhost:30001 doesn't.
 * (Plannotator's rewriteLoopbackLocation.)
 */
export function rewriteLocation(location: string, target: URL, proxyOrigin: string): string | null {
  if (!/^http:\/\//i.test(location)) return null;
  let at: URL;
  try {
    at = new URL(location);
  } catch {
    return null;
  }
  if (!isLoopbackHostname(at.hostname)) return null;
  if ((at.port || "80") !== (target.port || "80")) return null;
  return proxyOrigin + at.pathname + at.search + at.hash;
}

/** A request for a page (not an asset): its HTML must arrive uncompressed so the bridge can go in. */
function wantsDocument(headers: IncomingHttpHeaders): boolean {
  const dest = first(headers["sec-fetch-dest"]);
  if (dest === "document" || dest === "iframe" || dest === "frame") return true;
  return (first(headers.accept) ?? "").includes("text/html");
}

/** A request for a style sheet, a script or an SVG: the app's own absolute addresses in it get pointed at the proxy, so it must arrive uncompressed. */
function wantsRewritable(headers: IncomingHttpHeaders, pathname: string): boolean {
  const dest = first(headers["sec-fetch-dest"]);
  if (dest) return ["style", "script", "worker", "sharedworker", "serviceworker", "image"].includes(dest) && (dest !== "image" || /\.svg$/i.test(pathname));
  return /\.(css|m?js|svg)$/i.test(pathname) || (first(headers.accept) ?? "").includes("text/css");
}

const isHtml = (type: string | null | undefined) => (type ?? "").toLowerCase().includes("text/html");

/** The policy every HTML page goes out with: only roast's tab may frame it. */
const frameAncestors = (parents: string[]) => `frame-ancestors ${parents.join(" ")}`;

/** Drops what would stop the page loading in the tab's frame, or the bridge running. (Plannotator's applyHtmlFramingHeaders.) */
function framingHeaders(headers: Record<string, string | string[]>, parents: string[]): void {
  delete headers["x-frame-options"];
  delete headers["content-security-policy"];
  delete headers["content-security-policy-report-only"];
  headers["content-security-policy"] = frameAncestors(parents);
}

function copyHeaders(headers: IncomingHttpHeaders): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || HOP_BY_HOP.includes(name)) continue;
    out[name] = value;
  }
  return out;
}

function sendText(res: http.ServerResponse, status: number, text: string): void {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "content-length": Buffer.byteLength(text), "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(text);
}

/** Injects the bridge into a whole HTML page. */
export function injectBridge(html: Buffer): Buffer {
  const injector = createHtmlInjector(BRIDGE_TAG);
  const parts = [...injector.push(html), ...injector.flush()];
  return Buffer.concat(parts.map((p) => Buffer.from(p)));
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * The page the proxy answers with while the app is down: says so, and
 * reloads itself once the app answers again. Its fetches go through the
 * proxy, which marks its own refusals with `x-roast-down`.
 */
export function downPage(target: URL): string {
  const where = escapeHtml(target.host);
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Can't reach ${where}</title>
<style>
body { font: 14px/1.5 system-ui, sans-serif; color: #555; display: flex; align-items: center; justify-content: center; min-height: 90vh; margin: 0; background: #fafafa; }
main { text-align: center; max-width: 36rem; padding: 0 1rem; }
h1 { font-size: 16px; color: #222; margin: 0 0 .25rem; }
@media (prefers-color-scheme: dark) { body { background: #1c1c1c; color: #aaa; } h1 { color: #eee; } }
</style></head>
<body><main data-roast-down>
<h1>Can't reach ${where}, retrying…</h1>
<p>Start the app (or check its port), and this page loads by itself.</p>
</main>
<script>
setInterval(async () => {
  try {
    const r = await fetch(location.href, { cache: "no-store", headers: { accept: "text/html" } });
    if (!r.headers.get("${DOWN_HEADER}")) location.reload();
  } catch {}
}, 1500);
</script>
</body></html>
`;
}

const inside = (dir: string, p: string) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

/**
 * The file a request path names under `root`, or null: outside the root
 * (`..`, or a symlink out of it), through a dot-folder or dot-file, not a
 * regular file, or over the size limit. A folder serves its index.html.
 */
export function resolveFramePath(root: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return null;
  const segments = decoded.split("/").filter(Boolean);
  if (segments.some((s) => s === ".." || s.startsWith("."))) return null;
  let file = path.resolve(root, ...segments);
  if (!inside(root, file)) return null;
  let real: string;
  try {
    real = fs.realpathSync(file);
    if (fs.statSync(real).isDirectory()) {
      file = path.join(real, "index.html");
      real = fs.realpathSync(file);
    }
  } catch {
    return null;
  }
  if (!inside(root, real)) return null;
  let stat: fs.Stats;
  try {
    stat = fs.statSync(real);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size > MAX_FRAME_FILE_BYTES) return null;
  return real;
}

/**
 * Where an HTML file is served from: its repository's root when it's in one
 * (so a page can load `../assets/app.css`), else its own folder. Real paths.
 */
export function frameRootFor(file: string, repoRootOf: (dir: string) => string | null): { root: string; path: string } {
  const real = fs.realpathSync(file);
  const dir = path.dirname(real);
  const root = repoRootOf(dir) ?? dir;
  const rel = path.relative(root, real).split(path.sep).map(encodeURIComponent).join("/");
  return { root, path: `/${rel}` };
}

/**
 * Streams the app's answer (through `via`, if any) to the tab. A tab that's
 * gone already, or goes mid-way, drops the app's request instead; an app
 * that cuts off mid-way cuts the tab off too. Never throws, unlike
 * pipeline() on a stream that's already destroyed.
 */
function pipeToClient(upstream: http.ClientRequest, up: IncomingMessage, res: http.ServerResponse, via?: Transform): void {
  const drop = () => {
    up.resume();
    upstream.destroy();
    via?.destroy();
    res.destroy();
  };
  if (res.destroyed || res.writableEnded || up.destroyed) return drop();
  const done = (err: NodeJS.ErrnoException | null) => {
    if (err) drop();
  };
  try {
    if (via) pipeline(up, via, res, done);
    else pipeline(up, res, done);
  } catch {
    drop();
  }
}

export function createFrameServer(opts: FrameServerOptions): FrameServer {
  /** Live WebSocket pairs, destroyed on close. */
  const sockets = new Set<Socket>();
  const target = opts.target;

  const serveBridge = (req: IncomingMessage, res: http.ServerResponse) => {
    // Proxy mode: the app's port, so the bridge can point the app's own absolute addresses (fetch, links, WebSockets…) here.
    const config = target ? { parents: opts.parents(), appPort: target.port || "80" } : { parents: opts.parents() };
    const body = `window.__roastBridge = ${JSON.stringify(config)};\n${opts.bridgeJs()}`;
    res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "content-length": Buffer.byteLength(body), "cache-control": "no-store", "x-content-type-options": "nosniff" });
    res.end(req.method === "HEAD" ? undefined : body);
  };

  const serveFile = (req: IncomingMessage, res: http.ServerResponse, url: URL, root: string) => {
    if (req.method !== "GET" && req.method !== "HEAD") return sendText(res, 405, "method not allowed\n");
    const file = resolveFramePath(root, url.pathname);
    if (!file) return sendText(res, 404, "not found\n");
    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(file);
    } catch {
      return sendText(res, 404, "not found\n");
    }
    opts.onServe?.(file);
    const type = contentTypeFor(file);
    const headers: Record<string, string | number> = { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" };
    if (isHtml(type)) {
      bytes = injectBridge(bytes);
      headers["content-security-policy"] = frameAncestors(opts.parents());
    }
    headers["content-length"] = bytes.length;
    res.writeHead(200, headers);
    res.end(req.method === "HEAD" ? undefined : bytes);
  };

  const proxy = (req: IncomingMessage, res: http.ServerResponse, url: URL, host: string, to: URL) => {
    const headers = copyHeaders(req.headers);
    headers.host = to.host;
    headers["x-forwarded-host"] = host;
    headers["x-forwarded-proto"] = "http";
    headers[FRAME_PROXY_HEADER] = "1";
    const doc = wantsDocument(req.headers);
    // Pages must arrive decodable for the bridge; pages, style sheets and scripts for the app's own addresses in them to point here. Other assets keep their encoding.
    if (doc || wantsRewritable(req.headers, url.pathname)) headers["accept-encoding"] = "identity";
    // Either side can go at any moment: the tab reloads or navigates (the browser drops the request), the app restarts. Neither may take roast down.
    const clientGone = () => res.destroyed || res.writableEnded;
    const upstream = http.request(
      { host: to.hostname.replace(/^\[|\]$/g, ""), port: Number(to.port || 80), method: req.method, path: url.pathname + url.search, headers },
      (up) => {
        up.on("error", () => {}); // a reset mid-body: pipeToClient cuts the tab off
        if (clientGone()) {
          // The tab gave up before the app answered: drop the answer.
          up.resume();
          upstream.destroy();
          return;
        }
        const out = copyHeaders(up.headers);
        const location = first(up.headers.location);
        if (location) {
          const moved = rewriteLocation(location, to, `http://${host}`);
          if (moved !== null) out.location = moved;
        }
        for (const name of ["link", "refresh", "content-location"]) {
          const v = out[name];
          if (typeof v === "string") out[name] = rewriteSelfUrls(v, to, host);
        }
        const type = first(up.headers["content-type"]);
        const html = isHtml(type);
        if (html) framingHeaders(out, opts.parents());
        const rewritable = isRewritableType(type) && !out["content-encoding"];
        if (rewritable) delete out["content-length"];
        try {
          res.writeHead(up.statusCode ?? 502, out);
        } catch {
          // A header Node won't send on: the app's answer can't go through as it is.
          up.resume();
          upstream.destroy();
          if (!res.headersSent && !clientGone()) sendText(res, 502, "the app answered with headers roast can't pass on\n");
          return;
        }
        if (!rewritable) {
          // Compressed despite asking for none: it shows as it is (an HTML page without the bridge).
          pipeToClient(upstream, up, res);
          return;
        }
        // The app's own absolute addresses point at the proxy; a page gets the bridge too.
        const self = createSelfUrlRewriter(to, host);
        const injector = html ? createHtmlInjector(BRIDGE_TAG) : null;
        const pass = (b: Buffer): Uint8Array[] => (injector ? injector.push(b) : [b]);
        const rewrite = new Transform({
          transform(chunk: Buffer, _enc, done) {
            try {
              for (const part of pass(self.push(chunk))) if (part.length) this.push(Buffer.from(part));
              done();
            } catch (err) {
              done(err as Error);
            }
          },
          flush(done) {
            try {
              for (const part of pass(self.flush())) if (part.length) this.push(Buffer.from(part));
              if (injector) for (const part of injector.flush()) if (part.length) this.push(Buffer.from(part));
              done();
            } catch (err) {
              done(err as Error);
            }
          },
        });
        pipeToClient(upstream, up, res, rewrite);
      },
    );
    // The tab dropped the request before it was answered in full: drop the app's request too.
    res.on("close", () => {
      if (!res.writableFinished) upstream.destroy();
    });
    upstream.on("error", () => {
      if (clientGone()) return;
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (doc && (req.method === "GET" || req.method === "HEAD")) {
        const page = downPage(to);
        res.writeHead(502, {
          "content-type": "text/html; charset=utf-8",
          "content-length": Buffer.byteLength(page),
          "cache-control": "no-store",
          "content-security-policy": frameAncestors(opts.parents()),
          [DOWN_HEADER]: "1",
        });
        res.end(req.method === "HEAD" ? undefined : page);
        return;
      }
      res.writeHead(502, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", [DOWN_HEADER]: "1" });
      res.end(`can't reach ${to.host}\n`);
    });
    if (req.method === "GET" || req.method === "HEAD") {
      upstream.end();
      req.resume();
    } else if (req.destroyed) upstream.destroy();
    else {
      // Not pipeline(): an app that fails must not take the tab's request (and so the 502) down with it.
      req.on("error", () => upstream.destroy());
      req.pipe(upstream);
    }
  };

  const port = (): number => {
    const address = server.address();
    return typeof address === "object" && address ? address.port : 0;
  };

  const handle = (req: IncomingMessage, res: http.ServerResponse) => {
    // Host first, before any URL parsing or upstream contact (DNS rebinding).
    const host = first(req.headers.host);
    if (!isAllowedFrameHost(host, port())) return sendText(res, 403, "wrong host\n");
    let url: URL;
    try {
      url = new URL(req.url ?? "/", `http://${host}`);
    } catch {
      return sendText(res, 400, "bad URL\n");
    }
    if (url.pathname.startsWith(FRAME_RESERVED_PREFIX)) {
      if (url.pathname === FRAME_BRIDGE_PATH && (req.method === "GET" || req.method === "HEAD")) return serveBridge(req, res);
      return sendText(res, 404, "not found\n");
    }
    if (target) return proxy(req, res, url, host!, target);
    if (opts.root) return serveFile(req, res, url, opts.root);
    sendText(res, 404, "not found\n");
  };

  const server = http.createServer((req, res) => {
    // One bad request mustn't take the review down with it.
    try {
      handle(req, res);
    } catch {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) res.destroy();
      else sendText(res, 500, "internal error\n");
    }
  });
  // Long-lived responses (server-sent events) must not time out.
  server.requestTimeout = 0;

  // WebSockets (HMR): Host, then Origin, both before the app is contacted; then
  // the client's own handshake is replayed to the app over a raw socket and
  // the two sockets are piped. (Plannotator's live-proxy-node.ts.)
  server.on("upgrade", (req: IncomingMessage, socket: Socket, head: Buffer) => {
    // Node drops its own error listener from an upgraded socket: a tab that goes (ECONNRESET, EPIPE) must not crash roast.
    socket.on("error", () => socket.destroy());
    const refuse = (status: string) => {
      if (socket.destroyed || !socket.writable) return void socket.destroy();
      try {
        // Upgraded sockets are half-open: close it once the answer is out.
        socket.end(`HTTP/1.1 ${status}\r\nContent-Type: text/plain\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`, () => socket.destroy());
      } catch {
        socket.destroy();
      }
    };
    const host = first(req.headers.host);
    if (!target || !isAllowedFrameHost(host, port())) return refuse("403 Forbidden");
    let url: URL;
    try {
      url = new URL(req.url ?? "/", `http://${host}`);
    } catch {
      return refuse("403 Forbidden");
    }
    if (url.pathname.startsWith(FRAME_RESERVED_PREFIX)) return refuse("404 Not Found");
    // A browser page elsewhere mustn't reach the app through us looking like a non-browser client.
    const origin = first(req.headers.origin);
    if (origin !== null && !isOwnOrigin(origin, port())) return refuse("403 Forbidden");

    let handshake = `GET ${url.pathname + url.search} HTTP/1.1\r\n`;
    for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i]!;
      const lower = name.toLowerCase();
      if (lower === "host") handshake += `Host: ${target.host}\r\n`;
      else if (lower !== "origin" && lower !== FRAME_PROXY_HEADER) handshake += `${name}: ${req.rawHeaders[i + 1]}\r\n`;
    }
    handshake += `${FRAME_PROXY_HEADER}: 1\r\n\r\n`;

    // The tab went while we checked: don't open a connection to the app nobody will close.
    if (socket.destroyed) return;
    const up = net.connect(Number(target.port || 80), target.hostname.replace(/^\[|\]$/g, ""));
    sockets.add(socket);
    sockets.add(up);
    let established = false;
    let refused = false;
    const teardown = () => {
      sockets.delete(socket);
      sockets.delete(up);
      if (!refused) socket.destroy(); // a refusal closes the socket itself, once it's out
      up.destroy();
    };
    up.on("connect", () => up.write(handshake));
    let received = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      const end = received.indexOf("\r\n\r\n");
      if (end === -1) {
        if (received.length > 64 * 1024) teardown();
        return;
      }
      up.off("data", onData);
      const status = received.subarray(0, received.indexOf("\r\n")).toString("latin1");
      if (!/^HTTP\/1\.1 101 /i.test(status)) {
        // The app said no: pass its answer on, then close.
        refused = true;
        socket.end(received, () => socket.destroy());
        return teardown();
      }
      socket.write(received);
      established = true;
      if (head.length) up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    };
    up.on("data", onData);
    up.on("close", teardown);
    up.on("error", () => {
      if (!established && !refused) {
        refused = true;
        refuse("502 Bad Gateway");
      }
      teardown();
    });
    socket.on("close", teardown);
    socket.on("error", teardown);
  });

  return {
    server,
    port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        sockets.clear();
        if (!server.listening) return resolve();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

/**
 * Listens on 127.0.0.1: a port derived from `key` (so a page's storage and
 * cookies stay on one origin from round to round), else any free one. With
 * ROAST_PORT set (tests pick their own ports), any free one.
 */
export async function listenFrame(frame: FrameServer, key: string, envPort = process.env.ROAST_PORT): Promise<number> {
  const ports = parseEnvPort(envPort) !== undefined ? [] : candidatePorts(`${key}\0frame`, undefined);
  for (const p of [...ports, 0]) {
    const ok = await new Promise<boolean>((resolve, reject) => {
      const onError = (err: NodeJS.ErrnoException) => {
        frame.server.off("listening", onListening);
        if (err.code === "EADDRINUSE" || err.code === "EACCES") resolve(false);
        else reject(err);
      };
      const onListening = () => {
        frame.server.off("error", onError);
        resolve(true);
      };
      frame.server.once("error", onError);
      frame.server.once("listening", onListening);
      frame.server.listen({ port: p, host: "127.0.0.1", exclusive: true });
    });
    if (ok) return frame.port();
  }
  throw new Error("no free port for the frame server");
}
