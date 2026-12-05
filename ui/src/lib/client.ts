// HTTP calls to the local roast server (see src/shared/api.ts).

import type {
  ClearResolvedRequest,
  CreateThreadRequest,
  DiffSidesResponse,
  EditMessageRequest,
  HealthResponse,
  ReplyRequest,
  StateResponse,
  UpdateThreadRequest,
} from "../../../src/shared/api.ts";
import { HttpError, type Op, type OpResult } from "./queue.ts";

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    cache: "no-store",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    let reason = `${res.status}`;
    try {
      const data = (await res.json()) as { error?: unknown };
      if (typeof data.error === "string") reason = data.error;
    } catch {
      // not JSON
    }
    throw new HttpError(res.status, reason);
  }
  return (await res.json()) as T;
}

export const getHealth = () => call<HealthResponse>("GET", "/api/health");
export const getState = () => call<StateResponse>("GET", "/api/state");
/** A diff review: both sides of one file, for highlighting. */
export const getDiffSides = (path: string) => call<DiffSidesResponse>("GET", `/api/diff/sides?path=${encodeURIComponent(path)}`);

export const patchThread = (id: string, body: UpdateThreadRequest) =>
  call<OpResult>("PATCH", `/api/threads/${encodeURIComponent(id)}`, body);

export function sendOp(op: Op): Promise<OpResult> {
  switch (op.kind) {
    case "create":
      return call("POST", "/api/threads", {
        anchor: op.anchor,
        text: op.text,
        ...(op.cut ? { cut: true } : {}),
        ...(op.picture ? { picture: op.picture } : {}),
      } satisfies CreateThreadRequest);
    case "reply":
      return call("POST", `/api/threads/${encodeURIComponent(op.threadId)}/messages`, { text: op.text } satisfies ReplyRequest);
    case "update":
      return patchThread(op.threadId, op.body);
    case "edit":
      return call("PATCH", `/api/messages/${encodeURIComponent(op.messageId)}`, { text: op.text } satisfies EditMessageRequest);
    case "delete":
      return call("DELETE", `/api/messages/${encodeURIComponent(op.messageId)}`);
    case "submit":
      return call("POST", "/api/submit");
    case "clear":
      return call("POST", "/api/threads/clear-resolved", { threadIds: op.threadIds } satisfies ClearResolvedRequest);
  }
}
