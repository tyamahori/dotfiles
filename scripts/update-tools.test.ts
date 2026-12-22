import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "update-tools-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const stub = (path: string, body: string) => writeFileSync(path, `#!/bin/bash\n${body}\n`, { mode: 0o755 });

// The whole script against stubs: a copy beside stub siblings, and stub
// brew/uname/omp/bun. FAIL names the one step that exits 3. Commands not
// stubbed here (devbox, claude, npx, ...) are absent, so their steps skip.
function sandbox() {
  const home = mkdtempSync(join(dir, "home-"));
  const scripts = join(home, "scripts");
  const bin = join(home, ".local/bin");
  mkdirSync(scripts);
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(home, ".bun/bin"), { recursive: true });
  copyFileSync(resolve(import.meta.dir, "update-tools"), join(scripts, "update-tools"));
  copyFileSync(resolve(import.meta.dir, "devbox-flakes"), join(scripts, "devbox-flakes"));
  copyFileSync(resolve(import.meta.dir, "devbox-publish.sh"), join(scripts, "devbox-publish.sh"));
  const flake = join(home, "devbox/cli-v1");
  mkdirSync(flake, { recursive: true });
  writeFileSync(join(flake, "flake.nix"), "{}");
  writeFileSync(join(flake, "binary.nix"), "new");
  writeFileSync(join(flake, "flake.lock"), "{}");
  copyFileSync(resolve(import.meta.dir, "update-jobs.sh"), join(scripts, "update-jobs.sh"));
  copyFileSync(resolve(import.meta.dir, "update-toolchains"), join(scripts, "update-toolchains"));
  copyFileSync(resolve(import.meta.dir, "pi-setup"), join(scripts, "pi-setup"));
  copyFileSync(resolve(import.meta.dir, "tool-restart-apply.command"), join(scripts, "tool-restart-apply.command"));
  for (const name of ["skill-sync", "skill-catalog", "tool-release-review", "agent-tools", "omp-apply"])
    stub(join(scripts, name), "exit 0");
  stub(join(scripts, "tool-restart"), '[ "$FAIL" = tool-restart ] && exit 1; exit 0');
  stub(join(scripts, "python"), '[ "$FAIL" = python ] && exit 3; exit 0');
  stub(join(scripts, "cli-setup"), '[ "$FAIL" = cli-setup ] && exit 4; exit 0');
  stub(join(bin, "omp"), '[ "$FAIL" = omp ] && exit 3; exit 0');
  stub(join(home, ".bun/bin/bun"), '[ "$FAIL" = bun ] && exit 3; exit 0');
  stub(join(bin, "brew"), 'echo "$*" >>"$HOME/brew.log"; [ "$FAIL" = "$1" ] && exit 3; exit 0');
  stub(join(bin, "uname"), 'echo "$OS"');
  symlinkSync(Bun.which("jq")!, join(bin, "jq"));
  const run = (os: string, fail: string, extraPath: string[] = [], extraEnv: Record<string, string> = {}) =>
    Bun.spawnSync(["/bin/bash", join(scripts, "update-tools")], {
      env: { HOME: home, PATH: [bin, ...extraPath, "/usr/bin", "/bin"].join(":"), OS: os, FAIL: fail, ...extraEnv },
      timeout: 10_000,
    });
  return { home, bin, run };
}

test.each([
  ["Darwin", "none", 0, true],
  ["Darwin", "update", 3, false],
  ["Darwin", "upgrade", 3, false],
  ["Darwin", "cleanup", 3, true],
  ["Darwin", "python", 3, true],
  ["Darwin", "cli-setup", 4, true],
  ["Linux", "cli-setup", 0, false],
  ["Darwin", "bun", 3, true],
  // tool-restart --cleanup-check reports a process still on an old keg.
  ["Darwin", "tool-restart", 0, false],
  ["Linux", "omp", 3, false],
])("on %s, a failing %s step sets exit %i (brew cleanup ran: %p)", (os, fail, status, cleaned) => {
  const { home, run } = sandbox();
  const result = run(os, fail);
  expect(result.exitCode).toBe(status);
  const log = existsSync(join(home, "brew.log")) ? readFileSync(join(home, "brew.log"), "utf8") : "";
  expect(log.includes("cleanup")).toBe(cleaned);
  if (fail === "upgrade" || fail === "omp") expect(result.stderr.toString()).toContain("update-tools: ");
  // A failed brew update does not cancel the upgrades after it.
  if (fail === "update") expect(log).toContain("upgrade --cask --greedy");
});

test.each([
  [0, "none", 0],
  [3, "none", 0],
  [1, "none", 1],
  [127, "none", 127],
  [127, "python", 3],
])("outside Herdr, restart exit %i with earlier failure %s gives exit %i", async (restart, fail, status) => {
  const { home, bin } = sandbox();
  stub(
    join(home, "scripts/tool-restart"),
    `echo "$1" >>"$HOME/restart.log"
[ "$1" = --apply ] && exit ${restart}
exit 0`,
  );
  let output = "";
  const child = Bun.spawn(["/bin/bash", join(home, "scripts/update-tools")], {
    env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, OS: "Darwin", FAIL: fail },
    terminal: {
      data(_terminal, data) {
        output += Buffer.from(data).toString();
      },
    },
  });
  expect(await child.exited).toBe(status);
  expect(readFileSync(join(home, "restart.log"), "utf8")).toBe("--apply\n--cleanup-check\n");
  if (restart !== 0 && restart !== 3) expect(output).toContain(`tool-restart --apply failed (exit ${restart})`);
  else expect(output).not.toContain("tool-restart --apply failed");
});

test.each([
  ["a session waits for a restart", "tool-restart", true],
  ["nothing waits", "none", false],
])("inside Herdr, when %s, a Terminal window opens for tool-restart --apply: %p", (_, fail, opened) => {
  const { home, bin, run } = sandbox();
  stub(join(bin, "open"), 'echo "$*" >>"$HOME/open.log"');

  expect(run("Darwin", fail, [], { HERDR_ENV: "1" }).exitCode).toBe(0);

  const log = existsSync(join(home, "open.log")) ? readFileSync(join(home, "open.log"), "utf8") : "";
  const command = join(realpathSync(home), "scripts/tool-restart-apply.command");
  expect(log).toBe(opened ? `-a Terminal ${command}\n` : "");
});

test.each([
  ["the upgrade succeeded and nothing waits any more", "none", false, true],
  ["the restart was declined", "none", true, false],
  ["brew upgrade failed", "upgrade", false, false],
])("after the restart, the Terminal window runs brew cleanup when %s: %p", (_, fail, stillWaiting, cleaned) => {
  const { home, bin, run } = sandbox();
  stub(join(bin, "open"), "exit 0");
  // The session waits while this file exists; the window's --apply removes it unless declined.
  const waiting = join(home, "waiting");
  writeFileSync(waiting, "");
  stub(
    join(home, "scripts/tool-restart"),
    `echo "$*" >>"$HOME/tool-restart.log"
[ "$1" = --apply ] && { ${stillWaiting ? "exit 3" : 'rm -f "$HOME/waiting"; exit 0'}; }
[ -e "$HOME/waiting" ] && exit 1; exit 0`,
  );
  run("Darwin", fail, [], { HERDR_ENV: "1" });
  expect(readFileSync(join(home, "brew.log"), "utf8")).not.toContain("cleanup");
  writeFileSync(join(home, "tool-restart.log"), "");

  const window = Bun.spawnSync([join(home, "scripts/tool-restart-apply.command")], {
    env: { HOME: home, PATH: [bin, "/usr/bin", "/bin"].join(":") },
  });

  expect(window.exitCode).toBe(0);
  expect(readFileSync(join(home, "tool-restart.log"), "utf8")).toStartWith("--apply\n");
  expect(readFileSync(join(home, "brew.log"), "utf8").includes("cleanup --prune=all")).toBe(cleaned);
});

test("when the Terminal window restarts before update-tools checks again, brew cleanup runs only once, in the window", () => {
  const { home, bin, run } = sandbox();
  // The window's restart finishes as soon as it opens, before update-tools reaches its cleanup step.
  stub(join(bin, "open"), 'rm -f "$HOME/waiting"');
  writeFileSync(join(home, "waiting"), "");
  stub(join(home, "scripts/tool-restart"), '[ "$1" = --apply ] && exit 0; [ -e "$HOME/waiting" ] && exit 1; exit 0');

  expect(run("Darwin", "none", [], { HERDR_ENV: "1" }).exitCode).toBe(0);
  Bun.spawnSync([join(home, "scripts/tool-restart-apply.command")], {
    env: { HOME: home, PATH: [bin, "/usr/bin", "/bin"].join(":") },
  });

  const cleanups = readFileSync(join(home, "brew.log"), "utf8").match(/^cleanup /gm) ?? [];
  expect(cleanups.length).toBe(1);
});

test("hook state older than a week is removed and newer state is kept", () => {
  const { home, run } = sandbox();
  const cache = join(home, ".cache");
  const monthAgo = new Date(Date.now() - 30 * 86_400_000);
  // Children first: adding one would bring a directory's own mtime back to now.
  const entry = (path: string, old: boolean) => {
    if (path.endsWith(".count")) {
      mkdirSync(join(cache, "agent-fail-fast"), { recursive: true });
      writeFileSync(join(cache, path), "1");
    } else {
      mkdirSync(join(cache, path, "files"), { recursive: true });
    }
    if (old) utimesSync(join(cache, path), monthAgo, monthAgo);
  };
  entry("agent-japanese-prose/omp/old-session", true);
  entry("agent-japanese-prose/omp/new-session", false);
  entry("agent-fail-fast/old.count", true);
  entry("agent-fail-fast/new.count", false);

  expect(run("Darwin", "none").exitCode).toBe(0);

  const left = (path: string) => existsSync(join(cache, path));
  expect({
    oldSession: left("agent-japanese-prose/omp/old-session"),
    newSession: left("agent-japanese-prose/omp/new-session"),
    oldCount: left("agent-fail-fast/old.count"),
    newCount: left("agent-fail-fast/new.count"),
  }).toEqual({ oldSession: false, newSession: true, oldCount: false, newCount: true });
});

test("npm and npx switch from the bundled copy to the user prefix and stay current on rerun", () => {
  const { home, bin, run } = sandbox();
  stub(
    join(bin, "npm"),
    `case "$*" in
  --version) echo 11.0.0 ;;
  "view npm@latest version") echo 12.0.0 ;;
  "install -g --prefix $HOME/.npm-global --ignore-scripts npm@latest")
    mkdir -p "$HOME/.npm-global/bin"
    cp "$HOME/new-npm" "$HOME/.npm-global/bin/npm"
    cp "$HOME/new-npm" "$HOME/.npm-global/bin/npx"
    echo installed >>"$HOME/npm.log" ;;
  *) exit 8 ;;
esac`,
  );
  stub(
    join(home, "new-npm"),
    `case "$*" in
  --version|"view npm@latest version") echo 12.0.0 ;;
  "update -g"|"-y skills@latest update -g -y") echo "\${0##*/}" >>"$HOME/npm.log" ;;
  *) exit 9 ;;
esac`,
  );
  for (const os of ["Darwin", "Linux"]) {
    expect(run(os, "none").exitCode).toBe(0);
  }
  expect(readFileSync(join(home, "npm.log"), "utf8")).toBe("installed\nnpx\nnpm\nnpx\nnpm\n");
});

test("an npm lookup failure preserves the existing CLI and still updates global packages", () => {
  const { home, bin, run } = sandbox();
  stub(
    join(bin, "npm"),
    `case "$1" in
  --version) echo 11.0.0 ;;
  view) exit 5 ;;
  update) touch "$HOME/updated" ;;
  install) touch "$HOME/replaced" ;;
esac`,
  );
  expect(run("Darwin", "none").exitCode).toBe(5);
  expect(existsSync(join(home, "updated"))).toBe(true);
  expect(existsSync(join(home, "replaced"))).toBe(false);
});

test("a failed Devbox self-update still updates global packages and reports the first failure", () => {
  const { home, bin, run } = sandbox();
  stub(
    join(bin, "devbox"),
    `case "$*" in
  "version update") exit 6 ;;
  "global path") echo "$HOME" ;;
  "global update") touch "$HOME/packages"; exit 7 ;;
esac`,
  );
  expect(run("Linux", "none").exitCode).toBe(6);
  expect(existsSync(join(home, "packages"))).toBe(true);
});

test("updates managed Python, .NET and known Go tools, leaving a namesake alone", () => {
  const { home, bin, run } = sandbox();
  mkdirSync(join(home, ".dotnet/tools/.store"), { recursive: true });
  mkdirSync(join(home, "go/bin"), { recursive: true });
  for (const name of ["git-wt", "runn"]) stub(join(home, "go/bin", name), "exit 0");
  stub(join(bin, "dotnet"), 'echo "$*" >"$HOME/dotnet.log"');
  stub(join(bin, "uv"), 'echo "$*" >>"$HOME/uv.log"');
  stub(
    join(bin, "go"),
    `case "$*" in
  "version -m $HOME/go/bin/git-wt") echo "path github.com/k1LoW/git-wt"; echo "mod github.com/k1LoW/git-wt v0.2.0 h1:abc" ;;
  "version -m $HOME/go/bin/runn") echo "path example.org/runn"; echo "mod example.org/runn v1.0.0 h1:def" ;;
  install*) echo "$GOBIN $*" >>"$HOME/go.log" ;;
esac`,
  );
  expect(run("Darwin", "none").exitCode).toBe(0);
  expect(readFileSync(join(home, "uv.log"), "utf8")).toBe("python upgrade\ntool upgrade --all\n");
  expect(readFileSync(join(home, "dotnet.log"), "utf8")).toBe("tool update --global --all\n");
  expect(readFileSync(join(home, "go.log"), "utf8")).toBe(`${home}/go/bin install github.com/k1LoW/git-wt@latest\n`);
});

test("a local Go build with a Git version but no module checksum is not overwritten", () => {
  const { home, bin, run } = sandbox();
  mkdirSync(join(home, "go/bin"), { recursive: true });
  stub(join(home, "go/bin/runn"), "exit 0");
  stub(
    join(bin, "go"),
    `case "$1" in
  version) echo "path github.com/k1LoW/runn/cmd/runn"; echo "mod github.com/k1LoW/runn v1.0.0+dirty" ;;
  install) touch "$HOME/overwritten" ;;
esac`,
  );
  expect(run("Linux", "none").exitCode).toBe(0);
  expect(existsSync(join(home, "overwritten"))).toBe(false);
});

test("a missing flake lock stops the update before Devbox can install stale recipes", () => {
  const { home, bin, run } = sandbox();
  rmSync(join(home, "devbox/cli-v1/flake.lock"));
  stub(
    join(bin, "devbox"),
    'case "$*" in "global path") echo "$HOME/global";; "global update") touch "$HOME/updated";; esac',
  );

  expect(run("Darwin", "none").exitCode).not.toBe(0);
  expect(existsSync(join(home, "updated"))).toBe(false);
});

test("an ARM release verification failure is reported and stops GC", () => {
  const { home, bin, run } = sandbox();
  stub(join(bin, "uname"), '[ "$1" = -m ] && echo arm64 || echo Darwin');
  stub(join(bin, "devbox"), '[ "$2" != path ] || echo "$HOME/global"');
  stub(join(home, ".bun/bin/bun"), 'case "$1" in */devbox-releases.ts) exit 7;; esac');
  stub(join(bin, "nix-collect-garbage"), 'touch "$HOME/gc"');
  writeFileSync(join(home, "devbox/cli-v1/darwin.json"), '{"version":"new"}');
  expect(run("Darwin", "none").exitCode).toBe(7);
  expect(readFileSync(join(home, "global/cli-v1/darwin.json"), "utf8")).toContain("new");
  expect(existsSync(join(home, "gc"))).toBe(false);
});

test("devbox global update sees current recipes and restores portable local flake paths", () => {
  const { home, bin, run } = sandbox();
  mkdirSync(join(home, "global"));
  const lock = join(home, "devbox/devbox.lock");
  writeFileSync(lock, "{}\n");
  const rewritten = {
    packages: {
      "path:./semgrep#semgrep": { resolved: `path:${home}/global/semgrep#semgrep` },
      "path:./cli-v1#cli": { resolved: `path:${home}/global/cli-v1#cli` },
      "bat@latest": { resolved: "github:NixOS/nixpkgs/abc#bat" },
    },
  };
  stub(
    join(bin, "devbox"),
    `[ "$1" = version ] && exit 0
[ "$2" = path ] && { echo "$HOME/global"; exit 0; }
[ "$PWD" = "$HOME/global" ] || exit 9
[ "$(<cli-v1/binary.nix)" = new ] || exit 10
echo '${JSON.stringify(rewritten)}' >"$HOME/devbox/devbox.lock"`,
  );

  expect(run("Darwin", "none").exitCode).toBe(0);

  expect(JSON.parse(readFileSync(lock, "utf8"))).toEqual({
    packages: {
      "path:./semgrep#semgrep": { resolved: "path:./semgrep#semgrep" },
      "path:./cli-v1#cli": { resolved: "path:./cli-v1#cli" },
      "bat@latest": { resolved: "github:NixOS/nixpkgs/abc#bat" },
    },
  });
});

function publication() {
  const { home, bin, run } = sandbox();
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", ...args], { cwd: home, env });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    return result.stdout.toString().trim();
  };
  const lock = join(home, "devbox/devbox.lock");
  writeFileSync(lock, '{"packages":{}}\n');
  writeFileSync(join(home, "devbox/devbox.json"), '{"packages":{"path:./cli-v1#cli":{}}}\n');
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.com");
  git("add", "devbox");
  git("commit", "-qm", "initial");
  git("init", "-q", "--bare", "-b", "main", "remote.git");
  git("remote", "add", "origin", join(home, "remote.git"));
  git("push", "-qu", "origin", "main");
  const remote = (...args: string[]) => git("--git-dir=remote.git", ...args);
  const base = remote("rev-parse", "main");
  stub(
    join(bin, "devbox"),
    `case "$*" in
  "global path") echo "$HOME/global" ;;
  "global update")
    echo '{"packages":{"path:./cli-v1#cli":{"resolved":"path:/local/cli-v1#cli"}}}' >"$HOME/devbox/devbox.lock"
    if [[ $FAIL = devbox ]]; then exit 6; fi ;;
esac`,
  );
  return { home, bin, git, remote, base, lock, update: (fail = "") => run("Linux", fail, [], env) };
}

test("update-tools publishes only the portable lock, leaves staging alone and converges", () => {
  const { home, git, remote, base, update } = publication();
  writeFileSync(join(home, "other"), "unrelated");
  git("add", "other");
  const result = update();
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  const tip = remote("rev-parse", "main");
  expect(remote("rev-parse", "main^")).toBe(base);
  expect(remote("diff", "--name-only", base, tip)).toBe("devbox/devbox.lock");
  expect(JSON.parse(remote("show", "main:devbox/devbox.lock")).packages["path:./cli-v1#cli"].resolved).toBe(
    "path:./cli-v1#cli",
  );
  expect(git("diff", "--cached", "--name-only")).toBe("other");
  expect(update().exitCode).toBe(0);
  expect(remote("rev-parse", "main")).toBe(tip);
});

test("a verified flake move publishes the complete recipe and pins but no extra files", () => {
  const { home, bin, git, remote, update } = publication();
  stub(join(bin, "uname"), '[ "$1" = -m ] && echo arm64 || echo Linux');
  stub(
    join(home, ".bun/bin/bun"),
    `[[ $1 = */devbox-releases.ts ]] || exit 0
set -e
for root in "$HOME/devbox" "$3"; do
  mv "$root/cli-v1" "$root/cli-v2"
  echo '{"packages":{"path:./cli-v2#cli":{}}}' >"$root/devbox.json"
  echo '{"version":"2"}' >"$root/cli-v2/flake.lock"
done
echo private >"$HOME/devbox/cli-v2/untracked"
echo '{"packages":{"path:./cli-v2#cli":{"resolved":"path:/local/cli-v2#cli"}}}' >"$HOME/devbox/devbox.lock"`,
  );
  const result = update();
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(remote("ls-tree", "-r", "--name-only", "main:devbox").split("\n")).toEqual([
    "cli-v2/binary.nix",
    "cli-v2/flake.lock",
    "cli-v2/flake.nix",
    "devbox.json",
    "devbox.lock",
  ]);
  expect(remote("show", "main:devbox/cli-v2/flake.lock")).toBe('{"version":"2"}');
  expect(remote("show", "main:devbox/devbox.json")).toContain("cli-v2");
  expect(remote("show", "main:devbox/devbox.lock")).not.toContain("/local/");
  expect(git("status", "--porcelain", "--", "devbox")).toBe("?? devbox/cli-v2/untracked");
});

test.each(["dirty", "branch", "ahead", "devbox", "python", "concurrent", "pushurl", "hook", "rejected"])(
  "update-tools does not publish when %s",
  (reason: string) => {
    const { home, git, remote, base, lock, update } = publication();
    if (reason === "dirty") writeFileSync(lock, '{"packages":{"local":{}}}');
    if (reason === "branch") git("switch", "-qc", "topic");
    if (reason === "ahead") git("commit", "--allow-empty", "-qm", "private");
    if (reason === "concurrent") stub(join(home, "scripts/python"), 'echo private >>"$HOME/devbox/cli-v1/binary.nix"');
    if (reason === "pushurl") git("remote", "set-url", "--push", "origin", join(home, "other.git"));
    if (reason === "hook") stub(join(home, ".git/hooks/pre-commit"), "exit 1");
    if (reason === "rejected") stub(join(home, "remote.git/hooks/pre-receive"), "exit 1");
    const before = git("rev-parse", "HEAD");
    const result = update(reason);
    expect(remote("rev-parse", "main")).toBe(base);
    if (reason === "rejected") expect(git("rev-parse", "HEAD^")).toBe(before);
    else expect(git("rev-parse", "HEAD")).toBe(before);
    if (["devbox", "python", "concurrent", "pushurl", "hook", "rejected"].includes(reason))
      expect(result.exitCode).not.toBe(0);
    else expect(result.stderr.toString()).toContain("auto-publish skipped");
  },
);

test.each([
  ["the pre-update devbox closure is rooted", "none", 0],
  ["rooting the pre-update devbox closure fails", "nix-store", 3],
])("when %s, nix GC runs only after the root exists (exit %i)", (_, fail, status) => {
  const { home, bin, run } = sandbox();
  const generation = join(home, "store/profile-1");
  mkdirSync(generation, { recursive: true });
  mkdirSync(join(home, "global/.devbox/nix/profile"), { recursive: true });
  symlinkSync(generation, join(home, "global/.devbox/nix/profile/default"));
  stub(join(bin, "devbox"), `[ "$2" = path ] && { echo "$HOME/global"; exit 0; }\necho "devbox $*" >>"$HOME/nix.log"`);
  stub(join(bin, "nix-store"), 'echo "nix-store $*" >>"$HOME/nix.log"; [ "$FAIL" = nix-store ] && exit 3; exit 0');
  stub(join(bin, "nix-collect-garbage"), 'echo "nix-collect-garbage $*" >>"$HOME/nix.log"');

  const result = run("Darwin", fail);

  expect(result.exitCode).toBe(status);
  const root = join(home, ".local/state/update-tools/devbox-previous");
  const rooting = `nix-store --realise --add-root ${root} ${realpathSync(generation)}`;
  const log = readFileSync(join(home, "nix.log"), "utf8").trim().split("\n");
  if (fail === "none") {
    expect(log).toEqual(["devbox version update", rooting, "devbox global update", "nix-collect-garbage -d"]);
  } else {
    expect(log).toEqual(["devbox version update", rooting, "devbox global update"]);
    expect(result.stderr.toString()).toContain("skipping nix-collect-garbage");
  }
});

test("package managers overlap, report in update order and finish before applying settings", () => {
  const { home, bin, run } = sandbox();
  const pipes = ["python-ready", "bun-ready", "npm-ready"].map((name) => join(home, name));
  expect(Bun.spawnSync(["mkfifo", ...pipes]).exitCode).toBe(0);
  stub(
    join(home, ".bun/bin/bun"),
    `if [[ $1 == upgrade ]]; then
  echo bun-start
  echo ready >"$HOME/bun-ready"
  read -r line <"$HOME/npm-ready"
  echo bun-end
  exit 7
fi
touch "$HOME/pi-done"`,
  );
  stub(join(home, "scripts/python"), 'echo python-start; echo ready >"$HOME/python-ready"; exit 8');
  stub(
    join(bin, "uv"),
    `[[ $1 == python ]] && exit 0
echo uv-start
read -r line <"$HOME/bun-ready"
touch "$HOME/uv-done"`,
  );
  stub(
    join(bin, "npm"),
    `[[ $1 == update ]] || { echo 12.0.0; exit 0; }
read -r line <"$HOME/python-ready"
echo npm-start
echo ready >"$HOME/npm-ready"
touch "$HOME/npm-done"`,
  );
  stub(
    join(home, "scripts/omp-apply"),
    '[[ -f $HOME/pi-done && -f $HOME/uv-done && -f $HOME/npm-done ]] && touch "$HOME/applied"',
  );

  const result = run("Darwin", "none");
  expect(result.exitCode, result.stderr.toString()).toBe(7);
  expect(existsSync(join(home, "applied"))).toBe(true);
  const output = result.stdout.toString();
  expect(output).toMatch(/bun-start\nbun-end\n.*\npython-start\n.*\nuv-start\n.*\nnpm-start\n/);
  expect(output).toMatch(/\d+s  bun\n\s*\d+s  pi-setup\n\s*\d+s  python\n\s*\d+s  uv\n\s*\d+s  npm\n/);
  expect(output).toMatch(/\d+s  total\n$/);
  expect(result.stderr.toString()).toContain("python failed (exit 8)");
});

test("Claude keeps the terminal while marketplace updates overlap and finish before global skills", async () => {
  const { home, bin } = sandbox();
  expect(Bun.spawnSync(["mkfifo", join(home, "ready")]).exitCode).toBe(0);
  stub(
    join(bin, "claude"),
    `[[ -t 0 ]] || exit 11
if [[ $2 == list ]]; then echo '[]'; else read -r line <"$HOME/ready"; fi`,
  );
  stub(join(bin, "codex"), '[[ ! -t 0 ]] || exit 12; echo ready >"$HOME/ready"; touch "$HOME/codex-done"; exit 6');
  stub(join(bin, "omp"), 'touch "$HOME/omp-done"; exit 9');
  stub(join(home, "scripts/skill-sync"), "exit 1");
  stub(join(bin, "npx"), '[[ -f $HOME/codex-done && -f $HOME/omp-done ]] && touch "$HOME/skills"');

  let output = "";
  const child = Bun.spawn(["/bin/bash", join(home, "scripts/update-tools")], {
    env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, OS: "Darwin" },
    terminal: {
      data(_terminal, data) {
        output += Buffer.from(data).toString();
      },
    },
    timeout: 3000,
  });
  expect(await child.exited, output).toBe(6);
  expect(existsSync(join(home, "skills"))).toBe(true);
});

test("Ctrl+C stops a background updater and its child without applying settings", async () => {
  const { home, bin } = sandbox();
  expect(Bun.spawnSync(["mkfifo", join(home, "ready"), join(home, "block")]).exitCode).toBe(0);
  stub(join(bin, "codex"), 'bash "$HOME/worker"');
  stub(
    join(home, "worker"),
    'trap "" TERM; echo $$ >"$HOME/pid"; echo ready >"$HOME/ready"; read -r line <"$HOME/block"',
  );
  stub(join(bin, "claude"), 'read -r line <"$HOME/ready"; echo interrupt-now; read -r line');
  stub(join(home, "scripts/omp-apply"), 'touch "$HOME/applied"');
  let output = "";
  const child = Bun.spawn(["/bin/bash", join(home, "scripts/update-tools")], {
    env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, OS: "Darwin" },
    terminal: {
      data(terminal, data) {
        output += Buffer.from(data).toString();
        if (output.includes("interrupt-now")) {
          output = "";
          terminal.write("\x03");
        }
      },
    },
    timeout: 4500,
  });
  const code = await child.exited;
  const worker = Number(readFileSync(join(home, "pid"), "utf8"));
  expect(worker).toBeGreaterThan(0);
  const alive = Bun.spawnSync(["/bin/kill", "-0", String(worker)]).exitCode === 0;
  if (alive) Bun.spawnSync(["/bin/kill", "-TERM", String(worker)]);
  expect(child.signalCode === "SIGINT" || code === 130, output).toBe(true);
  expect(alive).toBe(false);
  expect(existsSync(join(home, "applied"))).toBe(false);
});

test("Bun and Pi both update without the caller's BUN_OPTIONS", () => {
  const { home, run } = sandbox();
  // Real bun upgrade refuses to run when BUN_OPTIONS carries a --preload.
  stub(join(home, ".bun/bin/bun"), '[ -n "${BUN_OPTIONS+x}" ] && exit 3; echo "$*" >>"$HOME/bun.log"');

  const result = run("Darwin", "none", [], { BUN_OPTIONS: "--preload=/tmp/hook.cjs" });

  expect(result.exitCode).toBe(0);
  expect(readFileSync(join(home, "bun.log"), "utf8").trim().split("\n")).toEqual([
    "upgrade",
    "add --global --ignore-scripts --no-cache @earendil-works/pi-coding-agent@latest",
  ]);
});

test("a failed Pi update sets the exit status even when Bun itself upgraded", () => {
  const { home, run } = sandbox();
  stub(join(home, ".bun/bin/bun"), '[ "$1" = upgrade ] || exit 7');
  expect(run("Linux", "none").exitCode).toBe(7);
});

test("refreshes Devbox Sentry and gwscli skills but refuses to overwrite a linked gwscli skill", () => {
  const { home, bin, run } = sandbox();
  copyFileSync(join(import.meta.dir, "agent-tools"), join(home, "scripts/agent-tools"));
  stub(join(home, "scripts/playwright-setup"), "exit 0");
  stub(join(bin, "npx"), "exit 0");
  // A ~/.local/bin/plannotator or openhack install triggers an upstream update check.
  const tools = join(home, "tools");
  mkdirSync(tools);
  stub(join(tools, "plannotator"), "exit 0");
  stub(join(tools, "openhack"), "exit 0");
  stub(join(tools, "claude"), `if [[ $2 == list ]]; then echo '[]'; fi`);
  const ide = join(home, "Library/Caches/JetBrains/Example2026.3");
  mkdirSync(ide, { recursive: true });
  mkdirSync(join(home, "Library/Application Support/JetBrains/Example2026.3/plugins/ml-llm"), { recursive: true });
  const skills = join(home, ".agents/skills");
  mkdirSync(join(skills, "plannotator-review"), { recursive: true });
  writeFileSync(join(skills, "plannotator-review/SKILL.md"), "keep");
  const profile = join(home, ".local/share/devbox/global/default/.devbox/nix/profile/default/bin");
  mkdirSync(profile, { recursive: true });
  stub(join(bin, "sentry"), "exit 4");
  stub(
    join(profile, "sentry"),
    `[[ $* == "cli setup --no-modify-path --no-completions" ]] || exit 2
mkdir -p "$HOME/.agents/skills/sentry-cli"
printf bundled >"$HOME/.agents/skills/sentry-cli/SKILL.md"`,
  );
  stub(join(bin, "gwscli"), "exit 4");
  stub(
    join(profile, "gwscli"),
    `[[ $1 == skills && $2 == install && $3 == --dir ]] || exit 2
mkdir -p "$4/gwscli"
[[ ! -e $4/gwscli/SKILL.md || $5 == --overwrite ]] || exit 3
printf bundled >"$4/gwscli/SKILL.md"`,
  );

  const file = join(skills, "gwscli/SKILL.md");
  mkdirSync(join(skills, "gwscli"));
  symlinkSync(join(skills, "plannotator-review/SKILL.md"), file);
  const refused = run("Darwin", "none", [tools]);
  expect(refused.exitCode).toBe(1);
  expect(refused.stderr.toString()).toContain("refusing to overwrite a linked gwscli skill");
  expect(readFileSync(file, "utf8")).toBe("keep");

  rmSync(file);
  writeFileSync(file, "outdated");
  const updated = run("Darwin", "none", [tools]);
  expect(updated.exitCode, updated.stderr.toString()).toBe(0);
  expect(readFileSync(file, "utf8")).toBe("bundled");
  expect(readFileSync(join(skills, "sentry-cli/SKILL.md"), "utf8")).toBe("bundled");
  const claude = join(home, ".claude/skills/gwscli");
  const assistant = join(ide, "aia/agents/.agents/skills/gwscli");
  for (const dir of [claude, assistant]) expect(realpathSync(join(dir, "SKILL.md"))).toBe(realpathSync(file));
  expect(existsSync(join(home, ".copilot"))).toBe(false);

  stub(join(tools, "copilot"), "exit 0");
  const local = join(home, ".copilot/skills/gwscli");
  mkdirSync(local, { recursive: true });
  writeFileSync(join(local, "SKILL.md"), "personal");
  writeFileSync(file, "old");
  expect(run("Darwin", "none", [tools]).exitCode).toBe(0);
  expect(readFileSync(join(claude, "SKILL.md"), "utf8")).toBe("bundled");
  expect(readFileSync(join(local, "SKILL.md"), "utf8")).toBe("personal");
});

test("Claude plugins update once each in user scope, skipping project-only and builtin ones", () => {
  const { home, bin, run } = sandbox();
  const plugins = [
    { id: "a@m", scope: "user", enabled: true },
    { id: "b@m", scope: "user", enabled: false },
    { id: "b@m", scope: "project", enabled: true },
    { id: "c@m", scope: "project", enabled: true },
    { id: "d@synced", scope: "synced", enabled: true },
    { id: "cc-plugin-verbs@builtin", scope: "user", enabled: true },
  ];
  stub(
    join(bin, "claude"),
    `echo "$*" >>"$HOME/claude.log"
[ "$2" = list ] && echo '${JSON.stringify(plugins)}'
exit 0`,
  );

  expect(run("Darwin", "none").exitCode).toBe(0);

  expect(readFileSync(join(home, "claude.log"), "utf8").trim().split("\n")).toEqual([
    "plugin marketplace update",
    "plugin list --json",
    "plugin update --scope user a@m",
    "plugin update --scope user b@m",
  ]);
});

test.each([
  ["a different file later on PATH", false, 1],
  ["the same file reached through a second PATH entry", true, 0],
])("an AI tool with %s exits %i", (_, sameFile, status) => {
  const { home, bin, run } = sandbox();
  const other = join(home, "other");
  mkdirSync(other);
  stub(join(bin, "codex"), "exit 0");
  if (sameFile) symlinkSync(join(bin, "codex"), join(other, "codex"));
  else stub(join(other, "codex"), "exit 0");

  const result = run("Darwin", "none", [other]);

  expect(result.exitCode).toBe(status);
  expect(result.stderr.toString().includes(join(other, "codex"))).toBe(!sameFile);
});

test("on Linux, update-tools updates ~/.local/bin/ax only when behind and checksum matches", () => {
  const { home, bin, run } = sandbox();
  stub(join(bin, "uname"), '[ "$1" = -m ] && echo x86_64 || echo "$OS"');

  const oldBody = "#!/bin/bash\necho 0.1.20\n";
  const newBody = "#!/bin/bash\necho 0.1.25\n";
  const fixture = join(home, "ax-fixture");
  writeFileSync(fixture, newBody);
  const validSha = createHash("sha256").update(newBody).digest("hex");
  writeFileSync(join(bin, "ax"), oldBody, { mode: 0o755 });

  const makeCurl = (sha: string) =>
    stub(
      join(bin, "curl"),
      `echo "$*" >>"$HOME/curl.log"
if [ "$1" = -fsSI ]; then
  printf 'https://github.com/yusukebe/ax/releases/tag/v0.1.25'
  exit 0
fi
case "$2" in
  */ax-linux-x64) cp "${fixture}" "$4" ;;
  */checksums.txt) printf '%s  ax-linux-x64\\n' '${sha}' >"$4" ;;
  *) exit 1 ;;
esac`,
    );

  // Refused case: tampered checksum fails and preserves the existing ax binary.
  makeCurl("0".repeat(64));
  const tampered = run("Linux", "none");
  expect(tampered.exitCode).toBe(1);
  expect(tampered.stderr.toString()).toContain("ax update failed");
  expect(readFileSync(join(bin, "ax"), "utf8")).toBe(oldBody);

  // Allowed case: valid checksum installs the new binary.
  makeCurl(validSha);
  expect(run("Linux", "none").exitCode).toBe(0);
  expect(readFileSync(join(bin, "ax"), "utf8")).toBe(newBody);

  // Up-to-date case: no binary fetch when version already matches.
  writeFileSync(join(home, "curl.log"), "");
  expect(run("Linux", "none").exitCode).toBe(0);
  expect(readFileSync(join(home, "curl.log"), "utf8")).not.toContain("ax-linux-x64");
});

test("update-tools updates ~/.local/bin/openhack on macOS and Linux and preserves failure status", () => {
  for (const os of ["Darwin", "Linux"]) {
    const { home, bin, run } = sandbox();
    stub(join(bin, "openhack"), 'echo "$*" >>"$HOME/openhack.log"\n[ "$FAIL" = openhack ] && exit 5\nexit 0');
    stub(join(home, "scripts/omp-apply"), 'touch "$HOME/applied"');

    expect(run(os, "none").exitCode).toBe(0);
    expect(readFileSync(join(home, "openhack.log"), "utf8")).toBe("update\n");

    rmSync(join(home, "applied"));
    const failed = run(os, "openhack");
    expect(failed.exitCode).toBe(5);
    expect(failed.stderr.toString()).toContain("openhack update failed (exit 5)");
    expect(existsSync(join(home, "applied"))).toBe(true);
  }
});

test("scripts/agent-tools installs openhack once from install.openhack.com and cleans up on failure", () => {
  const { home, bin } = sandbox();
  const repo = join(home, "repo");
  const scripts = join(repo, "scripts");
  const tmp = join(home, "tmp");
  mkdirSync(scripts, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  copyFileSync(join(import.meta.dir, "agent-tools"), join(scripts, "agent-tools"));
  stub(join(scripts, "playwright-setup"), "exit 0");
  stub(join(scripts, "skill-catalog"), "exit 0");
  stub(join(bin, "uname"), "echo Linux");
  stub(join(bin, "plannotator"), "exit 0");
  stub(join(bin, "npx"), "exit 0");
  stub(join(bin, "codex"), "echo 'ponytail@ponytail installed'");
  stub(join(bin, "herdr"), "exit 0");
  mkdirSync(join(home, ".agents/skills/plannotator-review"), { recursive: true });
  mkdirSync(join(home, ".agents/skills/product-marketing"), { recursive: true });
  writeFileSync(join(home, ".agents/skills/plannotator-review/SKILL.md"), "ok\n");
  writeFileSync(join(home, ".agents/skills/product-marketing/SKILL.md"), "ok\n");
  stub(
    join(bin, "curl"),
    `echo "$*" >>"$HOME/curl.log"
[ "$FAIL" = curl ] && exit 22
out="\${@: -1}"
cat >"$out" <<'EOF'
#!/bin/sh
echo "install $*" >>"$HOME/openhack-install.log"
mkdir -p "$2"
printf '#!/bin/sh\\necho 2.1.1\\n' >"$2/openhack"
chmod 755 "$2/openhack"
EOF`,
  );
  const env = (fail = "") => ({
    HOME: home,
    TMPDIR: tmp,
    PATH: `${bin}:/usr/bin:/bin`,
    FAIL: fail,
  });

  // Failed download exits non-zero and leaves no temporary installer file behind.
  const failed = Bun.spawnSync(["/bin/bash", join(scripts, "agent-tools")], { env: env("curl") });
  expect(failed.exitCode).toBe(22);
  expect(existsSync(join(bin, "openhack"))).toBe(false);
  const failedTarget = /-o (\S+)/.exec(readFileSync(join(home, "curl.log"), "utf8"))?.[1];
  expect(failedTarget).toStartWith(`${tmp}/openhack-installer.`);
  expect(existsSync(failedTarget ?? "")).toBe(false);

  // First install fetches over HTTPS only, installs into ~/.local/bin, and cleans temp file.
  writeFileSync(join(home, "curl.log"), "");
  const installed = Bun.spawnSync(["/bin/bash", join(scripts, "agent-tools")], { env: env() });
  expect(installed.exitCode, installed.stderr.toString()).toBe(0);
  const installCurl = readFileSync(join(home, "curl.log"), "utf8");
  expect(installCurl).toContain("--proto =https --proto-redir =https https://install.openhack.com");
  const installTarget = /-o (\S+)/.exec(installCurl)?.[1];
  expect(installTarget).toStartWith(`${tmp}/openhack-installer.`);
  expect(existsSync(installTarget ?? "")).toBe(false);
  expect(readFileSync(join(home, "openhack-install.log"), "utf8")).toBe(`install --install-dir ${bin}\n`);
  expect(existsSync(join(bin, "openhack"))).toBe(true);

  // Second run is a no-op once installed.
  writeFileSync(join(home, "curl.log"), "");
  const second = Bun.spawnSync(["/bin/bash", join(scripts, "agent-tools")], { env: env() });
  expect(second.exitCode, second.stderr.toString()).toBe(0);
  expect(readFileSync(join(home, "curl.log"), "utf8")).toBe("");
});
