import { afterAll, expect, test } from "bun:test";
import {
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

const root = mkdtempSync(join(tmpdir(), "cli-setup-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function sandbox() {
  const home = mkdtempSync(join(root, "mac-"));
  const bin = join(home, ".local/bin");
  for (const path of [bin, join(home, ".bun/bin")]) mkdirSync(path, { recursive: true });
  const stub = (file: string, body: string) => writeFileSync(file, `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  stub(join(bin, "uname"), '[ "$1" = -m ] && echo arm64 || echo Darwin');
  stub(
    join(home, ".bun/bin/bun"),
    `
    [ -z "\${BUN_OPTIONS+x}" ] || exit 6
    if [[ $* == *typescript-language-server* ]]; then
      mkdir -p node_modules/.bin
      ln -sf /usr/bin/true node_modules/.bin/typescript-language-server
    fi`,
  );
  stub(
    join(bin, "curl"),
    `
    url=\${@: -3:1}; out=\${@: -1}
    if [[ $FAIL == overlap ]]; then
      case "$url" in
        https://claude.ai/*) echo ready >"$HOME/claude-ready" ;;
        https://chatgpt.com/*) echo ready >"$HOME/codex-ready" ;;
        https://cursor.com/*) echo ready >"$HOME/cursor-ready" ;;
      esac
    fi
    case "$url" in
      https://cursor.com/install) echo 'DOWNLOAD_URL="https://downloads.cursor.com/lab/'"$VERSION"'/darwin/arm64/agent-cli-package.tar.gz"' >"$out" ;;
      https://downloads.cursor.com/*) touch "$out" ;;
      https://chatgpt.com/*) echo 'touch "$HOME/.zprofile"; test "$CODEX_NON_INTERACTIVE" = 1 && ln -sf /usr/bin/true "$CODEX_INSTALL_DIR/codex"' >"$out" ;;
      https://claude.ai/*) echo 'ln -s /usr/bin/true "$HOME/.local/bin/claude"' >"$out"; if [ "$FAIL" = claude ]; then exit 22; fi ;;
      https://antigravity.google/*|https://cli.kiro.dev/*)
        name=agy; [[ $url = *kiro* ]] && name=kiro-cli
        echo 'mkdir -p "$HOME/.local/bin"; touch "$HOME/.changed-profile"; cp /usr/bin/true "$HOME/.local/bin/'"$name"'"' >"$out" ;;
      https://x.ai/*) echo 'cd "$HOME/.local/bin"; cp /usr/bin/true grok; ln -s grok agent; test -x cursor-agent' >"$out" ;;
      *) exit 11 ;;
    esac`,
  );
  stub(
    join(bin, "codesign"),
    `
    [[ "$FAIL" != signature || $* != *cursor-agent-worker* ]] || exit 1
    [[ "$*" != */agy ]] || ! grep -q '^unsigned$' "\${@: -1}"`,
  );
  stub(
    join(bin, "tar"),
    `
    out=\${@: -1}/cursor-agent
    printf '#!/bin/bash\n[ "$1" = --disable-auto-update ] || exit 12\necho %s\n' "$VERSION" >"$out"
    chmod +x "$out"`,
  );
  const run = (fail = "", version = "2026.01.01-aaa") =>
    Bun.spawnSync(["/bin/bash", join(import.meta.dir, "cli-setup")], {
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, FAIL: fail, VERSION: version, BUN_OPTIONS: "--preload=missing" },
      timeout: 5000,
    });
  const cursor = () =>
    Bun.spawnSync([join(bin, "cursor-agent"), "--version"])
      .stdout.toString()
      .trim();
  return { bin, home, run, cursor };
}

test("four CLI installers can make progress together and both Bun installs stay ordered", () => {
  const { home, run, cursor } = sandbox();
  const pipes = ["claude-ready", "codex-ready", "cursor-ready"].map((name) => join(home, name));
  expect(Bun.spawnSync(["mkfifo", ...pipes]).exitCode).toBe(0);
  writeFileSync(
    join(home, ".bun/bin/bun"),
    `#!/bin/bash
if [[ $* == *typescript-language-server* ]]; then
  [[ -f "$HOME/bun-done" ]] || exit 15
  mkdir -p node_modules/.bin
  ln -s /usr/bin/true node_modules/.bin/typescript-language-server
else
  for tool in claude codex cursor; do read -r line <"$HOME/$tool-ready"; done
  touch "$HOME/bun-done"
fi`,
  );
  const result = run("overlap");
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(cursor()).toBe("2026.01.01-aaa");
  expect(result.stdout.toString()).toMatch(/\d+s  cursor\n\s*\d+s  grok_cli\n/);
});

test("Cursor upgrades leave Grok's agent intact and failed verification leaves the working version", () => {
  const { bin, home, run, cursor } = sandbox();
  symlinkSync(join(home, "removed-app/kiro-cli"), join(bin, "kiro-cli"));
  const initial = run();
  expect(initial.stderr.toString()).toBe("");
  expect(initial.exitCode).toBe(0);
  expect(existsSync(join(home, ".changed-profile"))).toBe(false);
  expect(existsSync(join(home, ".zprofile"))).toBe(false);
  expect(existsSync(join(bin, "kiro-cli"))).toBe(true);
  expect(cursor()).toBe("2026.01.01-aaa");
  expect(run("signature", "2026.01.02-bbb").exitCode).not.toBe(0);
  expect(cursor()).toBe("2026.01.01-aaa");
  expect(run("", "2026.01.02-bbb").exitCode).toBe(0);
  expect(cursor()).toBe("2026.01.02-bbb");
  expect(realpathSync(join(bin, "agent"))).toBe(realpathSync(join(bin, "grok")));
});

test("a partial installer never runs, other tools still install, and malformed release IDs fail closed", () => {
  const { bin, run } = sandbox();
  expect(run("claude", "../../other").exitCode).toBe(22);
  expect(existsSync(join(bin, "claude"))).toBe(false);
  expect(existsSync(join(bin, "codex"))).toBe(true);
  expect(existsSync(join(bin, "cursor-agent"))).toBe(false);
  expect(existsSync(join(bin, "agent"))).toBe(false);
});

test("a staged updater cannot replace the working binary with an unsigned one or edit the real profile", () => {
  const { bin, home, run } = sandbox();
  const updater = '#!/bin/bash\ntouch "$HOME/.zprofile"\necho unsigned >"$0"\n';
  const agy = join(bin, "agy");
  writeFileSync(agy, updater, { mode: 0o755 });
  expect(run().exitCode).not.toBe(0);
  expect(readFileSync(agy, "utf8")).toBe(updater);
  expect(existsSync(join(home, ".zprofile"))).toBe(false);
});

test("an unrelated agent is not replaced by Grok", () => {
  const { bin, run } = sandbox();
  writeFileSync(join(bin, "agent"), "mine");
  expect(run().exitCode).not.toBe(0);
  expect(readFileSync(join(bin, "agent"), "utf8")).toBe("mine");
});
