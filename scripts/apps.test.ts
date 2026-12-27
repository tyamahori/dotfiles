import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "apps-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const bin = join(dir, "bin");
const home = join(dir, "home");
const log = join(dir, "log");
mkdirSync(bin);
mkdirSync(join(home, ".local/bin"), { recursive: true });
writeFileSync(join(home, ".local/bin/omp"), "", { mode: 0o755 });

const stubs: Record<string, string> = {
  uname: "echo Linux",
  sudo: `echo "sudo $*" >>"${log}"`,
  npm: '[ "$1" != ls ]',
  snap: "exit 1",
  "apt-cache": 'echo "ghostty - terminal emulator"',
  dpkg: '[ -n "$INSTALLED" ]',
  systemctl: ":",
  id: '[ "$1" = -un ] && echo me || echo docker',
  ax: ":",
  agy: ":",
  grok: ":",
  "kiro-cli": ":",
};
for (const [name, body] of Object.entries(stubs)) {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

// A copy whose apt source lists already exist, as on a rerun after a failed `apt-get update`.
const lists = join(dir, "sources.list.d");
mkdirSync(lists);
writeFileSync(join(dir, "claude-linux"), `#!/bin/sh\necho native >>"${log}"\n`, { mode: 0o755 });
writeFileSync(join(lists, "docker.sources"), "");
const script = join(dir, "apps");
symlinkSync(join(import.meta.dir, "agy-linux"), join(dir, "agy-linux"));
symlinkSync(join(import.meta.dir, "grok-linux"), join(dir, "grok-linux"));
symlinkSync(join(import.meta.dir, "kiro-linux"), join(dir, "kiro-linux"));
writeFileSync(
  script,
  readFileSync(resolve(import.meta.dir, "apps"), "utf8").replaceAll("/etc/apt/sources.list.d", lists),
);

function run(env: Record<string, string>) {
  writeFileSync(log, "");
  const r = Bun.spawnSync(["/bin/bash", script], { env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, ...env } });
  return { status: r.exitCode, err: r.stderr.toString(), calls: readFileSync(log, "utf8") };
}

test("a rerun after a failed apt-get update refreshes the lists before installing", () => {
  const r = run({ USER: "me" });
  expect(r.status).toBe(0);
  expect(r.calls).toContain("native\n");
  expect(r.calls).toMatch(/^sudo apt-get update\nsudo apt-get install -y docker-ce /m);
  expect(r.calls).not.toContain("claude-code");
  expect(r.calls).not.toContain("ghostty");
});

test("nothing missing means no apt-get update", () => {
  expect(run({ USER: "me", INSTALLED: "1" }).calls).not.toContain("apt-get");
});

test("an unset USER (cron, env -i) still reaches the docker group check", () => {
  const r = run({});
  expect(r.err).not.toContain("unbound variable");
  expect(r.status).toBe(0);
});

test("Kiro rejects a changed Linux archive and respects an existing installation", () => {
  const guest = mkdtempSync(join(dir, "kiro-"));
  const installed = join(guest, ".local/bin/kiro-cli");
  for (const [name, body] of Object.entries({
    uname: "echo x86_64",
    curl: "echo changed >cli.tar.gz",
    tar: 'touch "$HOME/extracted"',
    sha256sum: 'exec shasum -a 256 "$@"',
  })) {
    writeFileSync(join(guest, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  }
  const install = () =>
    Bun.spawnSync([join(dir, "kiro-linux")], { env: { PATH: `${guest}:/usr/bin:/bin`, HOME: guest } });
  expect(install().exitCode).not.toBe(0);
  expect(existsSync(join(guest, "extracted"))).toBe(false);
  expect(existsSync(installed)).toBe(false);
  writeFileSync(installed, "#!/bin/sh\nexit 7\n", { mode: 0o755 });
  expect(install().exitCode).toBe(0);
  expect(Bun.spawnSync([installed]).exitCode).toBe(7);
});

test("Linux publishes the verified agy binary only after it runs successfully", () => {
  const guest = mkdtempSync(join(dir, "agy-install-"));
  const installed = join(guest, ".local/bin/agy");
  const archive = join(guest, "fixture.tar.gz");
  writeFileSync(
    join(guest, "antigravity"),
    '#!/bin/sh\n[ "$1" = --version ] && [ "$BROKEN" != 1 ] || exit 1\necho 1.6.4\n',
  );
  const pack = Bun.spawnSync(["tar", "-czf", archive, "antigravity"], { cwd: guest });
  expect(pack.exitCode, pack.stderr.toString()).toBe(0);
  const digest = createHash("sha512").update(readFileSync(archive)).digest("hex");
  const installer = readFileSync(join(dir, "agy-linux"), "utf8").replace(/sha=[a-f0-9]{128}/g, `sha=${digest}`);
  const installerPath = join(guest, "install");
  writeFileSync(installerPath, installer, { mode: 0o755 });
  for (const [name, body] of Object.entries({
    uname: "echo x86_64",
    curl: 'cp "$HOME/fixture.tar.gz" cli.tar.gz',
    sha512sum: 'exec shasum -a 512 "$@"',
  })) {
    writeFileSync(join(guest, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  }
  // Use the same GNU ln -T as Ubuntu when testing on macOS.
  if (process.platform === "darwin") symlinkSync(Bun.which("gln")!, join(guest, "ln"));
  const env = { HOME: guest, PATH: `${guest}:/usr/bin:/bin` };
  const broken = Bun.spawnSync([installerPath], { env: { ...env, BROKEN: "1" } });
  expect(broken.exitCode).not.toBe(0);
  expect(existsSync(installed)).toBe(false);
  const result = Bun.spawnSync([installerPath], { env });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(Bun.spawnSync([installed, "--version"], { env }).stdout.toString()).toBe("1.6.4\n");
});

test("Antigravity rejects a changed download before extraction and leaves an existing CLI alone", () => {
  const guest = mkdtempSync(join(dir, "agy-"));
  const installed = join(guest, ".local/bin/agy");
  for (const [name, body] of Object.entries({
    uname: "echo aarch64",
    curl: "echo changed >cli.tar.gz",
    tar: 'touch "$HOME/extracted"',
    sha512sum: 'exec shasum -a 512 "$@"',
  })) {
    writeFileSync(join(guest, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  }
  const install = () =>
    Bun.spawnSync([join(dir, "agy-linux")], { env: { PATH: `${guest}:/usr/bin:/bin`, HOME: guest } });
  const result = install();
  expect(result.exitCode).not.toBe(0);
  expect(result.stdout.toString()).toContain("cli.tar.gz: FAILED");
  expect(existsSync(join(guest, "extracted"))).toBe(false);
  expect(existsSync(installed)).toBe(false);
  writeFileSync(installed, "user CLI", { mode: 0o755 });
  expect(install().exitCode).toBe(0);
  expect(readFileSync(installed, "utf8")).toBe("user CLI");
});

test("Linux installs only verified, runnable Grok and preserves an existing installation", () => {
  const guest = mkdtempSync(join(dir, "grok-"));
  const installed = join(guest, ".local/bin/grok");
  const fixture = '#!/bin/sh\ntouch "$HOME/ran"\n[ "$1" = --version ] && [ "$BROKEN" != 1 ]\n';
  const digest = createHash("sha256").update(fixture).digest("hex");
  const installer = readFileSync(join(dir, "grok-linux"), "utf8").replace(/sha=[a-f0-9]{64}/g, `sha=${digest}`);
  writeFileSync(join(guest, "install"), installer, { mode: 0o755 });
  for (const [name, body] of Object.entries({
    uname: "echo aarch64",
    curl: 'cp "$HOME/download" grok',
    sha256sum: 'exec shasum -a 256 "$@"',
  })) {
    writeFileSync(join(guest, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  }
  if (process.platform === "darwin") {
    symlinkSync(Bun.which("gln")!, join(guest, "ln"));
    symlinkSync(Bun.which("gtimeout")!, join(guest, "timeout"));
  }
  const install = (broken = "") =>
    Bun.spawnSync([join(guest, "install")], { env: { HOME: guest, PATH: `${guest}:/usr/bin:/bin`, BROKEN: broken } });
  writeFileSync(join(guest, "download"), `${fixture}# changed\n`);
  expect(install().exitCode).not.toBe(0);
  expect(existsSync(join(guest, "ran"))).toBe(false);
  expect(existsSync(installed)).toBe(false);
  writeFileSync(join(guest, "download"), fixture);
  expect(install("1").exitCode).not.toBe(0);
  expect(existsSync(installed)).toBe(false);
  const result = install();
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(existsSync(join(guest, "ran"))).toBe(true);
  expect(readFileSync(installed, "utf8")).toBe(fixture);
  expect(existsSync(join(guest, ".local/bin/agent"))).toBe(false);
  expect(existsSync(join(guest, ".local/bin/cursor-agent"))).toBe(false);
  writeFileSync(installed, "user CLI");
  rmSync(join(guest, "download"));
  expect(install().exitCode).toBe(0);
  expect(readFileSync(installed, "utf8")).toBe("user CLI");
});

test("Linux ax installation verifies checksums.txt and refuses a tampered binary", () => {
  const axDir = mkdtempSync(join(dir, "ax-"));
  const axBin = join(axDir, "bin");
  const axHome = join(axDir, "home");
  mkdirSync(axBin);
  mkdirSync(join(axHome, ".local/bin"), { recursive: true });
  writeFileSync(join(axHome, ".local/bin/omp"), "", { mode: 0o755 });
  writeFileSync(join(axHome, ".local/bin/agy"), "", { mode: 0o755 });
  writeFileSync(join(axHome, ".local/bin/grok"), "", { mode: 0o755 });
  writeFileSync(join(axHome, ".local/bin/kiro-cli"), "", { mode: 0o755 });

  const binaryBody = "#!/bin/sh\necho 0.1.25\n";
  const fixture = join(axDir, "ax-fixture");
  writeFileSync(fixture, binaryBody);
  const validSha = createHash("sha256").update(binaryBody).digest("hex");
  const badSha = "0".repeat(64);

  for (const [name, body] of Object.entries({
    uname: '[ "$1" = -m ] && echo x86_64 || echo Linux',
    sudo: ":",
    npm: '[ "$1" != ls ]',
    snap: "exit 1",
    "apt-cache": ":",
    dpkg: "exit 0",
    systemctl: ":",
    id: '[ "$1" = -un ] && echo me || echo docker',
    curl: `if [ "$1" = -fsSI ]; then
  printf 'https://github.com/yusukebe/ax/releases/tag/v0.1.25'
  exit 0
fi
url="$2"
out="$4"
case "$url" in
  */ax-linux-x64) cp "${fixture}" "$out" ;;
  */checksums.txt) printf '%s  ax-linux-x64\\n' "$EXPECTED_SHA" >"$out" ;;
  *) exit 1 ;;
esac`,
  })) {
    writeFileSync(join(axBin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  }

  const runAx = (expectedSha: string) =>
    Bun.spawnSync(["/bin/bash", script], {
      env: { PATH: `${axBin}:/usr/bin:/bin`, HOME: axHome, USER: "me", EXPECTED_SHA: expectedSha },
    });

  const tampered = runAx(badSha);
  expect(tampered.exitCode).toBe(1);
  expect(tampered.stderr.toString()).toContain("checksum verification failed");
  expect(existsSync(join(axHome, ".local/bin/ax"))).toBe(false);

  const verified = runAx(validSha);
  expect(verified.exitCode).toBe(0);
  expect(existsSync(join(axHome, ".local/bin/ax"))).toBe(true);
});
