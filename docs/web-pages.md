# Web pages in roast

Nov 26, 2026 · SquareWhite · Status: building

roast reviews web pages as they really render, scripts and all: an HTML file the agent made (`roast page.html`), or an app running on your machine (`roast url http://localhost:3000`). The loop is the same as for any file (comment, @agent, Submit, the agent replies and edits); what's new is that the page runs.

## An HTML file

`roast page.html` shows the page **Rendered** by default, with a **Source** toggle for the code view with line comments. Both kinds of comment live in one review.

- **Select text** on the page to comment on it, give it a **👍**, or **Cut** it.
- **Mark an area**: pick a tool (R area, A arrow, P pen; T or Escape back to selecting text) and draw; ⌘Z (Ctrl+Z) takes back the last stroke. Handy for a chart, a gap or a button. The page takes a picture of the area with your marks on it, for the agent (see Limits).
- **Move a mark**: press on its line and drag, as on a PDF page. That works for the marks you're drawing and for your comments not sent yet (resolved ones too); the area, its element and the text inside follow. Once the agent has seen a comment, its marks stay put.
- Click a highlight or a marked area to open its thread. Resolved ones stay, faded.

The page's own scripts run, so text a script writes can be commented on like any other. Links to other pages of the site work; a comment remembers the page it was made on.

## The dock

The page fills the tab, edge to edge (roast has no header). roast's controls sit in one dark dock at the bottom, Threads and Submit at its right end, so nothing covers the page's own top bar; the pinned Threads panel starts 72 px down, below a usual nav.

- **Back, forward, reload** and the page's path, on the dock's left. Back and forward move the frame's own history (the bridge drives it through the browser's Navigation API, which also says when there's nothing to go back to; a browser without it goes back through `history`). In `roast url`, click the path to type another page (`/settings`, `settings?tab=2`, or the app's own address typed whole); anything on another host, port or scheme is refused.
- **Tools**: select text (T), area (R), arrow (A), pen (P): the same keys, labels and icons as every other view's dock (docs/ui-layout.md, Tool keys). The colours and undo show while you draw.
- **Interact (I)**: the page works as on its own. Clicks, typing and selections go to the page; roast shows no Comment button, opens no thread on a click and draws nothing. A key the page uses stays the page's (so an app's own shortcuts work); one it leaves alone still reaches roast, and I again (or a tool) goes back to the tool you had.
- **Hide marks (H)**: hides every highlight and marked area on the page (they can't be clicked or dragged while hidden); H again shows them.
- An HTML file keeps its **Rendered / Source** switch at the dock's end.
- On a phone the dock takes two rows: the page's part, then the tools.

## A running app

`roast url http://localhost:3000[/path]` reviews a local dev server (Vite, Next, Rails, anything on http). Click around the app as usual; comment on any page you land on.

- Only this machine: `localhost`, `127.0.0.1` or `[::1]`, over http. Anything else is refused with a clear message.
- Threads are per page. The threads list shows each thread's page; pick one on another page and the frame goes there.
- A thread whose text is gone from its page shows as **lost**, with its quote, once you're on that page.
- The app is down? The frame says "Can't reach localhost:3000, retrying…" and loads the app by itself once it's back.
- The review lives in `.roast/url/localhost-3000.json` at the repository's root (or the current folder), with a `.gitignore` of `*` next to it, like `roast diff`. One review per app, whatever page it opens on.

The frame server here is a **reverse proxy** to the app (Node built-ins only). It passes methods, bodies and cookies through, and WebSockets too, so hot reload keeps working. It points redirects to the app back at itself, asks for pages uncompressed so the bridge can go in, and drops a page's CSP and `X-Frame-Options` in favour of a policy that lets only roast's tab frame it. An app given as `localhost` is shown on `localhost` too (the tab included), so it keeps its cookies and a logged-in session stays logged in.

The app's own absolute addresses (`http://localhost:3000/about`, `ws://127.0.0.1:3000/hmr`, any loopback spelling with the app's port) stay inside the proxy. The proxy rewrites them in the pages, style sheets and scripts it serves (and in `Link` and `Refresh` headers): exact origins only, never `https`, another port or another host. The bridge catches the ones a script builds as it runs: `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `window.open`, `history.pushState`, clicked links, submitted forms, and `location` changes (through the browser's Navigation API).

## How it's safe

The page doesn't run on roast's own address. Each `roast` run starts a second local port, the **frame server**, and the tab shows the page from it in a sandboxed frame. Different address, different origin: the page's scripts can't reach roast's API.

- For an HTML file it serves the file's folder, or its repository when it's in one, so `../assets/app.css` works. Nothing outside that, no `..`, no symlink out, no dot-folders (`.git`, `.env`, `.roast`).
- For an app it forwards only to that app, marks what it forwards, and roast's own server refuses anything so marked: pointed at a roast port by mistake, it can't reach roast's API. A WebSocket from another site's page is refused before it reaches the app.
- It answers only to `127.0.0.1:<port>` and `localhost:<port>` (no DNS rebinding), and has no `/api`.
- It adds one script to each page, the **bridge**, which tells the tab what you selected and draws the highlights. Bridge and tab talk only through `postMessage`, each checking the other's origin.

## What the agent receives

```text
[c_1a2b] page.html (rendered), #out: "lanterns lit at dusk"
[c_3c4d] page.html (rendered), main > p:nth-of-type(2), cut: "Old intro"
[c_5e6f] page.html (rendered), marked area on #map (picture: .roast/page.html.pictures/c_5e6f.png), text inside: "Map of the route"
[c_7a8b] /about.html (rendered), h1: "About us"
[c_9c0d] line 12: "<p id="out">"
```

The selector names the element, so the agent knows exactly where to look in the source. A comment on another page of the site starts with that page's path. A source comment is a line comment, as for code.

For an app, the place starts with the page's path:

```text
[c_1a2b] /settings, form > button.save: "Save"
[c_3c4d] /, marked area on section.hero (picture: .roast/url/localhost-3000.pictures/c_3c4d.png), text inside: "Lanterns on the canal"
[c_5e6f] whole app
```

The agent edits the app's code, then runs `roast url …` again.

## When the agent edits

**Live reload (an HTML file):** while `roast page.html` waits, roast watches the file and every local file its frame loaded (style sheets, scripts, images). An edit to any of them reloads the frame in place, on the page it was on, scrolled where it was. Not while you're writing a comment on the page: then the reload waits until you send or drop it. `roast url` watches nothing: an app's dev server has its own hot reload, which goes on working through the proxy.

**The page's scroll** is kept per page: the bridge reports it, and when roast loads the frame again (live reload, the next `roast`, a reload of the tab) it puts it back, holding it there for a moment while the page draws itself, until you scroll, click or press a key in it. A page you open yourself (a link, the address box) starts where it starts. Only the window's scroll is kept, not a panel's inside the page.

`roast page.html` (or `roast url …`) again reloads the frame on the page it was on, and each thread re-attaches on the page it was made on: the element its selector names, if it still holds the quote; else the quote anywhere on the page, the copy whose surrounding text matches best; else it's **lost**, listed with its quote. A page that builds itself late gets a moment to settle before anything counts as lost.

## Limits

- The picture of a marked area is best effort. The tab can't read another origin's pixels, so the bridge, inside the page, copies the part of the page around the area (computed styles, same-origin images, canvases, background images and the page's own web fonts inlined) into an SVG and draws that. It leaves out what it can't copy: another origin's images that don't allow CORS (blank), fonts from another origin's style sheet (a fallback font), shadow DOM, iframes, and pseudo-elements other than plain text. A page too big to copy quickly, a comment sent before the picture is ready (a moment after you stop drawing), or a browser that won't draw it (Safari may refuse) means no picture: the agent gets the element and the text inside the area, as before. A moved mark brings a new picture; if the page can't take one, the old picture stays.
- A selector the page changes on every load (generated ids) falls back to the quote.
- Marks follow their element as the page and its scrolling panels (nested ones too) scroll or resize, and are cut to what the panels show. Marks still being drawn for a new comment follow the page's own scrolling, not a panel's, until you send the comment. An element that something other than its ancestors' overflow clips (a `clip-path`, a mask, an absolutely placed box escaping its panel) isn't cut.
- An app's absolute address can still slip out where neither the proxy nor the bridge sees it: in a compressed response the app sends despite being asked not to, in JSON data, in an image or a script a page adds by setting `src` itself, or in `navigator.sendBeacon` and workers. Those reach the app directly (and a page loaded that way isn't in the review).
- https apps, and apps on another machine, aren't supported.
- A page is told apart by its path and query; a hash counts only when it looks like a route (`#/inbox`).
