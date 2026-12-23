import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const script = resolve(import.meta.dir, "nix-setup");

test.each([0, 42])("profile build exit %i controls dependency installation", (buildStatus) => {
  const home = mkdtempSync(join(tmpdir(), "nix-setup-"));
  try {
    const bin = join(home, "bin");
    const bunBin = join(home, ".bun/bin");
    const log = join(home, "calls");
    mkdirSync(bin, { recursive: true });
    mkdirSync(bunBin, { recursive: true });
    writeFileSync(join(bin, "nix"), `#!/bin/sh\nprintf 'nix %s\\n' "$*" >> "$HOME/calls"\nexit ${buildStatus}\n`, {
      mode: 0o755,
    });
    writeFileSync(join(bunBin, "bun"), '#!/bin/sh\nprintf "bun %s\\n" "$*" >> "$HOME/calls"\n', { mode: 0o755 });
    writeFileSync(join(bin, "composer"), '#!/bin/sh\nprintf "composer %s\\n" "$*" >> "$HOME/calls"\n', { mode: 0o755 });
    const result = Bun.spawnSync(["/bin/bash", script], { env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` } });
    expect(result.exitCode).toBe(buildStatus);
    const calls = readFileSync(log, "utf8").trim().split("\n");
    expect(calls[0]).toBe(
      `nix build --profile ${home}/.local/state/nix/profiles/dotfiles --no-link --no-update-lock-file path:${resolve(import.meta.dir, "../nix")}#default`,
    );
    if (buildStatus === 0) {
      expect(calls.slice(1)).toEqual([
        `bun install --frozen-lockfile --ignore-scripts --cwd ${resolve(import.meta.dir, "..")}`,
        `bun install --frozen-lockfile --cwd ${resolve(import.meta.dir, "../tools/japanese-prose-lint")}`,
        `bun install --frozen-lockfile --cwd ${resolve(import.meta.dir, "../tools/dclint")}`,
        ...["php", "php/laravel"].map(
          (dir) =>
            `composer --working-dir=${resolve(import.meta.dir, "../tools", dir)} install --no-interaction --no-plugins --no-scripts`,
        ),
      ]);
    } else {
      expect(calls).toHaveLength(1);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
