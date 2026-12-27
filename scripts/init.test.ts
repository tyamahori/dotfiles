import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "init-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const log = join(dir, "calls");
const stub = (path: string, body: string) => writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });

// Each installer's default location, moved under the temp dir with the tool already in it.
let script = readFileSync(resolve(import.meta.dir, "init"), "utf8");
for (const [real, tool] of [
  ["/opt/homebrew/bin", "brew"],
  ["/nix/var/nix/profiles/default/bin", "nix"],
]) {
  const fake = join(dir, tool);
  mkdirSync(fake);
  stub(join(fake, tool), ":");
  script = script.replaceAll(real, fake);
}
const bin = join(dir, "bin");
mkdirSync(bin);
stub(join(bin, "uname"), '[ "$1" = -m ] && echo "$ARCH" || echo "$OS"');
stub(join(bin, "id"), 'echo "${TEST_UID:-1000}"');
stub(join(bin, "dpkg"), 'echo "$ARCH"');
stub(join(bin, "dpkg-query"), 'case " $MISSING " in *" $3 "*) echo config-files ;; *) echo installed ;; esac');
stub(join(bin, "sudo"), 'echo "sudo $*" >>"$HOME/calls"; [ "$*" != "$DENY" ]');
stub(join(bin, "curl"), `echo curl >>"$HOME/calls"; echo 'echo "installer $*" >>"$HOME/calls"'`);

function run(env: Record<string, string>, fresh = false) {
  writeFileSync(log, "");
  writeFileSync(join(dir, "os-release"), `ID=${env.DISTRO ?? "ubuntu"}\n`);
  const init = script
    .replace("/etc/os-release", join(dir, "os-release"))
    .replace("/run/systemd/system", env.NO_SYSTEMD ? join(dir, "absent") : dir);
  writeFileSync(join(dir, "init"), fresh ? init.replace(join(dir, "nix"), join(dir, "empty")) : init);
  const r = Bun.spawnSync(["/bin/bash", join(dir, "init")], {
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, OS: "Linux", ARCH: "amd64", ...env },
  });
  return { status: r.exitCode, calls: readFileSync(log, "utf8"), error: r.stderr.toString() };
}

test("installed Mac tools off a non-login PATH do not rerun the installers or require sudo", () => {
  const r = run({ OS: "Darwin", ARCH: "arm64" });
  expect(r.status).toBe(0);
  expect(r.calls).toBe("");
});

test("Ubuntu installs only missing prerequisites before the first Nix download", () => {
  const r = run({ MISSING: "curl zsh" }, true);
  expect(r.status, r.error).toBe(0);
  expect(r.calls.trim().split("\n")).toEqual([
    "sudo apt-get update",
    "sudo apt-get install -y curl zsh",
    "sudo true",
    "curl",
    "installer install linux --no-confirm",
  ]);
});

test("a provisioned arm64 Ubuntu machine needs no sudo or network during init", () => {
  const r = run({ ARCH: "arm64", DISTRO: '"ubuntu"' });
  expect(r.status, r.error).toBe(0);
  expect(r.calls).toBe("");
});

test.each(["apt-get update", "apt-get install -y curl", "true"])("failed sudo %s stops before Nix", (deny) => {
  const r = run({ MISSING: "curl", DENY: deny }, true);
  expect(r.status).not.toBe(0);
  expect(r.calls.trim().split("\n").at(-1)).toBe(`sudo ${deny}`);
});

test.each([
  { OS: "Darwin", ARCH: "x86_64" },
  { DISTRO: "debian" },
  { ARCH: "armhf" },
  { NO_SYSTEMD: "1" },
  { TEST_UID: "0" },
])("unsupported host %j stops before sudo or downloads", (env) => {
  const r = run(env, true);
  expect(r.status).not.toBe(0);
  expect(r.calls).toBe("");
});
