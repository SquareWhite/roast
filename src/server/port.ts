// Which port a roast server uses, and how roast finds one that's running.
//
// The port is derived from the file's absolute path (40000 + hash % 10000),
// so a tab that stays open reconnects to the same URL on the next `roast`.
// If something else holds it, roast tries the next few ports. `ROAST_PORT`
// overrides all of this (0 = any free port).

import { createHash } from "node:crypto";
import http from "node:http";
import type { HealthResponse } from "../shared/api.ts";

export const PORT_BASE = 40000;
export const PORT_RANGE = 10000;
/** How many ports roast tries from the derived one. */
export const PORT_TRIES = 8;
/** Header roast's own probes send, so the server doesn't mistake them for an open tab. */
export const PROBE_HEADER = "x-roast-probe";

export function derivePort(absPath: string): number {
  const hash = createHash("sha256").update(absPath).digest();
  return PORT_BASE + (hash.readUInt32BE(0) % PORT_RANGE);
}

/** The ports to try for a file, in order. A set `ROAST_PORT` gives just that one. */
export function candidatePorts(absPath: string, envPort = process.env.ROAST_PORT): number[] {
  const fixed = parseEnvPort(envPort);
  if (fixed !== undefined) return [fixed];
  const base = derivePort(absPath);
  return Array.from({ length: PORT_TRIES }, (_, i) => base + i).filter((p) => p <= 65535);
}

export function parseEnvPort(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error(`ROAST_PORT must be a port number, got "${value}"`);
  return n;
}

/** Asks `GET /api/health` on a port. Resolves null when nothing answers like a roast server. */
export function probeHealth(port: number, timeoutMs = 800): Promise<HealthResponse | null> {
  return new Promise((resolve) => {
    const req = http.get(
      { host: "127.0.0.1", port, path: "/api/health", headers: { [PROBE_HEADER]: "1" }, timeout: timeoutMs },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
          if (body.length > 64 * 1024) req.destroy();
        });
        res.on("end", () => {
          try {
            const data = JSON.parse(body) as Partial<HealthResponse>;
            if (res.statusCode === 200 && typeof data.path === "string" && typeof data.session === "string") {
              resolve(data as HealthResponse);
            } else resolve(null);
          } catch {
            resolve(null);
          }
        });
        res.on("error", () => resolve(null));
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(null));
  });
}

/** Finds the port of a running roast server for this file, if any. */
export async function findRunningServer(absPath: string, envPort = process.env.ROAST_PORT): Promise<number | null> {
  const fixed = parseEnvPort(envPort);
  if (fixed === 0) return null;
  for (const port of candidatePorts(absPath, envPort)) {
    const health = await probeHealth(port);
    if (health?.path === absPath) return port;
  }
  return null;
}

export type ListenResult = { kind: "listening"; port: number } | { kind: "busy"; port: number };

function tryListen(server: http.Server, port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.off("listening", onListening);
      if (err.code === "EADDRINUSE" || err.code === "EACCES") resolve(false);
      else reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve(true);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen({ port, host: "127.0.0.1", exclusive: true });
  });
}

/**
 * Listens on 127.0.0.1 on the file's port. Returns `busy` when a roast for
 * the same file already answers on one of its ports. Throws when every port is taken.
 */
export async function listenForFile(server: http.Server, absPath: string, envPort = process.env.ROAST_PORT): Promise<ListenResult> {
  const ports = candidatePorts(absPath, envPort);
  for (const port of ports) {
    if (await tryListen(server, port)) {
      const address = server.address();
      return { kind: "listening", port: typeof address === "object" && address ? address.port : port };
    }
    const health = await probeHealth(port);
    if (health?.path === absPath) return { kind: "busy", port };
  }
  throw new Error(`no free port: tried ${ports.join(", ")}. Set ROAST_PORT to pick one.`);
}
