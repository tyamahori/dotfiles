import { expect, test } from "bun:test";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const script = resolve(import.meta.dir, "python-skill-review");

// The script is macOS-only (`date -v`, osascript); on Linux it would fail before gh runs.
test.skipIf(process.platform !== "darwin").each([
  ["release list", "exit 1"],
  // view runs inside the `| while` loop, where bash 3.2 skips the ERR trap.
  ["release view", '[ "$2" = list ] && { echo 0.9.0; exit 0; }\nexit 1'],
])("a failing gh %s still notifies once under launchd", (_step, gh) => {
  const home = mkdtempSync(join(tmpdir(), "python-skill-review-"));
  try {
    // The script prepends $HOME/.local/bin to PATH and finds the audit next to itself.
    const bin = join(home, ".local/bin");
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(home, "repo/scripts"), { recursive: true });
    cpSync(script, join(home, "repo/scripts/python-skill-review"));
    const stub = (path: string, body: string) => {
      writeFileSync(path, `#!/bin/bash\n${body}\n`);
      chmodSync(path, 0o755);
    };
    stub(join(home, "repo/scripts/audit-python-usage"), "echo '{}'");
    stub(join(bin, "devbox"), ":");
    stub(join(bin, "gh"), gh);
    stub(join(bin, "osascript"), `printf '%s\\n' "$2" >> '${home}/notified'`);

    const r = Bun.spawnSync([join(home, "repo/scripts/python-skill-review")], {
      env: { HOME: home, PATH: "/usr/bin:/bin" },
    });

    expect(r.exitCode).toBe(1);
    // Exactly one notification, carrying the exit code.
    expect(readFileSync(join(home, "notified"), "utf8")).toMatch(/^display notification "[^\n]*exit 1[^\n]*\n$/);
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test.skipIf(process.platform !== "darwin")(
  "resolves gh from the devbox global profile bin under launchd's minimal PATH without ~/.nix-profile",
  () => {
    const home = mkdtempSync(join(tmpdir(), "python-skill-review-"));
    try {
      const devboxBin = join(home, ".local/share/devbox/global/default/.devbox/nix/profile/default/bin");
      const localBin = join(home, ".local/bin");
      mkdirSync(devboxBin, { recursive: true });
      mkdirSync(localBin, { recursive: true });
      mkdirSync(join(home, "repo/scripts"), { recursive: true });
      cpSync(script, join(home, "repo/scripts/python-skill-review"));

      const stub = (path: string, body: string) => {
        writeFileSync(path, `#!/bin/bash\n${body}\n`);
        chmodSync(path, 0o755);
      };
      stub(join(home, "repo/scripts/audit-python-usage"), "echo '{}'");
      // Place gh, timeout, and claude only in devboxBin so a missing devbox PATH entry fails.
      stub(join(devboxBin, "gh"), "exit 0");
      stub(join(devboxBin, "timeout"), 'shift; exec "$@"');
      stub(join(devboxBin, "claude"), "echo '# 四半期レビュー結果'");
      stub(join(localBin, "osascript"), `printf '%s\\n' "$2" >> '${home}/notified'`);

      const r = Bun.spawnSync([join(home, "repo/scripts/python-skill-review")], {
        env: { HOME: home, PATH: "/usr/bin:/bin" },
      });

      expect(r.exitCode).toBe(0);
      expect(readFileSync(join(home, "notified"), "utf8")).toMatch(
        /^display notification "レポート: ~\/\.local\/state/,
      );
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  },
);
