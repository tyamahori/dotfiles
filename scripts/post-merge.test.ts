import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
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
  ["nushell/link", ["link"], ""],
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

test("pulling root dependencies installs the locked tool without running lifecycle scripts", () => {
  const { repo, sh } = setupRepo();
  const home = dirname(repo);
  mkdirSync(join(home, ".bun/bin"), { recursive: true });
  symlinkSync(process.execPath, join(home, ".bun/bin/bun"));
  mkdirSync(join(repo, "local-tool"));
  writeFileSync(join(repo, "local-tool/package.json"), JSON.stringify({ name: "local-tool", version: "1.0.0" }));
  writeFileSync(
    join(repo, "package.json"),
    JSON.stringify({ dependencies: { "local-tool": "file:./local-tool" }, scripts: { postinstall: "touch ran" } }),
  );
  expect(sh('"$HOME/.bun/bin/bun" install --lockfile-only --ignore-scripts').exitCode).toBe(0);
  expect(
    sh("git update-ref ORIG_HEAD HEAD && git add package.json bun.lock local-tool && git commit -qm deps --no-verify")
      .exitCode,
  ).toBe(0);
  expect(sh("./git/hooks/post-merge").exitCode).toBe(0);
  expect(existsSync(join(repo, "node_modules/local-tool/package.json"))).toBe(true);
  expect(existsSync(join(repo, "ran"))).toBe(false);
});
