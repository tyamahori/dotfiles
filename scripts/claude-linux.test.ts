import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "claude-linux-"));
const keys = mkdtempSync("/tmp/claude-keys-"); // Keep the gpg-agent socket path short on macOS.
afterAll(() => {
  Bun.spawnSync(["gpgconf", "--homedir", keys, "--kill", "gpg-agent"]);
  for (const path of [keys, dir]) rmSync(path, { recursive: true, force: true });
});
function gpg(...args: string[]) {
  const r = Bun.spawnSync(["gpg", "--no-options", "--homedir", keys, "--batch", "--yes", ...args]);
  expect(r.exitCode, r.stderr.toString()).toBe(0);
  return r.stdout.toString();
}
gpg(
  "--pinentry-mode",
  "loopback",
  "--passphrase",
  "",
  "--quick-gen-key",
  "Test <test@example.invalid>",
  "ed25519",
  "sign",
);
const pin = gpg("--with-colons", "--list-keys").match(/^fpr:::::::::([A-F0-9]+):/m)![1];
writeFileSync(join(dir, "claude-code.asc"), gpg("--armor", "--export"));
const script = readFileSync(join(import.meta.dir, "claude-linux"), "utf8").replaceAll("/usr/bin/claude", `${dir}/apt`);
function stub(name: string, body: string) {
  writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
}
stub("uname", 'echo "$ARCH"');
stub(
  "curl",
  `while [[ $1 != -o ]]; do shift || exit 1; done
case $3 in
  */claude-code.asc) cp "$FIXTURES/claude-code.asc" "$2" ;;
  */latest|*/manifest.json|*/manifest.json.sig) cp "$HOME/\${3##*/}" "$2" ;;
  */"$PLATFORM"/claude) cp "$HOME/cli" "$2" ;;
  *) exit 1 ;;
esac`,
);
if (process.platform === "darwin") {
  stub("flock", "exit 0");
  for (const tool of ["mv", "ln", "timeout", "sort", "sha256sum"]) symlinkSync(Bun.which(`g${tool}`)!, join(dir, tool));
}

function fixture(arch = "x86_64", platform = "linux-x64") {
  const home = mkdtempSync(join(dir, "home-"));
  const launcher = join(home, ".local/bin/claude");
  const env = { HOME: home, PATH: `${dir}:${process.env.PATH}`, FIXTURES: dir, ARCH: arch, PLATFORM: platform };
  const install = (signer = pin) => {
    const path = join(home, "install");
    writeFileSync(path, script.replace("31DDDE24DDFAB679F42D7BD2BAA929FF1A7ECACE", signer));
    return Bun.spawnSync(["/bin/bash", path], { env });
  };
  const release = (version: string, reported = version) => {
    const cli = `#!/bin/sh\n[ "$DISABLE_UPDATES" = 1 ] || exit 1\necho "${reported} $1"\n`;
    const checksum = createHash("sha256").update(cli).digest("hex");
    writeFileSync(join(home, "cli"), cli);
    writeFileSync(join(home, "latest"), version);
    const manifest = join(home, "manifest.json");
    writeFileSync(manifest, JSON.stringify({ version, platforms: { [platform]: { checksum } } }));
    gpg("--detach-sign", manifest);
  };
  const run = () => Bun.spawnSync([launcher, "hello world"], { env }).stdout.toString();
  return { home, launcher, install, release, run };
}

test("only a signed matching release replaces Claude; failed updates keep the last working version", () => {
  const { home, install, release, run } = fixture();
  release("1.0.0");
  // Migrate an identical APT binary even if the binary download is unavailable.
  writeFileSync(join(dir, "apt"), readFileSync(join(home, "cli")));
  rmSync(join(home, "cli"));
  const first = install();
  expect(first.exitCode, first.stderr.toString()).toBe(0);
  expect(run()).toBe("1.0.0 hello world\n");
  rmSync(join(dir, "apt"));
  expect(install().exitCode).toBe(0);
  release("1.0.1");
  expect(install("0".repeat(40)).exitCode).not.toBe(0);
  expect(run()).toBe("1.0.0 hello world\n");
  release("1.0.1", "1.0.0");
  expect(install().exitCode).not.toBe(0);
  expect(run()).toBe("1.0.0 hello world\n");
  release("1.0.1");
  writeFileSync(join(home, "cli"), '#!/bin/sh\ntouch "$HOME/ran"\necho 1.0.1\n');
  expect(install().exitCode).not.toBe(0);
  expect(existsSync(join(home, "ran"))).toBe(false);
  expect(run()).toBe("1.0.0 hello world\n");
  release("1.0.2");
  expect(install().exitCode).toBe(0);
  release("1.0.1");
  expect(install().exitCode).not.toBe(0);
  expect(run()).toBe("1.0.2 hello world\n");
});

test("arm64 verifies both signer and signed manifest before installation", () => {
  const { home, launcher, install, release, run } = fixture("aarch64", "linux-arm64");
  release("2.0.1");
  expect(install("0".repeat(40)).exitCode).not.toBe(0);
  expect(existsSync(launcher)).toBe(false);
  writeFileSync(join(home, "manifest.json"), " ", { flag: "a" });
  expect(install().exitCode).not.toBe(0);
  expect(existsSync(launcher)).toBe(false);
  release("2.0.2");
  expect(install().exitCode).toBe(0);
  expect(run()).toBe("2.0.2 hello world\n");
});

test("an existing user launcher is not replaced", () => {
  const { home, launcher, install, release } = fixture();
  release("2.0.1");
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  writeFileSync(launcher, "mine");
  expect(install().exitCode).not.toBe(0);
  expect(readFileSync(launcher, "utf8")).toBe("mine");
});
