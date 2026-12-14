import { afterEach, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const script = resolve(import.meta.dir, "skill-sync");
let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

test("an unreachable upstream reports exit 2 instead of dying with git's code", () => {
  dir = mkdtempSync(join(tmpdir(), "skill-sync-"));
  // The script resolves the repo root from its own location, so run a copy.
  mkdirSync(join(dir, "scripts"));
  cpSync(script, join(dir, "scripts/skill-sync"));
  mkdirSync(join(dir, "agents/skills/x"), { recursive: true });
  writeFileSync(
    join(dir, "agents/skills/x/.openskills.json"),
    JSON.stringify({ repoUrl: join(dir, "missing"), commit: "abc" }),
  );
  Bun.spawnSync(["git", "init", "-q"], { cwd: dir });

  const result = Bun.spawnSync([join(dir, "scripts/skill-sync"), "--check"], { cwd: dir });
  expect(result.exitCode).toBe(2);
  expect(result.stderr.toString()).toContain("skill-sync: x: could not read HEAD");
});

function syncFixture(subpath = ".") {
  const root = mkdtempSync(join(tmpdir(), "skill-sync-"));
  dir = root;
  const git = (cwd: string, ...args: string[]) =>
    Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=/dev/null", ...args], {
      cwd,
    });
  const upstream = join(root, "up");
  mkdirSync(join(upstream, subpath), { recursive: true });
  writeFileSync(join(upstream, subpath, "SKILL.md"), "# x\n");
  writeFileSync(join(upstream, subpath, "new.txt"), "new\n");
  git(upstream, "init", "-q");
  git(upstream, "add", ".");
  git(upstream, "commit", "-qm", "x");
  const head = git(upstream, "rev-parse", "HEAD").stdout.toString().trim();
  mkdirSync(join(root, "scripts"));
  cpSync(script, join(root, "scripts/skill-sync"));
  const skill = join(root, "agents/skills/x");
  mkdirSync(skill, { recursive: true });
  const marker = join(skill, ".openskills.json");
  writeFileSync(marker, JSON.stringify({ repoUrl: upstream, subpath, commit: "old" }));
  writeFileSync(join(skill, "SKILL.md"), "# local\n");
  writeFileSync(join(skill, "old.txt"), "old\n");
  git(root, "init", "-q");
  const apply = () => Bun.spawnSync([join(root, "scripts/skill-sync"), "--apply"], { cwd: root });
  return { skill, marker, head, apply };
}

test("--apply of a whole-repo skill (subpath .) does not vendor the upstream .git", () => {
  const { skill, apply } = syncFixture();
  const result = apply();
  expect(result.exitCode).toBe(0);
  expect(readFileSync(join(skill, "SKILL.md"), "utf8")).toBe("# x\n");
  expect(existsSync(join(skill, ".git"))).toBe(false);
});

test("--apply leaves the skill and marker intact on a conflicting patch", () => {
  const { skill, marker, apply } = syncFixture();
  const before = readFileSync(marker, "utf8");
  const patch = "--- a/SKILL.md\n+++ b/SKILL.md\n@@ -1 +1 @@\n-# previous\n+# local\n";
  writeFileSync(join(skill, "local.patch"), patch);

  const result = apply();
  expect(result.exitCode).toBe(1);
  expect(result.stderr.toString()).toContain("local.patch no longer applies");
  expect(readFileSync(join(skill, "SKILL.md"), "utf8")).toBe("# local\n");
  expect(readFileSync(join(skill, "old.txt"), "utf8")).toBe("old\n");
  expect(existsSync(join(skill, "new.txt"))).toBe(false);
  expect(readFileSync(join(skill, "local.patch"), "utf8")).toBe(patch);
  expect(readFileSync(marker, "utf8")).toBe(before);
});

test.each([".", "skills/x"])("--apply syncs the patched tree and records HEAD for %s", (subpath) => {
  const { skill, marker, head, apply } = syncFixture(subpath);
  const patch = "--- a/SKILL.md\n+++ b/SKILL.md\n@@ -1 +1 @@\n-# x\n+# fixed\n";
  writeFileSync(join(skill, "local.patch"), patch);

  expect(apply().exitCode).toBe(0);
  expect(readFileSync(join(skill, "SKILL.md"), "utf8")).toBe("# fixed\n");
  expect(readFileSync(join(skill, "new.txt"), "utf8")).toBe("new\n");
  expect(existsSync(join(skill, "old.txt"))).toBe(false);
  expect(readFileSync(join(skill, "local.patch"), "utf8")).toBe(patch);
  expect(JSON.parse(readFileSync(marker, "utf8")).commit).toBe(head);

  writeFileSync(join(skill, "SKILL.md"), "# edited\n");
  const again = apply();
  expect(again.exitCode).toBe(0);
  expect(again.stdout.toString()).toContain("up to date");
  expect(readFileSync(join(skill, "SKILL.md"), "utf8")).toBe("# edited\n");
});
