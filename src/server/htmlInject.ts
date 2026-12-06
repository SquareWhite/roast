// Adds one script tag to an HTML page as it streams through: right after the
// first <head …> open tag, else before </head>, else at the end. Comments,
// declarations and <?…> spans are skipped, so a "<head>" inside a comment
// doesn't swallow the tag. A byte-level scan: the markers are ASCII, safe in
// UTF-8; at most 8 bytes are held back across chunks.
//
// Copied from Plannotator: packages/shared/live-proxy-core.ts
// (createHtmlInjector), unchanged but for comments.
// Copyright (c) backnotprop and Plannotator contributors. Licence: MIT OR Apache-2.0.

const HEAD_OPEN = "<head";
const HEAD_CLOSE = "</head>";
const COMMENT_OPEN = "<!--";
const GT = 0x3e; /* > */
const LT = 0x3c; /* < */
const BANG = 0x21; /* ! */
const QUESTION = 0x3f; /* ? */
const HYPHEN = 0x2d; /* - */
/** Longest marker the scan must be able to defer is "</head>" (7 bytes), so
 * holding back 8 keeps every partial marker available for the next chunk. */
const HOLDBACK = 8;

type InjectorState = "searching" | "in-ignored-span" | "in-head-open-tag" | "done";

export function createHtmlInjector(injection: string) {
  const encoder = new TextEncoder();
  const injectionBytes = encoder.encode(injection);
  let state: InjectorState = "searching";
  /** While in-ignored-span: "comment" ends at --> / --!>, "gt" ends at >. */
  let ignoredSpanKind: "comment" | "gt" = "comment";
  let carry = new Uint8Array(0);

  function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
    const out = new Uint8Array(a.length + b.length);
    out.set(a, 0);
    out.set(b, a.length);
    return out;
  }

  function lowerAt(buf: Uint8Array, index: number): number {
    const byte = buf[index]!;
    return byte >= 0x41 && byte <= 0x5a ? byte + 0x20 : byte;
  }

  function matchesAt(buf: Uint8Array, index: number, marker: string): boolean {
    if (index + marker.length > buf.length) return false;
    for (let i = 0; i < marker.length; i++) {
      if (lowerAt(buf, index + i) !== marker.charCodeAt(i)) return false;
    }
    return true;
  }

  /** True when the byte after "<head" terminates the tag name. */
  function isHeadBoundary(byte: number): boolean {
    return byte === 0x3e /* > */
      || byte === 0x2f /* / */
      || byte === 0x20
      || byte === 0x09
      || byte === 0x0a
      || byte === 0x0c
      || byte === 0x0d;
  }

  /**
   * Classify an ignored span starting at a '<'. Returns null when this is not
   * one, or when the buffer does not yet hold enough bytes to tell "<!--" from
   * a bogus comment: undecided positions fall through to the holdback and are
   * re-examined against the next chunk.
   */
  function ignoredSpanAt(
    buf: Uint8Array,
    i: number,
  ): { kind: "comment" | "gt"; openLength: number } | null {
    const next = buf[i + 1];
    if (next === undefined) return null; // undecided: defer
    if (next === QUESTION) return { kind: "gt", openLength: 2 };
    if (next !== BANG) return null;
    if (matchesAt(buf, i, COMMENT_OPEN)) return { kind: "comment", openLength: COMMENT_OPEN.length };
    // "<!" that is not yet known to be "<!--" (chunk ends mid-marker): defer.
    if (i + COMMENT_OPEN.length > buf.length) return null;
    return { kind: "gt", openLength: 2 };
  }

  /**
   * End of the ignored span that is currently open, or -1 when this buffer
   * does not contain it yet. Comments accept the legacy "--!>" terminator
   * alongside "-->", matching the HTML parser's comment end states.
   */
  function ignoredSpanEnd(buf: Uint8Array, from: number): number {
    if (ignoredSpanKind === "gt") {
      const gt = buf.indexOf(GT, from);
      return gt === -1 ? -1 : gt + 1;
    }
    for (let i = from; i + 2 < buf.length; i++) {
      if (buf[i] !== HYPHEN || buf[i + 1] !== HYPHEN) continue;
      if (buf[i + 2] === GT) return i + 3;
      if (buf[i + 2] === BANG && buf[i + 3] === GT) return i + 4;
    }
    return -1;
  }

  /** Process buffered bytes, returning output and retaining a small carry. */
  function scan(buf: Uint8Array, flush: boolean): Uint8Array[] {
    const out: Uint8Array[] = [];
    let cursor = 0;

    while (cursor < buf.length && state !== "done") {
      if (state === "in-head-open-tag") {
        const gt = buf.indexOf(GT, cursor);
        if (gt === -1) {
          out.push(buf.subarray(cursor));
          cursor = buf.length;
          break;
        }
        out.push(buf.subarray(cursor, gt + 1));
        out.push(injectionBytes);
        state = "done";
        cursor = gt + 1;
        break;
      }

      if (state === "in-ignored-span") {
        // Comment / declaration bytes pass through verbatim; only the search
        // for head markers is suspended until the span closes.
        const end = ignoredSpanEnd(buf, cursor);
        if (end === -1) break; // need more bytes: holdback below
        out.push(buf.subarray(cursor, end));
        cursor = end;
        state = "searching";
        continue;
      }

      // searching: look for the earliest full or partial marker.
      let emitted = false;
      for (let i = cursor; i < buf.length; i++) {
        if (buf[i] !== LT) continue;
        // Comments and declarations hide whatever they contain, head markers
        // included: enter the span before testing for head markers.
        const ignored = ignoredSpanAt(buf, i);
        if (ignored) {
          const openEnd = i + ignored.openLength;
          out.push(buf.subarray(cursor, openEnd));
          cursor = openEnd;
          ignoredSpanKind = ignored.kind;
          state = "in-ignored-span";
          emitted = true;
          break;
        }
        // Full </head> (no head open tag seen): inject before it.
        if (matchesAt(buf, i, HEAD_CLOSE)) {
          out.push(buf.subarray(cursor, i));
          out.push(injectionBytes);
          state = "done";
          cursor = i;
          emitted = true;
          break;
        }
        // <head followed by a boundary char: enter the open tag.
        if (matchesAt(buf, i, HEAD_OPEN) && i + HEAD_OPEN.length < buf.length) {
          if (isHeadBoundary(buf[i + HEAD_OPEN.length]!)) {
            out.push(buf.subarray(cursor, i));
            cursor = i;
            state = "in-head-open-tag";
            emitted = true;
            break;
          }
          continue; // <header> etc.
        }
        // Partial marker at the buffer tail: defer to the holdback below.
      }
      if (!emitted && state === "searching") break;
    }

    if (state === "done") {
      // Everything after the injection point passes through untouched.
      if (cursor < buf.length) out.push(buf.subarray(cursor));
      carry = new Uint8Array(0);
      return out;
    }

    if (state === "in-head-open-tag") {
      // scan() loop above consumed the buffer searching for '>'.
      if (cursor < buf.length) {
        out.push(buf.subarray(cursor));
      }
      carry = new Uint8Array(0);
      return out;
    }

    // searching / in-ignored-span: hold back the trailing bytes that could be
    // a partial marker ("</hea", "<!-", "--"), so the next chunk re-reads them.
    if (flush) {
      // Stream ended with no usable head marker (including inside an
      // unterminated comment): append rather than drop the bridge.
      out.push(buf.subarray(cursor));
      out.push(injectionBytes);
      state = "done";
      carry = new Uint8Array(0);
      return out;
    }
    const keepFrom = Math.max(cursor, buf.length - HOLDBACK);
    out.push(buf.subarray(cursor, keepFrom));
    carry = buf.slice(keepFrom);
    return out;
  }

  return {
    push(chunk: Uint8Array): Uint8Array[] {
      const buf = carry.length ? concat(carry, chunk) : chunk;
      carry = new Uint8Array(0);
      return scan(buf, false);
    },
    flush(): Uint8Array[] {
      const buf = carry;
      carry = new Uint8Array(0);
      if (state === "done") return buf.length ? [buf] : [];
      if (state === "in-head-open-tag") {
        // Stream ended inside the head open tag: emit what we have plus the
        // injection so the bridge still ships.
        state = "done";
        const encoderOut: Uint8Array[] = [];
        if (buf.length) encoderOut.push(buf);
        encoderOut.push(injectionBytes);
        return encoderOut;
      }
      return scan(buf, true);
    },
  };
}
