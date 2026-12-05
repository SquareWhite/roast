# Third-party code

roast copies and adapts parts of [Plannotator](https://github.com/backnotprop/plannotator), dual-licensed under MIT OR Apache-2.0. Each copied or adapted file names its Plannotator source in a header.

| roast file | Plannotator source |
| --- | --- |
| `ui/src/lib/markdown.ts` | `packages/ui/utils/parser.ts` (block parser, list numbering), cut down |
| `ui/src/lib/anchor.ts` | `packages/ui/hooks/useAnnotationHighlighter.ts` (quote search, nearest copy, restore report) and `packages/editor/restoredAnchors.ts`, reworked onto a plain-text model |
