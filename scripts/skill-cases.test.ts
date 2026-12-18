import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The answer key in skill-cases.md is code: each B task's distributed
// implementation must still behave as its key asserts, or graders compare
// answers against a stale key.
const path = join(import.meta.dir, "../agents/skills/agent-usage-review/references/skill-cases.md");
const text = readFileSync(path, "utf8");
const [tasks, key] = text.split("\n### 実装の再現\n");
const jsBlocks = (part: string) => [...part.matchAll(/```js\n([\s\S]*?)```/g)].map((match) => match[1]);

test("each B task has one implementation and one key, and the key's assertions hold", () => {
  const implementations = [...tasks.matchAll(/\n### (B\d+)\n[\s\S]*?```js\n([\s\S]*?)```/g)];
  const keys = jsBlocks(key);
  expect(implementations.map((match) => match[1])).toEqual(["B1", "B2", "B3"]);
  expect(keys).toHaveLength(implementations.length);
  const dir = mkdtempSync(join(tmpdir(), "skill-cases-"));
  try {
    implementations.forEach(([, name, implementation], at) => {
      const file = join(dir, `${name}.mjs`);
      writeFileSync(file, `${implementation}\n${keys[at]}`);
      const run = Bun.spawnSync([process.execPath, file], { stderr: "pipe" });
      expect(`${name}: ${run.stderr.toString()}`).toBe(`${name}: `);
      expect(run.exitCode).toBe(0);
    });
    // A key that passes with any implementation checks nothing.
    writeFileSync(join(dir, "broken.mjs"), `const admit = () => true;\n${keys[2]}`);
    expect(Bun.spawnSync([process.execPath, join(dir, "broken.mjs")], { stderr: "ignore" }).exitCode).not.toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
