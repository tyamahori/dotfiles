import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  "apt-cache": ":",
  dpkg: '[ -n "$INSTALLED" ]',
  systemctl: ":",
  id: '[ "$1" = -un ] && echo me || echo docker',
  ax: ":",
};
for (const [name, body] of Object.entries(stubs)) {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

// A copy whose apt source lists already exist, as on a rerun after a failed `apt-get update`.
const lists = join(dir, "sources.list.d");
mkdirSync(lists);
writeFileSync(join(lists, "claude-code.list"), "");
writeFileSync(join(lists, "docker.sources"), "");
const script = join(dir, "apps");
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
  expect(r.calls).toMatch(/^sudo apt-get update\nsudo apt-get install -y claude-code /m);
});

test("nothing missing means no apt-get update", () => {
  expect(run({ USER: "me", INSTALLED: "1" }).calls).not.toContain("apt-get");
});

test("an unset USER (cron, env -i) still reaches the docker group check", () => {
  const r = run({});
  expect(r.err).not.toContain("unbound variable");
  expect(r.status).toBe(0);
});

test("Linux ax installation verifies checksums.txt and refuses a tampered binary", () => {
  const axDir = mkdtempSync(join(dir, "ax-"));
  const axBin = join(axDir, "bin");
  const axHome = join(axDir, "home");
  mkdirSync(axBin);
  mkdirSync(join(axHome, ".local/bin"), { recursive: true });
  writeFileSync(join(axHome, ".local/bin/omp"), "", { mode: 0o755 });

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
