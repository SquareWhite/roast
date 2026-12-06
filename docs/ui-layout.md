# The tab's layout: shell, HUD and Threads

Nov 26, 2026 · SquareWhite · Status: phase A built (shared foundation); phase B redoes each view on it

The tab is the reviewed file **full screen**, edge to edge: there's no roast header. The browser's own tab says what it is (the 🔥 and the file's name, a diff's label or the app's address; the 🔥 gets a blue dot while drafts wait for Submit, `lib/favicon.ts`). The controls float over the file as a **HUD**: a tool dock at the bottom centre (light or dark, as the theme) that ends with the review's own group (**Threads** and **Submit**), light floating panels and pills in the corners, a zoom dock at the bottom right where a kind zooms. The threads live in **one Threads component**: a menu from the dock's Threads button, which can be pinned as a floating side panel on the right.

This page is the contract a view builds on. The mockups the design came from live outside the repo; the numbers below are theirs.

## The shell

```
App (h-dvh, the page never scrolls; no header)
└─ Stage            the whole viewport, from y = 0 (components/hud/Stage.tsx), inside DockEnd (the dock's right-hand group)
   ├─ [data-stage]          the scroller: overflow auto ("scroll") or hidden ("fill")
   │  └─ [data-stage-content]   the view, and the popovers by its passages (position: relative)
   ├─ [data-hud]            the HUD layer: five slots (pointer-events: none; what's in them takes the pointer),
   │                        and [data-hud-status]: the status pill over the tool dock
   └─ overlay               the pinned Threads panel
```

- **The body never scrolls.** A view that scrolls (markdown, code, a diff, PDF pages today) scrolls inside the stage. A view that fills the stage (a web page's frame; image and PDF once they pan and zoom) sets `mode="fill"` and handles its own movement.
- **Stage coordinates.** A popover by a passage (`AnchoredPopover`) is placed in `[data-stage-content]`'s pixels, so it moves with the stage as it scrolls. `lib/stage.ts` converts and scrolls: `toStage(clientX, clientY)`, `stageOffset()`, `stageBox()` (the stage's viewport box), `scrollStageBy(dy, smooth)`, `scrollStageTo(y, at, smooth)`. Without a stage (a test page) they fall back to the window. Never use `window.scrollX/Y` or `window.scrollBy` in a view. A fill view that pans or zooms its content itself calls `stageMoved()` after each move, so App places the popover by a passage again (`onStageMoved(fn)` subscribes; once a frame at most).
- **CSS variables** on the stage: `--threads-inset` (the pinned panel's room on the right: 412 px, or 0), `--stage-h` (the stage's height, for a sticky part's `max-height`: the viewport, `100dvh`), `--dock-room` (from the stage's bottom to the tool dock's top, measured: it grows when a phone's dock goes on two rows). `dockRoom()` in `lib/stage.ts` reads the same for a view's maths (where a comment box may go, how far a picked passage scrolls).
- **The status pill** (`[data-hud-status]`, App's `StatusPill`): what the header's status line said, over the tool dock: "Agent is working…" while roast is down (and that comments, replies and Submit wait), "Sent — the agent is working on it", "Review finished", changes queued (a click lists them), notices with a dismiss button. Nothing when all is quiet.
- **Scroll views keep clear of the pinned panel**: in `mode="scroll"` the content gets `padding-right: var(--threads-inset)` from 1024 px up. A fill view floats under the panel (as in the web page mockup) unless it adds the padding itself.
- **Room for the dock**: a scrolling view ends with about 112 px of padding (`pb-28`) so its last lines clear the dock.
- **Your place is kept** (`lib/keepScroll.ts`, `lib/scrollAnchor.ts`): a view that scrolls in the stage says what its items are (markdown blocks, code lines, diff lines by file, PDF pages); App notes the first one at the stage's top and how far into it you are, when the stage stops scrolling, per file in sessionStorage (`lib/viewStore.ts`). After a new version of the file (live reload, the next `roast`) or a reload of the tab it scrolls that item back, found by what it says, then its line; it holds it there a moment while late content (images, diagrams, PDF pages) lands, until you scroll, click or press a key. Fill views keep their own: an image its zoom and pan, a web page its scroll (through the bridge).

## Themes

Two themes, **Atom One Light** and **Atom One Dark** (`styles.css`): the whole palette is shadcn-style tokens on `:root` (surfaces, ink, borders, the dock and HUD, highlights and marks, the agent, draft, ok and cut states, the PDF backdrop, the diff's colours, the syntax colours after highlight.js's atom-one styles). Atom's colours that read under WCAG AA on roast's surfaces are darkened (light) or lightened (dark) along their hue; the blue is the accent (Submit, the pressed tool, links), the gold is a thread's (highlights, marked areas, counts), apart from the selection's blue. The dock follows the theme: a light pill in Light (after Plannotator's light toolbar: the popover surface with a hairline, a muted hover, a border-coloured rule, the blue for the pressed tool), Atom One Dark in Dark.

- **The switch**: the theme button in the dock's group cycles **System → Light → Dark** (`lib/theme.ts`; its icon is the theme now: a screen, a sun, a moon; its tooltip says it and what a click picks). The choice is remembered per viewer (`localStorage` `roast-theme`, every call in try/catch; System keeps nothing). Light or Dark sets `data-theme="light" | "dark"` on `<html>`; System sets none and the CSS follows `prefers-color-scheme`. An inline script in `index.html` applies a saved choice before the app's script runs, so there's no flash.
- **One dark variant**: every dark rule goes through Tailwind's `@custom-variant dark` (`[data-theme="dark"]`, or the system's dark unless `[data-theme="light"]`): tokens with `@variant dark { … }`, utilities with `dark:`. Highlight colours (`::highlight()`) are literal, so they get the same variant on `:root`.
- **Live**: CSS follows at once (highlight.js colours, backdrops, docks). A mermaid diagram draws again in the other palette (`useDarkTheme()`, `mermaidThemeVariables` in `lib/mermaid.ts`: Mermaid's `base` theme from the same colours). The web page in its frame is the app's own: only roast's marks on it are Atom's.

## HUD primitives (`ui/src/components/hud/`)

All are shadcn/Tailwind on roast's tokens, with Radix for toggle groups and tooltips. They come in with `roast-hud-in` (fade up 6 px, 200 ms). Colours: `bg-dock` / `text-dock-foreground` / `bg-dock-active` / `text-dock-active-foreground` (the pill: light in Light, Atom One Dark in Dark), `bg-dock-hover`, `bg-dock-on` / `text-dock-on-foreground` (a pressed switch), `bg-dock-rule`, `ring-dock-ring`, `ring-dock-swatch-ring`, `bg-dock-field` / `ring-dock-field-ring` (the address and page fields), `bg-hud` with `shadow-hud` (light panels and pills), `shadow-dock`, `shadow-menu`.

### `HudSlot`

```tsx
<HudSlot at="bottom-center">…</HudSlot>   // "top-left" | "top-right" | "bottom-left" | "bottom-center" | "bottom-right"
```

Portals its children into that slot of the stage's HUD. A view never positions its own HUD. Slots: top-left and top-right 16 px in (top-right and bottom-right keep clear of the pinned panel), bottom-centre 20 px up (12 on a phone), bottom-left 20 px up, bottom-right 20 px up and 12 in. The bottom-centre slot is placed by measure (see "How the docks fit" below): the tool dock is one row, centred over the visible stage (between an open side panel on the left, however far down it reaches, and the pinned panel; a panel in a gutter the view keeps on both sides, a PDF's Pages, doesn't move the middle), kept inside the band and moved left just clear of the zoom dock when they'd meet; the status pill over it centres on the same middle. The bottom-left/right slots rise 10 px above the tool dock whenever what's in them would still meet it side to side (a minimap by a wide dock): Stage measures it, a view never lifts its own corner. Outside a stage a slot renders in place. FigureLightbox's image view (`hud="local"`) wraps itself in `LocalHud`: the same five slots and the same fitting, over the figure's canvas.

### How the docks fit (`lib/dockFit.ts`, `hud/Stage.tsx`, `hud/DockFit.tsx`)

The tool dock never wraps into ragged rows and never meets the zoom dock, the pinned panel or a side panel (Pages, Contents, Files). The stage measures the docks and picks a **level**; each level keeps the ones before it:

| Level | What gives | Where you'll see it (no pinned panel / pinned) |
| --- | --- | --- |
| 0 full | nothing: the zoom dock sits beside the tool dock on its row | every view at 1440; markdown, code and a diff almost everywhere |
| 1 icons | Comment is an icon (its tooltip and aria-label say it) | markdown and code at 390; a diff at 1024 pinned |
| 2 compact | the page step is just "3 / 12" (PgUp / PgDn, the thumbnails and a typed page still step), a web page's address is shorter (140 px), a two-word switch (Split / Unified, Rendered / Source) is one button that flips | a PDF at 1440 pinned and 1024; a web page at 820 |
| 3 swatch | the colours fold into one swatch (the colour picked) that opens the others in a small dock above it | the marking docks (PDF, image, a web page while drawing) on the way to 4 |
| 4 zoom | the zoom dock folds into the tool dock: "100%" opens −, + and the presets above it | a PDF or an image at 820 |
| 5 stacked | tidy rows, centred: a web page's address, then the view's tools, then the folded zoom, Comment, theme, Threads and Submit; no rule starts a row | phones (600 and 390); 1024 with the pinned panel (the stage left of it is a phone's width) |

- **The search**: each level's width is measured as it shows and remembered until the docks' content changes (a count, a label, a dock that came or went). Too wide for the room: the next level. Room for the level before: back to it, when it's known to fit or not known yet (tried, and remembered if it doesn't). The room is the stage less 12 px each side and the pinned panel's inset, and past a side panel that reaches down into the docks' row (when that still leaves 320 px).
- **A part reads the level** with `useDockFit()` (`{ level, icons, compact, swatch, foldZoom, stacked }`); outside a stage everything is full. `DockLabel` is a dock button's word that goes at `icons`. `DockSwatches`, `DockSegments`, `ZoomDock`, the PDF's page step and the web page's address do their own step.
- **The tool dock's rows** are always in the DOM (`[data-dock-row]`, `display: contents` on one row), so nothing remounts when the level changes. `ToolDock`'s `lead` (the web page's address) is a row of its own when stacked.
- **The folded popovers** (`[data-swatch-pop]`, `[data-zoom-pop]`, Radix Popover, the dock's own surface) open 10 px above the whole dock, even from its second row; the button's tooltip stays shut while its popover is open.

### `ToolDock` (the pill)

```tsx
<ToolDock label="Marking tools">
  <DockTools value={tool} onChange={setTool} tools={dockTools(["box", "arrow"])} />   // hud/tools.tsx: the label, icon and key of each
  <DockSeparator />
  <DockSwatches value={color} onChange={setColor} colors={COLORS} name={(c) => COLOR_NAMES[c]} />
  <DockButton label="Undo" onClick={undo} disabled={!canUndo}><UndoIcon /></DockButton>
  <DockSegments label="Show the page" value={view} onChange={setView} options={[{ value: "rendered", label: "Rendered" }, { value: "source", label: "Source" }]} />
  <DockText>3 / 12</DockText>
</ToolDock>
```

- `ToolDock` `{ label, end?, lead?, className, …div props }`: `role="toolbar"`, 5 px padding, rounded 14, one row that never wraps (`[data-dock-level]`; the stage fits it, above); stacked, tidy rows never wider than its slot. It ends with `DockEnd`'s group unless `end={false}` (the zoom dock); the main dock also holds the folded zoom dock's place (`[data-dock-zoom]`) before the group.
- **The right-hand group** (`[data-dock-actions]`): App provides it with `<DockEnd value={…}>` round the stage, so **every view's tool dock** (markdown, code, an HTML file's source, a web page, PDF, image, diff, and the bare `ToolDock label="Review"` a PDF or image shows when it can't load) ends with it: **Comment** (`[data-dock-comment]`, a labelled button, an icon only from the `icons` level: a comment on the whole file, its tooltip naming it, "Comment on the whole image / doc / file / change / app"; it opens the whole-file box in the Threads list, wherever that lives now), a separator, then the right-hand group (`[data-dock-actions]`): the **theme** button (`[data-theme-toggle]`, see Themes below), **Threads** (`[data-threads-toggle]`: a dock button with the open count, `aria-label` "Threads, N open"; its tooltip says the round, and an image's size; it opens the menu above it when unpinned, hides and shows the pinned panel, or opens the sheet on a phone) and **Submit** (`[data-submit]`, primary, 36 px like the dock's buttons, greyed with its hint as before, the hint above it; its tooltip starts "Submit · ⌘↵"). Comment and the group keep together (`[data-dock-end]`) at the dock's right end; on rows (a phone), the last row, after the folded zoom. No view has a whole-file button of its own any more. FigureLightbox is a dialog over the review with its own header and close button: its dock has no group, only its own **Comment** (`[data-figure-comment]`, "Comment on the whole image / diagram": a comment on the whole figure, no marks, its box atop the figure's threads), and its header has **Clear resolved (N)** (`[data-figure-clear]`, only that figure's resolved threads, the same confirm as the Threads menu's) when the figure has any.
- `DockButton` `{ label, keys?, active?, text?, tipSide?, …button props }`: 36 px, its tooltip says `label` with the key in a `Kbd`; `active` sets `aria-pressed` (the accent fill); `text` makes a word button (Fit, Split).
- `DockTools` `{ value, onChange, tools: { id, label, icon, keys? }[], label?, tipSide? }`: one pressed tool (Radix Toggle Group, arrow keys move, `aria-checked`).
- `DockSwatches` `{ value, onChange, colors, name?, tipSide? }`: colour swatches, one ringed; folded (`swatch` level), one swatch (`[data-swatch-fold]`) that opens them.
- `DockSegments` `{ value, onChange, options: { value, label }[], label }`: a word switch; each item has `data-view={value}`. Compact, a two-word switch is one button (`[data-segments-flip]`, `data-view` the one it's on) that flips it.
- `DockSeparator`, `DockText` (tabular numbers), and `dockItem` / `dockSurface` / `tipWithKey` for anything custom (a minimap).
- Tooltips go above (`tipSide="top"`) since the dock is at the bottom.

The marks dock is `marks/Toolbar.tsx` (PDFs and images): `{ tools, tool, color, canUndo, hidden, onToolChange, onColorChange, onUndo, onHide, hint?, tipSide?, children? }`: the tools, the colours, Undo, Hide marks, then `children` (a page step). `hint` is read out to a screen reader only.

Every dock draws a tool the same way: `hud/tools.tsx` has each tool's icon, `dockTools(ids)` (label, icon and key for `DockTools`), `HideMarksButton` and `UndoButton`.

### Tool keys (`lib/toolKeys.ts`)

One key map for every dock, from the approved mockup. A view lists its tools (`PDF_TOOLS`, `IMAGE_TOOLS`, `WEB_TOOLS`, `DOC_TOOLS`, `CODE_TOOLS`) and asks `toolKey(event, { tools, initial, busy, hide?, interact?, canUndo? })` what a key does; a letter for a tool it lacks is left alone. Each tool has one label and one icon everywhere, and its tooltip shows the key.

| Key | Does | Where |
| --- | --- | --- |
| T | Select text (comment on text) | markdown, code, PDF, web page |
| V | Pan (holding Space or ⌘ / Ctrl off a Mac is the hand too, in any tool: drag pans, the dock shows Pan until you let go) | image, figure |
| R | Area | PDF, image, figure, web page |
| A | Arrow | PDF, image, figure, web page |
| O | Circle | PDF, image, figure |
| P | Pen | PDF, image, figure, web page |
| X | Cut | code (a markdown doc cuts from a selection's Cut button) |
| I | Interact with the page | web page |
| H | Hide marks | PDF, image, figure, web page |
| Esc | Back to the first tool (Select text; Pan on an image), once nothing is under way | every view (in a figure, Escape closes it) |
| ⌘Z / Ctrl+Z | Undo the last stroke of a mark under way | PDF, image, figure, web page |
| ⌘= ⌘− ⌘0 / Ctrl+= Ctrl+− Ctrl+0 | Zoom the content, not the browser's page (`lib/contentZoom.ts`): a PDF's pages (the zoom dock's steps; ⌘0 back to Width), an image (about the middle, the zoom dock's steps; ⌘0 back to Fit), a text view's type (80, 90, 100, 110, 125, 150, 175, 200%; ⌘0 back to 100%). Key repeat keeps zooming; never in an input method's composition; works while typing in a box too. A web page (an HTML file rendered, `roast url`) takes no handler, so the browser zooms the page as ever | PDF, image, figure, markdown, code, a diff |
| ⌘↵ / Ctrl+Enter | Submit (`lib/submitShortcut.ts`). In a comment box, its text is saved first (as Enter would: a draft, or an @agent message), then the review goes. Nothing to send: Submit shakes and shows its hint. Never on key repeat or in an input method's composition; not over a confirm dialog. From the framed web page through the bridge (in Interact, or in the page's own text field, only when the page didn't use it) | everywhere |

Keys never fire while typing (an input, a textarea, a select, contenteditable; so ⌘Z in a comment box is the box's own undo; ⌘↵ is the exception), with another modifier held, or inside an input method's composition. A non-Latin layout uses the letter on the key. In a web page's Interact, a key goes to roast only when the page didn't use it, and Escape is the page's.

### `ZoomDock`

```tsx
<HudSlot at="bottom-right">
  <ZoomDock zoom={scale} onZoomIn={…} onZoomOut={…} canZoomIn canZoomOut preset={mode} onPreset={setMode} presets={DEFAULT_PRESETS} />
</HudSlot>
```

Props only, no zoom maths: `zoom` (1 = 100%), `onZoomIn`, `onZoomOut`, `canZoomIn?`, `canZoomOut?`, `presets?` (default Fit and 1:1; a PDF passes Width and Page), `preset?` (the one pressed, null after a zoom by hand), `onPreset?(id)`. − and + show ⌘− and ⌘= (Ctrl off a Mac) in their tooltips. At the `zoom` level it folds into the tool dock: a "100%" button (`[data-zoom-fold]`, its tooltip "Zoom · ⌘− ⌘= ⌘0") opens the same controls above the dock (`[data-zoom-pop]`). For the maths, start from Plannotator's `packages/ui/components/ImageZoomStage.tsx` and `imageZoom.ts`.

**Content zoom keys** (`lib/contentZoom.ts`): a view that zooms registers `onContentZoom(handler)` while it's shown (PdfView, ImageView, App for the text views); one window listener (capture) sends ⌘ = / − / 0 to the last one registered and keeps the key from the browser (`preventDefault`). The figure dialog's canvas registers after the doc under it, so it wins while it's open. No handler, no `preventDefault`: a web page's browser zoom is untouched (the bridge forwards nothing for it).

### `FloatingPanel` (light card)

```tsx
<HudSlot at="top-left">
  <FloatingPanel title="Contents" open={open} onOpenChange={setOpen} side="left" style={{ width }} edge={<ResizeHandle … />}>…</FloatingPanel>
</HudSlot>
```

`{ title, icon?, open?, defaultOpen?, onOpenChange?, side?, className?, maxHeight?, children }`. A light card, rounded 14, its title and a fold arrow on top; folded, it's a small button with the title. The body scrolls past `maxHeight` (default the stage less 120 px). Use it for page thumbnails, contents, a diff's file tree.

### `HudPill`

```tsx
<HudPill>…</HudPill>                                 // a div: the address bar
<HudPill asButton onClick={…}>1 thread</HudPill>     // a button
```

A light pill, 36 px tall, rounded 12. `hudButton` styles a 32 px button inside it or a panel; `hudSurface` is the shared light surface.

## The Threads component (`ui/src/components/threads/`)

`Threads.tsx` is the list; `ThreadsMenu.tsx` places it (`ThreadsDropdown`: a Radix Popover over the dock's Threads button, 420 px; `ThreadsPinned`: an `<aside data-threads-pinned>` 380 px wide, 16 px from the stage's right and bottom and, by default, its top: `top` moves it down, as a web page does to keep its own top bar clear, `PAGE_TOP_CLEAR` in `lib/web.ts`); `ThreadsSheet.tsx` is the narrow screen's sheet; `ThreadCard.tsx` is a card.

```tsx
<Threads kind threads spans pending focusId onPick actions offline round variant="menu" | "panel" | "sheet"
         tab onTabChange pinned onPinnedChange writeWhole onOpenFigure pagePath />
```

- **Header**: Threads, the round, Clear resolved (asks first), and the pin button (wide screens only: `onPinnedChange`); under it (`about`, `[data-threads-about]`) the review's name (the file, a diff's label, the app's address) and an image's size (`[data-image-size]`, `1600 × 1000`): what the old roast header showed.
- **Tabs** (`lib/threadsModel.ts`): Open (open, the agent has seen it), Drafts (any draft message), Resolved, All, each with its count. The focused thread always shows, whatever the tab. App keeps the tab, so the menu and the panel share it.
- **Grouping**: a diff by file, a web review by page path, a PDF by page; other kinds aren't grouped. Lost and Code changed are sections at the end.
- **A card** folds to: its quote, where it is, its first message, the agent's last reply (or "waiting for the agent…"), the message count, Draft and "asked @agent" badges, Reopen on a resolved one. Picking it (`onPick`) focuses it (a ring), unfolds it to the whole thread (messages, Reply, Resolve, edit and delete drafts), and jumps to its anchor.
- **Drafts strip** (Open and All): "N drafts go to the agent when you submit", with Show (the Drafts tab).
- **Resolved row** (Open): "3 resolved · 2 by the agent", unfolds to their cards.
- **Pinned** is remembered per viewer (`lib/threadsPin.ts`, localStorage, every call in try/catch); pinned by default. The dock's Threads button hides and shows the pinned panel, or opens the menu when unpinned, or the sheet on a narrow screen.
- **Where a thread shows** when you click its highlight: pinned, in the panel; otherwise in the thread popover by its passage (`[data-thread-popover]`). Picking a card in the menu or the sheet closes it and opens that popover; a whole-file or lost thread stays in the list, unfolded.
- **Keys**: N / Shift+N go to the next / previous open thread in the list's order (no on-screen hint). Never while typing, with ⌘/Ctrl/Alt, or in a dialog. In a web page the bridge forwards the key to the tab.

`ThreadsUi` (`threads/ThreadsUi.tsx`, `useThreadsUi()`) is what a dock may ask of it: `open()`, `writeWhole()` (the whole-file comment box, shown), `step(1 | -1)` (as N / Shift+N), `openCount`.

## Z-index layers

| Layer | z | Where |
| --- | --- | --- |
| Page marks and outlines | 2–5 | The PDF pages' and the image's marks canvas and outlines, the pulse |
| The view's sticky bits | 10–20 | DiffView's file headers |
| HUD slots, the status pill | 20 | `[data-hud]` |
| Pinned Threads panel | 25 | `[data-threads-pinned]` |
| Popovers by a passage | 40 | `AnchoredPopover` (in the stage's content, over the HUD) |
| Threads menu | 50 | `[data-threads-menu]` |
| Sheet, figure dialog | 59–60 | `[data-drawer]`, `[data-figure-lightbox]` |
| Alert dialogs | 70–71 | Delete draft, Clear resolved |
| Tooltips | 80 | |

## How a view plugs in

A view is rendered by App inside `<Stage>`. It provides:

1. **Its mode**: `scroll` (it scrolls in the stage) or `fill` (it fills `h-full` and moves itself). App picks it per kind (`web ? "fill" : "scroll"` today; phase B flips image and PDF to `fill` when they pan and zoom).
2. **Its tool set**: one `ToolDock` in `<HudSlot at="bottom-center">`. Marks tools come from `marks/Toolbar.tsx` with the view's own controls as children (a page step, Split/Unified, Rendered/Source). The text views share App's `ReviewDock` (previous/next open thread, comment on the whole file, the HTML Rendered/Source switch) until each gets its own.
3. **Optional panels**: `FloatingPanel` (top-left: pages, contents, files) and `HudPill` (top-left: an address bar; top-right: a status pill).
4. **Zoom handlers**, if it zooms: its own scale, fed to a `ZoomDock` in `<HudSlot at="bottom-right">`.
5. **Its thread locator** (`locate`, viewport rects for a thread) and, for a page that can show another page first, `reveal`, as the PDF, image and web views do. App uses them for the popover by a passage, the pulse, and scrolling to a picked thread.
6. **After a zoom** that moves passages within the stage, fire `window.dispatchEvent(new Event("roast-layout"))`: App places the thread popover again (as on a resize).
7. **Coordinates**: popovers in its own positioned box are fine (PdfView, ImageView, WebView); anything App places (a cut's note box) is in stage pixels: call `toStage(clientX, clientY)`.

What each view still needs from phase B:

- **Web page**: done. One `WebDock` at the bottom (back, forward, reload and the page's path; Select text T, Area R, Arrow A, Pen P; Interact I; Hide marks H; Rendered/Source; then Threads and Submit), no HUD in the top slots, the pinned panel 72 px down (`PAGE_TOP_CLEAR`, from the top of the viewport now there's no header: the page's own top bar stays clear) (docs/web-pages.md).
- **PDF** (built, `components/pdf/`): stays in `scroll` mode, so popovers by a passage, a picked thread's scroll and the cut's note box work unchanged; a zoom resizes the pages and scrolls the stage to keep the point under the pointer. ZoomDock (Width / Page, ctrl/⌘+wheel, pinch, `+ - 0`, ⌘= ⌘− ⌘0), a page step in the dock (a pill at the top right on a phone; "3 / 12" only on a compact dock), page thumbnails in a FloatingPanel with thread dots, numbered margin pins. The zoom dock sits beside the tool dock, or folds into it when they wouldn't both fit.
  Its dock: Select text, Area, Arrow, Circle, Pen, the colours, Undo, Hide marks (H hides the highlights, outlines, marks and pins; picking a thread shows them again).
- **Image**: done (`image/ImageView.tsx`, maths in `lib/zoom.ts`): `fill` mode, a dot grid, opens centred at Fit (never past 100%), a plain wheel or two-finger scroll always pans (Shift or a sideways swipe for the other axis; at Fit there's nothing to pan, so it does nothing), ⌘ + wheel (Ctrl + wheel off a Mac) or a pinch zooms about the cursor, the hand (V) pans, and holding Space or ⌘ (Ctrl off a Mac) is the hand while held (grab cursor, drag pans, the dock shows Pan; letting go, a blur or a hidden tab gives the tool back; a ⌘ that goes into a shortcut such as ⌘Z gives it back at once, and a mark under way when it goes down finishes first), keys 0 / 1 / + / − and ⌘= ⌘− ⌘0 (about the middle; ⌘0 back to Fit; a ⌘ held for the hand that goes into ⌘= gives the tool back); the marks dock as a PDF's (Pan, Area, Arrow, Circle, Pen, the colours, Undo, Hide marks; then Comment, on the whole image without drawing, and the group); the Threads header shows the image's size by its name (`1600 × 1000`), and so does the Threads button's tooltip; ZoomDock (Fit, 1:1), a minimap bottom left (top left on a phone) once the image overflows, a hint at Fit ("Scroll to pan · ⌘ + scroll or pinch to zoom · hold ⌘ or Space to drag", Ctrl off a Mac). Marks live in page widths, drawn on one stage-sized canvas, so they follow the view. It sets `reveal` too: a thread picked in the list pans to its area. FigureLightbox uses the same view (`hud="local"`: its docks float over the figure's canvas, no stage HUD).
- **Markdown**: done (see "Text views" below).
- **Code**: done (see "Text views" below); maybe a symbols panel later.
- **Diff** (done, phase B): App renders `DiffView` straight on the stage (`scroll`, full width), not through `TextFileView`. Its Files tree is a FloatingPanel (top left; on a phone it opens from the dock) and the diff starts right of it on a wide screen; its dock has file steps, Split / Unified, Wrap lines, next open thread, then Comment (the whole change) and the group. Long lines don't wrap by default (a phone wraps them): only the code moves sideways, each Split side on its own (a scrollbar at each side's foot, sticky to the stage's bottom; a sideways swipe or Shift + wheel over the code), so rows stay level and cards stay put. After the last file the view adds just enough room (`tailRoom`, `lib/diffScroll.ts`) for any file's header to reach the stage's top, none after a long last file. Threads show as cards under their lines (`ThreadCard variant="inline"`), so App opens no popover for them (`showsInline` in `lib/diffModel.ts`); a changed thread still gets one. See docs/code-review.md.

## Text views: markdown and code (`components/text/`)

A markdown doc, a code file and an HTML file's source render in `TextStage`. App still draws the article (selections, highlights, figures) and hands it in as `children`; TextStage lays it out and floats the rest round it.

- **The column**: a doc reads in a ~680 px column, code gets up to 1100 px. Pinned, the stage's padding keeps it clear of the panel and it centres in what's left.
- **Margin cards** (`MarginCards.tsx`): unpinned, with room (`lib/margin.ts` `marginLayout`: a doc from about 1190 px of stage, code from about 980), each open thread on a passage gets a 300 px card beside it. The column stays centred while the cards fit, else it moves left (never under the Contents panel, open or folded) and narrows to 600 px; narrower still, no cards. With no cards (pinned, or no room) and Contents open, the column centres in the room right of the panel (left of the pinned Threads panel), while that room holds 600 px. Cards stack without overlapping (`stackCards`): each by its passage or just under the card above; a focused card stays by its passage and the ones above move up. A card folds to where, your message and the agent's reply (a draft in the draft yellow; a cut draft one line with Add note); a click opens it to the whole thread (ThreadCard's popover variant, same width); Escape, its X or a click on empty stage space folds it (not a click on a card, a highlight, a popover or the HUD, not a drag that selects text, and not while a reply is being written in it). With cards on, a click on a highlight, a pick in the menu or N opens the card instead of a popover; resolved threads (no card) still get the popover. A new cut's note goes in its card too, not in CutNote's popover: the card opens with the note box focused (Enter saves the note, Esc skips it; either way the card folds; Undo drops the cut), and holds what you type while the cut swaps its temporary id for the server's (`noting`, `lib/margin.ts` `noteCardKey`). App learns which threads have cards through `onCards` (null: cards off).
- **Contents** (`Contents.tsx`, `lib/contents.ts`): a FloatingPanel top left with the h1–h3 headings, the section being read (from the headings' tops as the stage scrolls), an amber count of open threads per section (a section runs to the next listed heading), a click scrolls there. Only with 2+ headings. About 300 px wide (never past 30% of the stage); drag its right edge (or focus it and press ←/→) for 220–480 px, double-click it for the default; the width you set is remembered per viewer (`lib/contentsWidth.ts`, localStorage). A heading keeps to one line: one that still doesn't fit ends in "…" with its full text as a tooltip. It starts folded when, open at its width, it would cover the column or cost the margin cards.
- **Dock**: a markdown doc (rendered or Source): Select text (T) | **Source**, then Comment and the group. No Area and no Cut tool: R and X do nothing there. Cut sits in a selection's buttons (Comment, 👍, Cut) and in gutter lines' comment box: it cuts at once and the note box follows. 👍 works the same way: a draft comment whose message is 👍, made at once; the note, if you write one, goes after the 👍 on that message. It goes wherever a selection or a line pick has text (old-side diff lines too), but not on marked areas or figures. A click on a figure opens it enlarged to mark an area, or to comment on the whole figure (its dock's Comment): such a thread has the figure's lines and `figure` but no `rect` or picture; the figure in the doc gets the same outline and badge as one with a marked area, and picking it in the Threads list opens the figure again. Code (and an HTML file's source): Select text (T), Cut (X: a selection, or gutter lines, is cut at once and the note box follows); an HTML file's Rendered/Source switch after it. Escape goes back to Select. Keys never fire while typing, with a modifier, or in a dialog (`lib/toolKeys.ts`).
- **Zoom** (⌘= ⌘− ⌘0, Ctrl off a Mac; `lib/contentZoom.ts`, App): the type scales, not the page: `--text-zoom` on `<html>` multiplies the doc's and the code view's font sizes (`.doc`, its headings, code blocks, tables, lists; `.code-view`, so code files, a doc's Source, an HTML file's source and a diff's code). The column keeps its width. Steps 80–200%, ⌘0 back to 100%; one level for every text view, kept per browser (`localStorage` `roast-text-zoom`, every call in try/catch; 100% keeps nothing). The reader's place stays: the first item at the stage's top (as keepScroll notes it, `captureAnchor`) is put back under the same offset, scaled, before the new size is painted. Highlights are ranges, so they follow; margin cards measure again (the column changed height) and a popover by a passage is placed again (`roast-layout`). The level shows a moment in a pill over the dock (`[data-zoom-pill]`, "110%").
- **Source** (`lib/sourceMap.ts`): the raw markdown in the code view (coloured with a markdown grammar registered privately as `MARKDOWN_SOURCE`, so ```md fences and diffs stay plain). Threads stay anchored to the rendered text: a thread's span maps onto the source by a greedy walk of each line range (rendering only drops syntax), falling back to whole lines; a selection or gutter lines in the source map back to the rendered text, so a thread made in Source shows in the rendered doc and the agent gets the same kind of quote.
