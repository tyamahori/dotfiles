import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const launcher = join(import.meta.dirname, "omp-srt.mjs");

function terminal(cwd, args, status) {
  const result = spawnSync("/usr/bin/expect", ["-f", "-", process.execPath, ...args], {
    cwd,
    input: "spawn -noecho {*}$argv; expect eof; exit [lindex [wait] 3]\n",
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(result.status, status, result.stderr + result.stdout);
  return result.stdout;
}

test("bare launchers require a terminal and never treat --json alone as interactive", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "srt-args-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const client of ["omp", "antigravity", "claude", "codex", "grok"]) {
    const path = join(dir, `${client}-srt`);
    symlinkSync(launcher, path);
    for (const [args, expected] of [
      [[], /requires a terminal/],
      [["--json"], /usage:/],
    ]) {
      const result = spawnSync(process.execPath, [path, ...args], { encoding: "utf8" });
      assert.equal(result.status, 1);
      assert.match(result.stderr, expected);
    }
  }
});

test("interactive startup rejects embedded HTTP credentials without printing them", {
  skip: process.platform !== "darwin",
}, (t) => {
  const cwd = mkdtempSync("/private/tmp/srt-remote-");
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", cwd]);
  execFileSync("git", ["remote", "add", "origin", "https://example.invalid/repo"], { cwd });
  execFileSync("git", ["remote", "set-url", "--push", "origin", "https://fixture-user:sample@example.invalid/repo"], {
    cwd,
  });
  const message = terminal(cwd, [launcher], 1);
  assert.match(message, /remove embedded credentials/);
  assert.doesNotMatch(message, /fixture-user|sample/);
});

test("interactive commands can set raw mode without reading outside the checkout", {
  skip: process.platform !== "darwin",
}, (t) => {
  const root = mkdtempSync("/private/tmp/srt-terminal-");
  const cwd = join(root, "repo");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", cwd]);
  const program = `
    import { sandbox } from ${JSON.stringify(new URL("./sandbox.mjs", import.meta.url))};
    const box = sandbox(${JSON.stringify(root)}, 12345);
    await box.run(["/bin/bash", "-ec", 'stty raw -echo; stty sane; if cat ../policy.json 2>/dev/null; then exit 1; fi; echo ready'], {}, true);
  `;
  assert.match(terminal(cwd, ["--input-type=module", "-e", program], 0), /^ready\s*$/);
});
