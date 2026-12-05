// Opening the review in an Azulejo browser tile. A fake `azj` and a fake
// `open`/`xdg-open` sit alone on PATH and record their arguments, so no test
// needs Azulejo and none can reach the real system browser. The app-bundle
// candidates are always fake paths in a temp folder (helpers set
// ROAST_AZJ_CANDIDATES), so no test finds or runs the real app's azj.

import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { azjPath, bundleCandidates, findAzj, inAzulejo, isReviewUrl, resetAzjCache } from "../src/cli/azulejo.ts";
import { request, runCli, tempDir, writeFile } from "./helpers.ts";

const SPEC = "# Spec\n\nrevenue grew 40% year on year\n";
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const FAKE_AZJ = `#!/bin/sh
echo "$*" >> "$FAKE_AZJ_LOG"
case "$1 $2" in
  "browser open")
    if [ -n "$FAKE_AZJ_FAIL" ]; then exit 1; fi
    echo "tile \${FAKE_AZJ_NEW:-tile_test1}" ;;
  "tile get")
    if [ -f "$FAKE_AZJ_TILE" ]; then /bin/cat "$FAKE_AZJ_TILE"; else echo "no such tile" >&2; exit 1; fi ;;
  "tile close")
    if [ -n "$FAKE_AZJ_CLOSE_FAIL" ]; then echo "socket gone" >&2; echo "half a reply"; exit 3; fi ;;
esac
`;
const FAKE_OPEN = `#!/bin/sh
echo "$*" >> "$FAKE_OPEN_LOG"
`;

interface Rig {
  dir: string;
  env: Record<string, string>;
  azjLog: () => string[];
  openLog: () => string[];
  tileFile: string;
  sidecar: string;
}

function rig(t: { after(fn: () => void): void }, opts: { azj?: boolean } = {}): Rig {
  const dir = tempDir(t);
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  if (opts.azj !== false) fs.writeFileSync(path.join(bin, "azj"), FAKE_AZJ, { mode: 0o755 });
  for (const name of ["open", "xdg-open"]) fs.writeFileSync(path.join(bin, name), FAKE_OPEN, { mode: 0o755 });
  writeFile(dir, "spec.md", SPEC);
  const azjLogPath = path.join(dir, "azj.log");
  const openLogPath = path.join(dir, "open.log");
  const lines = (p: string) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8").split("\n").filter(Boolean) : []);
  return {
    dir,
    env: {
      PATH: bin,
      AZULEJO_TILE_ID: "tile_caller",
      AZULEJO_SOCKET: path.join(dir, "azulejo.sock"),
      ROAST_NO_BROWSER: "0",
      ROAST_BROWSER_WAIT_MS: "100",
      FAKE_AZJ_LOG: azjLogPath,
      FAKE_OPEN_LOG: openLogPath,
      FAKE_AZJ_TILE: path.join(dir, "tile.json"),
    },
    azjLog: () => lines(azjLogPath),
    openLog: () => lines(openLogPath),
    tileFile: path.join(dir, "tile.json"),
    sidecar: path.join(dir, ".roast", ".spec.md.azulejo.json"),
  };
}

async function until(check: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await delay(25);
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

const tileJson = (kind: string, url: string) =>
  JSON.stringify({ type: "tile", data: { tile: { id: "tile_test1", kind, url, focused: false } } });

const seedSidecar = (r: Rig, tile = "tile_test1") => writeFile(r.dir, ".roast/.spec.md.azulejo.json", JSON.stringify({ tile }));

/** What the tab does first: a health check without roast's probe header. */
const actAsTab = (port: number) => request(port, "GET", "/api/health");

test("in Azulejo: opens a browser tile next to the caller and remembers it", async (t) => {
  const r = rig(t);
  const run = runCli(t, ["spec.md"], { cwd: r.dir, env: r.env });
  const port = await run.port;
  await until(() => fs.existsSync(r.sidecar));
  assert.deepEqual(r.azjLog(), [`browser open --url http://127.0.0.1:${port}/`]);
  assert.deepEqual(JSON.parse(fs.readFileSync(r.sidecar, "utf8")), { tile: "tile_test1" });
  assert.deepEqual(r.openLog(), []);
  run.child.kill("SIGTERM");
  const out = await run.done;
  assert.equal(out.code, 0);
  assert.doesNotMatch(out.stderr, /system browser/);
  assert.ok(fs.existsSync(r.sidecar), "a timeout keeps the tile for the next round");
});

test("azj fails: falls back to the system browser with one stderr line", async (t) => {
  const r = rig(t);
  const run = runCli(t, ["spec.md"], { cwd: r.dir, env: { ...r.env, FAKE_AZJ_FAIL: "1" } });
  const port = await run.port;
  await until(() => r.openLog().length > 0);
  assert.deepEqual(r.openLog(), [`http://127.0.0.1:${port}/`]);
  assert.equal(r.azjLog().length, 1);
  assert.ok(!fs.existsSync(r.sidecar));
  run.child.kill("SIGTERM");
  const out = await run.done;
  assert.equal(out.stderr.match(/couldn't open an Azulejo tile/g)?.length, 1);
  assert.match(out.stderr, /roast: couldn't open an Azulejo tile \(azj exit 1\); using the system browser\n/);
});

test("azj missing everywhere (no ROAST_AZJ, not on PATH, no bundle): falls back to the system browser", async (t) => {
  const r = rig(t, { azj: false });
  const run = runCli(t, ["spec.md"], { cwd: r.dir, env: r.env });
  const port = await run.port;
  await until(() => r.openLog().length > 0);
  assert.deepEqual(r.openLog(), [`http://127.0.0.1:${port}/`]);
  run.child.kill("SIGTERM");
  assert.match((await run.done).stderr, /roast: couldn't open an Azulejo tile \(azj not found\); using the system browser\n/);
});

/** `env` without the given keys. */
const without = (env: Record<string, string>, ...keys: string[]) =>
  Object.fromEntries(Object.entries(env).filter(([k]) => !keys.includes(k)));

test("inAzulejo: AZULEJO_TILE_ID or HERDR_PANE_ID, no socket needed; ROAST_AZULEJO=0 turns it off", () => {
  assert.equal(inAzulejo({ AZULEJO_TILE_ID: "tile_a" }), true);
  assert.equal(inAzulejo({ HERDR_PANE_ID: "pane_a" }), true);
  assert.equal(inAzulejo({ AZULEJO_TILE_ID: "tile_a", AZULEJO_SOCKET: "/x.sock" }), true);
  assert.equal(inAzulejo({ AZULEJO_SOCKET: "/x.sock", HERDR_WORKSPACE_ID: "ws_a" }), false);
  assert.equal(inAzulejo({}), false);
  assert.equal(inAzulejo({ HERDR_PANE_ID: "pane_a", ROAST_AZULEJO: "0" }), false);
  assert.equal(inAzulejo({ AZULEJO_TILE_ID: "", HERDR_PANE_ID: "" }), false);
});

test("a herdr pane (HERDR_PANE_ID only): opens a tile", async (t) => {
  const r = rig(t);
  const env = { ...without(r.env, "AZULEJO_TILE_ID", "AZULEJO_SOCKET"), HERDR_PANE_ID: "pane_caller", HERDR_WORKSPACE_ID: "ws_test" };
  const run = runCli(t, ["spec.md"], { cwd: r.dir, env });
  const port = await run.port;
  await until(() => fs.existsSync(r.sidecar));
  assert.deepEqual(r.azjLog(), [`browser open --url http://127.0.0.1:${port}/`]);
  assert.deepEqual(r.openLog(), []);
  run.child.kill("SIGTERM");
  assert.doesNotMatch((await run.done).stderr, /system browser/);
});

test("AZULEJO_TILE_ID without AZULEJO_SOCKET: opens a tile", async (t) => {
  const r = rig(t);
  const run = runCli(t, ["spec.md"], { cwd: r.dir, env: without(r.env, "AZULEJO_SOCKET") });
  const port = await run.port;
  await until(() => fs.existsSync(r.sidecar));
  assert.deepEqual(r.azjLog(), [`browser open --url http://127.0.0.1:${port}/`]);
  assert.deepEqual(r.openLog(), []);
  run.child.kill("SIGTERM");
  assert.doesNotMatch((await run.done).stderr, /system browser/);
});

test("neither AZULEJO_TILE_ID nor HERDR_PANE_ID: the system browser, azj never runs", async (t) => {
  const r = rig(t);
  const run = runCli(t, ["spec.md"], { cwd: r.dir, env: without(r.env, "AZULEJO_TILE_ID") });
  const port = await run.port;
  await until(() => r.openLog().length > 0);
  assert.deepEqual(r.openLog(), [`http://127.0.0.1:${port}/`]);
  await delay(200);
  assert.deepEqual(r.azjLog(), []);
  assert.ok(!fs.existsSync(r.sidecar));
  run.child.kill("SIGTERM");
  assert.doesNotMatch((await run.done).stderr, /Azulejo/);
});

test("ROAST_AZJ names azj when it isn't on PATH: opens a tile with it", async (t) => {
  const r = rig(t, { azj: false });
  const explicit = path.join(r.dir, "elsewhere", "azj");
  fs.mkdirSync(path.dirname(explicit), { recursive: true });
  fs.writeFileSync(explicit, FAKE_AZJ, { mode: 0o755 });
  const run = runCli(t, ["spec.md"], { cwd: r.dir, env: { ...r.env, ROAST_AZJ: explicit } });
  const port = await run.port;
  await until(() => fs.existsSync(r.sidecar));
  assert.deepEqual(r.azjLog(), [`browser open --url http://127.0.0.1:${port}/`]);
  assert.deepEqual(r.openLog(), []);
  run.child.kill("SIGTERM");
  assert.doesNotMatch((await run.done).stderr, /system browser/);
});

test("azj only in the app bundle: opens a tile with it", async (t) => {
  const r = rig(t, { azj: false });
  const bundled = path.join(r.dir, "Azulejo.app", "Contents", "MacOS", "azj");
  fs.mkdirSync(path.dirname(bundled), { recursive: true });
  fs.writeFileSync(bundled, FAKE_AZJ, { mode: 0o755 });
  const missing = path.join(r.dir, "nowhere", "azj");
  const run = runCli(t, ["spec.md"], { cwd: r.dir, env: { ...r.env, ROAST_AZJ_CANDIDATES: [missing, bundled].join(path.delimiter) } });
  const port = await run.port;
  await until(() => fs.existsSync(r.sidecar));
  assert.deepEqual(r.azjLog(), [`browser open --url http://127.0.0.1:${port}/`]);
  assert.deepEqual(r.openLog(), []);
  run.child.kill("SIGTERM");
  assert.doesNotMatch((await run.done).stderr, /system browser/);
});

// Resolving azj: only looks at files, never runs one.

function stubAzj(dir: string, name: string, mode = 0o755): string {
  const file = path.join(dir, name, "azj");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "#!/bin/sh\nexit 0\n", { mode });
  return file;
}

test("findAzj: ROAST_AZJ, then PATH, then the bundle candidates in order", (t) => {
  const dir = tempDir(t);
  const explicit = stubAzj(dir, "explicit");
  const onPath = stubAzj(dir, "bin");
  const appA = stubAzj(dir, "appA");
  const appB = stubAzj(dir, "appB");
  const emptyBin = path.join(dir, "empty");
  fs.mkdirSync(emptyBin);
  const PATH = [emptyBin, path.dirname(onPath)].join(path.delimiter);

  assert.equal(findAzj({ ROAST_AZJ: explicit, PATH }, [appA, appB]), explicit);
  assert.equal(findAzj({ PATH }, [appA, appB]), onPath);
  assert.equal(findAzj({ PATH: emptyBin }, [appA, appB]), appA);
  assert.equal(findAzj({ PATH: emptyBin }, [path.join(dir, "missing", "azj"), appB]), appB);
  assert.equal(findAzj({ PATH: emptyBin }, []), null);
  assert.equal(findAzj({}, []), null);
});

test("findAzj: skips what isn't an executable file", (t) => {
  const dir = tempDir(t);
  const notExec = stubAzj(dir, "plain", 0o644);
  const aDir = path.join(dir, "folder", "azj");
  fs.mkdirSync(aDir, { recursive: true });
  const good = stubAzj(dir, "good");
  assert.equal(findAzj({ ROAST_AZJ: notExec, PATH: path.dirname(aDir) }, [good]), good);
  assert.equal(findAzj({ ROAST_AZJ: path.join(dir, "missing") }, [notExec, aDir]), null);
});

test("bundleCandidates: /Applications, then the home Applications folder; ROAST_AZJ_CANDIDATES replaces them", () => {
  const inApp = path.join("Azulejo.app", "Contents", "MacOS", "azj");
  assert.deepEqual(bundleCandidates({}), [path.join("/Applications", inApp), path.join(os.homedir(), "Applications", inApp)]);
  assert.deepEqual(bundleCandidates({ ROAST_AZJ_CANDIDATES: "" }), []);
  assert.deepEqual(bundleCandidates({ ROAST_AZJ_CANDIDATES: ["/x/azj", "/y/azj"].join(path.delimiter) }), ["/x/azj", "/y/azj"]);
});

test("azjPath: looks up once per process", (t) => {
  const dir = tempDir(t);
  const first = stubAzj(dir, "first");
  const second = stubAzj(dir, "second");
  const saved = { ROAST_AZJ: process.env.ROAST_AZJ, ROAST_AZJ_CANDIDATES: process.env.ROAST_AZJ_CANDIDATES, PATH: process.env.PATH };
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
    resetAzjCache();
  });
  process.env.ROAST_AZJ_CANDIDATES = "";
  process.env.PATH = path.join(dir, "empty");
  process.env.ROAST_AZJ = first;
  resetAzjCache();
  assert.equal(azjPath(), first);
  process.env.ROAST_AZJ = second;
  assert.equal(azjPath(), first);
  resetAzjCache();
  assert.equal(azjPath(), second);
  fs.rmSync(second);
  assert.equal(azjPath(), second, "a miss later doesn't redo the lookup");
  resetAzjCache();
  assert.equal(azjPath(), null);
});

test("a tab already connected: no tile opens", async (t) => {
  const r = rig(t);
  const run = runCli(t, ["spec.md"], { cwd: r.dir, env: { ...r.env, ROAST_BROWSER_WAIT_MS: "1000" } });
  const port = await run.port;
  await actAsTab(port);
  await delay(1500);
  assert.deepEqual(r.azjLog(), []);
  assert.deepEqual(r.openLog(), []);
  run.child.kill("SIGTERM");
  await run.done;
});

test("the stored tile still shows the review: no second tile, even with no tab yet", async (t) => {
  const r = rig(t);
  const port = await freePort();
  seedSidecar(r);
  fs.writeFileSync(r.tileFile, tileJson("browser", `http://127.0.0.1:${port}/`));
  const run = runCli(t, ["spec.md"], { cwd: r.dir, env: { ...r.env, ROAST_PORT: String(port) } });
  await run.port;
  await until(() => r.azjLog().length > 0);
  await delay(300);
  assert.deepEqual(r.azjLog(), ["tile get --tile tile_test1 --json"]);
  assert.deepEqual(r.openLog(), []);
  run.child.kill("SIGTERM");
  await run.done;
});

test("the stored tile is gone or repurposed: a fresh tile replaces it", async (t) => {
  for (const tile of [null, tileJson("browser", "https://example.invalid/")]) {
    const r = rig(t);
    seedSidecar(r);
    if (tile) fs.writeFileSync(r.tileFile, tile);
    const run = runCli(t, ["spec.md"], { cwd: r.dir, env: { ...r.env, FAKE_AZJ_NEW: "tile_test2" } });
    const port = await run.port;
    await until(() => r.azjLog().length >= 2);
    assert.deepEqual(r.azjLog(), ["tile get --tile tile_test1 --json", `browser open --url http://127.0.0.1:${port}/`]);
    await until(() => fs.readFileSync(r.sidecar, "utf8").includes("tile_test2"));
    run.child.kill("SIGTERM");
    await run.done;
  }
});

test("finished: closes the stored tile when it still shows the review, then forgets it", async (t) => {
  const r = rig(t);
  const port = await freePort();
  seedSidecar(r);
  fs.writeFileSync(r.tileFile, tileJson("browser", `http://127.0.0.1:${port}/?x=1`));
  const run = runCli(t, ["spec.md"], { cwd: r.dir, env: { ...r.env, ROAST_PORT: String(port), ROAST_BROWSER_WAIT_MS: "60000" } });
  await run.port;
  await actAsTab(port);
  assert.equal((await request(port, "POST", "/api/submit")).body.outcome, "finished");
  const out = await run.done;
  assert.equal(out.code, 0);
  assert.match(out.stdout, /^The review of spec\.md is finished/);
  assert.deepEqual(r.azjLog(), ["tile get --tile tile_test1 --json", "tile close --tile tile_test1"]);
  assert.ok(!fs.existsSync(r.sidecar));
});

test("isReviewUrl: the review's port on loopback, whatever the path, query, fragment or host spelling", () => {
  const yes = [
    "http://127.0.0.1:4321/",
    "http://127.0.0.1:4321",
    "http://localhost:4321/",
    "http://localhost:4321",
    "http://LOCALHOST:4321/",
    "http://localhost.:4321/",
    "http://[::1]:4321/",
    "http://127.0.0.1:4321/#risks",
    "http://localhost:4321/#section-2-budget",
    "http://127.0.0.1:4321/?x=1",
    "http://127.0.0.1:4321/?x=1#risks",
    "http://127.0.0.1:4321/index.html",
    "  http://127.0.0.1:4321/  ",
    "127.0.0.1:4321/",
    "localhost:4321/#risks",
  ];
  for (const u of yes) assert.equal(isReviewUrl(u, 4321), true, u);
  const no = [
    "http://127.0.0.1:4322/",
    "http://localhost:43210/",
    "https://127.0.0.1:4321/",
    "http://example.invalid:4321/",
    "http://127.0.0.2:4321/",
    "http://localhost.example.invalid:4321/",
    "http://127.0.0.1/",
    "file:///tmp/x.html",
    "about:blank",
    "",
    "not a url",
  ];
  for (const u of no) assert.equal(isReviewUrl(u, 4321), false, u);
  assert.equal(isReviewUrl("http://127.0.0.1/", 80), true, "the default port");
});

test("finished: the tile shows the review under localhost with a section fragment: closes it", async (t) => {
  const r = rig(t);
  const port = await freePort();
  seedSidecar(r);
  fs.writeFileSync(r.tileFile, tileJson("browser", `http://localhost:${port}/#risks`));
  const run = runCli(t, ["spec.md"], { cwd: r.dir, env: { ...r.env, ROAST_PORT: String(port), ROAST_BROWSER_WAIT_MS: "60000" } });
  await run.port;
  await actAsTab(port);
  assert.equal((await request(port, "POST", "/api/submit")).body.outcome, "finished");
  assert.equal((await run.done).code, 0);
  assert.deepEqual(r.azjLog(), ["tile get --tile tile_test1 --json", "tile close --tile tile_test1"]);
});

test("finished: a queued Submit replayed as roast starts (tile check in flight) still closes the tile", async (t) => {
  const r = rig(t);
  const port = await freePort();
  seedSidecar(r);
  fs.writeFileSync(r.tileFile, tileJson("browser", `http://127.0.0.1:${port}/`));
  const run = runCli(t, ["spec.md"], { cwd: r.dir, env: { ...r.env, ROAST_PORT: String(port), ROAST_BROWSER_WAIT_MS: "0" } });
  await run.port;
  // The tab's outbox replays at once: a health check, then the Submit it queued while roast was down.
  await actAsTab(port);
  assert.equal((await request(port, "POST", "/api/submit")).body.outcome, "finished");
  const out = await run.done;
  assert.equal(out.code, 0);
  assert.equal(out.stdout, "The review of spec.md is finished: every thread is resolved. Carry on with your task.\n");
  assert.equal(r.azjLog().at(-1), "tile close --tile tile_test1");
  assert.ok(!r.azjLog().some((l) => l.startsWith("browser open")), "no new tile");
  assert.deepEqual(r.openLog(), []);
  assert.ok(!fs.existsSync(r.sidecar));
});

test("finished: azj fails to close the tile: the output is untouched", async (t) => {
  const envs: Record<string, string>[] = [{ FAKE_AZJ_CLOSE_FAIL: "1" }, { ROAST_AZJ: "/nonexistent/azj", PATH: "/nonexistent" }];
  for (const env of envs) {
    const r = rig(t);
    const port = await freePort();
    seedSidecar(r);
    fs.writeFileSync(r.tileFile, tileJson("browser", `http://127.0.0.1:${port}/`));
    const run = runCli(t, ["spec.md"], {
      cwd: r.dir,
      env: { ...r.env, ROAST_AZJ_CANDIDATES: "", ROAST_PORT: String(port), ROAST_BROWSER_WAIT_MS: "60000", ...env },
    });
    await run.port;
    await actAsTab(port);
    assert.equal((await request(port, "POST", "/api/submit")).body.outcome, "finished");
    const out = await run.done;
    assert.equal(out.code, 0);
    assert.equal(out.stdout, "The review of spec.md is finished: every thread is resolved. Carry on with your task.\n");
    assert.doesNotMatch(out.stderr, /socket gone|half a reply|Error|\n\s+at /);
    assert.ok(!fs.existsSync(r.sidecar), "forgets the tile all the same");
  }
});

test("finished: leaves a tile alone that the user repurposed, and forgets it", async (t) => {
  for (const tile of [tileJson("browser", "https://example.invalid/"), tileJson("terminal", "")]) {
    const r = rig(t);
    const port = await freePort();
    seedSidecar(r);
    fs.writeFileSync(r.tileFile, tile.replace('"url":""', `"url":"http://127.0.0.1:${port}/"`));
    const run = runCli(t, ["spec.md"], { cwd: r.dir, env: { ...r.env, ROAST_PORT: String(port), ROAST_BROWSER_WAIT_MS: "60000" } });
    await run.port;
    await actAsTab(port);
    assert.equal((await request(port, "POST", "/api/submit")).body.outcome, "finished");
    assert.equal((await run.done).code, 0);
    assert.deepEqual(r.azjLog(), ["tile get --tile tile_test1 --json"]);
    assert.ok(!fs.existsSync(r.sidecar));
  }
});

test("ROAST_AZULEJO=0 uses the system browser inside Azulejo", async (t) => {
  const r = rig(t);
  const run = runCli(t, ["spec.md"], { cwd: r.dir, env: { ...r.env, ROAST_AZULEJO: "0" } });
  const port = await run.port;
  await until(() => r.openLog().length > 0);
  assert.deepEqual(r.openLog(), [`http://127.0.0.1:${port}/`]);
  assert.deepEqual(r.azjLog(), []);
  run.child.kill("SIGTERM");
  assert.doesNotMatch((await run.done).stderr, /Azulejo/);
});

test("ROAST_NO_BROWSER=1 inside Azulejo: no tile opens and none closes", async (t) => {
  const r = rig(t);
  const port = await freePort();
  seedSidecar(r);
  fs.writeFileSync(r.tileFile, tileJson("browser", `http://127.0.0.1:${port}/`));
  const run = runCli(t, ["spec.md"], { cwd: r.dir, env: { ...r.env, ROAST_PORT: String(port), ROAST_NO_BROWSER: "1" } });
  await run.port;
  await delay(400);
  assert.equal((await request(port, "POST", "/api/submit")).body.outcome, "finished");
  assert.equal((await run.done).code, 0);
  assert.deepEqual(r.azjLog(), []);
  assert.deepEqual(r.openLog(), []);
});
