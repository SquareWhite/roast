// The frame server's proxy (`roast url`): a throwaway local app on a free
// port behind it. Methods, bodies and cookies pass through; redirects to the
// app come back to the proxy; HTML gets the bridge and loses what would
// block the frame; WebSockets pass through (from the proxy's own origin
// only); a down app gets a page that retries; only a Host that names it.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import http from "node:http";
import net from "node:net";
import { test, type TestContext } from "node:test";
import { FRAME_BRIDGE_PATH, FRAME_PROXY_HEADER } from "../src/shared/api.ts";
import { BRIDGE_TAG, createFrameServer, DOWN_HEADER, listenFrame, rewriteLocation } from "../src/server/frame.ts";
import { parseAppUrl, urlCommand, urlStateName } from "../src/cli/url.ts";
import { request } from "./helpers.ts";

const PARENTS = ["http://127.0.0.1:41000", "http://localhost:41000"];

/** A tiny app: a page with anti-framing headers, an echo, a redirect, cookies, a WebSocket echo. */
async function startApp(t: TestContext): Promise<{ port: number; seen: http.IncomingHttpHeaders[] }> {
  const seen: http.IncomingHttpHeaders[] = [];
  const app = http.createServer((req, res) => {
    seen.push(req.headers);
    const url = new URL(req.url ?? "/", "http://app.invalid");
    if (url.pathname === "/") {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": "default-src 'self'; frame-ancestors 'none'",
        "x-frame-options": "DENY",
        "set-cookie": "session=abc; Path=/; HttpOnly",
      });
      res.end("<!doctype html><html><head><title>App</title></head><body><p>Home</p></body></html>");
      return;
    }
    if (url.pathname === "/echo") {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (c: string) => (body += c));
      req.on("end", () => {
        res.writeHead(201, { "content-type": "application/json", "content-security-policy": "default-src 'none'" });
        res.end(JSON.stringify({ method: req.method, body, cookie: req.headers.cookie ?? null, host: req.headers.host, forwarded: req.headers["x-forwarded-host"], proxied: req.headers[FRAME_PROXY_HEADER] ?? null }));
      });
      return;
    }
    if (url.pathname === "/go") {
      res.writeHead(302, { location: `http://127.0.0.1:${port}/landing?x=1` });
      res.end();
      return;
    }
    if (url.pathname === "/away") {
      res.writeHead(302, { location: "http://example.invalid/elsewhere" });
      res.end();
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("nope");
  });
  const upgraded = new Set<net.Socket>();
  app.on("upgrade", (req, socket: net.Socket) => {
    seen.push(req.headers);
    upgraded.add(socket);
    const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on("data", (d) => socket.write(d)); // echo raw bytes
  });
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  const port = (app.address() as net.AddressInfo).port;
  t.after(() => new Promise<void>((resolve) => {
    for (const s of upgraded) s.destroy();
    app.closeAllConnections();
    app.close(() => resolve());
  }));
  return { port, seen };
}

async function startProxy(t: TestContext, target: string): Promise<number> {
  const frame = createFrameServer({ parents: () => PARENTS, bridgeJs: () => "/* bridge */", target: new URL(target) });
  const port = await listenFrame(frame, target, "0");
  t.after(() => frame.close());
  return port;
}

async function freePort(): Promise<number> {
  const srv = net.createServer();
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const port = (srv.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => srv.close(() => resolve()));
  return port;
}

test("a page: the bridge goes in, the app's CSP and X-Frame-Options give way to roast's frame policy, cookies pass", async (t) => {
  const app = await startApp(t);
  const port = await startProxy(t, `http://127.0.0.1:${app.port}`);
  const res = await request(port, "GET", "/", { headers: { accept: "text/html", "accept-encoding": "gzip, br" } });
  assert.equal(res.status, 200);
  assert.equal(res.body, `<!doctype html><html><head>${BRIDGE_TAG}<title>App</title></head><body><p>Home</p></body></html>`);
  assert.equal(res.headers["content-security-policy"], `frame-ancestors ${PARENTS.join(" ")}`);
  assert.equal(res.headers["x-frame-options"], undefined);
  assert.deepEqual(res.headers["set-cookie"], ["session=abc; Path=/; HttpOnly"]);
  const upstream = app.seen.at(-1)!;
  assert.equal(upstream["accept-encoding"], "identity", "a page is asked for uncompressed");
  assert.equal(upstream.host, `127.0.0.1:${app.port}`);
  assert.equal(upstream[FRAME_PROXY_HEADER], "1");
  assert.equal((await request(port, "GET", FRAME_BRIDGE_PATH)).body, `window.__roastBridge = ${JSON.stringify({ parents: PARENTS, appPort: String(app.port) })};\n/* bridge */`);
});

test("methods, bodies and cookies pass through; non-pages keep their headers", async (t) => {
  const app = await startApp(t);
  const port = await startProxy(t, `http://127.0.0.1:${app.port}`);
  const res = await request(port, "PUT", "/echo", { body: "lanterns=120", headers: { cookie: "session=abc", "content-type": "text/plain", "accept-encoding": "gzip" } });
  assert.equal(res.status, 201);
  assert.deepEqual(res.body, { method: "PUT", body: "lanterns=120", cookie: "session=abc", host: `127.0.0.1:${app.port}`, forwarded: `127.0.0.1:${port}`, proxied: "1" });
  assert.equal(res.headers["content-security-policy"], "default-src 'none'", "only pages lose their CSP");
  assert.equal(app.seen.at(-1)!["accept-encoding"], "gzip", "assets keep their encoding");
});

test("redirects to the app come back to the proxy; others are left alone", async (t) => {
  const app = await startApp(t);
  const port = await startProxy(t, `http://localhost:${app.port}`);
  const go = await request(port, "GET", "/go", { headers: { host: `localhost:${port}` } });
  assert.equal(go.status, 302);
  assert.equal(go.headers.location, `http://localhost:${port}/landing?x=1`);
  const away = await request(port, "GET", "/away");
  assert.equal(away.headers.location, "http://example.invalid/elsewhere");
  const target = new URL("http://localhost:3000");
  assert.equal(rewriteLocation("http://127.0.0.1:3000/a#b", target, "http://localhost:4000"), "http://localhost:4000/a#b");
  assert.equal(rewriteLocation("http://localhost:30001/a", target, "http://localhost:4000"), null);
  assert.equal(rewriteLocation("/relative", target, "http://localhost:4000"), null);
});

/** Opens a WebSocket through the proxy over a raw socket; resolves with the status line and an echo of `say`. */
function wsThrough(port: number, headers: Record<string, string>, say: string): Promise<{ status: string; echo: string }> {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, "127.0.0.1");
    let got = "";
    let status = "";
    s.setEncoding("latin1");
    s.on("connect", () => {
      const lines = [`GET /hmr HTTP/1.1`, `Host: ${headers.Host ?? `127.0.0.1:${port}`}`, "Upgrade: websocket", "Connection: Upgrade", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version: 13", ...Object.entries(headers).filter(([k]) => k !== "Host").map(([k, v]) => `${k}: ${v}`)];
      s.write(lines.join("\r\n") + "\r\n\r\n");
    });
    s.on("data", (d: string) => {
      got += d;
      const end = got.indexOf("\r\n\r\n");
      if (!status && end !== -1) {
        status = got.slice(0, got.indexOf("\r\n"));
        got = got.slice(end + 4);
        if (!status.includes(" 101 ")) {
          s.destroy();
          return resolve({ status, echo: "" });
        }
        s.write(say);
      }
      if (status && got.length >= say.length) {
        s.destroy();
        resolve({ status, echo: got });
      }
    });
    s.on("error", reject);
    setTimeout(() => {
      s.destroy();
      resolve({ status, echo: got });
    }, 3000);
  });
}

test("WebSockets pass through (HMR), from the proxy's own origin or none; a foreign origin is refused", async (t) => {
  const app = await startApp(t);
  const port = await startProxy(t, `http://127.0.0.1:${app.port}`);
  const own = await wsThrough(port, { Origin: `http://localhost:${port}` }, "hello hmr");
  assert.match(own.status, /^HTTP\/1\.1 101 /);
  assert.equal(own.echo, "hello hmr");
  const upstream = app.seen.at(-1)!;
  assert.equal(upstream.origin, undefined, "no Origin goes to the app");
  assert.equal(upstream.host, `127.0.0.1:${app.port}`);
  const none = await wsThrough(port, {}, "x");
  assert.match(none.status, / 101 /);
  const foreign = await wsThrough(port, { Origin: "http://evil.example.invalid" }, "x");
  assert.match(foreign.status, / 403 /);
});

test("the app is down: a page that says so and retries; other requests a plain 502", async (t) => {
  const dead = await freePort();
  const port = await startProxy(t, `http://localhost:${dead}`);
  const page = await request(port, "GET", "/settings", { headers: { accept: "text/html" } });
  assert.equal(page.status, 502);
  assert.equal(page.headers[DOWN_HEADER], "1");
  assert.match(page.body, new RegExp(`Can't reach localhost:${dead}, retrying`));
  assert.match(page.body, /location\.reload\(\)/);
  assert.equal(page.headers["content-security-policy"], `frame-ancestors ${PARENTS.join(" ")}`);
  const asset = await request(port, "GET", "/app.js");
  assert.equal(asset.status, 502);
  assert.equal(asset.headers[DOWN_HEADER], "1");
});

test("only a Host that names the proxy; the reserved path never reaches the app", async (t) => {
  const app = await startApp(t);
  const port = await startProxy(t, `http://127.0.0.1:${app.port}`);
  const before = app.seen.length;
  assert.equal((await request(port, "GET", "/", { headers: { host: `evil.example.invalid:${port}` } })).status, 403);
  assert.equal((await request(port, "GET", "/__roast__/other")).status, 404);
  assert.equal(app.seen.length, before, "nothing reached the app");
  const ws = await wsThrough(port, { Host: "evil.example.invalid" }, "x").catch(() => ({ status: "" }));
  assert.ok(!ws.status.includes(" 101 "));
});

test("roast url takes loopback http addresses only, and names them", () => {
  for (const ok of ["http://localhost:3000", "localhost:3000/settings", "127.0.0.1:8080", "http://[::1]:5173/x?y=1", "http://127.1.2.3:9000"]) assert.doesNotThrow(() => parseAppUrl(ok), ok);
  assert.throws(() => parseAppUrl("https://localhost:3000"), /http:\/\/ addresses/);
  assert.throws(() => parseAppUrl("http://example.invalid:3000"), /only opens apps on this machine.*example\.invalid/);
  assert.throws(() => parseAppUrl("http://127.0.0.1.example.invalid"), /only opens apps on this machine/);
  assert.throws(() => parseAppUrl("http://10.0.0.5:3000"), /only opens apps on this machine/);
  assert.throws(() => parseAppUrl("http://user:pw@localhost:3000"), /user name/);
  assert.throws(() => parseAppUrl("ftp://localhost"), /http:\/\//);
  assert.equal(urlStateName(parseAppUrl("localhost:3000/x")), "localhost-3000");
  assert.equal(urlStateName(parseAppUrl("http://[::1]:5173")), "%5B%3A%3A1%5D-5173");
  assert.equal(urlStateName(parseAppUrl("http://localhost")), "localhost-80");
  assert.equal(urlCommand(parseAppUrl("localhost:3000")), "roast url http://localhost:3000");
  assert.equal(urlCommand(parseAppUrl("localhost:3000/settings?tab=2")), "roast url 'http://localhost:3000/settings?tab=2'");
});

// Tabs go at any moment (a reload, a navigation) and apps restart: none of it
// may take roast down. A crash shows up here as an uncaught error, which fails
// the test; after each one the proxy must still answer.

/** Resolves once `p` does, or fails with `what` after a while. */
function within<T>(p: Promise<T>, what: string, ms = 3000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out: ${what}`)), ms);
    p.then(
      (v) => (clearTimeout(timer), resolve(v)),
      (e) => (clearTimeout(timer), reject(e)),
    );
  });
}

const tick = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

interface Held {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  /** Resolves when the proxy drops its request to the app. */
  closed: Promise<void>;
}

/**
 * An app whose answers the test drives: every request to /held* waits in
 * line until the test answers it; anything else gets a page at once.
 * WebSockets on /hmr echo; /hmr-held never answers the handshake.
 */
async function startHeldApp(t: TestContext): Promise<{ port: number; next: () => Promise<Held>; nextSocket: () => Promise<net.Socket> }> {
  const waiting: Held[] = [];
  const wanted: ((h: Held) => void)[] = [];
  const sockets: net.Socket[] = [];
  const wantedSockets: ((s: net.Socket) => void)[] = [];
  const app = http.createServer((req, res) => {
    if (!req.url?.startsWith("/held")) {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html><head></head><body>up</body></html>");
      return;
    }
    const held: Held = { req, res, closed: new Promise((resolve) => res.on("close", () => resolve())) };
    res.on("error", () => {});
    const take = wanted.shift();
    if (take) take(held);
    else waiting.push(held);
  });
  const upgraded = new Set<net.Socket>();
  app.on("upgrade", (req, socket: net.Socket) => {
    upgraded.add(socket);
    socket.on("error", () => {});
    const take = wantedSockets.shift();
    if (take) take(socket);
    else sockets.push(socket);
    if (req.url === "/hmr-held") return;
    const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on("data", (d) => socket.write(d));
  });
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => {
    for (const s of upgraded) s.destroy();
    app.closeAllConnections();
    app.close(() => resolve());
  }));
  return {
    port: (app.address() as net.AddressInfo).port,
    next: () => within(new Promise<Held>((resolve) => (waiting.length ? resolve(waiting.shift()!) : wanted.push(resolve))), "a request at the app"),
    nextSocket: () => within(new Promise<net.Socket>((resolve) => (sockets.length ? resolve(sockets.shift()!) : wantedSockets.push(resolve))), "a WebSocket at the app"),
  };
}

/** Sends a raw request; resolves with the socket once the request is out. */
function rawSend(port: number, text: string): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, "127.0.0.1", () => {
      s.write(text);
      resolve(s);
    });
    s.on("error", () => {});
    s.once("error", reject);
  });
}

/** Resolves with what the socket gets, once it's at least `n` bytes or the socket closes. */
function firstBytes(s: net.Socket, n: number): Promise<string> {
  return new Promise((resolve) => {
    let got = "";
    const done = () => {
      s.off("data", onData);
      resolve(got);
    };
    const onData = (d: Buffer) => {
      got += d.toString("latin1");
      if (got.length >= n) done();
    };
    s.on("data", onData);
    s.once("close", done);
  });
}

/** Resolves when the other end has gone: an upgraded socket on the app's side is half-open, so it ends without closing. */
const closes = (s: net.Socket) =>
  new Promise<void>((resolve) => {
    if (s.destroyed || s.readableEnded) return resolve();
    s.once("end", () => resolve());
    s.once("close", () => resolve());
  });

async function stillServes(port: number): Promise<void> {
  const res = await request(port, "GET", "/", { headers: { accept: "text/html" } });
  assert.equal(res.status, 200, "the proxy still serves");
  assert.match(res.body, /up/);
}

for (const page of [true, false]) {
  test(`the tab gives up on ${page ? "a page" : "an asset"} before a slow app answers: the app's request goes too, roast keeps serving`, async (t) => {
    const app = await startHeldApp(t);
    const port = await startProxy(t, `http://127.0.0.1:${app.port}`);
    const s = await rawSend(port, `GET /held${page ? "" : ".json"} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${page ? "Accept: text/html\r\n" : ""}\r\n`);
    const held = await app.next();
    s.resetAndDestroy();
    await tick(); // the proxy has seen the tab go
    // The app answers anyway, late: once, piping it to the gone tab threw (ERR_STREAM_UNABLE_TO_PIPE) and took roast down.
    held.res.writeHead(200, { "content-type": page ? "text/html" : "application/json" });
    held.res.end(page ? "<html><head></head><body>late</body></html>" : "{}");
    await within(held.closed, "the proxy drops its request to the app");
    await tick();
    await stillServes(port);
  });
}

test("the tab goes mid-body: the app's request goes too, roast keeps serving", async (t) => {
  const app = await startHeldApp(t);
  const port = await startProxy(t, `http://127.0.0.1:${app.port}`);
  for (const type of ["text/html", "application/octet-stream"]) {
    const s = await rawSend(port, `GET /held HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAccept: ${type === "text/html" ? "text/html" : "*/*"}\r\n\r\n`);
    const held = await app.next();
    held.res.writeHead(200, { "content-type": type });
    held.res.write("<html><head></head><body>" + "x".repeat(1000));
    assert.match(await within(firstBytes(s, 200), "the first bytes"), /^HTTP\/1\.1 200 /);
    s.resetAndDestroy();
    await within(held.closed, "the proxy drops its request to the app");
    held.res.write("more");
    held.res.end("</body></html>");
    await tick();
    await stillServes(port);
  }
});

test("the app resets the connection mid-answer: the tab's answer is cut off, roast keeps serving", async (t) => {
  const app = await startHeldApp(t);
  const port = await startProxy(t, `http://127.0.0.1:${app.port}`);
  for (const type of ["text/html", "application/octet-stream"]) {
    const s = await rawSend(port, `GET /held HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAccept: ${type === "text/html" ? "text/html" : "*/*"}\r\n\r\n`);
    const cut = closes(s);
    const held = await app.next();
    held.res.writeHead(200, { "content-type": type, "content-length": "100000" });
    held.res.write("<html><head></head><body>" + "x".repeat(4000));
    await within(firstBytes(s, 200), "the first bytes");
    held.req.socket.resetAndDestroy();
    await within(cut, "the tab's connection is cut");
    await stillServes(port);
  }
});

test("the tab goes while sending a body: the app's request goes too, roast keeps serving", async (t) => {
  const app = await startHeldApp(t);
  const port = await startProxy(t, `http://127.0.0.1:${app.port}`);
  const s = await rawSend(port, `POST /held HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: text/plain\r\nContent-Length: 100000\r\n\r\nsome of it`);
  const held = await app.next();
  held.req.resume();
  s.resetAndDestroy();
  await within(held.closed, "the proxy drops its request to the app");
  await stillServes(port);
});

test("a WebSocket tab drops (open, mid-handshake, or refused): the app's side closes, roast keeps serving", async (t) => {
  const app = await startHeldApp(t);
  const port = await startProxy(t, `http://127.0.0.1:${app.port}`);
  const upgrade = (p: string, extra = "") =>
    `GET ${p} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n${extra}\r\n`;

  // Open, then the tab resets it.
  const open = await rawSend(port, upgrade("/hmr"));
  const appSide = await app.nextSocket();
  const appClosed = closes(appSide);
  assert.match(await within(firstBytes(open, 12), "the handshake"), /^HTTP\/1\.1 101 /);
  open.resetAndDestroy();
  await within(appClosed, "the app's WebSocket closes");

  // The app hasn't answered the handshake yet.
  const early = await rawSend(port, upgrade("/hmr-held"));
  const heldSide = await app.nextSocket();
  const heldClosed = closes(heldSide);
  early.resetAndDestroy();
  await within(heldClosed, "the app's half-open WebSocket closes");

  // Refused (a foreign origin), and the tab is already gone.
  const foreign = await rawSend(port, upgrade("/hmr", "Origin: http://evil.example.invalid\r\n"));
  foreign.resetAndDestroy();
  await tick();

  await stillServes(port);
  const again = await wsThrough(port, {}, "still here");
  assert.equal(again.echo, "still here");
});
