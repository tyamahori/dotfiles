// efficient-python asks every reusable Python script to carry a uv shebang and
// PEP 723 metadata, so a later caller gets the interpreter and dependencies in
// one call instead of a denied bare `python3` and a retry. One skill script
// had neither while the rule was prose only; this holds it for every script a
// skill written here ships. Vendored skills (.openskills.json) follow their
// upstream.

import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const tracked = Bun.spawnSync(["git", "ls-files", "agents/skills/**/*.py"], { cwd: root })
  .stdout.toString()
  .split("\n")
  .filter(Boolean)
  .filter((path) => !existsSync(join(root, "agents/skills", path.split("/")[2], ".openskills.json")));

test("the repository ships Python skill scripts to check", () => {
  expect(tracked.length).toBeGreaterThan(0);
});

test.each(tracked)("%s runs through uv with inline metadata", (path) => {
  const lines = readFileSync(join(root, path), "utf8").split("\n");
  expect(lines[0]).toMatch(/^#!\/usr\/bin\/env -S uv run (--\S+ )*--script$/);
  expect(lines[1]).toBe("# /// script");
  expect(lines.slice(2, 12).some((line) => line.startsWith("# requires-python"))).toBe(true);
});
