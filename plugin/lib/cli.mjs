#!/usr/bin/env node

// src/cli/main.ts
import { spawn } from "node:child_process";
import fs7 from "node:fs";
import path6 from "node:path";

// src/shared/fileKinds.ts
var CODE = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  rb: "ruby",
  go: "go",
  rs: "rust",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  hpp: "cpp",
  cs: "csharp",
  php: "php",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  fish: "bash",
  sql: "sql",
  css: "css",
  scss: "scss",
  html: "xml",
  xml: "xml",
  svg: "xml",
  json: "json",
  jsonc: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "ini",
  ini: "ini",
  lua: "lua",
  r: "r",
  scala: "scala",
  dart: "dart",
  ex: "elixir",
  exs: "elixir",
  txt: "text",
  log: "text",
  csv: "text"
};
var IMAGE = /* @__PURE__ */ new Set(["png", "jpg", "jpeg", "gif", "webp"]);
function fileTypeFor(path7) {
  const name = path7.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  if (ext === "md" || ext === "markdown") return { kind: "markdown" };
  if (ext === "pdf") return { kind: "pdf" };
  if (IMAGE.has(ext)) return { kind: "image" };
  if (ext in CODE) return { kind: "code", language: CODE[ext] };
  return null;
}
function isTextKind(kind) {
  return kind === "markdown" || kind === "code";
}

// src/output/format.ts
function shellArg(arg) {
  if (/^[\w@%+=:,./-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}
function plural(n, word) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}
function flatQuote(quote) {
  return quote.replace(/\s+/g, " ").trim();
}
function lineLabel(anchor) {
  return anchor.startLine === anchor.endLine ? `line ${anchor.startLine}` : `lines ${anchor.startLine}-${anchor.endLine}`;
}
function whereFor(displayPath) {
  const kind = fileTypeFor(displayPath)?.kind ?? "markdown";
  const slash = Math.max(displayPath.lastIndexOf("/"), displayPath.lastIndexOf("\\"));
  return { kind, dir: slash === -1 ? "" : displayPath.slice(0, slash + 1) };
}
var TEXT_WHERE = { kind: "markdown", dir: "" };
function pageLabel(anchor, where) {
  const page = where.kind === "image" ? null : `page ${anchor.page}`;
  if (!anchor.rect) return `${page ?? `page ${anchor.page}`}: "${flatQuote(anchor.quote)}"`;
  const picture = anchor.picture ? ` (picture: ${where.dir}${anchor.picture})` : "";
  return `${page ? `${page}, ` : ""}marked area${picture}`;
}
function threadHeader(thread, notes = [], where = TEXT_WHERE) {
  let head;
  if (thread.anchor === null) head = `[${thread.id}] whole file`;
  else if (thread.anchor.page !== void 0) {
    head = `[${thread.id}] ${thread.lost ? "lost, was " : ""}${pageLabel(thread.anchor, where)}`;
  } else {
    const where2 = thread.lost ? `lost, was ${lineLabel(thread.anchor)}` : lineLabel(thread.anchor);
    head = `[${thread.id}] ${where2}: "${flatQuote(thread.anchor.quote)}"`;
  }
  return notes.length ? `${head} (${notes.join(", ")})` : head;
}
function messageLines(message) {
  const prefix = `  ${message.author}: `;
  const pad = " ".repeat(prefix.length);
  const lines = message.text.replace(/\r\n?/g, "\n").trimEnd().split("\n");
  return lines.map((line, i) => i === 0 ? prefix + line : line === "" ? "" : pad + line).join("\n");
}
function threadBlock(thread, notes = [], where = TEXT_WHERE) {
  const sent = thread.messages.filter((m) => m.status === "sent");
  return [threadHeader(thread, notes, where), ...sent.map(messageLines)].join("\n");
}
function inFileOrder(threads) {
  const key = (t) => t.anchor === null ? [0, 0, 0] : [t.anchor.page ?? 0, t.anchor.startLine, t.anchor.rect?.y ?? 0];
  return threads.map((thread, index) => ({ thread, index, key: key(thread) })).sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.key[2] - b.key[2] || a.index - b.index).map((x) => x.thread);
}
function onlyAnsweredQuestions(thread, round) {
  const msgs = thread.messages;
  return msgs.every((m, i) => {
    if (m.author !== "you" || m.round !== round) return true;
    return m.mentionsAgent && msgs.slice(i + 1).some((later) => later.author === "agent");
  });
}
function formatRound(state, closedRound, displayPath) {
  const where = whereFor(displayPath);
  const listed = inFileOrder(
    state.threads.filter((t) => t.messages.some((m) => m.author === "you" && m.status === "sent" && m.round === closedRound))
  );
  const allOpen = listed.every((t) => t.state === "open");
  const count = plural(listed.length, allOpen ? "open thread" : "thread");
  const out = [`Review of ${displayPath}: round ${closedRound} submitted, ${count}`];
  for (const thread of listed) {
    const notes = [];
    if (thread.state === "resolved") notes.push("resolved");
    if (onlyAnsweredQuestions(thread, closedRound)) notes.push("already answered");
    out.push("", threadBlock(thread, notes, where));
  }
  const listedIds = new Set(listed.map((t) => t.id));
  const lost = inFileOrder(state.threads.filter((t) => t.lost && t.state === "open" && !listedIds.has(t.id)));
  if (lost.length) {
    out.push(
      "",
      lost.length === 1 ? "Lost: 1 open thread's passage is gone from the file. Reply to say where it went, or ask." : `Lost: ${lost.length} open threads' passages are gone from the file. Reply to each to say where it went, or ask.`
    );
    for (const thread of lost) out.push(threadHeader(thread, [], where));
  }
  const again = `\`roast ${shellArg(displayPath)}\``;
  out.push(
    "",
    where.kind === "pdf" || where.kind === "image" ? `Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked. If you made this file from a source, edit the source and regenerate the file. Then run ${again} again.` : `Next: reply to each thread with \`roast reply <id> "..."\`, add \`--resolve\` when you did what it asked, edit the file, then run ${again} again.`
  );
  return out.join("\n");
}
function formatQuestion(thread, displayPath) {
  return [
    `Question on ${displayPath}: answer now, don't edit the file`,
    "",
    threadBlock(thread, [], whereFor(displayPath)),
    "",
    `Next: reply with \`roast reply ${thread.id} "..."\`, then run \`roast ${shellArg(displayPath)}\` to keep waiting.`
  ].join("\n");
}
function formatTimeout(displayPath) {
  return `Nothing new on ${displayPath} yet: run \`roast ${shellArg(displayPath)}\` again to keep waiting.`;
}
function formatFinished(displayPath) {
  return `The review of ${displayPath} is finished: every thread is resolved. Carry on with your task.`;
}

// src/server/client.ts
import http from "node:http";
function requestJson(port, method, path7, body, timeoutMs = 5e3) {
  return new Promise((resolve, reject) => {
    const payload = body === void 0 ? void 0 : JSON.stringify(body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path: path7,
        timeout: timeoutMs,
        headers: payload === void 0 ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          text += chunk;
        });
        res.on("end", () => {
          let parsed = void 0;
          try {
            parsed = text ? JSON.parse(text) : void 0;
          } catch {
            parsed = text;
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
        res.on("error", reject);
      }
    );
    req.on("timeout", () => req.destroy(new Error("request timed out")));
    req.on("error", reject);
    req.end(payload);
  });
}

// src/server/port.ts
import { createHash } from "node:crypto";
import http2 from "node:http";
var PORT_BASE = 4e4;
var PORT_RANGE = 1e4;
var PORT_TRIES = 8;
var PROBE_HEADER = "x-roast-probe";
function derivePort(absPath) {
  const hash = createHash("sha256").update(absPath).digest();
  return PORT_BASE + hash.readUInt32BE(0) % PORT_RANGE;
}
function candidatePorts(absPath, envPort = process.env.ROAST_PORT) {
  const fixed = parseEnvPort(envPort);
  if (fixed !== void 0) return [fixed];
  const base = derivePort(absPath);
  return Array.from({ length: PORT_TRIES }, (_, i) => base + i).filter((p) => p <= 65535);
}
function parseEnvPort(value) {
  if (value === void 0 || value.trim() === "") return void 0;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error(`ROAST_PORT must be a port number, got "${value}"`);
  return n;
}
function probeHealth(port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const req = http2.get(
      { host: "127.0.0.1", port, path: "/api/health", headers: { [PROBE_HEADER]: "1" }, timeout: timeoutMs },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
          if (body.length > 64 * 1024) req.destroy();
        });
        res.on("end", () => {
          try {
            const data = JSON.parse(body);
            if (res.statusCode === 200 && typeof data.path === "string" && typeof data.session === "string") {
              resolve(data);
            } else resolve(null);
          } catch {
            resolve(null);
          }
        });
        res.on("error", () => resolve(null));
      }
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(null));
  });
}
async function findRunningServer(absPath, envPort = process.env.ROAST_PORT) {
  const fixed = parseEnvPort(envPort);
  if (fixed === 0) return null;
  for (const port of candidatePorts(absPath, envPort)) {
    const health = await probeHealth(port);
    if (health?.path === absPath) return port;
  }
  return null;
}
function tryListen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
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
async function listenForFile(server, absPath, envPort = process.env.ROAST_PORT) {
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

// src/server/server.ts
import { randomBytes as randomBytes2 } from "node:crypto";
import fs4 from "node:fs";
import http3 from "node:http";

// src/shared/api.ts
function canSubmit(state) {
  const hasDrafts = state.threads.some((t) => t.messages.some((m) => m.status === "draft"));
  if (hasDrafts) return true;
  return state.threads.every((t) => t.state === "resolved");
}

// src/shared/types.ts
var STATE_VERSION = 1;
function mentionsAgent(text) {
  return /(^|[^\w@])@agent\b/i.test(text);
}

// src/store/state.ts
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
var STATE_DIR = ".roast";
function statePathFor(absFile) {
  return path.join(path.dirname(absFile), STATE_DIR, `${path.basename(absFile)}.json`);
}
function reviewedFileFor(statePath) {
  const base = path.basename(statePath).replace(/\.json$/, "");
  return path.join(path.dirname(path.dirname(statePath)), base);
}
function newState(absFile) {
  return { version: STATE_VERSION, file: path.basename(absFile), round: 1, finished: false, threads: [] };
}
var StateFileError = class extends Error {
};
function readState(statePath) {
  let raw;
  try {
    raw = fs.readFileSync(statePath, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw new StateFileError(`can't read ${statePath}: ${err.message}`);
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new StateFileError(`${statePath} isn't valid JSON`);
  }
  if (!isReviewState(data)) throw new StateFileError(`${statePath} isn't a roast review file this version understands`);
  return data;
}
function loadState(absFile) {
  return readState(statePathFor(absFile)) ?? newState(absFile);
}
function saveState(statePath, state) {
  const dir = path.dirname(statePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(statePath)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, statePath);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
    }
    throw err;
  }
}
function newThreadId(state) {
  const taken = new Set(state.threads.map((t) => t.id));
  for (let i = 0; i < 1e4; i++) {
    const id = `c_${randomBytes(2).toString("hex")}`;
    if (!taken.has(id)) return id;
  }
  throw new Error("ran out of thread ids");
}
function newMessageId(state) {
  const taken = new Set(state?.threads.flatMap((t) => t.messages.map((m) => m.id)) ?? []);
  for (; ; ) {
    const id = `m_${randomBytes(4).toString("hex")}`;
    if (!taken.has(id)) return id;
  }
}
function isReviewState(data) {
  if (typeof data !== "object" || data === null) return false;
  const s = data;
  return s.version === STATE_VERSION && typeof s.file === "string" && typeof s.round === "number" && typeof s.finished === "boolean" && Array.isArray(s.threads) && s.threads.every(
    (t) => typeof t === "object" && t !== null && typeof t.id === "string" && Array.isArray(t.messages)
  );
}

// src/store/review.ts
var ReviewError = class extends Error {
  status;
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
function findThread(state, threadId) {
  const thread = state.threads.find((t) => t.id === threadId);
  if (!thread) throw new ReviewError(404, `no thread ${threadId}`);
  return thread;
}
function findMessage(state, messageId) {
  for (const thread of state.threads) {
    const message = thread.messages.find((m) => m.id === messageId);
    if (message) return { thread, message };
  }
  throw new ReviewError(404, `no message ${messageId}`);
}
function cleanText(text) {
  if (typeof text !== "string" || text.trim() === "") throw new ReviewError(400, "text must be a non-empty string");
  return text;
}
var EDGE = 1e-6;
function validateRect(rect) {
  if (typeof rect !== "object" || rect === null) throw new ReviewError(400, "anchor.rect must be an object");
  const r = rect;
  const frac = (n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1;
  if (!frac(r.x) || !frac(r.y) || !frac(r.w) || !frac(r.h) || r.w === 0 || r.h === 0 || r.x + r.w > 1 + EDGE || r.y + r.h > 1 + EDGE) {
    throw new ReviewError(400, "anchor.rect needs x, y, w, h as fractions of the page, inside it, with w and h above 0");
  }
  return { x: r.x, y: r.y, w: r.w, h: r.h };
}
function validateAnchor(anchor) {
  if (typeof anchor !== "object" || anchor === null) throw new ReviewError(400, "anchor must be an object");
  const a = anchor;
  if (typeof a.quote !== "string") throw new ReviewError(400, "anchor needs a quote");
  let out;
  if (a.page !== void 0) {
    if (typeof a.page !== "number" || !Number.isInteger(a.page) || a.page < 1) throw new ReviewError(400, "anchor.page must be a 1-based page number");
    if (a.startLine !== 0 || a.endLine !== 0) throw new ReviewError(400, "a page anchor has startLine and endLine 0");
    out = { quote: a.quote, startLine: 0, endLine: 0, page: a.page };
    if (a.rect !== void 0) out.rect = validateRect(a.rect);
  } else {
    const isLine = (n) => typeof n === "number" && Number.isInteger(n) && n >= 1;
    if (!isLine(a.startLine) || !isLine(a.endLine) || a.endLine < a.startLine) {
      throw new ReviewError(400, "anchor needs a quote and 1-based startLine <= endLine");
    }
    if (a.rect !== void 0) throw new ReviewError(400, "anchor.rect needs a page");
    out = { quote: a.quote, startLine: a.startLine, endLine: a.endLine };
  }
  if ("hint" in a) out.hint = a.hint;
  return out;
}
function yourMessage(state, text) {
  const tagged = mentionsAgent(text);
  const message = {
    id: newMessageId(state),
    author: "you",
    text,
    createdAt: (/* @__PURE__ */ new Date()).toISOString(),
    status: tagged ? "sent" : "draft",
    mentionsAgent: tagged
  };
  if (tagged) message.round = state.round;
  return message;
}
function createThread(state, anchor, text) {
  const body = cleanText(text);
  const thread = {
    id: newThreadId(state),
    anchor: anchor === null ? null : validateAnchor(anchor),
    state: "open",
    lost: false,
    messages: []
  };
  const message = yourMessage(state, body);
  thread.messages.push(message);
  state.threads.push(thread);
  return { thread, question: message.mentionsAgent };
}
function setThreadState(thread, next, by) {
  thread.state = next;
  if (next === "resolved") thread.resolvedBy = by;
  else delete thread.resolvedBy;
}
function replyToThread(state, threadId, text) {
  const body = cleanText(text);
  const thread = findThread(state, threadId);
  const message = yourMessage(state, body);
  thread.messages.push(message);
  setThreadState(thread, "open", "you");
  return { thread, question: message.mentionsAgent };
}
function updateThread(state, threadId, patch) {
  if (typeof patch !== "object" || patch === null) throw new ReviewError(400, "body must be an object");
  const p = patch;
  const thread = findThread(state, threadId);
  if (p.state !== void 0 && p.state !== "open" && p.state !== "resolved") {
    throw new ReviewError(400, 'state must be "open" or "resolved"');
  }
  if (p.lost !== void 0 && typeof p.lost !== "boolean") throw new ReviewError(400, "lost must be a boolean");
  const anchor = p.anchor === void 0 ? void 0 : validateAnchor(p.anchor);
  if (p.state !== void 0) setThreadState(thread, p.state, "you");
  if (anchor !== void 0) {
    if (thread.anchor === null) throw new ReviewError(400, "a whole-file thread has no anchor to move");
    if (thread.anchor.picture !== void 0) anchor.picture = thread.anchor.picture;
    thread.anchor = anchor;
  }
  if (p.lost !== void 0) thread.lost = p.lost;
  return thread;
}
function draftOrRefuse(state, messageId) {
  const found = findMessage(state, messageId);
  if (found.message.status !== "draft") throw new ReviewError(409, "only drafts can be changed");
  return found;
}
function editDraft(state, messageId, text) {
  const body = cleanText(text);
  const { thread, message } = draftOrRefuse(state, messageId);
  message.text = body;
  if (mentionsAgent(body)) {
    message.mentionsAgent = true;
    message.status = "sent";
    message.round = state.round;
    return { thread, question: true };
  }
  return { thread, question: false };
}
function deleteDraft(state, messageId) {
  const { thread, message } = draftOrRefuse(state, messageId);
  thread.messages = thread.messages.filter((m) => m !== message);
  if (thread.messages.length === 0) {
    state.threads = state.threads.filter((t) => t !== thread);
    return null;
  }
  return thread;
}
function submit(state) {
  if (!canSubmit(state)) throw new ReviewError(409, "nothing to submit: no drafts, and some threads are still open");
  const drafts = state.threads.flatMap((t) => t.messages.filter((m) => m.status === "draft"));
  if (drafts.length === 0) {
    state.finished = true;
    return { outcome: "finished" };
  }
  const closedRound = state.round;
  for (const m of drafts) {
    m.status = "sent";
    m.round = closedRound;
  }
  state.round = closedRound + 1;
  return { outcome: "submitted", closedRound };
}
function addAgentReply(state, threadId, text, resolve = false) {
  if (typeof threadId !== "string") throw new ReviewError(400, "threadId must be a string");
  if (typeof resolve !== "boolean") throw new ReviewError(400, "resolve must be a boolean");
  const body = cleanText(text);
  const thread = findThread(state, threadId);
  thread.messages.push({
    id: newMessageId(state),
    author: "agent",
    text: body,
    createdAt: (/* @__PURE__ */ new Date()).toISOString(),
    status: "sent",
    mentionsAgent: false,
    round: state.round
  });
  if (resolve) setThreadState(thread, "resolved", "agent");
  return thread;
}

// src/store/picture.ts
import fs2 from "node:fs";
import path2 from "node:path";
import zlib from "node:zlib";
var MAX_PICTURE_BYTES = 2 * 1024 * 1024;
var PREFIX = "data:image/png;base64,";
var SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
function isPng(buf) {
  if (buf.length < SIGNATURE.length + 12 * 2 + 13 || !buf.subarray(0, 8).equals(SIGNATURE)) return false;
  let at = 8;
  let first = true;
  while (at + 12 <= buf.length) {
    const length = buf.readUInt32BE(at);
    const type = buf.toString("latin1", at + 4, at + 8);
    const end = at + 12 + length;
    if (end > buf.length) return false;
    if (first) {
      if (type !== "IHDR" || length !== 13) return false;
      if (buf.readUInt32BE(at + 8) === 0 || buf.readUInt32BE(at + 12) === 0) return false;
      first = false;
    }
    const crc = buf.readUInt32BE(end - 4);
    if (zlib.crc32(buf.subarray(at + 4, end - 4)) !== crc) return false;
    if (type === "IEND") return end === buf.length;
    at = end;
  }
  return false;
}
function decodePicture(value) {
  if (typeof value !== "string" || !value.startsWith(PREFIX)) {
    throw new ReviewError(400, "picture must be a data:image/png;base64 URL");
  }
  const b64 = value.slice(PREFIX.length);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4 !== 0) throw new ReviewError(400, "picture isn't valid base64");
  if (b64.length / 4 * 3 > MAX_PICTURE_BYTES + 2) throw new ReviewError(413, "picture is larger than 2 MB");
  const buf = Buffer.from(b64, "base64");
  if (buf.length > MAX_PICTURE_BYTES) throw new ReviewError(413, "picture is larger than 2 MB");
  if (!isPng(buf)) throw new ReviewError(400, "picture isn't a PNG");
  return buf;
}
function pictureRelPath(absFile, threadId) {
  return `${STATE_DIR}/${path2.basename(absFile)}.pictures/${threadId}.png`;
}
function savePicture(absFile, threadId, png) {
  const rel = pictureRelPath(absFile, threadId);
  const abs = path2.join(path2.dirname(absFile), ...rel.split("/"));
  fs2.mkdirSync(path2.dirname(abs), { recursive: true });
  fs2.writeFileSync(abs, png);
  return rel;
}
function removePicture(absFile, rel) {
  if (!rel) return;
  const dir = path2.join(path2.dirname(absFile), STATE_DIR, `${path2.basename(absFile)}.pictures`);
  const abs = path2.resolve(path2.dirname(absFile), rel);
  if (path2.dirname(abs) !== dir) return;
  try {
    fs2.rmSync(abs, { force: true });
  } catch {
  }
}

// src/server/static.ts
import fs3 from "node:fs";
import path3 from "node:path";
import { fileURLToPath } from "node:url";
var CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".pdf": "application/pdf"
};
function contentTypeFor(file) {
  return CONTENT_TYPES[path3.extname(file).toLowerCase()] ?? "application/octet-stream";
}
function resolveUiDir(env = process.env, moduleUrl = import.meta.url) {
  if (env.ROAST_UI_DIR) return path3.resolve(env.ROAST_UI_DIR);
  const here = path3.dirname(fileURLToPath(moduleUrl));
  for (const candidate of [path3.join(here, "ui"), path3.join(here, "..", "..", "dist", "ui")]) {
    if (fs3.existsSync(path3.join(candidate, "index.html"))) return candidate;
  }
  return null;
}
var PLACEHOLDER_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>roast</title></head>
<body style="font-family: system-ui, sans-serif; max-width: 36rem; margin: 4rem auto; padding: 0 1rem; line-height: 1.5">
<h1>roast</h1>
<p>The review tab isn't built yet. Run <code>npm run build:ui</code> in the roast folder, then reload this page.</p>
</body>
</html>
`;
function serveStatic(uiDir, pathname, req, res) {
  const head = req.method === "HEAD";
  const send = (status, type, body) => {
    res.writeHead(status, {
      "content-type": type,
      "content-length": Buffer.byteLength(body),
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff"
    });
    res.end(head ? void 0 : body);
  };
  const indexPath = uiDir ? path3.join(uiDir, "index.html") : null;
  if (pathname === "/" || pathname === "/index.html") {
    if (indexPath && fs3.existsSync(indexPath)) send(200, CONTENT_TYPES[".html"], fs3.readFileSync(indexPath));
    else send(200, CONTENT_TYPES[".html"], PLACEHOLDER_HTML);
    return;
  }
  if (!uiDir) {
    send(404, "text/plain; charset=utf-8", "not found\n");
    return;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    send(400, "text/plain; charset=utf-8", "bad path\n");
    return;
  }
  const root = path3.resolve(uiDir);
  const file = path3.resolve(root, "." + decoded);
  if (decoded.includes("\0") || !file.startsWith(root + path3.sep)) {
    send(404, "text/plain; charset=utf-8", "not found\n");
    return;
  }
  let stat;
  try {
    stat = fs3.statSync(file);
  } catch {
    send(404, "text/plain; charset=utf-8", "not found\n");
    return;
  }
  if (!stat.isFile()) {
    send(404, "text/plain; charset=utf-8", "not found\n");
    return;
  }
  send(200, contentTypeFor(file), fs3.readFileSync(file));
}

// src/server/server.ts
var MAX_BODY = 1024 * 1024;
var MAX_THREAD_BODY = 3 * 1024 * 1024;
var HttpError = class extends Error {
  status;
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  res.end(text);
}
function readJson(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new HttpError(413, "body too large"));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (size > limit) return;
      const raw = Buffer.concat(chunks).toString("utf8");
      if (raw.trim() === "") return resolve(void 0);
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new HttpError(400, "body isn't valid JSON"));
      }
    });
    req.on("error", reject);
  });
}
function field(body, key) {
  return typeof body === "object" && body !== null ? body[key] : void 0;
}
function createRoastServer(opts) {
  const session = randomBytes2(8).toString("hex");
  const state = opts.state;
  let rev = 1;
  let accepting = true;
  let resolveWake;
  const wake = new Promise((resolve) => {
    resolveWake = resolve;
  });
  const port = () => {
    const address = server.address();
    return typeof address === "object" && address ? address.port : 0;
  };
  const changed = () => {
    saveState(opts.statePath, state);
    rev += 1;
  };
  const endWait = (reason) => {
    accepting = false;
    resolveWake(reason);
  };
  const mutate = (fn) => {
    if (!accepting) throw new HttpError(503, "roast is ending this wait; try again when it restarts");
    const before = JSON.stringify(state);
    try {
      const result = fn();
      changed();
      return result;
    } catch (err) {
      const restored = JSON.parse(before);
      Object.assign(state, restored);
      throw err;
    }
  };
  const threadResponse = (thread) => ({ rev, thread });
  const hostAllowed = (host) => host === `127.0.0.1:${port()}` || host === `localhost:${port()}`;
  const originAllowed = (origin) => origin === void 0 || origin === `http://127.0.0.1:${port()}` || origin === `http://localhost:${port()}`;
  const handleApi = async (req, res, pathname) => {
    const method = req.method ?? "GET";
    const parts = pathname.split("/").filter(Boolean).slice(1);
    const route = (m, ...segments) => method === m && parts.length === segments.length && segments.every((s, i) => s === "*" || s === parts[i]);
    if (route("GET", "health")) {
      if (req.headers[PROBE_HEADER] === void 0) opts.onTabHealth?.();
      const body = { session, rev, path: opts.absPath };
      return sendJson(res, 200, body);
    }
    if (route("GET", "state")) {
      const type = fileTypeFor(opts.absPath) ?? { kind: "markdown" };
      let text = "";
      if (isTextKind(type.kind)) {
        try {
          text = fs4.readFileSync(opts.absPath, "utf8");
        } catch {
          throw new HttpError(500, "can't read the reviewed file");
        }
      }
      const body = { session, rev, displayPath: opts.displayPath, kind: type.kind, language: type.language, text, state };
      return sendJson(res, 200, body);
    }
    if (route("GET", "file")) {
      let bytes;
      try {
        bytes = fs4.readFileSync(opts.absPath);
      } catch {
        throw new HttpError(500, "can't read the reviewed file");
      }
      res.writeHead(200, {
        "content-type": contentTypeFor(opts.absPath),
        "content-length": bytes.length,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff"
      });
      res.end(bytes);
      return;
    }
    if (route("POST", "threads")) {
      const body = await readJson(req, MAX_THREAD_BODY);
      const rawPicture = field(body, "picture");
      let picture = null;
      if (rawPicture !== void 0) {
        const anchor = field(body, "anchor");
        if (isTextKind((fileTypeFor(opts.absPath) ?? { kind: "markdown" }).kind)) {
          throw new HttpError(400, "pictures are for PDF and image reviews");
        }
        if (field(anchor, "rect") === void 0) throw new HttpError(400, "a picture goes with a region comment (anchor.rect)");
        picture = decodePicture(rawPicture);
      }
      const { thread, question } = mutate(() => {
        const made = createThread(state, field(body, "anchor") ?? null, field(body, "text"));
        if (picture && made.thread.anchor) made.thread.anchor.picture = savePicture(opts.absPath, made.thread.id, picture);
        return made;
      });
      sendJson(res, 200, threadResponse(thread));
      if (question) endWait({ kind: "question", threadId: thread.id });
      return;
    }
    if (route("POST", "threads", "*", "messages")) {
      const body = await readJson(req);
      const { thread, question } = mutate(() => replyToThread(state, parts[1], field(body, "text")));
      sendJson(res, 200, threadResponse(thread));
      if (question) endWait({ kind: "question", threadId: thread.id });
      return;
    }
    if (route("PATCH", "threads", "*")) {
      const body = await readJson(req);
      const thread = mutate(() => updateThread(state, parts[1], body));
      return sendJson(res, 200, threadResponse(thread));
    }
    if (route("PATCH", "messages", "*")) {
      const body = await readJson(req);
      const { thread, question } = mutate(() => editDraft(state, parts[1], field(body, "text")));
      sendJson(res, 200, threadResponse(thread));
      if (question) endWait({ kind: "question", threadId: thread.id });
      return;
    }
    if (route("DELETE", "messages", "*")) {
      const owner = state.threads.find((t) => t.messages.some((m) => m.id === parts[1]));
      const picture = owner?.anchor?.picture;
      const thread = mutate(() => deleteDraft(state, parts[1]));
      if (owner && thread === null) removePicture(opts.absPath, picture);
      return sendJson(res, 200, threadResponse(thread));
    }
    if (route("POST", "submit")) {
      const result = mutate(() => submit(state));
      const body = { rev, outcome: result.outcome };
      sendJson(res, 200, body);
      endWait(result.outcome === "finished" ? { kind: "finished" } : { kind: "submitted", closedRound: result.closedRound });
      return;
    }
    if (route("POST", "agent-replies")) {
      const body = await readJson(req);
      const thread = mutate(() => addAgentReply(state, field(body, "threadId"), field(body, "text"), field(body, "resolve") ?? false));
      return sendJson(res, 200, threadResponse(thread));
    }
    throw new HttpError(404, `no such endpoint: ${method} ${pathname}`);
  };
  const server = http3.createServer((req, res) => {
    const handle = async () => {
      if (!hostAllowed(req.headers.host)) throw new HttpError(403, "wrong host");
      const method = req.method ?? "GET";
      if (method !== "GET" && method !== "HEAD" && !originAllowed(req.headers.origin)) {
        throw new HttpError(403, "cross-origin request refused");
      }
      let pathname;
      try {
        pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      } catch {
        throw new HttpError(400, "bad URL");
      }
      if (pathname === "/api" || pathname.startsWith("/api/")) return handleApi(req, res, pathname);
      if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "method not allowed");
      serveStatic(opts.uiDir, pathname, req, res);
    };
    handle().catch((err) => {
      const status = err instanceof HttpError || err instanceof ReviewError ? err.status : 500;
      const message = status === 500 ? "internal error" : err.message;
      if (status === 500) process.stderr.write(`roast: ${err?.message ?? String(err)}
`);
      if (res.headersSent) res.end();
      else sendJson(res, status, { error: message });
    });
  });
  return {
    server,
    session,
    getRev: () => rev,
    getState: () => state,
    wake,
    stopChanges: () => {
      accepting = false;
    },
    close: () => new Promise((resolve) => {
      if (!server.listening) return resolve();
      server.close(() => resolve());
      server.closeAllConnections();
    })
  };
}

// src/cli/azulejo.ts
import { execFile } from "node:child_process";
import fs5 from "node:fs";
import os from "node:os";
import path4 from "node:path";
var AZJ_TIMEOUT_MS = 5e3;
function inAzulejo(env = process.env) {
  return Boolean(env.AZULEJO_TILE_ID && env.AZULEJO_SOCKET) && env.ROAST_AZULEJO !== "0";
}
function bundleCandidates(env = process.env) {
  const override = env.ROAST_AZJ_CANDIDATES;
  if (override !== void 0) return override.split(path4.delimiter).filter(Boolean);
  const inApp = path4.join("Azulejo.app", "Contents", "MacOS", "azj");
  return [path4.join("/Applications", inApp), path4.join(os.homedir(), "Applications", inApp)];
}
function isExecutableFile(file) {
  try {
    if (!fs5.statSync(file).isFile()) return false;
    fs5.accessSync(file, fs5.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
function findAzj(env = process.env, bundles = bundleCandidates(env)) {
  const candidates = [];
  if (env.ROAST_AZJ) candidates.push(env.ROAST_AZJ);
  for (const dir of (env.PATH ?? "").split(path4.delimiter)) if (dir) candidates.push(path4.join(dir, "azj"));
  candidates.push(...bundles);
  return candidates.find(isExecutableFile) ?? null;
}
var cachedAzj;
function azjPath() {
  cachedAzj ??= { path: findAzj() };
  return cachedAzj.path;
}
function azj(args) {
  return new Promise((resolve) => {
    const bin = azjPath();
    if (!bin) return resolve({ ok: false, stdout: "", why: "not on PATH or in Azulejo.app" });
    try {
      execFile(bin, args, { timeout: AZJ_TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (err, stdout) => {
        if (!err) return resolve({ ok: true, stdout: String(stdout) });
        const e = err;
        const why = e.code === "ENOENT" ? "not found" : e.killed ? "timed out" : typeof e.code === "number" ? `exit ${e.code}` : "failed";
        resolve({ ok: false, stdout: String(stdout ?? ""), why });
      });
    } catch {
      resolve({ ok: false, stdout: "", why: "failed" });
    }
  });
}
async function openTile(url) {
  const res = await azj(["browser", "open", "--url", url]);
  if (!res.ok) return { why: res.why ?? "failed" };
  const m = /^tile\s+(\S+)\s*$/m.exec(res.stdout);
  return m ? { tile: m[1] } : { why: "unexpected output" };
}
async function tileShowsReview(id, port) {
  const res = await azj(["tile", "get", "--tile", id, "--json"]);
  if (!res.ok) return false;
  let data;
  try {
    data = JSON.parse(res.stdout);
  } catch {
    return false;
  }
  const kinds = [];
  const urls = [];
  collect(data, kinds, urls, 0);
  return kinds.includes("browser") && urls.some((u) => isReviewUrl(u, port));
}
function collect(value, kinds, urls, depth) {
  if (depth > 6 || typeof value !== "object" || value === null) return;
  if (Array.isArray(value)) {
    for (const v of value) collect(v, kinds, urls, depth + 1);
    return;
  }
  for (const [key, v] of Object.entries(value)) {
    if (typeof v === "string") {
      if (key === "kind") kinds.push(v);
      else if (/^(url|current_?url)$/i.test(key)) urls.push(v);
    } else collect(v, kinds, urls, depth + 1);
  }
}
function isReviewUrl(raw, port) {
  try {
    const u = new URL(raw);
    return u.protocol === "http:" && u.hostname === "127.0.0.1" && u.port === String(port);
  } catch {
    return false;
  }
}
async function closeTileIfReview(id, port) {
  if (await tileShowsReview(id, port)) await azj(["tile", "close", "--tile", id]);
}
function tileFileFor(statePath) {
  return path4.join(path4.dirname(statePath), `.${path4.basename(statePath, ".json")}.azulejo.json`);
}
function readTile(statePath) {
  try {
    const data = JSON.parse(fs5.readFileSync(tileFileFor(statePath), "utf8"));
    return typeof data.tile === "string" && data.tile !== "" ? data.tile : null;
  } catch {
    return null;
  }
}
function writeTile(statePath, tile) {
  try {
    fs5.mkdirSync(path4.dirname(statePath), { recursive: true });
    fs5.writeFileSync(tileFileFor(statePath), JSON.stringify({ tile }) + "\n", "utf8");
  } catch {
  }
}
function forgetTile(statePath) {
  try {
    fs5.rmSync(tileFileFor(statePath), { force: true });
  } catch {
  }
}

// src/store/find.ts
import fs6 from "node:fs";
import path5 from "node:path";
var MAX_SEARCH_DEPTH = 6;
function findStateFiles(root, maxDepth = MAX_SEARCH_DEPTH) {
  const found = [];
  const walk = (dir, depth) => {
    let entries;
    try {
      entries = fs6.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = path5.join(dir, entry.name);
      if (entry.name === STATE_DIR) {
        found.push(...stateFilesIn(full));
        continue;
      }
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      if (depth < maxDepth) walk(full, depth + 1);
    }
  };
  walk(root, 0);
  return found.sort();
}
function stateFilesIn(dir) {
  try {
    return fs6.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith(".json") && !e.name.startsWith(".")).map((e) => path5.join(dir, e.name));
  } catch {
    return [];
  }
}
function readStates(statePaths) {
  const out = [];
  for (const statePath of statePaths) {
    try {
      const state = readState(statePath);
      if (state) out.push({ statePath, state });
    } catch (err) {
      if (!(err instanceof StateFileError)) throw err;
    }
  }
  return out;
}

// src/cli/main.ts
var DEFAULT_TIMEOUT_SECONDS = 6600;
var BROWSER_WAIT_MS = 2500;
var FLUSH_MS = 300;
var REPLY_USAGE = `roast reply <thread-id> "<text>" [--resolve] [--file <path>]`;
var USAGE = `Usage:
  roast <file.md> [--timeout <seconds>]
      Open the file for review in the browser and wait for the user.
  ${REPLY_USAGE}
      Reply to a thread. --resolve also resolves it: use it when you did what
      the comment asked; leave it off when you pushed back or asked a question.
`;
var CliError = class extends Error {
  code;
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
};
function parseArgs(argv, valueOptions, flagOptions = []) {
  const positionals = [];
  const options = /* @__PURE__ */ new Map();
  const flags = /* @__PURE__ */ new Set();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      if (flagOptions.includes(name)) {
        if (eq !== -1) throw new CliError(`--${name} takes no value`);
        flags.add(name);
        continue;
      }
      if (!valueOptions.includes(name)) throw new CliError(`unknown option --${name}`);
      const value = eq === -1 ? argv[++i] : arg.slice(eq + 1);
      if (value === void 0) throw new CliError(`--${name} needs a value`);
      options.set(name, value);
    } else positionals.push(arg);
  }
  return { positionals, options, flags };
}
function displayPathFor(arg, cwd = process.cwd()) {
  if (!path6.isAbsolute(arg)) return arg;
  const rel = path6.relative(cwd, arg);
  return rel && !rel.startsWith("..") && !path6.isAbsolute(rel) ? rel : arg;
}
function parseTimeout(value, source) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new CliError(`${source} must be a positive number of seconds, got "${value}"`);
  return Math.min(n * 1e3, 2 ** 31 - 1);
}
function openBrowser(url) {
  const [cmd, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => process.stderr.write(`roast: couldn't open a browser; open ${url} yourself
`));
    child.unref();
  } catch {
    process.stderr.write(`roast: couldn't open a browser; open ${url} yourself
`);
  }
}
async function openReview(url, port, statePath, stillWanted) {
  if (inAzulejo()) {
    const stored = readTile(statePath);
    if (stored && await tileShowsReview(stored, port)) return;
    if (!stillWanted()) return;
    const opened = await openTile(url);
    if ("tile" in opened) {
      writeTile(statePath, opened.tile);
      return;
    }
    if (stored) forgetTile(statePath);
    process.stderr.write(`roast: couldn't open an Azulejo tile (azj ${opened.why}); using the system browser
`);
    if (!stillWanted()) return;
  }
  openBrowser(url);
}
async function closeReviewTile(port, statePath) {
  const stored = readTile(statePath);
  if (!stored) return;
  if (inAzulejo()) await closeTileIfReview(stored, port);
  forgetTile(statePath);
}
function browserWaitMs() {
  const n = Number(process.env.ROAST_BROWSER_WAIT_MS);
  return process.env.ROAST_BROWSER_WAIT_MS && Number.isFinite(n) && n >= 0 ? n : BROWSER_WAIT_MS;
}
var delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function review(argv) {
  const { positionals, options } = parseArgs(argv, ["timeout"]);
  if (positionals.length !== 1) throw new CliError(positionals.length ? "give one file to review" : USAGE.trimEnd());
  const arg = positionals[0];
  const absPath = path6.resolve(arg);
  const displayPath = displayPathFor(arg);
  if (!fileTypeFor(absPath)) throw new CliError(`roast can't review ${displayPath}: it takes markdown, code and text files, PDFs and images`);
  let stat;
  try {
    stat = fs7.statSync(absPath);
  } catch {
    throw new CliError(`${displayPath} doesn't exist`);
  }
  if (!stat.isFile()) throw new CliError(`${displayPath} isn't a file`);
  const timeoutMs = options.has("timeout") ? parseTimeout(options.get("timeout"), "--timeout") : process.env.ROAST_TIMEOUT ? parseTimeout(process.env.ROAST_TIMEOUT, "ROAST_TIMEOUT") : DEFAULT_TIMEOUT_SECONDS * 1e3;
  const statePath = statePathFor(absPath);
  let state;
  try {
    state = loadState(absPath);
  } catch (err) {
    if (err instanceof StateFileError) throw new CliError(err.message);
    throw err;
  }
  state.finished = false;
  state.file = path6.basename(absPath);
  let signalled = false;
  let onSignal = () => {
    signalled = true;
  };
  const signalHandler = () => onSignal();
  process.once("SIGINT", signalHandler);
  process.once("SIGTERM", signalHandler);
  let tabSeen = false;
  let waiting = true;
  let browserTimer;
  let opening;
  const app = createRoastServer({
    absPath,
    displayPath,
    statePath,
    state,
    uiDir: resolveUiDir(),
    onTabHealth: () => {
      tabSeen = true;
      if (browserTimer) clearTimeout(browserTimer);
    }
  });
  let listened;
  try {
    listened = await listenForFile(app.server, absPath);
  } catch (err) {
    throw new CliError(err.message);
  }
  if (listened.kind === "busy") {
    throw new CliError(`a review of ${displayPath} is already waiting at http://127.0.0.1:${listened.port}/`, 2);
  }
  saveState(statePath, state);
  const url = `http://127.0.0.1:${listened.port}/`;
  process.stderr.write(`roast: waiting for your review of ${displayPath} at ${url}
`);
  const browserOn = process.env.ROAST_NO_BROWSER !== "1";
  if (browserOn) {
    browserTimer = setTimeout(() => {
      if (!tabSeen) opening = openReview(url, listened.port, statePath, () => !tabSeen && waiting);
    }, browserWaitMs());
  }
  const outcome = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ kind: "timeout" }), timeoutMs);
    onSignal = () => resolve({ kind: "timeout" });
    if (signalled) onSignal();
    void app.wake.then((reason) => {
      clearTimeout(timer);
      resolve(reason);
    });
  });
  waiting = false;
  if (browserTimer) clearTimeout(browserTimer);
  app.stopChanges();
  if (outcome.kind !== "timeout") await delay(FLUSH_MS);
  await app.close();
  saveState(statePath, app.getState());
  await opening;
  if (outcome.kind === "finished") {
    if (browserOn) await closeReviewTile(listened.port, statePath);
    else forgetTile(statePath);
  }
  const final = app.getState();
  switch (outcome.kind) {
    case "question":
      return formatQuestion(findThread(final, outcome.threadId), displayPath);
    case "submitted":
      return formatRound(final, outcome.closedRound, displayPath);
    case "finished":
      return formatFinished(displayPath);
    case "timeout":
      return formatTimeout(displayPath);
  }
}
function findByThreadId(threadId, file) {
  let loaded;
  if (file !== void 0) {
    const absPath = path6.resolve(file);
    const statePath = statePathFor(absPath);
    let state;
    try {
      state = readState(statePath);
    } catch (err) {
      if (err instanceof StateFileError) throw new CliError(err.message);
      throw err;
    }
    if (!state) throw new CliError(`no review found for ${displayPathFor(file)}; run \`roast ${file}\` first`);
    loaded = [{ statePath, state }];
  } else {
    loaded = readStates(findStateFiles(process.cwd()));
  }
  const matches = loaded.filter((l) => l.state.threads.some((t) => t.id === threadId));
  if (matches.length === 1) return { ...matches[0], absPath: reviewedFileFor(matches[0].statePath) };
  if (matches.length > 1) {
    const files = matches.map((m) => displayPathFor(reviewedFileFor(m.statePath))).join(", ");
    throw new CliError(`thread ${threadId} is in more than one review (${files}); pick one with --file`);
  }
  const open = loaded.flatMap((l) => l.state.threads.filter((t) => t.state === "open").map((t) => t.id));
  const where = file !== void 0 ? `in the review of ${displayPathFor(file)}` : "under this folder";
  throw new CliError(
    open.length ? `no thread ${threadId} ${where}. Open threads: ${open.join(", ")}` : `no thread ${threadId}, and no open threads ${where}`
  );
}
async function reply(argv) {
  const { positionals, options, flags } = parseArgs(argv, ["file"], ["resolve"]);
  const [threadId, ...words] = positionals;
  const text = words.join(" ");
  if (!threadId || text.trim() === "") throw new CliError(`usage: ${REPLY_USAGE}`);
  const resolve = flags.has("resolve");
  const found = findByThreadId(threadId, options.get("file"));
  const shown = displayPathFor(found.absPath);
  const done = `Replied to ${threadId} on ${shown}${resolve ? " and resolved it" : ""}.`;
  let port;
  try {
    port = await findRunningServer(found.absPath);
  } catch (err) {
    throw new CliError(err.message);
  }
  if (port !== null) {
    try {
      const body = resolve ? { threadId, text, resolve } : { threadId, text };
      const res = await requestJson(port, "POST", "/api/agent-replies", body);
      if (res.status === 200) return done;
      if (res.status !== 503) {
        const error = res.body?.error ?? `HTTP ${res.status}`;
        throw new CliError(`the roast server refused the reply: ${error}`);
      }
    } catch (err) {
      if (err instanceof CliError) throw err;
    }
  }
  const state = readState(found.statePath) ?? found.state;
  try {
    addAgentReply(state, threadId, text, resolve);
  } catch (err) {
    throw new CliError(err.message);
  }
  saveState(found.statePath, state);
  return done;
}
async function main(argv) {
  try {
    if (argv[0] === "-h" || argv[0] === "--help" || argv[0] === "help") {
      process.stdout.write(USAGE);
      return 0;
    }
    const output = argv[0] === "reply" ? await reply(argv.slice(1)) : await review(argv);
    await new Promise((resolve) => process.stdout.write(output + "\n", () => resolve()));
    return 0;
  } catch (err) {
    if (err instanceof CliError) {
      process.stderr.write(err.message.includes("\n") ? `${err.message}
` : `roast: ${err.message}
`);
      return err.code;
    }
    process.stderr.write(`roast: ${err?.stack ?? String(err)}
`);
    return 1;
  }
}
process.exit(await main(process.argv.slice(2)));
export {
  displayPathFor
};
