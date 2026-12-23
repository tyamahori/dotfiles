import { afterAll, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const temp = mkdtempSync(join(tmpdir(), "nix-releases-test-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const hash = `sha256-${Buffer.alloc(32).toString("base64")}`;
const pin = { version: "5.4.2", hash };
const read = (path: string) => readFileSync(path, "utf8");
const lock = JSON.stringify({
  nodes: Object.fromEntries(
    [
      "nixpkgs",
      "gitPkgs",
      "runtimesPkgs",
      "developerPkgs",
      "cliPkgs",
      "macPkgs",
      "semgrepPkgs",
      "hadolintPkgs",
      "masPkgs",
    ].map((name) => [name, { locked: { lastModified: 1 } }]),
  ),
});

const stub = (path: string, text: string) => writeFileSync(path, `#!/bin/sh\nset -eu\n${text}\n`, { mode: 0o755 });

function gitTransport(candidate: string, scripts: string, scenario: string) {
  const ssl = ["openssl", "stale", "relabeled", "https", "signature"].includes(scenario) ? "5.4.3" : pin.version;
  stub(
    join(candidate, "bin/git"),
    `if [ "$1" = --version ]; then echo "git version ${pin.version}"; exit; fi
[ "$1" = ls-remote ] && [ "${scenario}" != https ] || exit 2`,
  );
  stub(
    join(scripts, "nix-store"),
    `echo /nix/store/hash-curl-${pin.version}
if [ "$SCENARIO" != transport ]; then echo /nix/store/hash-cacert-5-4-2.pem; fi`,
  );
  stub(
    join(candidate, "bin/curl"),
    `echo "curl ${pin.version} libcurl/${pin.version} OpenSSL/${scenario === "relabeled" ? pin.version : ssl}"`,
  );
  mkdirSync(join(candidate, "libexec/git-core"), { recursive: true });
  stub(
    join(candidate, "libexec/git-core/git-remote-https"),
    `read -r command && [ -z "$command" ] || exit 1
echo /nix/store/hash-curl-${pin.version}/lib/libcurl.so.4
echo /nix/store/hash-openssl-${scenario === "stale" ? pin.version : ssl}/lib/libssl.so.3
echo /nix/store/hash-openssl-${ssl}/lib/libcrypto.so.3`,
  );
  return ssl;
}

function macFixture(root: string, candidate: string) {
  for (const dir of ["developer", "runtimes"]) writeFileSync(join(root, dir, "aarch64-darwin.json"), "{}");
  writeFileSync(join(root, "cli/darwin.json"), "{}");
  mkdirSync(join(root, "mac-tools"));
  writeFileSync(join(root, "mac-tools/darwin.json"), JSON.stringify({ ax: pin }));
  stub(join(candidate, "bin/ax"), `echo "ax ${pin.version}"`);
}

function fixture(scenario: string) {
  const home = mkdtempSync(join(temp, "fixture-"));
  const root = join(home, "nix");
  const snapshot = join(home, "snapshot");
  const profile = join(home, "profile");
  const scripts = join(home, "scripts");
  const candidate = join(home, "candidate");
  const old = join(home, "profile-1-link");
  for (const path of [root, scripts, join(candidate, "bin"), old]) mkdirSync(path, { recursive: true });
  const ssl = gitTransport(candidate, scripts, scenario);
  writeFileSync(join(root, "flake.nix"), "fixture");
  writeFileSync(join(root, "flake.lock"), lock);
  for (const [dir, file, pins] of [
    ["git", "pins.json", { git: pin, curl: pin, openssl: pin, cacert: pin }],
    [
      "runtimes",
      "aarch64-linux.json",
      scenario === "runtime" || scenario === "wrong PHP" ? { php: pin, composer: pin } : {},
    ],
    ["developer", "aarch64-linux.json", {}],
    ["cli", "linux.json", { gawk: pin }],
  ] as const) {
    mkdirSync(join(root, dir));
    writeFileSync(join(root, dir, file), JSON.stringify(pins));
  }
  if (scenario.startsWith("mac ")) macFixture(root, candidate);
  writeFileSync(join(root, "developer/x86_64-linux.json"), JSON.stringify({ gh: pin }));
  writeFileSync(join(root, "runtimes/x86_64-linux.json"), "{}");
  cpSync(root, snapshot, { recursive: true });
  if (scenario === "dirty") writeFileSync(join(root, "cli/linux.json"), `${JSON.stringify({ gawk: pin })}\n`);
  writeFileSync(join(root, "private"), "working tree only");
  symlinkSync(old, profile);
  symlinkSync(candidate, join(home, "profile-4-link"));
  mkdirSync(join(home, "profile-3-link"));
  stub(
    join(scripts, "git"),
    'case "$2" in HEAD:nix/*) file="${2#HEAD:nix/}"; cat "$HOME/snapshot/$file";; *) exit 2;; esac',
  );
  if (scenario === "runtime") stub(join(scripts, "gh"), "echo fixture-credential");
  stub(join(candidate, "bin/jq"), "echo jq-1.8");
  stub(join(candidate, "bin/gh"), 'echo "gh version 5.4.3"');
  stub(join(candidate, "bin/gawk"), `echo "GNU Awk ${scenario === "probe" ? "5.4.2" : "5.4.3"}"`);
  stub(join(candidate, "bin/php"), 'echo "PHP 5.4.3"');
  stub(
    join(candidate, "bin/composer"),
    `echo "Composer version 5.4.3"; echo "PHP version ${scenario === "wrong PHP" ? "5.4.2" : "5.4.3"}"`,
  );
  stub(
    join(scripts, "nix"),
    `
echo "$*" >> "$HOME/actions"
case "$* $(env)" in *fixture-credential*) exit 8;; esac
if [ "$SCENARIO" = runtime ] && [ "$1" = flake ]; then
  [ "$NIX_CONFIG" = "warn-dirty = false
include /dev/stdin" ] || exit 9
  read -r config
  [ "$config" = "extra-access-tokens = github.com/NixOS/nixpkgs=fixture-credential" ] || exit 10
else
  [ "$NIX_CONFIG" = "warn-dirty = false" ] || exit 11
fi
for arg in "$@"; do
  case "$arg" in
    path:*)
      dir="\${arg#path:}"
      dir="\${dir%%#*}"
      [ "$(cd "$dir" && pwd -P)" = "$dir" ] || { echo "symlink in flake path: $dir" >&2; exit 2; }
      ;;
  esac
done
if [ "$1" = flake ]; then
  input="$3"
  if [ "$input" = nixpkgs ] || [ "$input" = macPkgs ] || { [ "$input" = gitPkgs ] && { [ "$SCENARIO" = recipe ] || [ "$SCENARIO" = transport ]; }; } || [ "$input" = runtimesPkgs ]; then
    INPUT="$input" perl -pi -e 's/("\\Q$ENV{INPUT}\\E":\\{"locked":\\{"lastModified":)(\\d+)/$1 . ($ENV{SCENARIO} eq "older" ? 0 : $2+1)/e' "$dir/flake.lock"
  fi
  exit 0
fi
if [ "$1" = profile ]; then
  version=3
  while [ "$#" -gt 0 ]; do if [ "$1" = --to ]; then version="$2"; break; fi; shift; done
  ln -sfn "$HOME/profile-$version-link" "$HOME/profile"
  exit 0
fi
[ "$SCENARIO" != build ] || exit 2
case "$*" in *'#cli '*) [ "$SCENARIO" != 'cli build' ] || exit 2;; esac
case "$*" in *'#tools '*) [ "$SCENARIO" != 'mac build' ] || exit 2;; esac
case " $* " in
  *" --profile "*)
    if [ "$SCENARIO" = inactive ]; then exit 0; fi
    ln -sfn "$HOME/profile-4-link" "$HOME/profile"
    [ "$SCENARIO" != activation ] || exit 2
    if [ "$SCENARIO" = concurrent ]; then echo edited > "$HOME/snapshot/flake.lock"; fi
    ;;
  *) echo "$HOME/candidate";;
esac`,
  );
  const runner = join(home, "run.ts");
  writeFileSync(
    runner,
    `
import { mock } from "bun:test";
import { existsSync } from "node:fs";
const current = ${JSON.stringify(pin)};
const updated = {...current, version:"5.4.3"};
mock.module(${JSON.stringify(join(import.meta.dir, "git-releases.ts"))}, () => ({gitRelease: async (name) => {
  if (process.env.SCENARIO === "feed" && name === "curl") throw new Error("feed failure");
  return name === "openssl" ? {...current, version:"${ssl}"} : current;
}}));
mock.module(${JSON.stringify(join(import.meta.dir, "git-signatures.ts"))}, () => ({verifyGitSource: async (_name, _pin, stage) => {
  if (!existsSync(stage + "/flake.nix") || !existsSync(stage + "/git/pins.json")) throw new Error("wrong source root");
  if (process.env.SCENARIO === "signature") throw new Error("bad signature");
}}));
// glibc would trace /bin/sh instead of running the helper that emits the fixture trace.
const spawnSync = Bun.spawnSync;
Bun.spawnSync = (cmd, options) => {
  if (cmd[0] === process.env.HOME + "/candidate/libexec/git-core/git-remote-https") {
    delete options.env.LD_TRACE_LOADED_OBJECTS;
  }
  return spawnSync(cmd, options);
};
globalThis.fetch = async () => Response.json({
  tag_name:"v5.4.3", draft:false, prerelease:false,
  assets:[{name:"gh_5.4.3_linux_amd64.tar.gz", digest:"sha256:"+"11".repeat(32)}],
});
mock.module(${JSON.stringify(join(import.meta.dir, "release-feeds.ts"))}, () => ({releaseFeed: async (name) => {
  if (process.env.SCENARIO === "checksum") return {...current, hash:"sha256-drift"};
  if (process.env.SCENARIO === "prerelease") return {...current, version:"5.4.3-rc1"};
  if (process.env.SCENARIO === "older pin") return {...current, version:"5.4.1"};
  if (process.env.SCENARIO.startsWith("mac ")) return current;
  return process.env.SCENARIO === "recipe" || process.env.SCENARIO === "transport" ? current : updated;
}}));
import { updateReleases } from ${JSON.stringify(join(import.meta.dir, "nix-releases.ts"))};
const platform = process.env.SCENARIO.startsWith("mac ") ? "darwin" : "linux";
const project = {root:process.env.HOME + "/nix",snapshot:["dirty","repeat"].includes(process.env.SCENARIO) ? undefined : process.env.HOME + "/snapshot",profile:process.env.HOME + "/profile",platform,arch:process.env.SCENARIO === "developer" ? "x64" : "arm64"};
await updateReleases(project);
if (process.env.SCENARIO === "repeat") await updateReleases(project);
`,
  );
  const tmp = join(home, "tmp");
  symlinkSync(temp, tmp);
  const result = Bun.spawnSync([process.execPath, runner], {
    cwd: home,
    env: {
      HOME: home,
      TMPDIR: tmp,
      PATH: `${scripts}:/usr/bin:/bin`,
      SCENARIO: scenario,
      NIX_CONFIG: "warn-dirty = false",
    },
  });
  return { home, root, snapshot, profile, candidate, old, result };
}

test("with a symlinked TMPDIR the verified upgrade publishes only changed files and activates the candidate", () => {
  const { root, snapshot, profile, candidate, result } = fixture("success");
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(JSON.parse(read(join(root, "cli/linux.json"))).gawk.version).toBe("5.4.3");
  expect(read(join(snapshot, "cli/linux.json"))).toBe(read(join(root, "cli/linux.json")));
  expect(existsSync(join(snapshot, "private"))).toBe(false);
  expect(realpathSync(profile)).toBe(realpathSync(candidate));
  const nodes = JSON.parse(read(join(root, "flake.lock"))).nodes;
  expect(nodes.nixpkgs.locked.lastModified).toBe(2);
  expect(nodes.gitPkgs.locked.lastModified).toBe(1);
  expect(nodes.runtimesPkgs.locked.lastModified).toBe(1);
  expect(nodes.hadolintPkgs.locked.lastModified).toBe(1);
  expect(nodes.masPkgs.locked.lastModified).toBe(1);
  expect(nodes.macPkgs.locked.lastModified).toBe(1);
});

test("macOS advances the GNU tools recipe even when the app versions are unchanged", () => {
  const { root, snapshot, result } = fixture("mac recipe");
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(JSON.parse(read(join(root, "flake.lock"))).nodes.macPkgs.locked.lastModified).toBe(2);
  expect(read(join(snapshot, "flake.lock"))).toBe(read(join(root, "flake.lock")));
  expect(JSON.parse(read(join(root, "mac-tools/darwin.json"))).ax).toEqual(pin);
});

test("a failed macOS tools build retains the previous recipe while regular packages advance", () => {
  const { root, result } = fixture("mac build");
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain("#tools");
  const nodes = JSON.parse(read(join(root, "flake.lock"))).nodes;
  expect(nodes.macPkgs.locked.lastModified).toBe(1);
  expect(nodes.nixpkgs.locked.lastModified).toBe(2);
});

test("Git recipe-only updates are verified without changing Git pins", () => {
  const { root, result, home } = fixture("recipe");
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(JSON.parse(read(join(root, "flake.lock"))).nodes.gitPkgs.locked.lastModified).toBe(2);
  expect(JSON.parse(read(join(root, "git/pins.json"))).git).toEqual(pin);
  expect(read(join(home, "actions"))).toContain("#git");
});

test("Git dependency-only updates preserve Git while publishing the verified dependency", () => {
  const { root, result } = fixture("openssl");
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  const pins = JSON.parse(read(join(root, "git/pins.json")));
  expect(pins.git).toEqual(pin);
  expect(pins.openssl.version).toBe("5.4.3");
});

test("Linux x64 pins the verified gh archive without updating the arm64 file", () => {
  const { root, result } = fixture("developer");
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(JSON.parse(read(join(root, "developer/x86_64-linux.json"))).gh).toEqual({
    version: "5.4.3",
    url: "https://github.com/cli/cli/releases/download/v5.4.3/gh_5.4.3_linux_amd64.tar.gz",
    hash: `sha256-${Buffer.alloc(32, 0x11).toString("base64")}`,
  });
  expect(read(join(root, "developer/aarch64-linux.json"))).toBe("{}");
});

test("older metadata keeps the current pin without blocking regular updates", () => {
  const { root, result } = fixture("older pin");
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(JSON.parse(read(join(root, "cli/linux.json"))).gawk).toEqual(pin);
  expect(JSON.parse(read(join(root, "flake.lock"))).nodes.nixpkgs.locked.lastModified).toBe(2);
});

test("authenticated updates pass the gh login only to flake updates and advance the runtime and regular recipes", () => {
  const { root, result } = fixture("runtime");
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(JSON.parse(read(join(root, "flake.lock"))).nodes.runtimesPkgs.locked.lastModified).toBe(2);
  expect(JSON.parse(read(join(root, "runtimes/aarch64-linux.json"))).php.version).toBe("5.4.3");
});

test("without a snapshot an uncommitted pin is preserved and no profile is switched", () => {
  const { root, profile, old, result } = fixture("dirty");
  expect(result.exitCode).not.toBe(0);
  expect(read(join(root, "cli/linux.json"))).toBe(`${JSON.stringify({ gawk: pin })}\n`);
  expect(realpathSync(profile)).toBe(realpathSync(old));
});

test("an older recipe cannot downgrade the lock or block independent verified pins", () => {
  const { root, result } = fixture("older");
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(read(join(root, "flake.lock"))).toBe(lock);
  expect(JSON.parse(read(join(root, "cli/linux.json"))).gawk.version).toBe("5.4.3");
});

test("a second local update can advance unpublished verified pins without a snapshot", () => {
  const { root, result } = fixture("repeat");
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(JSON.parse(read(join(root, "flake.lock"))).nodes.nixpkgs.locked.lastModified).toBe(3);
});

test.each([
  ["feed", "feed failure"],
  ["signature", "bad signature"],
  ["transport", "Missing CA bundle"],
  ["stale", "Expected libssl from openssl-5.4.3"],
  ["relabeled", "Unexpected libcurl or OpenSSL version"],
  ["https", "git ls-remote"],
  ["wrong PHP", "Composer does not use PHP"],
  ["checksum", "checksum changed"],
  ["prerelease", "invalid stable version"],
  ["probe", "expected 5.4.3"],
  ["cli build", "#cli"],
])("%s failure holds back only the affected group and reports failure", (scenario, reason) => {
  const { root, profile, candidate, result } = fixture(scenario);
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain(reason);
  expect(realpathSync(profile)).toBe(realpathSync(candidate));
  const nodes = JSON.parse(read(join(root, "flake.lock"))).nodes;
  expect(nodes.nixpkgs.locked.lastModified).toBe(2);
  expect(nodes.gitPkgs.locked.lastModified).toBe(1);
  expect(nodes.runtimesPkgs.locked.lastModified).toBe(1);
  expect(JSON.parse(read(join(root, "git/pins.json")))).toEqual({ git: pin, curl: pin, openssl: pin, cacert: pin });
  if (scenario === "wrong PHP") expect(JSON.parse(read(join(root, "runtimes/aarch64-linux.json"))).php).toEqual(pin);
  const held = ["checksum", "prerelease", "probe", "cli build", "transport"].includes(scenario);
  expect(JSON.parse(read(join(root, "cli/linux.json"))).gawk.version).toBe(held ? "5.4.2" : "5.4.3");
});

test.each(["build", "activation", "inactive", "concurrent"])(
  "%s failure keeps the old profile and publishes no release",
  (scenario) => {
    const { root, snapshot, profile, old, result } = fixture(scenario);
    expect(result.exitCode).not.toBe(0);
    expect(realpathSync(profile)).toBe(realpathSync(old));
    expect(read(join(root, "flake.lock"))).toBe(lock);
    expect(JSON.parse(read(join(root, "cli/linux.json"))).gawk).toEqual(pin);
    expect(read(join(snapshot, "flake.lock"))).toBe(scenario === "concurrent" ? "edited\n" : lock);
    expect(JSON.parse(read(join(snapshot, "cli/linux.json"))).gawk).toEqual(pin);
  },
);
