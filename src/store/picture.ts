// Pictures of marked areas (PDF and image reviews): the tab sends a PNG data
// URL with a region comment; the server checks it really is a PNG and saves it
// at `<dir>/.roast/<basename>.pictures/<threadId>.png`.

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { STATE_DIR } from "./state.ts";
import { ReviewError } from "./review.ts";

/** Largest picture the server takes, decoded. */
export const MAX_PICTURE_BYTES = 2 * 1024 * 1024;

const PREFIX = "data:image/png;base64,";
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** True when the bytes are a whole, well-formed PNG: signature, IHDR first, every chunk's CRC right, IEND last. */
export function isPng(buf: Buffer): boolean {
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

/** The PNG bytes in a `data:image/png;base64,…` URL. Throws a 400 when it isn't one, a 413 when it's too big. */
export function decodePicture(value: unknown): Buffer {
  if (typeof value !== "string" || !value.startsWith(PREFIX)) {
    throw new ReviewError(400, "picture must be a data:image/png;base64 URL");
  }
  const b64 = value.slice(PREFIX.length);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4 !== 0) throw new ReviewError(400, "picture isn't valid base64");
  if ((b64.length / 4) * 3 > MAX_PICTURE_BYTES + 2) throw new ReviewError(413, "picture is larger than 2 MB");
  const buf = Buffer.from(b64, "base64");
  if (buf.length > MAX_PICTURE_BYTES) throw new ReviewError(413, "picture is larger than 2 MB");
  if (!isPng(buf)) throw new ReviewError(400, "picture isn't a PNG");
  return buf;
}

/** The picture's path relative to the reviewed file's folder, with forward slashes: `.roast/<basename>.pictures/<id>.png`. */
export function pictureRelPath(absFile: string, threadId: string): string {
  return `${STATE_DIR}/${path.basename(absFile)}.pictures/${threadId}.png`;
}

/** Saves a thread's picture next to the review state. Returns its path relative to the reviewed file's folder. */
export function savePicture(absFile: string, threadId: string, png: Buffer): string {
  const rel = pictureRelPath(absFile, threadId);
  const abs = path.join(path.dirname(absFile), ...rel.split("/"));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, png);
  return rel;
}

/** Removes a saved picture, if it's one of this file's. Never throws. */
export function removePicture(absFile: string, rel: string | undefined): void {
  if (!rel) return;
  const dir = path.join(path.dirname(absFile), STATE_DIR, `${path.basename(absFile)}.pictures`);
  const abs = path.resolve(path.dirname(absFile), rel);
  if (path.dirname(abs) !== dir) return;
  try {
    fs.rmSync(abs, { force: true });
  } catch {
    // nothing more to do
  }
}
