// Shared test helpers. Everything a test writes goes under a fresh temp folder.

import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
    env: { ...process.env, ROAST_PORT: "0", ROAST_NO_BROWSER: "1", ROAST_TIMEOUT: "60", ...opts.env },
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
