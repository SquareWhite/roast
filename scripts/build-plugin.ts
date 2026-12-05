// Copies the built CLI and tab into the Claude Code plugin, so the plugin runs
// with nothing else installed. Run `npm run build:plugin` (it builds first) and
// commit `plugin/lib/`: Claude Code installs the plugin from this repo as is.
//
//   dist/cli.js  -> plugin/lib/cli.mjs   (.mjs: ESM whatever package.json is above it)
//   dist/ui/     -> plugin/lib/ui/       (no source maps)

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const lib = path.join(root, "plugin", "lib");

const cli = path.join(dist, "cli.js");
if (!fs.existsSync(cli)) {
  process.stderr.write("build-plugin: dist/cli.js is missing; run `npm run build` first\n");
  process.exit(1);
}

fs.rmSync(lib, { recursive: true, force: true });
fs.mkdirSync(lib, { recursive: true });
fs.copyFileSync(cli, path.join(lib, "cli.mjs"));

const ui = path.join(dist, "ui");
if (fs.existsSync(path.join(ui, "index.html"))) {
  fs.cpSync(ui, path.join(lib, "ui"), { recursive: true, filter: (src) => !src.endsWith(".map") });
} else {
  process.stderr.write("build-plugin: dist/ui/ isn't built; the plugin will show the placeholder page\n");
}

let bytes = 0;
const walk = (dir: string): void => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p);
    else bytes += fs.statSync(p).size;
  }
};
walk(lib);
process.stderr.write(`build-plugin: wrote plugin/lib (${(bytes / 1024).toFixed(1)} KiB)\n`);
