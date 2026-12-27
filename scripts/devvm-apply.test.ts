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

const root = mkdtempSync(join(tmpdir(), "devvm-apply-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const apply = ["locked-deps", "devvm-apply"].map((file) => readFileSync(join(import.meta.dir, file), "utf8")).join("");

// Real Git repositories, with no network or package manager access.
function guest() {
  const home = realpathSync(mkdtempSync(join(root, "guest-")));
  const upstream = join(home, "upstream");
  const repo = join(home, "dotfiles");
  const profile = join(home, ".local/state/nix/profiles/dotfiles");
  const env = { HOME: home, PATH: `${home}:/usr/bin:/bin`, GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "file" };
  const git = (cwd: string, ...args: string[]) => {
    const r = Bun.spawnSync(["git", ...args], { cwd, env });
    expect(r.exitCode, r.stderr.toString()).toBe(0);
    return r.stdout.toString().trim();
  };
  const stub = (file: string, body: string) =>
    writeFileSync(join(home, file), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  for (const path of ["upstream/nix", "upstream/scripts", ".local/state/nix/profiles", "old/bin", "new/bin"]) {
    mkdirSync(join(home, path), { recursive: true });
  }
  stub("flock", "[[ $FAIL != busy ]]");
  stub("old/bin/zsh", "exit 0");
  stub("new/bin/zsh", "[[ $FAIL != zsh ]]");
  stub(
    "nix",
    `case "$2" in
  --out-link)
    [[ $FAIL != build ]] || exit 42
    [[ $FAIL != edit ]] || echo mine > "$HOME/dotfiles/nix/flake.lock"
    echo build >> "$HOME/jobs"
    ln -s "$HOME/new" "$3" ;;
  --profile)
    [[ $5 == "$HOME/new" ]] || exit 1
    echo activate >> "$HOME/jobs"
    ln -sfn "$5" "$3" ;;
  *) exit 1 ;;
esac`,
  );
  stub("bun", "[[ $2 == --frozen-lockfile ]] || exit 1; [[ $FAIL != deps ]]");
  stub("composer", '[[ $2 == install ]] || exit 1; echo deps >> "$HOME/jobs"');
  mkdirSync(join(upstream, "tools/php/laravel"), { recursive: true });
  for (const tool of ["php", "php/laravel"]) writeFileSync(join(upstream, "tools", tool, "composer.lock"), "{}");
  stub("upstream/scripts/playwright-mcp-linux", "exit 0");
  stub("upstream/scripts/playwright-setup", 'echo browser >> "$HOME/jobs"');
  stub(
    "upstream/scripts/link",
    `[[ $FAIL != link ]] || exit 1
if [[ -f agents/skill ]]; then ln -sfn "$PWD/agents/skill" "$HOME/skill"; fi`,
  );
  symlinkSync(join(home, "old"), profile);
  git(home, "config", "--global", "user.name", "Test");
  git(home, "config", "--global", "user.email", "test@example.invalid");
  git(upstream, "init", "-q", "-b", "main");
  const publish = (path: string, value: string) => {
    writeFileSync(join(upstream, path), value);
    git(upstream, "add", ".");
    git(upstream, "commit", "-qm", value);
    return git(upstream, "rev-parse", "HEAD");
  };
  publish("nix/flake.lock", "old");
  git(home, "clone", "-q", upstream, repo);
  const target = publish("nix/flake.lock", "new");
  const run = (fail = "", revision = target) =>
    Bun.spawnSync(["/bin/bash", "-c", 'exec bash /dev/fd/3 "$@" 3<&0 </dev/null', "_", "up", revision], {
      cwd: home,
      env: { ...env, FAIL: fail },
      stdin: Buffer.from(apply),
    });
  return { home, repo, profile, git, publish, target, run, stub, env };
}

test("a moving remote cannot select a newer commit; a retry and a docs-only release do not rebuild", () => {
  const { home, repo, profile, git, publish, target, run } = guest();
  const newer = publish("README.md", "documentation");
  const result = run();
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(git(repo, "rev-parse", "HEAD")).toBe(target);
  expect(realpathSync(profile)).toBe(join(home, "new"));
  expect(run().exitCode).toBe(0);
  expect(run("", newer).exitCode).toBe(0);
  expect(git(repo, "rev-parse", "HEAD")).toBe(newer);
  expect(git(repo, "status", "--porcelain")).toBe("");
  expect(readFileSync(join(home, "jobs"), "utf8")).toBe("build\ndeps\ndeps\nbrowser\nactivate\n");
  expect(run().exitCode).not.toBe(0);
  expect(git(repo, "rev-parse", "HEAD")).toBe(newer);
});

function updateGuest() {
  const fixture = guest();
  const { home, git, target, stub, env } = fixture;
  const host = join(home, "upstream");
  git(host, "update-ref", "refs/remotes/origin/main", target);
  writeFileSync(join(host, "scripts/devvm-apply"), apply);
  writeFileSync(join(host, "scripts/locked-deps"), "");
  const jq = Bun.which("jq");
  if (!jq) throw new Error("devvm requires jq");
  symlinkSync(jq, join(home, "jq"));
  stub("herdr", `echo '[]'`);
  stub(
    "orb",
    `if [[ $1 == list ]]; then
  echo '[{"name":"dev-base","state":"running","config":{"isolated":true,"isolate_network":true}}]'
  exit
fi
[[ $1 == run && $3 == dev-base && $4 == -p=false ]] || exit 1
shift 4
exec "$@"`,
  );
  stub("zsh", 'shift; exec /bin/bash -c "$@"');
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  stub(
    ".local/bin/omp",
    `[[ $* == update && $(command -v omp) == "$HOME/.local/bin/omp" ]] || exit 1
echo attempt >> "$HOME/updates"
[[ $FAIL != omp ]] || exit 42
echo current > "$HOME/version"`,
  );
  const update = (fail = "") =>
    Bun.spawnSync([join(import.meta.dir, "devvm"), "update"], {
      env: { ...env, DOTFILES_ROOT: host, FAIL: fail },
    });
  return { ...fixture, update };
}

test.each(["unstaged", "staged", "untracked"])("devvm update keeps %s edits and updates OMP", (kind: string) => {
  const { home, repo, profile, git, run, update } = updateGuest();
  const file = join(repo, kind === "untracked" ? "notes" : "nix/flake.lock");
  writeFileSync(file, "mine");
  if (kind === "staged") git(repo, "add", "nix/flake.lock");
  const head = git(repo, "rev-parse", "HEAD");
  const status = git(repo, "status", "--porcelain");
  expect(run().exitCode).not.toBe(0);
  expect(existsSync(join(home, "updates"))).toBe(false);

  const result = update();
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain("dotfiles sync stopped");
  expect(readFileSync(join(home, "version"), "utf8")).toBe("current\n");
  expect(git(repo, "rev-parse", "HEAD")).toBe(head);
  expect(git(repo, "status", "--porcelain")).toBe(status);
  expect(readFileSync(file, "utf8")).toBe("mine");
  expect(realpathSync(profile)).toBe(join(home, "old"));
  expect(existsSync(join(home, ".local/state/devvm/applied"))).toBe(false);
});

test("devvm update retries OMP independently of the published revision; up never upgrades it", () => {
  const { home, run, update } = updateGuest();
  expect(update("build").exitCode).not.toBe(0);
  expect(existsSync(join(home, "updates"))).toBe(false);
  const failed = update("omp");
  expect(failed.exitCode).not.toBe(0);
  expect(failed.stderr.toString()).toContain("retry devvm update");
  expect(existsSync(join(home, "version"))).toBe(false);
  expect(run().exitCode).toBe(0);
  expect(readFileSync(join(home, "updates"), "utf8")).toBe("attempt\n");
  const retry = update();
  expect(retry.exitCode, retry.stderr.toString()).toBe(0);
  expect(readFileSync(join(home, "version"), "utf8")).toBe("current\n");
  expect(readFileSync(join(home, "jobs"), "utf8")).toBe("build\ndeps\ndeps\nbrowser\nactivate\n");
  expect(update("omp").exitCode).not.toBe(0);
});

function pluginGuest() {
  const fixture = updateGuest();
  const { home, stub, publish, git } = fixture;
  const host = join(home, "upstream");
  mkdirSync(join(host, "omp"));
  const installer = readFileSync(new URL("./omp-plugins", import.meta.url));
  writeFileSync(join(host, "scripts/omp-plugins"), installer, { mode: 0o755 });
  const revision = publish("omp/plugins.txt", "@example/plugin 2.0.0\n");
  git(host, "update-ref", "refs/remotes/origin/main", revision);
  stub(
    ".local/bin/omp",
    `case "$*" in
  update) echo updated > "$HOME/version" ;;
  "plugin list --json")
    if [[ -f $HOME/plugin ]]; then
      jq -n --arg v "$(<"$HOME/plugin")" '{npm:[{name:"@example/plugin",version:$v}],marketplace:[]}'
    else
      echo '{"npm":[],"marketplace":[]}'
    fi ;;
  "plugin install @example/plugin@2.0.0"|"plugin install @example/plugin@2.0.0 --force")
    [[ $FAIL != install ]] || exit 42
    [[ ! -f $HOME/plugin || $4 == --force ]] || exit 1
    echo "\${3##*@}" > "$HOME/plugin" ;;
  *) exit 1 ;;
esac`,
  );
  return { ...fixture, revision, plugin: join(home, "plugin") };
}

test("up installs missing pins and repairs drift on an already applied release without updating OMP", () => {
  const { home, plugin, revision, run } = pluginGuest();
  expect(run("", revision).exitCode).toBe(0);
  expect(readFileSync(plugin, "utf8")).toBe("2.0.0\n");
  writeFileSync(plugin, "1.0.0");
  expect(run("", revision).exitCode).toBe(0);
  expect(readFileSync(plugin, "utf8")).toBe("2.0.0\n");
  const unchanged = run("install", revision);
  expect(unchanged.exitCode).toBe(0);
  expect(unchanged.stderr.toString()).not.toContain("plugin sync failed");
  expect(existsSync(join(home, "version"))).toBe(false);
});

test("up continues provisioning after a plugin failure and retries even on an unchanged release", () => {
  const { run, revision, plugin } = pluginGuest();
  for (let attempt = 0; attempt < 2; attempt++) {
    const failed = run("install", revision);
    expect(failed.exitCode).toBe(0);
    expect(failed.stderr.toString()).toContain("retry devvm up");
    expect(existsSync(plugin)).toBe(false);
  }
  expect(run("", revision).exitCode).toBe(0);
  expect(readFileSync(plugin, "utf8")).toBe("2.0.0\n");
});

test("update refuses a floating plugin version instead of installing an unpinned package", () => {
  const { home, git, update, publish, plugin } = pluginGuest();
  const revision = publish("omp/plugins.txt", "@example/plugin latest\n");
  git(join(home, "upstream"), "update-ref", "refs/remotes/origin/main", revision);
  const result = update();
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain("exact version");
  expect(existsSync(plugin)).toBe(false);
});

test("update reports a failed pin change and retries it without touching local edits", () => {
  const { home, repo, plugin, update } = pluginGuest();
  writeFileSync(plugin, "3.0.0");
  expect(update("install").exitCode).not.toBe(0);
  expect(readFileSync(plugin, "utf8")).toBe("3.0.0");
  expect(update().exitCode).toBe(0);
  expect(readFileSync(plugin, "utf8")).toBe("2.0.0\n");
  writeFileSync(join(repo, "omp/plugins.txt"), "@example/plugin 1.0.0\n");
  writeFileSync(plugin, "1.0.0");
  rmSync(join(home, "version"));
  expect(update().exitCode).not.toBe(0);
  expect(readFileSync(join(home, "version"), "utf8")).toBe("updated\n");
  expect(readFileSync(plugin, "utf8")).toBe("1.0.0");
});

function skillGuest() {
  const fixture = updateGuest();
  const { home, stub, publish, git } = fixture;
  const host = join(home, "upstream");
  for (const file of ["agent-tools", "devvm-skills"]) {
    writeFileSync(join(host, "scripts", file), readFileSync(join(import.meta.dir, file)), { mode: 0o755 });
  }
  stub(
    "upstream/scripts/skill-catalog",
    `[[ $DOTFILES_SKILL_CATALOG_REPORT_ONLY == 1 && $FAIL != catalog ]] || exit 1
jq -e . "$HOME/.agents/.skill-lock.json" >/dev/null || exit 1
cat "$HOME/.agents/skills/archify/SKILL.md" > "$HOME/reported"`,
  );
  const revision = publish("README.md", "skills release");
  git(host, "update-ref", "refs/remotes/origin/main", revision);
  const skills = join(home, ".agents/skills");
  mkdirSync(join(skills, "personal"), { recursive: true });
  writeFileSync(join(skills, "personal/SKILL.md"), "mine");
  const lock = join(home, ".agents/.skill-lock.json");
  writeFileSync(lock, JSON.stringify({ skills: { personal: { source: "other/repo" } } }));
  stub(
    "npx",
    `set -eu
[[ $1 == -y && $2 == skills@latest && $PWD == "$HOME" ]] || exit 2
dir=$HOME/.agents/skills
lock=$HOME/.agents/.skill-lock.json
case $3 in
  add)
    [[ $5 == -g && $6 == --skill && \${!#} == --yes ]] || exit 3
    name=$7
    if [[ $name == '*' ]]; then name=product-marketing; fi
    if [[ $name == prototype ]]; then [[ $8 == --agent && $9 == claude-code && \${10} == codex ]] || exit 4; fi
    mkdir -p "$dir/$name"
    echo installed > "$dir/$name/SKILL.md"
    jq --arg name "$name" --arg src "$4" '.skills[$name]={source:$src,sourceType:"github",sourceUrl:("https://github.com/"+$src+".git")}' "$lock" > "$lock.tmp"
    mv "$lock.tmp" "$lock" ;;
  update)
    [[ $4 == -g && $5 == -y ]] || exit 5
    shift 5
    if [[ $* == "--source coreyhaines31/marketingskills --discover" ]]; then
      mkdir -p "$dir/new-member"
      echo discovered > "$dir/new-member/SKILL.md"
    else
      [[ $FAIL != skills ]] || exit 42
      if (( $# == 0 )); then set -- personal; fi
      for name; do echo refreshed > "$dir/$name/SKILL.md"; done
    fi ;;
  *) exit 6 ;;
esac`,
  );
  return { ...fixture, revision, skills, lock };
}

test("up installs external skills and refreshes only the declared set before reporting drift", () => {
  const { run, home, repo, git, skills, revision } = skillGuest();
  const result = run("", revision);
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(readFileSync(join(home, "reported"), "utf8")).toBe("refreshed\n");
  expect(readFileSync(join(skills, "prototype/SKILL.md"), "utf8")).toBe("refreshed\n");
  expect(readFileSync(join(skills, "new-member/SKILL.md"), "utf8")).toBe("discovered\n");
  expect(readFileSync(join(skills, "personal/SKILL.md"), "utf8")).toBe("mine");
  expect(git(repo, "status", "--porcelain")).toBe("");
  expect(existsSync(join(home, "version"))).toBe(false);
});

test("skill failures warn on up, fail update, and retry on the same release without touching a dirty checkout", () => {
  const { run, update, repo, skills, revision } = skillGuest();
  const failed = run("skills", revision);
  expect(failed.exitCode).toBe(0);
  expect(failed.stderr.toString()).toContain("external skill sync failed");
  const file = join(skills, "archify/SKILL.md");
  expect(update("skills").exitCode).not.toBe(0);
  expect(readFileSync(file, "utf8")).toBe("installed\n");
  expect(update().exitCode).toBe(0);
  expect(readFileSync(file, "utf8")).toBe("refreshed\n");
  writeFileSync(file, "old");
  expect(run("", revision).exitCode).toBe(0);
  expect(readFileSync(file, "utf8")).toBe("refreshed\n");
  writeFileSync(file, "keep");
  writeFileSync(join(repo, "README.md"), "my edit");
  expect(update().exitCode).not.toBe(0);
  expect(readFileSync(file, "utf8")).toBe("keep");
});

test("up tolerates a broken skill lock or catalog while update reports the failure", () => {
  const { run, update, revision, lock, skills } = skillGuest();
  writeFileSync(lock, "{");
  const result = run("", revision);
  expect(result.exitCode).toBe(0);
  expect(result.stderr.toString()).toContain("repair ~/.agents/.skill-lock.json");
  expect(update().exitCode).not.toBe(0);
  expect(readFileSync(lock, "utf8")).toBe("{");
  expect(existsSync(join(skills, "archify"))).toBe(false);
  writeFileSync(lock, '{"skills":{}}');
  const catalog = run("catalog", revision);
  expect(catalog.exitCode).toBe(0);
  expect(catalog.stderr.toString()).toContain("external skill sync failed");
  expect(update("catalog").exitCode).not.toBe(0);
  expect(update().exitCode).toBe(0);
});

test("an untracked copy survives until the owner moves it aside and retries", () => {
  const { update, skills } = skillGuest();
  const path = join(skills, "archify/SKILL.md");
  mkdirSync(join(skills, "archify"));
  writeFileSync(path, "personal version");
  expect(update().exitCode).not.toBe(0);
  expect(readFileSync(path, "utf8")).toBe("personal version");
  rmSync(path);
  expect(update().exitCode).toBe(0);
  expect(readFileSync(path, "utf8")).toBe("refreshed\n");
});

test("a different skill source cannot receive a named VM update", () => {
  const { update, skills, lock } = skillGuest();
  mkdirSync(join(skills, "archify"));
  const file = join(skills, "archify/SKILL.md");
  writeFileSync(file, "personal version");
  const other = { source: "tt-a1i/archify", sourceType: "github", sourceUrl: "https://github.com/other/repo.git" };
  writeFileSync(lock, JSON.stringify({ skills: { archify: other } }));
  const result = update();
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain("unexpected skill source");
  expect(readFileSync(file, "utf8")).toBe("personal version");
});

test("an existing VM retries a failed Antigravity bootstrap before recording the new release", () => {
  const { home, run, publish, target } = guest();
  expect(run().exitCode).toBe(0);
  const script = join(home, "upstream/scripts/agy-linux");
  writeFileSync(script, "", { mode: 0o755 });
  const next = publish("scripts/agy-linux", '#!/bin/bash\n[[ $FAIL != agy ]] || exit 1\ntouch "$HOME/installed"');
  const marker = join(home, ".local/state/devvm/applied");
  expect(run("agy", next).exitCode).not.toBe(0);
  expect(readFileSync(marker, "utf8").split(" ")[0]).toBe(target);
  expect(run("", next).exitCode).toBe(0);
  expect(existsSync(join(home, "installed"))).toBe(true);
  expect(readFileSync(marker, "utf8").split(" ")[0]).toBe(next);
});

test("devvm up migrates Claude once; update retries on the same revision", () => {
  const { home, git, stub, publish, run, update } = updateGuest();
  expect(update().exitCode).toBe(0);
  stub(
    "upstream/scripts/claude-linux",
    `echo attempt >>"$HOME/claude-log"
[[ $FAIL != claude ]] || exit 1
touch "$HOME/.local/bin/claude"
chmod +x "$HOME/.local/bin/claude"`,
  );
  const next = publish("README.md", "Claude Code");
  git(join(home, "upstream"), "update-ref", "refs/remotes/origin/main", next);
  expect(run("claude", next).exitCode).not.toBe(0);
  expect(run("", next).exitCode).toBe(0);
  expect(run("claude", next).exitCode).toBe(0);
  expect(update("claude").exitCode).not.toBe(0);
  expect(readFileSync(join(home, "updates"), "utf8")).toBe("attempt\nattempt\n");
  expect(update().exitCode).toBe(0);
  expect(readFileSync(join(home, "claude-log"), "utf8")).toBe("attempt\n".repeat(4));
});

test("devvm update retries Grok after a failed download without marking the release applied", () => {
  const { home, git, stub, publish, target, update } = updateGuest();
  expect(update().exitCode).toBe(0);
  stub("upstream/scripts/grok-linux", '[[ $FAIL != grok ]] || exit 1\ntouch "$HOME/.local/bin/grok"');
  const next = publish("README.md", "Grok CLI");
  git(join(home, "upstream"), "update-ref", "refs/remotes/origin/main", next);
  const marker = join(home, ".local/state/devvm/applied");
  expect(update("grok").exitCode).not.toBe(0);
  expect(readFileSync(marker, "utf8").split(" ")[0]).toBe(target);
  expect(update().exitCode).toBe(0);
  expect(existsSync(join(home, ".local/bin/grok"))).toBe(true);
  expect(readFileSync(marker, "utf8").split(" ")[0]).toBe(next);
});

test("a Composer-only release installs locked dependencies without touching the Nix generation", () => {
  const { home, run, publish } = guest();
  expect(run().exitCode).toBe(0);
  const next = publish("tools/php/composer.lock", '{"packages":[]}');
  expect(run("", next).exitCode).toBe(0);
  expect(readFileSync(join(home, "jobs"), "utf8")).toBe("build\ndeps\ndeps\nbrowser\nactivate\ndeps\ndeps\n");
});

test("a failed link refresh after a successful release retries from the last completed commit", () => {
  const { home, repo, git, publish, run } = guest();
  expect(run().exitCode).toBe(0);
  mkdirSync(join(home, "upstream/agents"));
  const next = publish("agents/skill", "new skill");
  expect(run("link", next).exitCode).not.toBe(0);
  expect(git(repo, "rev-parse", "HEAD")).toBe(next);
  expect(existsSync(join(home, "skill"))).toBe(false);
  expect(run("", next).exitCode).toBe(0);
  expect(readFileSync(join(home, "skill"), "utf8")).toBe("new skill");
  expect(run("link", next).exitCode).toBe(0);
});

test("an older release without Linux MCP support preserves the installed browser launcher", () => {
  const { home, publish, run } = guest();
  const upstream = join(home, "upstream/scripts");
  rmSync(join(upstream, "playwright-mcp-linux"));
  const next = publish("scripts/playwright-setup", '#!/bin/bash\\necho chrome > "$HOME/launcher"\\n');
  writeFileSync(join(home, "launcher"), "chromium");
  expect(run("", next).exitCode).toBe(0);
  expect(readFileSync(join(home, "launcher"), "utf8")).toBe("chromium");
});

test.each(["dirty", "staged", "untracked", "branch", "diverged", "busy", "build", "zsh", "edit"])(
  "a %s guest keeps its checkout, edits and previous profile",
  (reason) => {
    const { home, repo, profile, git, run } = guest();
    const file = join(repo, reason === "untracked" ? "notes" : "nix/flake.lock");
    if (["dirty", "staged", "untracked"].includes(reason)) writeFileSync(file, "mine");
    if (reason === "staged") git(repo, "add", ".");
    if (reason === "branch") git(repo, "switch", "-qc", "topic");
    if (reason === "diverged") git(repo, "commit", "--allow-empty", "-qm", "local");
    const before = git(repo, "rev-parse", "HEAD");
    const status = git(repo, "status", "--porcelain");
    expect(run(reason).exitCode).not.toBe(0);
    expect(git(repo, "rev-parse", "HEAD")).toBe(before);
    if (reason !== "edit") expect(git(repo, "status", "--porcelain")).toBe(status);
    if (status || reason === "edit") expect(readFileSync(file, "utf8").trim()).toBe("mine");
    expect(realpathSync(profile)).toBe(join(home, "old"));
    expect(existsSync(join(home, ".local/state/devvm/applied"))).toBe(false);
  },
);

test("a failed install after fast-forward is retried before the new profile is activated", () => {
  const { home, repo, profile, git, target, run } = guest();
  expect(run("deps").exitCode).not.toBe(0);
  expect(git(repo, "rev-parse", "HEAD")).toBe(target);
  expect(realpathSync(profile)).toBe(join(home, "old"));
  expect(run().exitCode).toBe(0);
  expect(realpathSync(profile)).toBe(join(home, "new"));
  expect(readFileSync(join(home, "jobs"), "utf8")).toContain("deps\nbrowser\nactivate\n");
});
