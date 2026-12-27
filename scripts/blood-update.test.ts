import { afterAll, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "blood-update-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const oldSha = "a".repeat(64);
const sha = "b".repeat(64);
const original = `0.0.24 ${oldSha}\n`;
const updated = `0.0.25 ${sha}\n`;
const read = (path: string) => readFileSync(path, "utf8");
const stub = (path: string, body: string) => writeFileSync(path, `#!/bin/bash\nset -eu\n${body}\n`, { mode: 0o755 });

const current = `
cd "$HOME/.blood"
case "$*" in
  'update --check')
    case $FAIL in
      current) echo 'blood 0.0.24 is up to date'; exit 0 ;;
      check-error) exit 2 ;;
      malformed) echo 'blood 0.0.24 -> ../other'; exit 1 ;;
    esac
    echo 'blood 0.0.24 -> 0.0.25'; echo 'Notes: test'; exit 1 ;;
  'toolchain install 0.0.25')
    [[ $FAIL != install ]] || exit 7
    mv "$HOME/candidate" toolchains/v0.0.25 ;;
  'toolchain default 0.0.25')
    [[ $FAIL != switch ]] || exit 8
    [[ $FAIL != noop ]] || exit 0
    ln -sfn toolchains/v0.0.25 default
    if [[ $FAIL == edit ]]; then echo edited > "$HOME/scripts/blood-version"; fi
    [[ $FAIL != partial ]] || exit 9 ;;
  'toolchain default 0.0.24') ln -sfn toolchains/v0.0.24 default ;;
  *) exit 10 ;;
esac`;

const candidate = `
[[ $BLOOD_TOOLCHAIN == local && $BLOOD_TOOLCHAIN_AUTO == 0 ]] || exit 10
case "$*" in
  '--version --json')
    if [[ $FAIL == version ]]; then echo '{"version":"0.0.24"}'; else echo '{"version":"0.0.25"}'; fi ;;
  test|check|lint) [[ $FAIL != "$1" ]] || exit 11 ;;
  'build --release -o '*)
    [[ $PWD -ef $HOME/tools/ctxdu ]] || exit 10
    [[ $FAIL != build ]] || exit 12
    [[ $FAIL != missing ]] || exit 0
    printf '#!/bin/sh\\necho candidate\\n' > "$4"; chmod +x "$4" ;;
  *) exit 13 ;;
esac`;

const mac = { platform: "Darwin arm64", target: "macos-arm64", suffix: "" };
function sandbox(fail = "", pin = original, { platform, target, suffix } = mac) {
  const home = mkdtempSync(join(root, "blood-"));
  const path = (name: string) => join(home, name);
  const old = ".blood/toolchains/v0.0.24";
  const share = ".local/share/dotfiles/ctxdu";
  for (const dir of [
    "scripts",
    "tools/ctxdu",
    ".local/bin",
    ".local/share/dotfiles",
    ".blood/bin",
    ".bun/bin",
    ".agents/skills",
    `${old}/share/skill`,
    "candidate/share/skill",
  ]) {
    mkdirSync(path(dir), { recursive: true });
  }
  copyFileSync(join(import.meta.dir, "blood-update"), path("scripts/blood-update"));
  writeFileSync(path(`scripts/blood-version${suffix}`), pin);
  if (suffix) writeFileSync(path("scripts/blood-version"), "mac pin\n");
  writeFileSync(path(`${old}/.archive-sha256`), `${oldSha}\n`);
  writeFileSync(path(`${old}/share/skill/SKILL.md`), "old skill");
  writeFileSync(path("candidate/.archive-sha256"), fail === "digest" ? oldSha : sha);
  if (fail !== "skill") writeFileSync(path("candidate/share/skill/SKILL.md"), "new skill");
  symlinkSync("toolchains/v0.0.24", path(".blood/default"));
  symlinkSync("../default/blood", path(".blood/bin/blood"));
  symlinkSync(path(".blood/bin/blood"), path(".local/bin/blood"));
  symlinkSync(path(".blood/default/share/skill"), path(".agents/skills/blood"));
  symlinkSync(path(share), path(".local/bin/ctxdu"));
  stub(path(share), "echo previous");
  stub(path(`${old}/blood`), current);
  stub(path("candidate/blood"), candidate);
  stub(path(".local/bin/uname"), `echo '${platform}'`);
  symlinkSync(Bun.which("jq")!, path(".local/bin/jq"));
  const manifest = {
    app: "blood",
    channel: "stable",
    release: { version: "0.0.25", targets: { [target]: { sha256: sha } } },
  };
  stub(
    path(".local/bin/curl"),
    `touch "$HOME/request"; [[ $FAIL != feed ]] || exit 22; echo '${JSON.stringify(manifest)}'`,
  );
  stub(
    path(".bun/bin/bun"),
    `
[[ $* == 'test ./ctxdu.test.ts' && $FAIL != cli ]] || exit 15
[[ $("$CTXDU_TEST_BINARY") == candidate && $("$HOME/.local/bin/ctxdu") == previous ]] || exit 15
[[ $HOME/.blood/default -ef $HOME/.blood/toolchains/v0.0.24 ]] || exit 15
ln "$CTXDU_TEST_BINARY" "$HOME/tested"`,
  );
  stub(
    path(".local/bin/mv"),
    `
if [[ $FAIL == publish && $2 == */ctxdu ]]; then exit 16; fi
if [[ $FAIL == pin && \${3-} == */blood-version ]]; then
  [[ $HOME/.local/bin/ctxdu -ef $HOME/tested ]] || exit 17
  exit 16
fi
exec /bin/mv "$@"`,
  );
  const run = () =>
    Bun.spawnSync(["/bin/bash", path("scripts/blood-update")], {
      env: { HOME: home, TMPDIR: home, PATH: `${path(".local/bin")}:/usr/bin:/bin`, FAIL: fail },
    });
  const state = () => ({
    selection: readlinkSync(path(".blood/default")),
    skill: read(path(".agents/skills/blood/SKILL.md")),
    ctxdu: Bun.spawnSync([path(".local/bin/ctxdu")])
      .stdout.toString()
      .trim(),
    pin: read(path(`scripts/blood-version${suffix}`)),
  });
  return { run, path, state };
}

const previous = { selection: "toolchains/v0.0.24", skill: "old skill", ctxdu: "previous", pin: original };
const next = { selection: "toolchains/v0.0.25", skill: "new skill", ctxdu: "candidate", pin: updated };

test.each(["current", "check-error", "malformed"])("%s check never downloads or switches", (fail) => {
  const { run, state, path } = sandbox(fail);
  expect(run().exitCode === 0).toBe(fail === "current");
  expect(existsSync(path("request"))).toBe(false);
  expect(state()).toEqual(previous);
});

test.each([
  "feed",
  "install",
  "digest",
  "skill",
  "version",
  "test",
  "check",
  "lint",
  "build",
  "missing",
  "cli",
  "switch",
  "noop",
  "partial",
  "publish",
  "pin",
])("%s failure keeps the working default, skill, executable and pin", (fail) => {
  const { run, state } = sandbox(fail);
  const result = run();
  if (fail === "pin" || fail === "publish") expect(result.exitCode).toBe(16);
  else expect(result.exitCode).not.toBe(0);
  expect(state()).toEqual(previous);
});

test("activates the tested executable, skill and matching bootstrap pin together", () => {
  const { run, state, path } = sandbox();
  const result = run();
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(state()).toEqual(next);
  expect(statSync(path(".local/bin/ctxdu")).ino).toBe(statSync(path("tested")).ino);
});

test.each([`0.0.23 ${oldSha}\n`, `0.0.24 ${sha}\n`, "edited\n"])(
  "keeps a divergent or concurrently edited pin %s",
  (pin) => {
    const { run, state } = pin === "edited\n" ? sandbox("edit") : sandbox("", pin);
    const result = run();
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(result.stderr.toString()).toContain("blood-version");
    expect(state()).toEqual({ ...next, pin });
  },
);

test.each([
  ["Linux x86_64", "linux-x64", "-linux-x86_64"],
  ["Linux aarch64", "linux-arm64", "-linux-arm64"],
])("updates the matching architecture pin on %s without changing the macOS pin", (platform, target, suffix) => {
  const { run, state, path } = sandbox("", original, { platform, target, suffix });
  const result = run();
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(state()).toEqual(next);
  expect(read(path("scripts/blood-version"))).toBe("mac pin\n");
});

test("does not switch Linux binaries when publication fails", () => {
  const { run, state } = sandbox("publish", original, {
    platform: "Linux x86_64",
    target: "linux-x64",
    suffix: "-linux-x86_64",
  });
  expect(run().exitCode).not.toBe(0);
  expect(state()).toEqual(previous);
});

test("does not switch when ctxdu is a personal command", () => {
  const { run, state, path } = sandbox();
  rmSync(path(".local/bin/ctxdu"));
  stub(path(".local/bin/ctxdu"), "echo personal");
  expect(run().exitCode).not.toBe(0);
  expect(state()).toEqual({ ...previous, ctxdu: "personal" });
});
