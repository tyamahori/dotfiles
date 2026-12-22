import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");

// A skill points at `<script> --help` instead of listing flags in prose, so
// the help text has to name every flag the parser takes.
test("a skill's shell script lists every flag it parses in --help", () => {
  const unlisted: string[] = [];
  let checked = 0;
  for (const script of new Bun.Glob("agents/skills/*/scripts/*.sh").scanSync({ cwd: root })) {
    const source = readFileSync(join(root, script), "utf8");
    if (!/^\s*(?:-h\|)?--help(?:\|-h)?\)/m.test(source)) continue;
    const help = Bun.spawnSync(["bash", join(root, script), "--help"]);
    expect(help.exitCode).toBe(0);
    const text = help.stdout.toString() + help.stderr.toString();
    for (const [, labels] of source.matchAll(/^\s*((?:-{1,2}[\w-]+\|?)+)\)/gm)) {
      for (const flag of labels.split("|").filter((label) => label.startsWith("--") && label !== "--help")) {
        checked += 1;
        if (!new RegExp(`(?<![\\w-])${flag}(?![\\w-])`).test(text)) unlisted.push(`${script}: ${flag}`);
      }
    }
  }
  expect(unlisted).toEqual([]);
  expect(checked).toBeGreaterThan(8);
});
