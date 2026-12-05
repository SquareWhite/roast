// Shared test helpers. Everything a test writes goes under a fresh temp folder.

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const CLI = path.join(REPO, "src", "cli", "main.ts");

/** A temp folder, removed after the test. Realpath'd so paths match what the CLI resolves. */
export function tempDir(t: { after(fn: () => void): void }): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roast-test-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export interface RawResponse {
  status: number;
  body: any;
  headers: http.IncomingHttpHeaders;
}

/** An HTTP request to 127.0.0.1:<port> with full control over headers (Host, Origin). */
export function request(
  port: number,
  method: string,
  urlPath: string,
  opts: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const payload = opts.body === undefined ? undefined : typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path: urlPath,
        headers: {
          ...(payload === undefined ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }),
          ...opts.headers,
        },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (text += c));
        res.on("end", () => {
          let body: any = text;
          try {
            body = JSON.parse(text);
          } catch {
            // not JSON
          }
          resolve({ status: res.statusCode ?? 0, body, headers: res.headers });
        });
      },
    );
    req.on("error", reject);
    req.end(payload);
  });
}

/** process.env without anything that would point roast at a real Azulejo. */
export function baseEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("AZULEJO_") || key.startsWith("HERDR_") || key.startsWith("ROAST_AZ")) delete env[key];
  }
  // No app-bundle candidates: a test never finds the real Azulejo.app's azj.
  env.ROAST_AZJ_CANDIDATES = "";
  return env;
}

export interface RunningCli {
  child: ChildProcess;
  port: Promise<number>;
  done: Promise<{ code: number | null; stdout: string; stderr: string }>;
}

/** Spawns the CLI from source with a test-safe environment. Killed after the test if still running. */
export function runCli(
  t: { after(fn: () => void): void },
  args: string[],
  opts: { cwd: string; env?: Record<string, string> },
): RunningCli {
  const child = spawn(process.execPath, [CLI, ...args], {
    cwd: opts.cwd,
    env: { ...baseEnv(), ROAST_PORT: "0", ROAST_NO_BROWSER: "1", ROAST_TIMEOUT: "60", ...opts.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
  let stdout = "";
  let stderr = "";
  child.stdout!.setEncoding("utf8").on("data", (c: string) => (stdout += c));
  let resolvePort!: (port: number) => void;
  let rejectPort!: (err: Error) => void;
  const port = new Promise<number>((resolve, reject) => {
    resolvePort = resolve;
    rejectPort = reject;
  });
  child.stderr!.setEncoding("utf8").on("data", (c: string) => {
    stderr += c;
    const m = /http:\/\/127\.0\.0\.1:(\d+)\//.exec(stderr);
    if (m) resolvePort(Number(m[1]));
  });
  const done = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    child.on("close", (code) => {
      rejectPort(new Error(`roast exited before serving: ${stderr}`));
      resolve({ code, stdout, stderr });
    });
  });
  port.catch(() => {});
  return { child, port, done };
}

/** Runs the CLI to completion. */
export function runCliToEnd(
  t: { after(fn: () => void): void },
  args: string[],
  opts: { cwd: string; env?: Record<string, string> },
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return runCli(t, args, opts).done;
}

export function writeFile(dir: string, name: string, content: string): string {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

export function readJsonFile(file: string): any {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/** A PNG of `w` x `h` RGB pixels, `pixel(x, y)` giving each one's [r, g, b]. Built with node:zlib, no deps. */
export function makePng(w: number, h: number, pixel: (x: number, y: number) => [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = pixel(x, y);
      const at = y * (w * 3 + 1) + 1 + x * 3;
      raw[at] = r;
      raw[at + 1] = g;
      raw[at + 2] = b;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export const pngDataUrl = (png: Buffer) => `data:image/png;base64,${png.toString("base64")}`;

/** Env for git in tests: no global or system config, no prompts. */
export function gitEnv(): NodeJS.ProcessEnv {
  return { ...baseEnv(), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
}

/** Runs git in a test repo with a throwaway identity. Returns stdout. */
export function git(dir: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "user.name=Roast Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main", ...args],
    { cwd: dir, env: gitEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
}

/** A temp git repo on `main` with `files` committed. */
export function gitRepo(t: { after(fn: () => void): void }, files: Record<string, string> = { "README.md": "# test\n" }): string {
  const dir = tempDir(t);
  git(dir, "init", "-q", "-b", "main");
  for (const [name, content] of Object.entries(files)) writeFile(dir, name, content);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "initial");
  return dir;
}

/** Makes this test process's own git calls (roast's, in-process) ignore the user's git config. */
export function isolateGit(): void {
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  process.env.GIT_CONFIG_NOSYSTEM = "1";
}
