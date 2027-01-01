import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const sandboxRoot = mkdtempSync(join(tmpdir(), "update-tools-"));
afterAll(() => rmSync(sandboxRoot, { recursive: true, force: true }));

// Never use the host's Claude installation in tests.
const systemPath = process.platform === "linux" ? join(sandboxRoot, "system") : "/usr/bin:/bin";
if (process.platform === "linux") {
  mkdirSync(systemPath);
  for (const name of readdirSync("/usr/bin"))
    if (name !== "claude") symlinkSync(join("/usr/bin", name), join(systemPath, name));
}

const stub = (path: string, body: string) => writeFileSync(path, `#!/bin/bash\n${body}\n`, { mode: 0o755 });

// The whole script against stubs: a copy beside stub siblings, and stub
// brew/uname/omp/bun. FAIL names the one step that exits 3. Commands not
// stubbed here (nix, claude, npx, ...) are absent, so their steps skip.
function sandbox() {
  const home = mkdtempSync(join(sandboxRoot, "home-"));
  const scripts = join(home, "scripts");
  const bin = join(home, ".local/bin");
  mkdirSync(scripts);
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(home, ".bun/bin"), { recursive: true });
  copyFileSync(resolve(import.meta.dir, "update-tools"), join(scripts, "update-tools"));
  copyFileSync(resolve(import.meta.dir, "bun-update"), join(scripts, "bun-update"));
  copyFileSync(resolve(import.meta.dir, "nix-setup"), join(scripts, "nix-setup"));
  copyFileSync(resolve(import.meta.dir, "locked-deps"), join(scripts, "locked-deps"));
  mkdirSync(join(home, "tools/php/laravel"), { recursive: true });
  for (const tool of ["php", "php/laravel"]) writeFileSync(join(home, "tools", tool, "composer.lock"), "{}");
  copyFileSync(resolve(import.meta.dir, "node-setup.sh"), join(scripts, "node-setup.sh"));
  copyFileSync(resolve(import.meta.dir, "nix-publish.sh"), join(scripts, "nix-publish.sh"));
  copyFileSync(resolve(import.meta.dir, "update-jobs.sh"), join(scripts, "update-jobs.sh"));
  copyFileSync(resolve(import.meta.dir, "update-toolchains"), join(scripts, "update-toolchains"));
  copyFileSync(resolve(import.meta.dir, "pi-setup"), join(scripts, "pi-setup"));
  copyFileSync(resolve(import.meta.dir, "tool-restart-apply.command"), join(scripts, "tool-restart-apply.command"));
  for (const name of ["skill-sync", "skill-catalog", "tool-release-review", "agent-tools", "omp-apply"])
    stub(join(scripts, name), "exit 0");
  stub(join(scripts, "tool-restart"), '[ "$FAIL" = tool-restart ] && exit 1; exit 0');
  stub(join(scripts, "python"), '[ "$FAIL" = python ] && exit 3; exit 0');
  stub(join(scripts, "cli-setup"), '[ "$FAIL" = cli-setup ] && exit 4; exit 0');
  for (const name of ["agy-linux", "grok-linux", "kiro-linux", "claude-linux"])
    stub(join(scripts, name), `[ "$FAIL" = ${name} ] && exit 7; exit 0`);
  stub(join(scripts, "blood-setup"), '[ "$FAIL" = blood-setup ] && exit 8; exit 0');
  stub(join(scripts, "blood-tools-setup"), '[ "$FAIL" = blood-tools ] && exit 5; exit 0');
  stub(join(bin, "omp"), '[ "$FAIL" = omp ] && exit 3; exit 0');
  stub(
    join(bin, "composer"),
    'echo "$*" >>"$HOME/composer.log"; [[ $FAIL = composer && $2 = update ]] && exit 5; exit 0',
  );
  stub(join(home, ".bun/bin/bun"), '[ "$FAIL" = bun ] && exit 3; exit 0');
  stub(join(bin, "brew"), 'echo "$*" >>"$HOME/brew.log"; [ "$FAIL" = "$1" ] && exit 3; exit 0');
  stub(join(bin, "uname"), 'echo "$OS"');
  stub(join(bin, "dpkg-query"), "exit 1");
  stub(join(bin, "sudo"), "exit 99");
  symlinkSync(Bun.which("jq")!, join(bin, "jq"));
  const run = (os: string, fail: string, extraPath: string[] = [], extraEnv: Record<string, string> = {}) =>
    Bun.spawnSync(["/bin/bash", join(scripts, "update-tools")], {
      env: { HOME: home, PATH: [bin, ...extraPath, systemPath].join(":"), OS: os, FAIL: fail, ...extraEnv },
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
  ["Linux", "agy-linux", 7, false],
  ["Linux", "grok-linux", 7, false],
  ["Linux", "kiro-linux", 7, false],
  ["Darwin", "kiro-linux", 0, true],
  ["Darwin", "agy-linux", 0, true],
  ["Darwin", "grok-linux", 0, true],
  ["Linux", "claude-linux", 7, false],
  ["Darwin", "claude-linux", 0, true],
  ["Darwin", "blood-tools", 5, true],
  ["Linux", "blood-tools", 5, false],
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

test.each(["Darwin", "Linux"])("Blood on %s installs once and checks for updates on the next run", (os) => {
  const { home, run } = sandbox();
  stub(
    join(home, "scripts/blood-setup"),
    'mkdir -p "$HOME/.blood/bin" && ln -s /usr/bin/true "$HOME/.blood/bin/blood"',
  );
  stub(join(home, "scripts/blood-update"), "exit 6");
  const first = run(os, "none");
  expect(first.exitCode, first.stderr.toString()).toBe(0);
  expect(existsSync(join(home, ".blood/bin/blood"))).toBe(true);
  stub(join(home, "scripts/omp-apply"), 'touch "$HOME/applied"');
  expect(run(os, "none").exitCode).toBe(6);
  expect(existsSync(join(home, "applied"))).toBe(true);
});

test("a failed Blood install reports the error without skipping later steps", () => {
  const { home, run } = sandbox();
  stub(join(home, "scripts/omp-apply"), 'touch "$HOME/applied"');
  expect(run("Darwin", "blood-setup").exitCode).toBe(8);
  expect(existsSync(join(home, "applied"))).toBe(true);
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
    env: { HOME: home, PATH: `${bin}:${systemPath}`, OS: "Darwin", FAIL: fail },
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
    env: { HOME: home, PATH: [bin, systemPath].join(":") },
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
    env: { HOME: home, PATH: [bin, systemPath].join(":") },
  });

  const cleanups = readFileSync(join(home, "brew.log"), "utf8").match(/^cleanup /gm) ?? [];
  expect(cleanups.length).toBe(1);
});

test("a failed omp-apply leaves the Herdr skill symlink and its target intact", () => {
  const { home, bin, run } = sandbox();
  const dir = join(home, ".agents/skills/herdr");
  const skill = join(dir, "SKILL.md");
  const target = join(home, "user-skill.md");
  mkdirSync(dir, { recursive: true });
  writeFileSync(target, "local edits");
  symlinkSync(target, skill);
  stub(join(bin, "herdr"), "[[ $1 == --skill ]] || exit 2; echo bundled");
  copyFileSync(resolve(import.meta.dir, "omp-apply"), join(home, "scripts/omp-apply"));
  stub(join(home, "scripts/omp-plugins"), "exit 0");
  stub(join(home, "scripts/link"), "exit 7");

  const result = run("Darwin", "none");
  expect(result.exitCode, result.stderr.toString()).toBe(7);
  expect(realpathSync(skill)).toBe(realpathSync(target));
  expect(readFileSync(target, "utf8")).toBe("local edits");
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

test("global Node updates ignore project pins and keep working npm and npx installs", () => {
  const { home, bin, run } = sandbox();
  const prefix = join(home, ".npm-global");
  const pnpm = join(home, "pnpm");
  mkdirSync(join(prefix, "bin"), { recursive: true });
  stub(
    join(bin, "pnpm"),
    `[[ $PWD -ef $HOME && $* == 'runtime set node latest -g' ]] || exit 6
mkdir -p "$PNPM_HOME/bin"
ln -s "$HOME/runtime" "$PNPM_HOME/bin/node"`,
  );
  stub(join(home, "runtime"), 'pwd -P >>"$HOME/runtime.log"');
  stub(join(prefix, "bin/npx"), "node");
  stub(
    join(prefix, "bin/npm"),
    `case "$*" in
  "config get prefix") echo "$HOME/.npm-global" ;;
  --version|"view npm@latest version") echo 12.0.0 ;;
  "update -g") node ;;
  *) exit 8 ;;
esac`,
  );
  expect(run("Linux", "none", [], { PNPM_HOME: pnpm }).exitCode).toBe(0);
  const cwd = realpathSync(home);
  expect(readFileSync(join(home, "runtime.log"), "utf8")).toBe(`${cwd}\n${cwd}\n`);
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

function firstNixUpdate() {
  const { home, bin, run } = sandbox();
  const profile = join(home, ".local/state/nix/profiles/dotfiles");
  mkdirSync(join(home, "generation/bin"), { recursive: true });
  stub(join(home, "generation/bin/go"), 'echo "$0" >>"$HOME/versions"');
  stub(join(bin, "nix"), '[[ $1 == build && $2 == --profile && ! -e $3 ]] && ln -s "$HOME/generation" "$3"');
  stub(join(home, "scripts/update-toolchains"), "go version");
  stub(
    join(home, ".bun/bin/bun"),
    `[[ $1 == install && $FAIL == install ]] && exit 43
if [[ $1 == */nix-releases.ts ]]; then command -v go >>"$HOME/releases"; fi`,
  );
  return { home, profile, run };
}

test("plain update-tools updates only an installed Linux Sheprd and reports failures", () => {
  const { home, run } = sandbox();
  stub(join(home, "scripts/sheprd-linux"), "[[ $* == update ]] && exit 8; exit 2");
  expect(run("Linux", "none").exitCode).toBe(0);
  const dir = join(home, ".local/opt/sheprd/bin");
  mkdirSync(dir, { recursive: true });
  stub(join(dir, "sheprd"), "exit 0");
  expect(run("Linux", "none").exitCode).toBe(8);
  expect(run("Darwin", "none").exitCode).toBe(0);
});

function dockerHost() {
  const { home, bin, run } = sandbox();
  const script = join(home, "scripts/update-tools");
  const log = join(home, "apt.log");
  writeFileSync(join(home, "os-release"), "ID=ubuntu\n");
  writeFileSync(
    script,
    readFileSync(script, "utf8")
      .replace("/etc/os-release", `${home}/os-release`)
      .replace("/etc/apt/sources.list.d/claude-desktop.sources", `${home}/desktop.sources`),
  );
  stub(join(bin, "dpkg-query"), "[[ $3 == docker-ce && $FAIL != absent ]] && echo installed");
  stub(
    join(bin, "docker"),
    `[[ -z $DOCKER_HOST$DOCKER_CONTEXT && $* == "--host unix:///var/run/docker.sock ps --quiet" ]] || exit 9
case $FAIL in
  unreachable) exit 1 ;;
  busy) echo container ;;
  started) if [[ -f $HOME/apt.log ]]; then echo container; fi ;;
esac`,
  );
  stub(join(bin, "timeout"), 'shift; exec "$@"');
  stub(
    join(bin, "sudo"),
    `if [[ $1 == -n ]]; then shift; elif [[ ! -t 0 ]]; then exit 99; fi
if [[ $1 == true ]]; then [[ $FAIL != denied ]]; exit; fi
echo "$*" >>"$HOME/apt.log"
if [[ $2 == "$FAIL" ]]; then exit 7; fi`,
  );
  const env = { DOCKER_HOST: "tcp://remote.invalid", DOCKER_CONTEXT: "remote" };
  return { home, bin, log, script, update: (fail: string) => run("Linux", fail, [], env) };
}

const dockerUpgrade =
  "apt-get install --only-upgrade --no-remove --assume-yes docker-ce docker-ce-cli docker-ce-rootless-extras containerd.io docker-buildx-plugin docker-compose-plugin\n";

test("headless Ubuntu upgrades installed Docker packages only and rechecks after refreshing apt", () => {
  const { update, log } = dockerHost();
  for (const fail of ["absent", "busy", "unreachable", "denied"]) {
    const result = update(fail);
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    if (fail !== "absent") expect(result.stderr.toString()).toContain("Docker update deferred");
    expect(existsSync(log)).toBe(false);
  }
  for (const fail of ["started", "update", "install", "none"]) {
    const result = update(fail);
    expect(result.exitCode, result.stderr.toString()).toBe(["update", "install"].includes(fail) ? 7 : 0);
    const upgrade = ["started", "update"].includes(fail) ? "" : dockerUpgrade;
    expect(readFileSync(log, "utf8")).toBe(`apt-get update --error-on=any\n${upgrade}`);
    rmSync(log);
  }
});

test("interactive GNOME reuses the desktop apt refresh and defers only Docker when busy", async () => {
  const { home, bin, script, log } = dockerHost();
  writeFileSync(join(home, "desktop.sources"), "");
  stub(
    join(home, "scripts/ubuntu-desktop"),
    `sudo apt-get update --error-on=any || exit $?
touch "$UPDATE_TOOLS_DIR/apt-refreshed"
if [[ $FAIL == snap ]]; then exit 6; fi`,
  );
  for (const [fail, status, upgrade] of [
    ["none", 0, dockerUpgrade],
    ["busy", 0, ""],
    ["update", 7, ""],
    ["snap", 6, dockerUpgrade],
  ] as const) {
    let output = "";
    const child = Bun.spawn(["/bin/bash", script], {
      env: {
        HOME: home,
        PATH: `${bin}:${systemPath}`,
        OS: "Linux",
        XDG_CURRENT_DESKTOP: "GNOME",
        DISPLAY: ":0",
        FAIL: fail,
      },
      terminal: {
        data(_terminal, data) {
          output += Buffer.from(data).toString();
        },
      },
      timeout: 3000,
    });
    expect(await child.exited, output).toBe(status);
    if (!upgrade) expect(output).toContain("Docker update deferred");
    expect(readFileSync(log, "utf8")).toBe(`apt-get update --error-on=any\n${upgrade}`);
    rmSync(log);
  }
});

test("interactive GNOME updates an enrolled desktop once and continues after its failure", async () => {
  const { home, bin, run } = sandbox();
  const script = join(home, "scripts/update-tools");
  const source = join(home, "claude-desktop.sources");
  writeFileSync(script, readFileSync(script, "utf8").replace("/etc/apt/sources.list.d/claude-desktop.sources", source));
  stub(join(home, "scripts/ubuntu-desktop"), 'echo "$*" >>"$HOME/desktop"; exit 8');
  stub(join(home, "scripts/sheprd-linux"), "exit 9");
  stub(join(home, "scripts/omp-apply"), 'touch "$HOME/applied"');
  const session = { XDG_CURRENT_DESKTOP: "ubuntu:GNOME", WAYLAND_DISPLAY: "wayland-0" };
  const interactive = (os: string, desktop: Record<string, string>) =>
    Bun.spawn(["/bin/bash", script], {
      env: { HOME: home, PATH: `${bin}:${systemPath}`, OS: os, ...desktop },
      terminal: { data() {} },
    }).exited;

  expect(await interactive("Linux", session)).toBe(0);
  writeFileSync(source, "");
  expect(run("Linux", "none", [], session).exitCode).toBe(0);
  expect(await interactive("Linux", {})).toBe(0);
  expect(await interactive("Darwin", session)).toBe(0);
  mkdirSync(join(home, ".local/state/devvm"), { recursive: true });
  expect(await interactive("Linux", session)).toBe(0);
  rmSync(join(home, ".local/state/devvm"), { recursive: true });
  mkdirSync(join(home, ".local/opt/sheprd/bin"), { recursive: true });
  stub(join(home, ".local/opt/sheprd/bin/sheprd"), "exit 0");
  rmSync(join(home, "applied"));
  expect(await interactive("Linux", session)).toBe(8);
  expect(readFileSync(join(home, "desktop"), "utf8")).toBe("update\n");
  expect(existsSync(join(home, "applied"))).toBe(true);
});

function previewSandbox() {
  const { home, bin } = sandbox();
  const scripts = join(home, "scripts");
  stub(join(scripts, "update-jobs.sh"), 'touch "$HOME/updated"; exit 9');
  stub(join(scripts, "ubuntu-desktop"), 'touch "$HOME/updated"; exit 9');
  for (const name of ["nix", "go", "git", "gh", "gpg", "orb", "brew"])
    stub(join(bin, name), 'echo "$0" >> "$HOME/updated"; exit 9');
  return {
    home,
    scripts,
    run: (...args: string[]) =>
      Bun.spawnSync(["/bin/bash", join(scripts, "update-tools"), ...args], {
        env: { HOME: home, TMPDIR: home, PATH: `${bin}:${systemPath}`, BUN: process.execPath },
        timeout: 3000,
      }),
  };
}

test("a typo, extra argument or mixed modes cannot start any update", () => {
  const { home, run } = previewSandbox();
  stub(join(home, ".bun/bin/bun"), 'touch "$HOME/updated"; exit 9');
  for (const args of [["--chek"], [""], ["check"], ["--check", "extra"], ["--ubuntu-desktop", "--check"]]) {
    expect(run(...args).exitCode).toBe(2);
  }
  expect(existsSync(join(home, "updated"))).toBe(false);
});

function previewSources(home: string, scripts: string) {
  copyFileSync(join(import.meta.dir, "nix-releases.ts"), join(scripts, "nix-releases.ts"));
  for (const module of [
    "developer-releases",
    "git-releases",
    "git-signatures",
    "git-transport",
    "gopls-release",
    "release-feeds",
    "release-http",
    "release-vendors",
    "runtime-releases",
  ])
    symlinkSync(join(import.meta.dir, `${module}.ts`), join(scripts, `${module}.ts`));
  stub(join(home, ".bun/bin/bun"), 'exec "$BUN" run --preload "$HOME/feeds.ts" "${@:2}"');
  writeFileSync(
    join(home, "feeds.ts"),
    `import { readFileSync } from "node:fs";
const feeds = JSON.parse(readFileSync(process.env.HOME + "/responses.json", "utf8"));
globalThis.fetch = async (url) => Object.hasOwn(feeds, url) ? Response.json(feeds[url]) : new Response(null, {status: 503});`,
  );
  const root = join(home, "nix");
  const current = { version: "1.0.0", hash: "sha256-old" };
  const host = (process.arch === "arm64" ? "aarch64" : "x86_64") + "-" + process.platform;
  const pins = {
    "git/pins.json": { curl: current },
    [`runtimes/${host}.json`]: { gopls: current },
    [`developer/${host}.json`]: {},
    [`cli/${process.platform}.json`]: {},
    "mac-tools/darwin.json": {},
  };
  for (const [path, data] of Object.entries(pins)) {
    mkdirSync(join(root, path.split("/")[0]), { recursive: true });
    writeFileSync(join(root, path), JSON.stringify(data));
  }
  const original = { owner: "NixOS", repo: "nixpkgs", ref: "nixpkgs-unstable" };
  const input = { original, locked: { rev: "a".repeat(40), lastModified: 1 } };
  const lock = JSON.stringify({ nodes: { nixpkgs: input, gitPkgs: input, runtimesPkgs: input, macPkgs: input } });
  writeFileSync(join(root, "flake.lock"), lock);
  return { root, lock, pins };
}

test.each(["candidate", "feed failure", "invalid revision"])("--check: %s never applies changes", (scenario) => {
  const { home, scripts, run } = previewSandbox();
  const { root, lock, pins } = previewSources(home, scripts);
  const sha = scenario === "invalid revision" ? "$(touch updated)" : "b".repeat(40);
  const feeds = {
    "https://api.github.com/repos/NixOS/nixpkgs/commits/nixpkgs-unstable": {
      sha,
      commit: { committer: { date: "2026-01-01T00:00:00Z" } },
    },
    "https://api.github.com/repos/curl/curl/releases/latest": {
      tag_name: "curl-1_1_0",
      draft: false,
      prerelease: false,
      assets: [{ name: "curl-1.1.0.tar.xz", digest: `sha256:${"11".repeat(32)}` }],
    },
    "https://proxy.golang.org/golang.org/x/tools/gopls/@latest": { Version: "v1.2.0" },
  };
  if (scenario === "feed failure")
    Reflect.deleteProperty(feeds, "https://api.github.com/repos/curl/curl/releases/latest");
  writeFileSync(join(home, "responses.json"), JSON.stringify(feeds));
  const result = run("--check");
  const output = result.stdout.toString();
  expect(result.exitCode, result.stderr.toString()).toBe(scenario === "candidate" ? 0 : 1);
  expect(output).toContain("Not checked: Homebrew");
  expect(output).toContain("runtimes/gopls: 1.0.0 -> 1.2.0");
  if (scenario === "feed failure") expect(result.stderr.toString()).toMatch(/git\/curl: .*HTTP 503/);
  else expect(output).toContain("git/curl: 1.0.0 -> 1.1.0");
  if (scenario === "invalid revision") expect(result.stderr.toString()).toContain("Invalid nixpkgs revision");
  else {
    for (const name of ["nixpkgs", "gitPkgs", "runtimesPkgs"])
      expect(output).toContain(`input/${name}: ${"a".repeat(40)} -> ${sha}`);
  }
  expect(readFileSync(join(root, "flake.lock"), "utf8")).toBe(lock);
  for (const [path, data] of Object.entries(pins))
    expect(JSON.parse(readFileSync(join(root, path), "utf8"))).toEqual(data);
  expect(existsSync(join(home, ".local/state"))).toBe(false);
  expect(existsSync(join(home, "updated"))).toBe(false);
});

test("desktop updates return their own failure without starting a global update", () => {
  const { home, bin } = sandbox();
  stub(join(home, "scripts/ubuntu-desktop"), "[[ $* == update ]] && exit 8; exit 2");
  stub(join(bin, "omp"), 'touch "$HOME/global"');
  const result = Bun.spawnSync(["/bin/bash", join(home, "scripts/update-tools"), "--ubuntu-desktop"], {
    env: { HOME: home, PATH: `${bin}:${systemPath}`, OS: "Linux" },
  });
  expect(result.exitCode).toBe(8);
  expect(existsSync(join(home, "global"))).toBe(false);
});

test("the first update makes Go available before toolchain updates and reuses the profile on rerun", () => {
  const { home, profile, run } = firstNixUpdate();

  for (const os of ["Darwin", "Linux"]) {
    const result = run(os, "none");
    expect(result.exitCode, result.stderr.toString()).toBe(0);
  }
  expect(readFileSync(join(home, "versions"), "utf8")).toBe(`${profile}/bin/go\n${profile}/bin/go\n`);
  expect(readFileSync(join(home, "releases"), "utf8")).toBe(`${profile}/bin/go\n${profile}/bin/go\n`);
});

test("a failed PHP tool update is reported without changing the caller's project", () => {
  const { home, run } = firstNixUpdate();
  expect(run("Linux", "composer").exitCode).toBe(5);
  const calls = readFileSync(join(home, "composer.log"), "utf8").trim().split("\n");
  expect(calls.filter((line) => line.includes(" update "))).toEqual(
    ["php", "php/laravel"].map(
      (dir) => `--working-dir=${realpathSync(home)}/tools/${dir} update --no-interaction --no-plugins --no-scripts`,
    ),
  );
});

test.each([true, false])("keeps Nix Node when migration fails (pnpm present: %p)", (present) => {
  const { home, run } = firstNixUpdate();
  const bin = join(home, "generation/bin");
  stub(join(bin, "node"), "exit 0");
  if (present) stub(join(bin, "pnpm"), "exit 42");
  expect(run("Linux", "none").exitCode).toBe(present ? 42 : 1);
  expect(existsSync(join(home, "releases"))).toBe(false);
  expect(existsSync(join(home, "versions"))).toBe(true);
});

test("a failed Bun install leaves Go available but skips Nix releases", () => {
  const { home, profile, run } = firstNixUpdate();
  const result = run("Darwin", "install");
  expect(result.exitCode).toBe(43);
  expect(readFileSync(join(home, "versions"), "utf8")).toBe(`${profile}/bin/go\n`);
  expect(existsSync(join(home, "releases"))).toBe(false);
});

test("a failed first build skips Nix releases but still runs independent updates", () => {
  const { home, bin, run } = sandbox();
  stub(join(bin, "nix"), "exit 42");
  stub(join(home, ".bun/bin/bun"), 'if [[ $1 == */nix-releases.ts ]]; then touch "$HOME/released"; fi');
  stub(join(home, "scripts/agent-tools"), 'touch "$HOME/agents"');

  expect(run("Linux", "none").exitCode).toBe(42);
  expect(existsSync(join(home, "released"))).toBe(false);
  expect(existsSync(join(home, "agents"))).toBe(true);
});

test("Nix updates never invoke Devbox or garbage collection, even after failure", () => {
  const { home, bin, run } = sandbox();
  stub(join(bin, "nix"), "exit 0");
  stub(join(bin, "devbox"), 'touch "$HOME/devbox-called"');
  stub(join(bin, "nix-collect-garbage"), 'touch "$HOME/gc-called"');
  stub(join(home, ".bun/bin/bun"), "[[ $1 != */nix-releases.ts || $FAIL != nix ]] || exit 7");
  expect(run("Linux", "none").exitCode).toBe(0);
  expect(run("Linux", "nix").exitCode).toBe(7);
  expect(existsSync(join(home, "devbox-called"))).toBe(false);
  expect(existsSync(join(home, "gc-called"))).toBe(false);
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

function publication() {
  const { home, bin, run } = sandbox();
  const env = { HOME: home, PATH: `${bin}:${systemPath}`, GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(["git", ...args], { cwd: home, env });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    return result.stdout.toString().trim();
  };
  mkdirSync(join(home, "nix/git"), { recursive: true });
  writeFileSync(join(home, "nix/flake.nix"), "{}\n");
  writeFileSync(join(home, "nix/flake.lock"), "old lock\n");
  writeFileSync(join(home, "nix/git/pins.json"), "old pins\n");
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.com");
  git("add", "nix");
  git("commit", "-qm", "initial");
  git("init", "-q", "--bare", "-b", "main", "remote.git");
  git("remote", "add", "origin", join(home, "remote.git"));
  git("push", "-qu", "origin", "main");
  const remote = (...args: string[]) => git("--git-dir=remote.git", ...args);
  const base = remote("rev-parse", "main");
  stub(join(bin, "nix"), "exit 0");
  stub(
    join(home, ".bun/bin/bun"),
    `[[ $1 = */nix-releases.ts ]] || exit 0
[[ -z $BUN_OPTIONS ]] || exit 11
echo "$2" >"$HOME/snapshot-path"
echo 'new lock' >"$HOME/nix/flake.lock"
if [[ -n $2 ]]; then echo 'new lock' >"$2/flake.lock"; fi
[[ $FAIL != nix ]] || exit 6
exit 0`,
  );
  return { home, bin, git, remote, base, update: (fail = "", os = "Linux") => run(os, fail, [], env) };
}

test("Mac VM updates see published pins only; failed Mac runs only report, Linux never dispatches", () => {
  const { home, bin, remote, update } = publication();
  stub(join(bin, "orb"), "exit 1");
  stub(
    join(home, "scripts/devvm"),
    `echo "$* $(git --git-dir="$DOTFILES_ROOT/remote.git" rev-parse main)" >>"$HOME/rollout"
[[ $FAIL != guest ]] || exit 8`,
  );
  expect(update("guest", "Darwin").exitCode).toBe(8);
  const tip = remote("rev-parse", "main");
  expect(remote("show", "main:nix/flake.lock")).toBe("new lock");
  expect(update("python", "Darwin").exitCode).toBe(3);
  expect(update().exitCode).toBe(0);
  expect(readFileSync(join(home, "rollout"), "utf8")).toBe(`update ${tip}\nupdate --report-only ${tip}\n`);
});

test("update-tools publishes verified pins only, preserves unrelated staging and converges", () => {
  const { home, git, remote, base, update } = publication();
  writeFileSync(join(home, "other"), "unrelated");
  git("add", "other");
  const result = update();
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  const tip = remote("rev-parse", "main");
  expect(remote("rev-parse", "main^")).toBe(base);
  expect(remote("diff", "--name-only", base, tip)).toBe("nix/flake.lock");
  expect(remote("show", "main:nix/flake.lock")).toBe("new lock");
  expect(git("diff", "--cached", "--name-only")).toBe("other");
  expect(readFileSync(join(home, "snapshot-path"), "utf8").trim().endsWith("/snapshot/nix")).toBe(true);
  expect(update().exitCode).toBe(0);
  expect(remote("rev-parse", "main")).toBe(tip);
});

test("verified fixed package pins can be published without unrelated untracked files", () => {
  const { home, remote, base, update } = publication();
  stub(
    join(home, ".bun/bin/bun"),
    `[[ $1 = */nix-releases.ts ]] || exit 0
echo 'new pins' >"$HOME/nix/git/pins.json"
echo 'new pins' >"$2/git/pins.json"
echo private >"$HOME/nix/git/private"`,
  );
  expect(update().exitCode).toBe(0);
  expect(remote("diff", "--name-only", base, "main")).toBe("nix/git/pins.json");
  expect(remote("show", "main:nix/git/pins.json")).toBe("new pins");
  expect(readFileSync(join(home, "nix/git/private"), "utf8")).toBe("private\n");
});

test.each(["dirty", "branch", "ahead", "nix", "python", "concurrent", "pushurl", "hook", "rejected"])(
  "update-tools refuses publication when %s",
  (reason: string) => {
    const { home, git, remote, base, update } = publication();
    if (reason === "dirty") writeFileSync(join(home, "nix/git/pins.json"), "private");
    if (reason === "branch") git("switch", "-qc", "topic");
    if (reason === "ahead") git("commit", "--allow-empty", "-qm", "private");
    if (reason === "concurrent") stub(join(home, "scripts/python"), 'echo private >>"$HOME/nix/flake.nix"');
    if (reason === "pushurl") git("remote", "set-url", "--push", "origin", join(home, "other.git"));
    if (reason === "hook") stub(join(home, ".git/hooks/pre-commit"), "exit 1");
    if (reason === "rejected") stub(join(home, "remote.git/hooks/pre-receive"), "exit 1");
    const before = git("rev-parse", "HEAD");
    const result = update(reason);
    expect(remote("rev-parse", "main")).toBe(base);
    if (reason === "rejected") expect(git("rev-parse", "HEAD^")).toBe(before);
    else expect(git("rev-parse", "HEAD")).toBe(before);
    if (["nix", "python", "concurrent", "pushurl", "hook", "rejected"].includes(reason))
      expect(result.exitCode).not.toBe(0);
    else {
      expect(result.stderr.toString()).toContain("auto-publish skipped");
      expect(readFileSync(join(home, "snapshot-path"), "utf8")).toBe("\n");
    }
  },
);

test("unexpected snapshot changes are never published", () => {
  const { home, git, remote, base, update } = publication();
  stub(
    join(home, "scripts/python"),
    'echo private >>"$HOME/nix/flake.nix"; echo private >>"$(cat "$HOME/snapshot-path")/flake.nix"',
  );
  expect(update().exitCode).not.toBe(0);
  expect(remote("rev-parse", "main")).toBe(base);
  expect(git("rev-parse", "HEAD")).toBe(base);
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
    env: { HOME: home, PATH: `${bin}:${systemPath}`, OS: "Darwin" },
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
    env: { HOME: home, PATH: `${bin}:${systemPath}`, OS: "Darwin" },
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

test.each([
  ["https://github.com/oven-sh/bun/releases/tag/bun-v1.5.0", "", 0],
  ["https://github.com/oven-sh/bun/releases/tag/bun-v1.5.1", "", 9],
  ["https://example.org/bun-v1.5.0", "", 9],
  ["", "", 9],
  ["https://github.com/oven-sh/bun/releases/tag/bun-v1.5.0", "internal.example.org", 9],
])("Bun HTTPForbidden with latest %s and API domain %s exits %i", (redirect, domain, expected) => {
  const { home, bin, run } = sandbox();
  stub(
    join(home, ".bun/bin/bun"),
    `case $1 in
upgrade) echo HTTPForbidden >&2; exit 9 ;;
--version) echo 1.5.0 ;;
add) touch "$HOME/pi-done" ;;
esac`,
  );
  stub(join(bin, "curl"), '[[ $REDIRECT ]] || exit 22; echo "$REDIRECT"');
  const result = run("Linux", "none", [], { REDIRECT: redirect, GITHUB_API_DOMAIN: domain });
  expect(result.exitCode, result.stderr.toString()).toBe(expected);
  expect(result.stdout.toString().includes("verified public release tag")).toBe(expected === 0);
  expect(existsSync(join(home, "pi-done"))).toBe(true);
});

test("a failed Pi update sets the exit status even when Bun itself upgraded", () => {
  const { home, run } = sandbox();
  stub(join(home, ".bun/bin/bun"), '[ "$1" = upgrade ] || exit 7');
  expect(run("Linux", "none").exitCode).toBe(7);
});

test("refreshes Nix Sentry and gwscli skills but refuses to overwrite a linked gwscli skill", () => {
  const { home, bin, run } = sandbox();
  copyFileSync(join(import.meta.dir, "agent-tools"), join(home, "scripts/agent-tools"));
  stub(join(home, "scripts/playwright-setup"), "exit 0");
  stub(join(bin, "npx"), "exit 0");
  // A ~/.local/bin/plannotator or openhack install triggers an upstream update check.
  const tools = join(home, "tools");
  stub(join(tools, "plannotator"), "exit 0");
  stub(join(tools, "openhack"), "exit 0");
  stub(join(tools, "claude"), `if [[ $2 == list ]]; then echo '[]'; fi`);
  const ide = join(home, "Library/Caches/JetBrains/Example2026.3");
  mkdirSync(ide, { recursive: true });
  mkdirSync(join(home, "Library/Application Support/JetBrains/Example2026.3/plugins/ml-llm"), { recursive: true });
  const skills = join(home, ".agents/skills");
  mkdirSync(join(skills, "plannotator-review"), { recursive: true });
  writeFileSync(join(skills, "plannotator-review/SKILL.md"), "keep");
  const profile = join(home, ".local/state/nix/profiles/dotfiles/bin");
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
    PATH: `${bin}:${systemPath}`,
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
