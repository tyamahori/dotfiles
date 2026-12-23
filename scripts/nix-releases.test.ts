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

function fixture(scenario: string) {
  const home = mkdtempSync(join(temp, "fixture-"));
  const root = join(home, "nix");
  const snapshot = join(home, "snapshot");
  const profile = join(home, "profile");
  const scripts = join(home, "scripts");
  const candidate = join(home, "candidate");
  const old = join(home, "profile-1-link");
  for (const path of [root, scripts, join(candidate, "bin"), old]) mkdirSync(path, { recursive: true });
  const stub = (path: string, text: string) => writeFileSync(path, `#!/bin/sh\nset -eu\n${text}\n`, { mode: 0o755 });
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
  stub(join(candidate, "bin/jq"), "echo jq-1.8");
  stub(join(candidate, "bin/git"), 'echo "git version 5.4.2"');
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
if [ "$1" = flake ]; then
  input="$3"; dir=""
  for arg in "$@"; do case "$arg" in path:*) dir="\${arg#path:}";; esac; done
  if [ "$input" = nixpkgs ] || { [ "$input" = gitPkgs ] && { [ "$SCENARIO" = recipe ] || [ "$SCENARIO" = transport ]; }; } || [ "$input" = runtimesPkgs ]; then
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
case " $* " in
  *" --profile "*)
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
  return ["signature", "openssl"].includes(process.env.SCENARIO) && name === "openssl" ? updated : current;
}}));
mock.module(${JSON.stringify(join(import.meta.dir, "git-signatures.ts"))}, () => ({verifyGitSource: async (_name, _pin, stage) => {
  if (!existsSync(stage + "/flake.nix") || !existsSync(stage + "/git/pins.json")) throw new Error("wrong source root");
  if (process.env.SCENARIO === "signature") throw new Error("bad signature");
}}));
mock.module(${JSON.stringify(join(import.meta.dir, "git-transport.ts"))}, () => ({verifyGitTransport: () => {
  if (process.env.SCENARIO === "transport") throw new Error("bad transport");
}}));
mock.module(${JSON.stringify(join(import.meta.dir, "developer-releases.ts"))}, () => ({developerRelease: async () => current}));
mock.module(${JSON.stringify(join(import.meta.dir, "release-feeds.ts"))}, () => ({releaseFeed: async (name) => {
  if (process.env.SCENARIO === "checksum") return {...current, hash:"sha256-drift"};
  if (["runtime", "wrong PHP"].includes(process.env.SCENARIO)) return updated;
  return process.env.SCENARIO === "recipe" || process.env.SCENARIO === "transport" ? current : updated;
}}));
import { updateReleases } from ${JSON.stringify(join(import.meta.dir, "nix-releases.ts"))};
const project = {root:process.env.HOME + "/nix",snapshot:["dirty","repeat"].includes(process.env.SCENARIO) ? undefined : process.env.HOME + "/snapshot",profile:process.env.HOME + "/profile",platform:"linux",arch:"arm64"};
await updateReleases(project);
if (process.env.SCENARIO === "repeat") await updateReleases(project);
`,
  );
  const result = Bun.spawnSync([process.execPath, runner], {
    cwd: home,
    env: { HOME: home, PATH: `${scripts}:/usr/bin:/bin`, SCENARIO: scenario },
  });
  return { home, root, snapshot, profile, candidate, old, result };
}

test("verified upgrade publishes only changed committed files and activates the candidate", () => {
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

test("runtime updates advance only their own recipes along with the regular tools", () => {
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

test.each(["feed", "signature", "transport", "wrong PHP", "checksum", "probe", "cli build"])(
  "%s failure holds back only the affected group and reports failure",
  (scenario) => {
    const { root, profile, candidate, result } = fixture(scenario);
    expect(result.exitCode).not.toBe(0);
    expect(realpathSync(profile)).toBe(realpathSync(candidate));
    const nodes = JSON.parse(read(join(root, "flake.lock"))).nodes;
    expect(nodes.nixpkgs.locked.lastModified).toBe(2);
    expect(nodes.gitPkgs.locked.lastModified).toBe(1);
    expect(nodes.runtimesPkgs.locked.lastModified).toBe(1);
    expect(JSON.parse(read(join(root, "git/pins.json"))).openssl).toEqual(pin);
    if (scenario === "wrong PHP") expect(JSON.parse(read(join(root, "runtimes/aarch64-linux.json"))).php).toEqual(pin);
    const held = ["checksum", "probe", "cli build", "transport"].includes(scenario);
    expect(JSON.parse(read(join(root, "cli/linux.json"))).gawk.version).toBe(held ? "5.4.2" : "5.4.3");
  },
);

test.each(["build", "activation", "concurrent"])(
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
