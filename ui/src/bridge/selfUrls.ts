// `roast url`: the bridge's half of keeping you in the review. The proxy
// points the app's own absolute addresses at itself in what it serves (see
// src/server/selfUrls.ts); this catches the ones a script makes at run time:
// fetch, XMLHttpRequest, WebSocket, EventSource, window.open, history, and
// links, forms and location changes (through the Navigation API where the
// browser has it). An address counts as the app's when it's http (or ws) on
// a loopback host with the app's port: `http://127.0.0.1:3000/x` for an app
// given as localhost:3000 too. Written for roast: Plannotator's live proxy
// rewrites only redirects.

/** A host name that is this machine: localhost, ::1, or a literal 127.x.x.x. (As src/server/frame.ts.) */
function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host === "[::1]" || host === "::1") return true;
  const o = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  return !!o && Number(o[1]) <= 255 && Number(o[2]) <= 255 && Number(o[3]) <= 255;
}

/**
 * `raw` (resolved against `base`) pointed at the proxy (`proxyHost`, e.g.
 * `localhost:54321`) when it's an address of the app on `appPort`; null
 * when it isn't (or isn't an address). Pure.
 */
export function proxyUrl(raw: string | URL, base: string, appPort: string, proxyHost: string): string | null {
  let u: URL;
  try {
    u = new URL(String(raw), base);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "ws:") return null;
  if (!isLoopback(u.hostname) || (u.port || "80") !== appPort || u.host === proxyHost) return null;
  u.host = proxyHost;
  return u.href;
}

type Win = Window & typeof globalThis & { navigation?: EventTarget };

/** Installs the patches. Every one is best effort: a page that has replaced a built-in keeps its own. */
export function installSelfUrls(appPort: string): void {
  const w = window as Win;
  const fix = (raw: string | URL): string | null => proxyUrl(raw, location.href, appPort, location.host);
  const or = <T extends string | URL>(raw: T): T | string => fix(raw) ?? raw;
  const tryIt = (f: () => void) => {
    try {
      f();
    } catch {
      // that built-in stays as it is
    }
  };

  tryIt(() => {
    const original = w.fetch;
    w.fetch = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
      try {
        if (typeof input === "string" || input instanceof URL) input = or(input);
        else if (input instanceof Request) {
          const to = fix(input.url);
          if (to) input = new Request(to, input);
        }
      } catch {
        // as given
      }
      return original.call(this, input, init);
    } as typeof fetch;
  });

  tryIt(() => {
    const open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...args: unknown[]) {
      if (args.length > 1 && (typeof args[1] === "string" || args[1] instanceof URL)) args[1] = or(args[1] as string | URL);
      return (open as (...a: unknown[]) => void).apply(this, args);
    } as typeof open;
  });

  // WebSocket and EventSource: subclasses that fix the address, under the same names.
  tryIt(() => {
    const WS = w.WebSocket;
    const Fixed = class WebSocket extends WS {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(or(url), protocols);
      }
    };
    Object.defineProperty(w, "WebSocket", { value: Fixed, writable: true, configurable: true });
  });
  tryIt(() => {
    const ES = w.EventSource;
    if (!ES) return;
    const Fixed = class EventSource extends ES {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(or(url), init);
      }
    };
    Object.defineProperty(w, "EventSource", { value: Fixed, writable: true, configurable: true });
  });

  tryIt(() => {
    const open = w.open;
    w.open = function (this: unknown, ...args: unknown[]) {
      if (typeof args[0] === "string" || args[0] instanceof URL) args[0] = or(args[0] as string | URL);
      return (open as (...a: unknown[]) => Window | null).apply(this, args);
    } as typeof open;
  });

  for (const name of ["pushState", "replaceState"] as const) {
    tryIt(() => {
      const original = history[name];
      history[name] = function (this: History, data: unknown, unused: string, url?: string | URL | null) {
        return url === undefined || url === null ? original.call(this, data, unused, url) : original.call(this, data, unused, or(url));
      };
    });
  }

  // Links and forms: fix the element's address just before the browser follows it.
  const fixLink = (e: Event) => {
    for (const t of e.composedPath()) {
      if (t instanceof HTMLAnchorElement || t instanceof HTMLAreaElement) {
        const to = t.href ? fix(t.href) : null;
        if (to) t.href = to;
        return;
      }
    }
  };
  document.addEventListener("click", fixLink, true);
  document.addEventListener("auxclick", fixLink, true);
  const fixForm = (form: HTMLFormElement, submitter?: HTMLElement | null) => {
    if ((submitter instanceof HTMLButtonElement || submitter instanceof HTMLInputElement) && submitter.hasAttribute("formaction")) {
      const to = fix(submitter.formAction);
      if (to) submitter.formAction = to;
    }
    const to = fix(form.action);
    if (to) form.action = to;
  };
  document.addEventListener(
    "submit",
    (e) => {
      if (e.target instanceof HTMLFormElement) fixForm(e.target, (e as SubmitEvent).submitter);
    },
    true,
  );
  tryIt(() => {
    const submit = HTMLFormElement.prototype.submit;
    HTMLFormElement.prototype.submit = function (this: HTMLFormElement) {
      fixForm(this);
      return submit.call(this);
    };
  });

  // Everything else that navigates (location.href = …, location.assign, a link a page script follows itself).
  tryIt(() => {
    w.navigation?.addEventListener("navigate", (event: Event) => {
      const e = event as Event & { destination?: { url: string }; cancelable: boolean; formData?: FormData | null; navigationType?: string };
      const to = e.destination ? fix(e.destination.url) : null;
      if (!to || !e.cancelable || e.formData) return; // a posted form was fixed on submit
      e.preventDefault();
      if (e.navigationType === "replace") location.replace(to);
      else location.assign(to);
    });
  });
}
