// `roast url`: the app's own absolute addresses point at the proxy, in what
// the proxy serves (pages, style sheets, scripts, a few headers) and in what
// the bridge sees at run time (proxyUrl). Only exact origins of the app:
// loopback host, the app's port; https, other ports and other hosts stay.

import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { test, type TestContext } from "node:test";
import { BRIDGE_TAG, createFrameServer, listenFrame } from "../src/server/frame.ts";
import { createSelfUrlRewriter, isRewritableType, rewriteSelfUrls } from "../src/server/selfUrls.ts";
import { proxyUrl } from "../ui/src/bridge/selfUrls.ts";
import { request } from "./helpers.ts";

const APP = new URL("http://localhost:3000");
const PROXY = "localhost:4100";

test("rewriteSelfUrls: every loopback spelling of the app's origin, http, ws and scheme-less", () => {
  const cases: [string, string][] = [
    [`<a href="http://localhost:3000/about">`, `<a href="http://localhost:4100/about">`],
    [`<a href='http://127.0.0.1:3000'>`, `<a href='http://localhost:4100'>`],
    [`<img src="http://[::1]:3000/a.png">`, `<img src="http://localhost:4100/a.png">`],
    [`<a href="HTTP://LOCALHOST:3000/x">`, `<a href="HTTP://localhost:4100/x">`],
    [`url(http://127.0.0.2:3000/bg.png)`, `url(http://localhost:4100/bg.png)`],
    [`new WebSocket("ws://localhost:3000/hmr")`, `new WebSocket("ws://localhost:4100/hmr")`],
    [`<script src="//localhost:3000/app.js">`, `<script src="//localhost:4100/app.js">`],
    [`{"api":"http:\\/\\/localhost:3000\\/v1"}`, `{"api":"http:\\/\\/localhost:4100\\/v1"}`],
    [`fetch("http://localhost:3000?q=1")`, `fetch("http://localhost:4100?q=1")`],
  ];
  for (const [input, want] of cases) assert.equal(rewriteSelfUrls(input, APP, PROXY), want, input);
});

test("rewriteSelfUrls: other ports, hosts, https and look-alikes stay", () => {
  const same = [
    `http://localhost:30001/x`,
    `http://localhost:300/x`,
    `http://localhost:4000/x`,
    `https://localhost:3000/x`,
    `wss://localhost:3000/x`,
    `https:\\/\\/localhost:3000`,
    `http://example.invalid:3000/x`,
    `http://localhost.example.invalid:3000/x`,
    `http://128.0.0.1:3000/x`,
    `localhost:3000`,
    `xhttp://localhost:3000`,
  ];
  for (const s of same) assert.equal(rewriteSelfUrls(s, APP, PROXY), s, s);
});

test("rewriteSelfUrls: an app on port 80, written with :80 or without", () => {
  const app80 = new URL("http://localhost");
  assert.equal(rewriteSelfUrls(`"http://localhost/a" "http://127.0.0.1:80/b"`, app80, PROXY), `"http://localhost:4100/a" "http://localhost:4100/b"`);
  assert.equal(rewriteSelfUrls(`http://localhost:8080/a http://localhost.example.invalid/ http://localhost:3000/`, app80, PROXY), `http://localhost:8080/a http://localhost.example.invalid/ http://localhost:3000/`);
});

test("the streaming rewriter finds an origin split across chunks, byte for byte", () => {
  const body = `<p>héllo ✓</p>${"x".repeat(150)}<a href="http://localhost:3000/a">a</a>${"y".repeat(90)}<a href="https://localhost:3000/s">s</a> http://localhost:30001/ <img src="http://127.0.0.1:3000/b.png">`;
  const want = rewriteSelfUrls(body, APP, PROXY);
  const bytes = Buffer.from(body, "utf8");
  for (const size of [1, 2, 3, 7, 13, 64, 65, 200, bytes.length]) {
    const r = createSelfUrlRewriter(APP, PROXY);
    const out: Buffer[] = [];
    for (let i = 0; i < bytes.length; i += size) out.push(r.push(bytes.subarray(i, i + size)));
    out.push(r.flush());
    assert.equal(Buffer.concat(out).toString("utf8"), want, `chunks of ${size}`);
  }
  assert.ok(want.includes(`http://localhost:4100/a`) && want.includes(`https://localhost:3000/s`) && want.includes("héllo ✓"));
});

test("which bodies get rewritten", () => {
  for (const t of ["text/html; charset=utf-8", "TEXT/CSS", "application/javascript", "text/javascript;charset=utf-8", "application/x-javascript", "image/svg+xml"]) assert.ok(isRewritableType(t), t);
  for (const t of ["application/json", "image/png", "text/plain", "", null, undefined]) assert.ok(!isRewritableType(t), String(t));
});

test("proxyUrl (the bridge): the app's addresses, resolved, go to the proxy; others are null", () => {
  const base = `http://${PROXY}/page`;
  assert.equal(proxyUrl("http://localhost:3000/api?x=1#h", base, "3000", PROXY), `http://${PROXY}/api?x=1#h`);
  assert.equal(proxyUrl(new URL("http://127.0.0.1:3000/a"), base, "3000", PROXY), `http://${PROXY}/a`);
  assert.equal(proxyUrl("ws://[::1]:3000/hmr", base, "3000", PROXY), `ws://${PROXY}/hmr`);
  assert.equal(proxyUrl("//localhost:3000/x", base, "3000", PROXY), `http://${PROXY}/x`);
  assert.equal(proxyUrl("/relative", base, "3000", PROXY), null);
  assert.equal(proxyUrl("http://localhost:3001/", base, "3000", PROXY), null);
  assert.equal(proxyUrl("https://localhost:3000/", base, "3000", PROXY), null);
  assert.equal(proxyUrl("http://example.invalid:3000/", base, "3000", PROXY), null);
  assert.equal(proxyUrl("http://localhost/", base, "80", PROXY), `http://${PROXY}/`);
  assert.equal(proxyUrl("javascript:void 0", base, "3000", PROXY), null);
  assert.equal(proxyUrl("http://[bad", base, "3000", PROXY), null);
});

/** An app whose page, style sheet and script name it by its absolute address. */
async function startApp(t: TestContext): Promise<{ port: number; seen: http.IncomingHttpHeaders[] }> {
  const seen: http.IncomingHttpHeaders[] = [];
  let port = 0;
  const app = http.createServer((req, res) => {
    seen.push(req.headers);
    const self = `http://127.0.0.1:${port}`;
    const send = (type: string, body: string, extra: Record<string, string> = {}) => {
      res.writeHead(200, { "content-type": type, "content-length": Buffer.byteLength(body), ...extra });
      res.end(body);
    };
    if (req.url === "/") return send("text/html; charset=utf-8", `<!doctype html><html><head><link rel="stylesheet" href="${self}/app.css"></head><body><a href="http://localhost:${port}/about">About</a><a href="https://localhost:${port}/s">s</a></body></html>`, { link: `<${self}/app.css>; rel=preload` });
    if (req.url === "/app.css") return send("text/css", `body { background: url(${self}/bg.png); }`);
    if (req.url === "/app.js") return send("text/javascript", `fetch("${self}/api"); new WebSocket("ws://localhost:${port}/hmr");`);
    if (req.url === "/data.json") return send("application/json", `{"self":"${self}/x"}`);
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  port = (app.address() as net.AddressInfo).port;
  t.after(() => new Promise<void>((resolve) => {
    app.closeAllConnections();
    app.close(() => resolve());
  }));
  return { port, seen };
}

test("through the proxy: pages, style sheets and scripts name the proxy, not the app; JSON is left alone", async (t) => {
  const app = await startApp(t);
  const frame = createFrameServer({ parents: () => ["http://127.0.0.1:41000"], bridgeJs: () => "/* bridge */", target: new URL(`http://localhost:${app.port}`) });
  const port = await listenFrame(frame, "self-urls", "0");
  t.after(() => frame.close());
  const host = `localhost:${port}`;
  const headers = { host, "accept-encoding": "gzip, br" };

  const page = await request(port, "GET", "/", { headers: { ...headers, accept: "text/html" } });
  assert.equal(page.body, `<!doctype html><html><head>${BRIDGE_TAG}<link rel="stylesheet" href="http://${host}/app.css"></head><body><a href="http://${host}/about">About</a><a href="https://localhost:${app.port}/s">s</a></body></html>`);
  assert.equal(page.headers.link, `<http://${host}/app.css>; rel=preload`);
  assert.equal(page.headers["content-length"], undefined, "rewritten: sent chunked");

  const css = await request(port, "GET", "/app.css", { headers: { ...headers, "sec-fetch-dest": "style" } });
  assert.equal(css.body, `body { background: url(http://${host}/bg.png); }`);
  assert.equal(app.seen.at(-1)!["accept-encoding"], "identity", "a style sheet is asked for uncompressed");

  const js = await request(port, "GET", "/app.js", { headers: { ...headers, "sec-fetch-dest": "script" } });
  assert.equal(js.body, `fetch("http://${host}/api"); new WebSocket("ws://${host}/hmr");`);

  const json = await request(port, "GET", "/data.json", { headers: { ...headers, "sec-fetch-dest": "empty" } });
  assert.deepEqual(json.body, { self: `http://127.0.0.1:${app.port}/x` });
  assert.equal(app.seen.at(-1)!["accept-encoding"], "gzip, br", "other requests keep their encoding");

  const bridge = await request(port, "GET", "/__roast__/bridge.js", { headers });
  assert.ok(String(bridge.body).startsWith(`window.__roastBridge = ${JSON.stringify({ parents: ["http://127.0.0.1:41000"], appPort: String(app.port) })};`), "the bridge knows the app's port");
});
