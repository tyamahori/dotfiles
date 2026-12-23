import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const script = resolve(import.meta.dir, "dev-env-init");

test("a failed lock leaves no project files and a retry preserves existing private settings", () => {
  const home = mkdtempSync(join(tmpdir(), "dev-env-init-"));
  try {
    const cwd = join(home, "project");
    const tmp = join(home, "tmp");
    symlinkSync(home, tmp);
    const env = { HOME: home, PATH: `${home}:${process.env.PATH}`, TMPDIR: tmp, GIT_CONFIG_NOSYSTEM: "1" };
    mkdirSync(cwd);
    expect(Bun.spawnSync(["git", "init", "-q"], { cwd, env }).exitCode).toBe(0);
    writeFileSync(join(cwd, ".gitignore"), ".envrc\n.tyamahori/\n.direnv/\n");
    writeFileSync(join(home, ".envrc.sample"), "export LOCAL=1\n");
    writeFileSync(join(home, ".flake.nix.sample"), "{}\n");
    const nix = join(home, "nix");
    writeFileSync(nix, "#!/bin/sh\nexit 42\n", { mode: 0o755 });
    const run = () => Bun.spawnSync(["/bin/bash", script], { cwd, env }).exitCode;
    expect(run()).toBe(42);
    const rc = join(cwd, ".envrc");
    const flake = join(cwd, ".tyamahori/nix/flake.nix");
    expect(existsSync(rc)).toBe(false);
    expect(existsSync(flake)).toBe(false);

    writeFileSync(nix, '#!/bin/sh\ncd "${3#path:}" && [ "$PWD" = "$(pwd -P)" ] && echo locked > flake.lock\n');
    expect(run()).toBe(0);
    expect(readFileSync(join(cwd, ".tyamahori/nix/flake.lock"), "utf8")).toBe("locked\n");
    writeFileSync(flake, "private edits\n");
    expect(run()).not.toBe(0);
    expect(readFileSync(flake, "utf8")).toBe("private edits\n");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
