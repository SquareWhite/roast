// The Claude Code plugin: manifests that match the docs' rules, and the
// packaged `bin/roast` running the committed bundle from a copy outside the repo.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { REPO, tempDir, writeFile } from "./helpers.ts";

const run = promisify(execFile);
const PLUGIN = path.join(REPO, "plugin");
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, "utf8"));

test("marketplace.json lists the plugin by a relative path inside the repo", () => {
  const market = readJson(path.join(REPO, ".claude-plugin", "marketplace.json"));
  assert.match(market.name, /^[A-Za-z0-9][A-Za-z0-9._-]*$/);
  assert.equal(typeof market.owner.name, "string");
  assert.equal(market.plugins.length, 1);
  const [entry] = market.plugins;
  assert.match(entry.source, /^\.\/[^.]/);
  assert.equal(path.resolve(REPO, entry.source), PLUGIN);
  const manifest = readJson(path.join(PLUGIN, ".claude-plugin", "plugin.json"));
  assert.equal(entry.name, manifest.name, "entry name and manifest name must match");
  assert.equal(manifest.version, undefined, "no pinned version: users track commits");
});

test("the roast skill has a name and a description", () => {
  const skill = fs.readFileSync(path.join(PLUGIN, "skills", "roast", "SKILL.md"), "utf8");
  const front = /^---\n([\s\S]*?)\n---\n/.exec(skill);
  assert.ok(front, "SKILL.md starts with frontmatter");
  assert.match(front[1]!, /^name: roast$/m);
  const description = /^description: (.+)$/m.exec(front[1]!);
  assert.ok(description && description[1]!.length <= 1536);
});

test("bin/roast runs the bundled CLI from a copy of the plugin", async (t) => {
  const bin = path.join(PLUGIN, "bin", "roast");
  assert.ok(fs.statSync(bin).mode & 0o111, "bin/roast is executable");
  assert.ok(fs.existsSync(path.join(PLUGIN, "lib", "cli.mjs")), "plugin/lib/cli.mjs is built (npm run build:plugin)");

  const dir = tempDir(t);
  const copy = path.join(dir, "cache", "roast");
  fs.cpSync(PLUGIN, copy, { recursive: true });
  writeFile(dir, "work/spec.md", "# Spec\n");
  const env = { ...process.env, ROAST_PORT: "0", ROAST_NO_BROWSER: "1" };

  const help = await run(path.join(copy, "bin", "roast"), ["--help"], { cwd: path.join(dir, "work"), env });
  assert.match(help.stdout, /^Usage:/);

  const wait = await run(path.join(copy, "bin", "roast"), ["spec.md", "--timeout", "0.2"], { cwd: path.join(dir, "work"), env });
  assert.equal(wait.stdout, "Nothing new on spec.md yet: run `roast spec.md` again to keep waiting.\n");
});
