// The repository's own hooks carry rules that used to be prose in AGENTS.md:
// the journal stays out of work commits, and a commit that changes what OMP
// loads at startup says a restart is needed.

import { afterEach, expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const hooks = resolve(import.meta.dir, "../git/hooks");
let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function setupRepo() {
  dir = mkdtempSync(join(tmpdir(), "repo-hooks-"));
  const repo = join(dir, "repo");
  mkdirSync(join(repo, "git/hooks"), { recursive: true });
  mkdirSync(join(repo, "git/global-hooks"), { recursive: true });
  for (const hook of ["pre-commit", "post-commit"]) {
    copyFileSync(join(hooks, hook), join(repo, "git/hooks", hook));
    chmodSync(join(repo, "git/hooks", hook), 0o755);
  }
  // The machine-global checks have their own tests; here they only need to pass.
  writeFileSync(join(repo, "git/global-hooks/pre-commit"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const sh = (cmd: string) =>
    Bun.spawnSync(["/bin/bash", "-c", cmd], {
      cwd: repo,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir!, GIT_CONFIG_NOSYSTEM: "1" },
    });
  sh("git init -q && git config user.name t && git config user.email t@t && git config core.hooksPath git/hooks");
  const write = (path: string, text = "x\n") => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text, { flag: "a" });
  };
  return { sh, write };
}

test.each<[string, string[], boolean]>([
  ["a work commit that sweeps up a journal entry is refused", ["docs/ops/2026-01-01-session.md", "scripts/a"], false],
  ["a journal deletion riding on a work commit is refused", ["scripts/a"], false],
  [
    "the owner's journal-only commit passes",
    ["docs/ops/2026-01-01-session.md", "docs/ops/2026-01-02-session.md"],
    true,
  ],
  ["a commit without journal files passes", ["scripts/a", "docs/guide.md"], true],
])("%s", (name, paths, accepted) => {
  const { sh, write } = setupRepo();
  if (name.includes("deletion")) {
    write("docs/ops/old.md");
    sh("git add docs/ops/old.md && git commit -q -m journal --no-verify && git rm -q docs/ops/old.md");
  }
  for (const path of paths) write(path);
  sh(`git add -- ${paths.join(" ")}`);

  const result = sh("git commit -q -m work -m why");

  expect(result.exitCode === 0).toBe(accepted);
  if (!accepted) {
    expect(result.stderr.toString()).toContain("docs/ops/");
    expect(result.stderr.toString()).toContain("git restore --staged docs/ops");
  }
});

test.each<[string, boolean]>([
  ["omp/config.yml", true],
  ["omp/extensions/notify.ts", true],
  ["omp/tests/notify.test.ts", false],
  ["scripts/a", false],
])("a commit touching %s says OMP needs a restart: %p", (path, notified) => {
  const { sh, write } = setupRepo();
  // Formatted TS: with Biome installed, pre-commit refuses anything else.
  write(path, path.endsWith(".ts") ? "export {};\n" : "x\n");
  sh(`git add -- ${path}`);

  const result = sh("git commit -q -m change -m why");

  expect(result.exitCode).toBe(0);
  expect(result.stderr.toString().includes("restart running OMP sessions")).toBe(notified);
});
