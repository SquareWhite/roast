// `roast url`: which apps it opens (local ones only), how it names them, and
// where their review state lives. Written for roast.

import net from "node:net";
import path from "node:path";
import { escapeName } from "../diff/target.ts";
import { shellArg } from "../output/format.ts";
import { isLoopbackHostname } from "../server/frame.ts";
import type { UrlTarget } from "../shared/types.ts";
import { STATE_DIR } from "../store/state.ts";

export class UrlArgError extends Error {}

/**
 * The app's address from the command line: `http://localhost:3000/path`,
 * `localhost:3000`, `127.0.0.1:8080/x`, `[::1]:5173`. Only http, only this
 * machine: roast proxies the app to the tab, and won't do that for anything
 * else.
 */
export function parseAppUrl(arg: string): URL {
  const raw = arg.trim();
  if (!raw) throw new UrlArgError("give the app's address, e.g. roast url http://localhost:3000");
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new UrlArgError(`${raw} isn't an address roast can open; try roast url http://localhost:3000`);
  }
  if (url.protocol !== "http:") {
    throw new UrlArgError(`roast url opens http:// addresses of an app running on this machine, not ${url.protocol}// (got ${raw})`);
  }
  if (!isLoopbackHostname(url.hostname)) {
    throw new UrlArgError(`roast url only opens apps on this machine (localhost, 127.0.0.1 or [::1]), not ${url.hostname}`);
  }
  if (url.username || url.password) throw new UrlArgError("leave the user name and password out of the address");
  return url;
}

/** The app as saved with the review: its origin, and the path the review opens on. */
export function urlTarget(url: URL): UrlTarget {
  return { origin: url.origin, path: url.pathname + url.search };
}

/** How the agent and the tab name the app: `localhost:3000`, `localhost:3000/settings`. */
export const appName = (url: URL) => url.host;
export const appPlace = (url: URL) => `${url.host}${url.pathname === "/" && !url.search ? "" : url.pathname + url.search}`;

/** The command that waits on the same review again. */
export const urlCommand = (url: URL) => `roast url ${shellArg(url.origin + (url.pathname === "/" && !url.search ? "" : url.pathname + url.search))}`;

export const URL_STATE_DIR = "url";

/** `<root>/.roast/url/`. */
export function urlStateDir(root: string): string {
  return path.join(root, STATE_DIR, URL_STATE_DIR);
}

/** `<root>/.roast/url/<host>-<port>.json`: one review per app, whatever page it opens on. */
export function urlStatePath(root: string, url: URL): string {
  return path.join(urlStateDir(root), `${urlStateName(url)}.json`);
}

/** `localhost-3000`, `127.0.0.1-8080`. */
export function urlStateName(url: URL): string {
  return escapeName(`${url.hostname}-${url.port || "80"}`);
}

/** Whether something accepts connections at the app's address (a quick look, for a hint). */
export function appAnswers(url: URL, timeoutMs = 600): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port || 80) });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}
