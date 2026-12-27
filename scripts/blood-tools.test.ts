import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "blood-tools-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const names = ["bgrep", "bfd", "bdu", "bjq", "bawk", "bcsv", "btoml", "bdiff", "bsort", "bpm", "blood-tools"];

function sandbox(platform = "Darwin arm64", target = "macos-arm64") {
  const home = mkdtempSync(join(root, "mac-"));
  const bin = join(home, ".local/bin");
  mkdirSync(bin, { recursive: true });
  symlinkSync(Bun.which("jq")!, join(home, "jq"));
  writeFileSync(join(home, "uname"), `#!/bin/sh\necho '${platform}'\n`, { mode: 0o755 });
  writeFileSync(
    join(home, "curl"),
    `#!/bin/bash
set -eu
case "$*" in
  *'/cli/stable.json')
    url=\${!#}
    tool=\${url#https://anoma.ly/release/}
    cat "$HOME/\${tool%%/*}.json" ;;
  *'.tgz')
    [[ $NO_DOWNLOAD != 1 ]] || exit 22
    cp "$HOME/archive" "\${!#}" ;;
  *) exit 42 ;;
esac`,
    { mode: 0o755 },
  );
  function release(version: string) {
    for (const name of names) writeFileSync(join(home, name), `#!/bin/sh\necho '${name} ${version}'\n`);
    const tar = Bun.spawnSync(["tar", "-czf", "archive", ...names], { cwd: home });
    expect(tar.exitCode, tar.stderr.toString()).toBe(0);
    const sha = Bun.CryptoHasher.hash("sha256", readFileSync(join(home, "archive")), "hex");
    for (const name of names) {
      const url = `/release/${name}/files/${sha}/${name}-${version}-${target}.tar.gz`;
      const artifact = { url, sha256: sha };
      const manifest = {
        app: name,
        artifact: "cli",
        channel: "stable",
        release: { version, rollout_percent: 100, targets: { [target]: artifact } },
      };
      writeFileSync(join(home, `${name}.json`), JSON.stringify(manifest));
    }
  }
  const run = (noDownload = false) =>
    Bun.spawnSync([join(import.meta.dir, "blood-tools-setup")], {
      env: { HOME: home, TMPDIR: home, PATH: `${home}:/usr/bin:/bin`, NO_DOWNLOAD: noDownload ? "1" : "0" },
      timeout: 10000,
    });
  const installed = (name: string) =>
    Bun.spawnSync([join(bin, name), "--version"])
      .stdout.toString()
      .trim();
  return { home, bin, release, run, installed };
}

test.each([
  ["Darwin arm64", "macos-arm64"],
  ["Linux x86_64", "linux-x64-baseline"],
  ["Linux aarch64", "linux-arm64"],
])("installs, repairs and upgrades standalone tools on %s", (platform, target) => {
  const { bin, home, release, run, installed } = sandbox(platform, target);
  release("0.1.9");
  const first = run();
  expect(first.exitCode, first.stderr.toString()).toBe(0);
  for (const name of names) expect(installed(name)).toBe(`${name} 0.1.9`);
  for (const name of ["rg", "fd", "jq", "du", "awk"]) expect(existsSync(join(bin, name))).toBe(false);
  expect(existsSync(join(home, ".blood/shims"))).toBe(false);
  rmSync(join(bin, "bcsv"));
  expect(run(true).exitCode).toBe(0);
  expect(installed("bcsv")).toBe("bcsv 0.1.9");
  release("0.1.10");
  writeFileSync(join(home, "bdu.json"), "{}");
  expect(run().exitCode).not.toBe(0);
  expect(installed("bdu")).toBe("bdu 0.1.9");
  expect(installed("bgrep")).toBe("bgrep 0.1.10");
  release("0.1.8");
  expect(run().exitCode).not.toBe(0);
  expect(installed("bgrep")).toBe("bgrep 0.1.10");
});

test("a valid archive with an incorrect checksum cannot replace installed tools", () => {
  const { home, release, run, installed } = sandbox("Linux x86_64", "linux-x64-baseline");
  release("1.0.0");
  expect(run().exitCode).toBe(0);
  release("1.0.1");
  const file = join(home, "btoml.json");
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  const target = manifest.release.targets["linux-x64-baseline"];
  target.url = target.url.replace(target.sha256, "a".repeat(64));
  target.sha256 = "a".repeat(64);
  writeFileSync(file, JSON.stringify(manifest));
  expect(run().exitCode).not.toBe(0);
  expect(installed("btoml")).toBe("btoml 1.0.0");
});

test("a foreign launcher, mismatched manifest, wrong version or corrupt download cannot replace a command", () => {
  const { bin, home, release, run, installed } = sandbox();
  release("1.0.0");
  writeFileSync(join(bin, "bfd"), "personal");
  const file = join(home, "bjq.json");
  writeFileSync(file, readFileSync(file, "utf8").replaceAll("1.0.0", "1.0.1"));
  writeFileSync(join(home, "bdu.json"), readFileSync(join(home, "bgrep.json")));
  expect(run().exitCode).not.toBe(0);
  expect(readFileSync(join(bin, "bfd"), "utf8")).toBe("personal");
  for (const name of ["bjq", "bdu"]) expect(existsSync(join(bin, name))).toBe(false);
  expect(installed("btoml")).toBe("btoml 1.0.0");
  release("1.0.1");
  writeFileSync(join(home, "archive"), "bad download");
  expect(run().exitCode).not.toBe(0);
  expect(installed("btoml")).toBe("btoml 1.0.0");
});
