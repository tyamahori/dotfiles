import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const hookSource = resolve(import.meta.dir, "../git/hooks/post-merge");
let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function setupRepo() {
  dir = mkdtempSync(join(tmpdir(), "post-merge-"));
  const repo = join(dir, "repo");
  mkdirSync(join(repo, "scripts"), { recursive: true });
  mkdirSync(join(repo, "git/hooks"), { recursive: true });
  copyFileSync(hookSource, join(repo, "git/hooks/post-merge"));
  chmodSync(join(repo, "git/hooks/post-merge"), 0o755);

  const log = join(dir, "calls.log");
  writeFileSync(join(repo, "scripts/link"), `#!/bin/sh\necho link >>"${log}"\n`, { mode: 0o755 });
  writeFileSync(join(repo, "scripts/agent-tools"), `#!/bin/sh\necho agent-tools >>"${log}"\n`, { mode: 0o755 });

  const sh = (cmd: string) =>
    Bun.spawnSync(["/bin/bash", "-c", cmd], {
      cwd: repo,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir!, GIT_CONFIG_NOSYSTEM: "1" },
    });

  sh(
    "git init -q && git config user.name t && git config user.email t@t && git commit -q --allow-empty -m root --no-verify",
  );
  return { repo, log, sh };
}

test.each<[string, string[], string]>([
  ["antigravity/plugins/dotfiles/hooks.json", ["link"], ""],
  ["launchd/com.tyamahori.tool-restart.plist", ["link"], ""],
  ["scripts/link", ["link"], ""],
  ["scripts/sync-antigravity-settings", ["link"], ""],
  ["codex/hooks.json", ["link"], "open /hooks in Codex"],
  ["omp/config.yml", ["link"], "restart running OMP sessions"],
  ["omp/lib/quality.ts", ["link"], "restart running OMP sessions"],
  ["omp/mcp.json", ["link"], "restart running OMP sessions"],
  ["scripts/agent-tools", ["agent-tools"], ""],
  ["docs/semgrep.md", [], ""],
])("post-merge after pulling %s triggers %j", (changedPath, expectedCalls, expectedNotice) => {
  const { repo, log, sh } = setupRepo();
  writeFileSync(log, "");
  const full = join(repo, changedPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, "# updated\n", { flag: "a" });
  sh(`git update-ref ORIG_HEAD HEAD && git add -- '${changedPath}' && git commit -q -m update --no-verify`);

  const result = sh("./git/hooks/post-merge");
  expect(result.exitCode).toBe(0);
  const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : [];
  expect(calls).toEqual(expectedCalls);
  if (expectedNotice) {
    expect(result.stderr.toString()).toContain(expectedNotice);
  }
  // The pull ends by showing where the checkout stands.
  expect(result.stderr.toString()).toMatch(/post-merge: git status --short --branch\n## /);
});
