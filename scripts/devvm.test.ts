import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const devvm = join(import.meta.dir, "devvm");

test("snapshots stay in their project; piped confirmation cannot replace a VM disk", () => {
  const home = mkdtempSync(join(tmpdir(), "devvm-"));
  try {
    writeFileSync(
      join(home, "orb"),
      `#!/bin/bash
case "$1 $2" in
  'snapshot create') echo "$4" >> "$HOME/$3.snapshots" ;;
  'snapshot list') if [[ -f $HOME/$3.snapshots ]]; then cat "$HOME/$3.snapshots"; fi ;;
  'snapshot restore') touch "$HOME/replaced" ;;
  *) exit 1 ;;
esac\n`,
      { mode: 0o755 },
    );
    function project(dir: string) {
      const cwd = join(home, dir);
      mkdirSync(cwd);
      const env = { HOME: home, PATH: `${home}:/usr/bin:/bin` };
      expect(Bun.spawnSync(["git", "init", "-q"], { cwd, env }).exitCode).toBe(0);
      return (...args: string[]) => Bun.spawnSync([devvm, ...args], { cwd, env, stdin: Buffer.from("yes\n") });
    }
    const app = project("My_App");
    expect(app("snapshot", "before-upgrade").exitCode).toBe(0);
    expect(app("snapshots").stdout.toString()).toBe("before-upgrade\n");
    expect(project("other")("snapshots").stdout.toString()).toBe("");
    expect(project("dev-base")("snapshot", "bad").exitCode).not.toBe(0);
    expect(app("snapshot").exitCode).toBe(2);
    expect(app("restore", "--force").exitCode).toBe(2);
    expect(app("restore", "before-upgrade", "--force").exitCode).toBe(2);
    expect(app("restore", "before-upgrade").exitCode).not.toBe(0);
    expect(existsSync(join(home, "replaced"))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// `orb stop "$(vm_name "$(repo_root)")"` kept going after repo_root failed: the failure
// stayed inside the nested substitution and the commands ran with an empty VM name.
test("down and rm stop outside a Git repository instead of acting on an empty VM name", () => {
  const home = mkdtempSync(join(tmpdir(), "devvm-"));
  try {
    for (const tool of ["orb", "herdr"]) {
      writeFileSync(join(home, tool), `#!/bin/bash\necho "${tool} $*" >> "$HOME/calls"\n`, { mode: 0o755 });
    }
    const env = { HOME: home, PATH: `${home}:/usr/bin:/bin`, GIT_CEILING_DIRECTORIES: tmpdir() };
    for (const command of ["down", "rm"]) {
      const r = Bun.spawnSync([devvm, command], { cwd: home, env, stdin: Buffer.from("y\n") });
      expect({ command, failed: r.exitCode !== 0, stderr: r.stderr.toString() }).toEqual({
        command,
        failed: true,
        stderr: "devvm: run inside the project's Git repository\n",
      });
    }
    expect(existsSync(join(home, "calls"))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
