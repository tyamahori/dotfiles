import { afterAll, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "blood-setup-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function sandbox(platform = "Darwin arm64") {
  const home = mkdtempSync(join(root, "mac-"));
  const bin = join(home, ".local/bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "uname"), `#!/bin/sh\necho "${platform}"\n`, { mode: 0o755 });
  writeFileSync(join(bin, "curl"), '#!/bin/bash\necho \'touch "$HOME/executed"\' > "${@: -1}"\n', { mode: 0o755 });
  const run = () =>
    Bun.spawnSync(["/bin/bash", join(import.meta.dir, "blood-setup")], {
      env: { HOME: home, TMPDIR: home, PATH: `${bin}:/usr/bin:/bin` },
    });
  const compiler = join(home, ".blood/bin/blood");
  const skill = join(home, ".blood/default/share/skill");
  function installed() {
    mkdirSync(join(home, ".blood/bin"), { recursive: true });
    writeFileSync(
      compiler,
      `#!/bin/sh
set -eu
test -f package.blood && test -f main.blood && test -f report.blood || exit 1
test "$1 $2 $3" = "build --release -o"
printf '#!/bin/sh\\necho built\\n' > "$4"
chmod +x "$4"
`,
      { mode: 0o755 },
    );
    mkdirSync(skill, { recursive: true });
    writeFileSync(join(skill, "SKILL.md"), "bundled");
  }
  return { home, bin, skill, compiler, installed, run };
}

test.each(["Darwin arm64", "Linux x86_64", "Linux aarch64"])(
  "an existing compiler exposes its bundled skill on repeated offline setup on %s",
  (platform) => {
    const { home, bin, compiler, skill, installed, run } = sandbox(platform);
    installed();
    for (let i = 0; i < 2; i++) {
      const result = run();
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      expect(realpathSync(join(bin, "blood"))).toBe(realpathSync(compiler));
      expect(Bun.spawnSync([join(bin, "ctxdu")]).stdout.toString()).toBe("built\n");
      for (const host of [".agents", ".claude", ".codex", ".copilot"]) {
        expect(realpathSync(join(home, host, "skills/blood"))).toBe(realpathSync(skill));
      }
    }
  },
);

test("an unsupported platform leaves the home untouched", () => {
  const { home, run } = sandbox("Linux riscv64");
  expect(run().exitCode).toBe(0);
  expect(existsSync(join(home, ".blood"))).toBe(false);
  expect(existsSync(join(home, ".local/share"))).toBe(false);
});

test("a failed ctxdu rebuild leaves the last working executable intact", () => {
  const { bin, compiler, installed, run } = sandbox();
  installed();
  expect(run().exitCode).toBe(0);
  writeFileSync(compiler, '#!/bin/sh\necho partial > "$4"\nexit 1\n');
  expect(run().exitCode).not.toBe(0);
  expect(Bun.spawnSync([join(bin, "ctxdu")]).stdout.toString()).toBe("built\n");
});

test("setup never moves the executable into a conflicting directory", () => {
  const { home, bin, installed, run } = sandbox();
  installed();
  const destination = join(home, ".local/share/dotfiles/ctxdu");
  mkdirSync(destination, { recursive: true });
  const result = run();
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain(destination);
  expect(existsSync(join(destination, "ctxdu"))).toBe(false);
  expect(existsSync(join(bin, "ctxdu"))).toBe(false);
});

test("setup does not overwrite an unrelated ctxdu command", () => {
  const { bin, installed, run } = sandbox();
  installed();
  const command = join(bin, "ctxdu");
  writeFileSync(command, "personal");
  const result = run();
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain(command);
  expect(readFileSync(command, "utf8")).toBe("personal");
});

test("setup preserves a personal skill and continues installing the other hosts", () => {
  const { home, skill, installed, run } = sandbox();
  installed();
  const personal = join(home, ".agents/skills/blood");
  mkdirSync(personal, { recursive: true });
  writeFileSync(join(personal, "SKILL.md"), "personal");
  const result = run();
  expect(result.exitCode).toBe(0);
  expect(result.stderr.toString()).toContain(personal);
  expect(readFileSync(join(personal, "SKILL.md"), "utf8")).toBe("personal");
  expect(realpathSync(join(home, ".claude/skills/blood"))).toBe(realpathSync(skill));
});

test("setup preserves a dangling launcher instead of redirecting it", () => {
  const { bin, installed, run } = sandbox();
  installed();
  symlinkSync("missing", join(bin, "blood"));
  expect(run().exitCode).not.toBe(0);
  expect(readlinkSync(join(bin, "blood"))).toBe("missing");
});

test("a missing compiler does not reset an existing toolchain selection", () => {
  const { home, run } = sandbox();
  const selection = join(home, ".blood/default");
  mkdirSync(join(home, ".blood"));
  symlinkSync("toolchains/custom", selection);
  const result = run();
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain(selection);
  expect(readlinkSync(selection)).toBe("toolchains/custom");
});

test.each([
  `1.2.x ${"a".repeat(64)}`,
  `1.2.3 ${"a".repeat(63)}`,
  `1.2.3 ${"A".repeat(64)}`,
  `1.2.3 ${"a".repeat(64)}\nextra`,
])("rejects malformed bootstrap pin %s before fetching the installer", (pin) => {
  const { home, bin } = sandbox();
  mkdirSync(join(home, "tools/ctxdu"), { recursive: true });
  mkdirSync(join(home, "scripts"));
  const script = join(home, "scripts/blood-setup");
  copyFileSync(join(import.meta.dir, "blood-setup"), script);
  writeFileSync(join(home, "scripts/blood-version"), `${pin}\n`);
  writeFileSync(join(bin, "curl"), '#!/bin/sh\ntouch "$HOME/fetched"\n');
  const result = Bun.spawnSync(["/bin/bash", script], {
    env: { HOME: home, TMPDIR: home, PATH: `${bin}:/usr/bin:/bin` },
  });
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain("blood-version");
  expect(existsSync(join(home, "fetched"))).toBe(false);
});

test.each([
  ["Linux x86_64", "linux-x86_64"],
  ["Linux aarch64", "linux-arm64"],
])("rejects an invalid architecture pin before fetching on %s", (platform, suffix) => {
  const { home, bin } = sandbox(platform);
  mkdirSync(join(home, "scripts"));
  const script = join(home, "scripts/blood-setup");
  copyFileSync(join(import.meta.dir, "blood-setup"), script);
  writeFileSync(join(home, `scripts/blood-version-${suffix}`), "invalid\n");
  writeFileSync(join(home, "scripts/blood-version"), `1.2.3 ${"a".repeat(64)}\n`);
  writeFileSync(join(bin, "curl"), '#!/bin/sh\ntouch "$HOME/fetched"\n');
  const result = Bun.spawnSync(["/bin/bash", script], {
    env: { HOME: home, TMPDIR: home, PATH: `${bin}:/usr/bin:/bin` },
  });
  expect(result.exitCode).not.toBe(0);
  expect(existsSync(join(home, "fetched"))).toBe(false);
});

test("an unverified installer cannot execute or publish a launcher", () => {
  const { home, bin, run } = sandbox();
  const result = run();
  expect(result.exitCode).not.toBe(0);
  expect(result.stdout.toString()).toContain("install.sh: FAILED");
  expect(existsSync(join(home, "executed"))).toBe(false);
  expect(existsSync(join(bin, "blood"))).toBe(false);
});
