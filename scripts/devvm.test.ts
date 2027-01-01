import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const devvm = join(import.meta.dir, "devvm");

function projectFixture(home: string) {
  const cwd = join(home, "example");
  mkdirSync(cwd);
  const env = { HOME: home, PATH: `${home}:${Bun.env.PATH}`, DOTFILES_ROOT: join(import.meta.dir, "..") };
  const run = (...args: string[]) => Bun.spawnSync(args, { cwd, env });
  const stub = (name: string, body: string) =>
    writeFileSync(join(home, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  expect(run("git", "init", "-q").exitCode).toBe(0);
  stub("herdr", `echo '[{"label":"example"}]'`);
  stub("docker", "exit 1");
  if (process.platform === "linux") stub("lockf", 'shift; exec flock -w "$@"');
  return { cwd, env, run, stub };
}

test("doctor never starts a stopped VM or reconnects a registered machine missing its socket", () => {
  const home = mkdtempSync(join(tmpdir(), "devvm-"));
  try {
    const { cwd, env, stub } = projectFixture(home);
    stub(
      "orb",
      `case "$1" in
  list) printf '[{"name":"example","state":"%s","config":{"isolated":true,"isolate_network":true}}]' "$STATE" ;;
  run) touch "$HOME/ran"; exit 1 ;;
  *) touch "$HOME/mutated"; exit 1 ;;
esac`,
    );
    stub(
      "herdr",
      `if [[ "$1 $2" == 'machine list' ]]; then echo '[{"label":"example"}]'; else touch "$HOME/reconnected"; fi`,
    );
    stub("curl", `echo '{"status":"UP"}'`);
    const doctor = (state: string, ...args: string[]) =>
      Bun.spawnSync([devvm, "doctor", ...args], { cwd, env: { ...env, STATE: state } });
    expect(doctor("running", "--fix").exitCode).toBe(2);
    expect(doctor("stopped").exitCode).toBe(1);
    expect(existsSync(join(home, "ran"))).toBe(false);
    const result = doctor("running");
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toContain("registered but API socket missing");
    expect(existsSync(join(home, "reconnected"))).toBe(false);
    expect(existsSync(join(home, "mutated"))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("doctor requires a single UP response on the Mac for projects only", () => {
  const home = mkdtempSync(join(tmpdir(), "devvm-"));
  try {
    const { cwd, env, stub } = projectFixture(home);
    env.DOTFILES_ROOT = cwd;
    mkdirSync(join(cwd, "scripts"));
    writeFileSync(join(cwd, "scripts/devvm-dashboard"), "[[ $1 == doctor && $2 == example ]]");
    writeFileSync(join(cwd, "scripts/devvm-doctor"), "");
    stub(
      "orb",
      `if [[ $1 == list ]]; then
  printf '[{"name":"%s","state":"running","config":{"isolated":true,"isolate_network":true}}]' "$VM"
fi`,
    );
    stub(
      "curl",
      `touch "$HOME/probed"
[[ \${!#} == https://sonarqube.local/api/system/status ]] || { echo '<html>308 Permanent Redirect</html>'; exit 0; }
echo "$RESPONSE"; exit "$CODE"`,
    );
    function doctor(response: string, code = 0, base = false) {
      return Bun.spawnSync([devvm, "doctor", ...(base ? ["--base"] : [])], {
        cwd,
        env: { ...env, RESPONSE: response, CODE: String(code), VM: base ? "dev-base" : "example" },
      });
    }
    expect(doctor("", 7, true).exitCode).toBe(0);
    expect(existsSync(join(home, "probed"))).toBe(false);
    const up = '{"status":"UP"}';
    const healthy = doctor(up);
    expect(healthy.exitCode).toBe(0);
    expect(healthy.stdout.toString()).toContain("OK SonarQube (Mac): UP");
    for (const response of ["", "private response", '{"status":"DOWN"}', `${up}\n${up}`]) {
      const result = doctor(response);
      expect(result.exitCode).toBe(1);
      expect(result.stdout.toString()).toContain("FAIL SonarQube (Mac)");
      expect(result.stdout.toString() + result.stderr.toString()).not.toContain("private response");
    }
    expect(doctor(up, 7).exitCode).toBe(1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("guest doctor checks Antigravity config on the template and login only in projects without exposing output", () => {
  const home = mkdtempSync(join(tmpdir(), "devvm-"));
  try {
    const { env, stub } = projectFixture(home);
    const plugin = join(home, ".gemini/config/plugins/dotfiles");
    mkdirSync(plugin, { recursive: true });
    for (const file of ["hooks.json", "mcp_config.json"]) {
      symlinkSync(join(import.meta.dir, "../antigravity/plugins/dotfiles", file), join(plugin, file));
    }
    stub("timeout", 'shift; case "$1" in agy) exec "$@" ;; *) exit 1 ;; esac');
    stub(
      "agy",
      `echo private-response
case "$*" in
  --version) exit 0 ;;
  "login --status")
    touch "$HOME/probed"
    [[ -z $SSH_CONNECTION ]] || exit 1
    exit "$STATUS" ;;
  *) exit 2 ;;
esac`,
    );
    const doctor = (name: string, status: string) =>
      Bun.spawnSync(["/bin/bash", join(import.meta.dir, "devvm-doctor")], {
        env: { ...env, DEVVM_NAME: name, STATUS: status, SSH_CONNECTION: "192.0.2.1 1234 192.0.2.2 22" },
      });
    const base = doctor("dev-base", "1");
    expect(base.stdout.toString()).toContain("OK agy executable");
    expect(base.stdout.toString()).toContain("OK Antigravity PreToolUse hook config");
    expect(base.stdout.toString()).toContain("OK Antigravity Playwright config");
    expect(existsSync(join(home, "probed"))).toBe(false);
    const project = doctor("example", "1");
    expect(project.stdout.toString()).toContain("FAIL Antigravity login");
    expect(project.stdout.toString() + project.stderr.toString()).not.toContain("private-response");
    expect(doctor("example", "0").stdout.toString()).toContain("OK Antigravity login");
    rmSync(join(plugin, "mcp_config.json"));
    expect(doctor("dev-base", "1").stdout.toString()).toContain("FAIL Antigravity Playwright config");
    symlinkSync(join(import.meta.dir, "../omp/mcp.json"), join(plugin, "mcp_config.json"));
    expect(doctor("dev-base", "1").stdout.toString()).toContain("FAIL Antigravity Playwright config");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("guest doctor skips Grok login on dev-base and requires an authenticated account on projects", () => {
  const home = mkdtempSync(join(tmpdir(), "devvm-"));
  try {
    const { env, stub } = projectFixture(home);
    stub("timeout", 'shift; [[ $1 == grok ]] && exec "$@"');
    stub(
      "grok",
      `case "$*" in
  --version) exit 0 ;;
  "whoami --format json")
    touch "$HOME/probed"
    echo private-response >&2
    echo "$RESPONSE"
    exit "$CODE" ;;
  *) exit 2 ;;
esac`,
    );
    const doctor = (name: string, response: string, code = 0) => {
      const result = Bun.spawnSync(["/bin/bash", join(import.meta.dir, "devvm-doctor")], {
        env: { ...env, DEVVM_NAME: name, RESPONSE: response, CODE: String(code) },
      });
      expect(result.stdout.toString() + result.stderr.toString()).not.toContain("private-response");
      return result.stdout.toString();
    };
    const yes = '{"isAuthenticated":true,"message":"private-response"}';
    const base = doctor("dev-base", yes);
    expect(base).toContain("OK grok executable");
    expect(existsSync(join(home, "probed"))).toBe(false);
    expect(doctor("example", yes)).toContain("OK Grok login");
    for (const response of ['{"isAuthenticated":false}', "{}", "invalid", `${yes}\n${yes}`]) {
      expect(doctor("example", response)).toContain("FAIL Grok login");
    }
    expect(doctor("example", yes, 1)).toContain("FAIL Grok login");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

function releaseFixture(home: string) {
  const project = projectFixture(home);
  const { cwd, run, env } = project;
  env.DOTFILES_ROOT = cwd;
  mkdirSync(join(cwd, "scripts"));
  mkdirSync(join(cwd, "herdr"));
  writeFileSync(join(cwd, "scripts/locked-deps"), "");
  writeFileSync(join(cwd, "scripts/devvm-apply"), "");
  symlinkSync(join(import.meta.dir, "devvm-dashboard"), join(cwd, "scripts/devvm-dashboard"));
  writeFileSync(join(cwd, "scripts/devvm-omp"), 'echo "$1 $2" >> "$HOME/gateway"');
  writeFileSync(join(cwd, "herdr/devvm.service"), "");
  const commit = ["git", "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty"];
  expect(run(...commit, "-qm", "published").exitCode).toBe(0);
  expect(run("git", "update-ref", "refs/remotes/origin/main", "HEAD").exitCode).toBe(0);
  const revision = run("git", "rev-parse", "HEAD").stdout.toString().trim();
  expect(run(...commit, "-qm", "unpublished").exitCode).toBe(0);
  return { ...project, revision };
}

test("update continues after a failure, never waking stopped or touching unrelated and non-isolated machines", () => {
  const home = mkdtempSync(join(tmpdir(), "devvm-"));
  try {
    const { run, stub, revision } = releaseFixture(home);
    const machines = ["dev-base", "asleep", "external", "unmanaged", "unsafe", "project"].map((name) => ({
      name,
      state: name === "asleep" ? "stopped" : "running",
      config: { isolated: true, isolate_network: name !== "unsafe" },
    }));
    const registrations = machines
      .slice(1)
      .filter(({ name }) => name !== "unmanaged")
      .map(({ name }) => ({
        label: name,
        target: name === "external" ? "remote" : `${name}@orb`,
      }));
    stub("herdr", `echo '${JSON.stringify(registrations)}'`);
    stub(
      "orb",
      `if [[ $1 == list ]]; then echo '${JSON.stringify(machines)}'; exit; fi
echo "$1 $3 \${!#}" >>"$HOME/actions"
[[ $3 != dev-base ]]`,
    );
    const actions = join(home, "actions");
    const skipped = run(devvm, "update", "--report-only");
    expect(skipped.exitCode).toBe(0);
    expect(skipped.stdout.toString()).toContain("project: skipped");
    expect(existsSync(actions)).toBe(false);
    const result = run(devvm, "update");
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("dev-base: FAILED");
    expect(result.stderr.toString()).toContain("retry devvm update");
    expect(result.stderr.toString()).toContain("unsafe: not running or not isolated");
    expect(result.stdout.toString()).toContain("asleep: stopped; deferred to devvm up");
    expect(result.stdout.toString()).toContain("project: OK");
    expect(readFileSync(actions, "utf8")).toBe(`run dev-base ${revision}\nrun project ${revision}\n`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("up applies the published revision after start and stops before provisioning on failure", () => {
  const home = mkdtempSync(join(tmpdir(), "devvm-"));
  try {
    const { run, stub, revision } = releaseFixture(home);
    expect(run("git", "remote", "add", "origin", "https://example.invalid/repo").exitCode).toBe(0);
    stub(
      "orb",
      `case "$1" in
  info) exit 0 ;;
  start) touch "$HOME/running" ;;
  config) echo 192.0.2.0/24 ;;
  list) [[ -f $HOME/running ]] && echo '[{"name":"example","state":"running","config":{"isolated":true,"isolate_network":true}}]' ;;
  run) case "$4" in
    sudo) exit 0 ;;
    curl) exit 28 ;;
    -p=false) echo "\${!#}" > "$HOME/attempt"; exit 1 ;;
    *) touch "$HOME/provisioned" ;;
  esac ;;
esac`,
    );
    const result = run(devvm, "up");
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.toString()).toContain("example: FAILED");
    expect(readFileSync(join(home, "attempt"), "utf8").trim()).toBe(revision);
    expect(existsSync(join(home, "provisioned"))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test.each(["isolated", "isolate_network"])("up refuses a VM without %s before provisioning", (flag: string) => {
  const home = mkdtempSync(join(tmpdir(), "devvm-"));
  try {
    const { run, stub } = releaseFixture(home);
    expect(run("git", "remote", "add", "origin", "https://example.invalid/repo").exitCode).toBe(0);
    const config = { isolated: true, isolate_network: true, [flag]: false };
    stub(
      "orb",
      `case "$1" in
  info|start) exit 0 ;;
  list) echo '[{"name":"example","state":"running","config":${JSON.stringify(config)}}]' ;;
  *) touch "$HOME/provisioned"; exit 1 ;;
esac`,
    );
    expect(run(devvm, "up").exitCode).toBe(1);
    expect(existsSync(join(home, "provisioned"))).toBe(false);
    expect(existsSync(join(home, "gateway"))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("up needs no SonarQube token; allow grants only explicit exceptions in both firewall chains", () => {
  const home = mkdtempSync(join(tmpdir(), "devvm-"));
  try {
    const { cwd, run, stub } = releaseFixture(home);
    expect(run("git", "remote", "add", "origin", "https://example.invalid/repo").exitCode).toBe(0);
    stub("sonar-quality-gate", `touch "$HOME/issued"; exit 1`);
    stub("gh", "exit 1");
    stub("getent", `[[ $2 == app.test ]] || exit 1; echo '192.0.2.5 STREAM app.test'`);
    stub("nft", "exit 0");
    stub("systemctl", "exit 0");
    // Run only the guest firewall script, unprivileged, with its config redirected into the fixture.
    stub(
      "orb",
      `case "$1" in
  info|start) exit 0 ;;
  stop) [[ $(tail -1 "$HOME/gateway") == 'down example' ]] ;;
  list) echo '[{"name":"example","state":"running","config":{"isolated":true,"isolate_network":true}}]' ;;
  config) echo 192.0.2.0/24 ;;
  run)
    shift 3
    case "$1" in
      sudo) shift; sed 's|/etc/nftables.conf|./nftables.conf|g' | "$@" ;;
      curl) exit 28 ;;
      gh|-p=false) exit 0 ;;
      bash) if [[ "$*" == *sonar-quality-gate* ]]; then touch "$HOME/token-access"; exit 1; fi ;;
      *) exit 1 ;;
    esac ;;
  *) exit 1 ;;
esac`,
    );
    const result = run(devvm, "up");
    expect(result.exitCode).toBe(0);
    expect(result.stderr.toString()).toContain("Dashboard unavailable");
    expect(result.stdout.toString()).not.toContain("https://dashboard.");
    expect(existsSync(join(home, "issued"))).toBe(false);
    expect(existsSync(join(home, "token-access"))).toBe(false);
    const firewall = join(cwd, "nftables.conf");
    expect(readFileSync(firewall, "utf8")).not.toMatch(/daddr .* accept/);
    expect(run("git", "config", "--local", "--add", "devvm.allow", "app.test").exitCode).toBe(0);
    expect(run(devvm, "allow").exitCode).toBe(0);
    const configured = readFileSync(firewall, "utf8");
    for (const chain of ["output", "forward"]) {
      const body = configured.split(`chain ${chain} {`)[1]?.split("\n  }")[0];
      expect(body).toContain("ip daddr { 192.0.2.5 } accept");
      expect(body).toContain("ip daddr { 192.0.2.0/24, 0.250.250.254 } drop");
    }
    expect(run(devvm, "down").exitCode).toBe(0);
    expect(readFileSync(join(home, "gateway"), "utf8")).toBe("up example\ndown example\n");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("up restores an opted-in Dashboard command without replacing a running session or a custom command", () => {
  const home = mkdtempSync(join(tmpdir(), "devvm-"));
  try {
    const { cwd, run, stub } = releaseFixture(home);
    expect(run("git", "remote", "add", "origin", "https://example.invalid/repo").exitCode).toBe(0);
    const presets = join(cwd, "tools/playwright/devvm.local");
    mkdirSync(presets, { recursive: true });
    symlinkSync(`${devvm}-browser`, join(cwd, "scripts/devvm-browser"));
    mkdirSync(join(home, "project/example"), { recursive: true });
    stub(
      "orb",
      `case "$1" in
  info|start) exit 0 ;;
  config) echo 192.0.2.0/24 ;;
  list) echo '[{"name":"example","state":"running","config":{"isolated":true,"isolate_network":true}}]' ;;
  run)
    shift 3
    case "$1" in
      curl) exit 28 ;;
      -p=false) if [[ $2 == bash && \${!#} == http:* ]]; then shift; exec "$@"; fi ;;
    esac ;;
  *) exit 1 ;;
esac`,
    );
    const command = join(home, ".local/bin/example-auto");
    const preset = join(presets, "example");
    expect(run(devvm, "up").exitCode).toBe(0);
    expect(existsSync(command)).toBe(false);
    for (const target of ["3000@other.invalid", "0", "65536"]) {
      writeFileSync(preset, `http://localhost:${target}/`);
      expect(run(devvm, "up").stderr.toString()).toContain("expected http://localhost:PORT/path");
      expect(existsSync(command)).toBe(false);
    }
    const url = "http://localhost:3000/start?x=1&y=2";
    writeFileSync(preset, `${url}\n`);
    expect(run(devvm, "up").exitCode).toBe(0);
    stub("playwright-cli", `[[ $1 == list ]] || exit 1; echo '{"servers":[{"title":"example-auto"}],"browsers":[]}'`);
    expect(run(command).exitCode).toBe(0);
    stub("node", "echo /bin/chromium");
    stub(
      "playwright-cli",
      `if [[ $1 == list ]]; then echo '{"servers":[],"browsers":[]}'; exit; fi
printf '%s\\n' "$@" "$PLAYWRIGHT_MCP_VIEWPORT_SIZE"`,
    );
    expect(run(command).stdout.toString().trim().split("\n")).toEqual([
      "-s=example-auto",
      "open",
      url,
      `--config=${home}/dotfiles/tools/playwright/devvm-cli.json`,
      "1080x720",
    ]);
    writeFileSync(command, "#!/bin/bash\necho custom\n");
    expect(run(devvm, "up").exitCode).toBe(0);
    expect(run(command).stdout.toString().trim()).toBe("custom");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Dashboard cleanup leaves manual relays alone, respects cancellation and targets the owned ID", () => {
  const home = mkdtempSync(join(tmpdir(), "devvm-"));
  try {
    const { cwd, env, run, stub } = projectFixture(home);
    stub("orb", `echo "$*" >>"$HOME/actions"`);
    stub(
      "docker",
      `shift 2
case $1 in
  ps) echo "relay-id $OWNER" ;;
  *) echo "$*" >>"$HOME/actions" ;;
esac`,
    );
    const actions = join(home, "actions");
    expect(run(devvm, "down").exitCode).toBe(0);
    expect(readFileSync(actions, "utf8")).toBe("stop example\n");
    const remove = (answer: string) =>
      Bun.spawnSync([devvm, "rm"], { cwd, env: { ...env, OWNER: "example" }, stdin: Buffer.from(answer) });
    expect(remove("n\n").exitCode).not.toBe(0);
    expect(readFileSync(actions, "utf8")).toBe("stop example\n");
    expect(remove("y\n").exitCode).toBe(0);
    expect(readFileSync(actions, "utf8")).toBe("stop example\nrm -f relay-id\ndelete -f example\n");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("doctor reports a missing Dashboard without creating a tunnel or starting a container", () => {
  const home = mkdtempSync(join(tmpdir(), "devvm-"));
  try {
    const { run, stub } = projectFixture(home);
    stub(
      "orb",
      `case "$1 $3" in
  "list json") echo '[{"name":"example","state":"running","config":{"isolated":true,"isolate_network":true}}]' ;;
  "config network.https") echo true ;;
  "config network.expose_domains_to_lan") echo false ;;
esac`,
    );
    stub("curl", `echo '{"status":"UP"}'`);
    stub("docker", 'if [[ $3 != ps ]]; then touch "$HOME/mutated"; fi');
    stub("ssh", 'touch "$HOME/mutated"');
    const result = run(devvm, "doctor");
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toContain("FAIL Dashboard");
    expect(existsSync(join(home, "mutated"))).toBe(false);
    expect(existsSync(join(home, ".cache/devvm"))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("snapshots stay in their project; piped confirmation cannot replace a VM disk", () => {
  const home = mkdtempSync(join(tmpdir(), "devvm-"));
  try {
    writeFileSync(
      join(home, "orb"),
      `#!/bin/bash
case "$1 $2" in
  'snapshot create') echo "$4" >> "$HOME/$3.snapshots" ;;
  'snapshot list') if [[ -f $HOME/$3.snapshots ]]; then cat "$HOME/$3.snapshots"; fi ;;
  'snapshot restore') touch "$HOME/replaced" ;;
  *) exit 1 ;;
esac\n`,
      { mode: 0o755 },
    );
    function project(dir: string) {
      const cwd = join(home, dir);
      mkdirSync(cwd);
      const env = { HOME: home, PATH: `${home}:/usr/bin:/bin` };
      expect(Bun.spawnSync(["git", "init", "-q"], { cwd, env }).exitCode).toBe(0);
      return (...args: string[]) => Bun.spawnSync([devvm, ...args], { cwd, env, stdin: Buffer.from("yes\n") });
    }
    const app = project("My_App");
    expect(app("snapshot", "before-upgrade").exitCode).toBe(0);
    expect(app("snapshots").stdout.toString()).toBe("before-upgrade\n");
    expect(project("other")("snapshots").stdout.toString()).toBe("");
    expect(project("dev-base")("snapshot", "bad").exitCode).not.toBe(0);
    expect(app("snapshot").exitCode).toBe(2);
    expect(app("restore", "--force").exitCode).toBe(2);
    expect(app("restore", "before-upgrade", "--force").exitCode).toBe(2);
    expect(app("restore", "before-upgrade").exitCode).not.toBe(0);
    expect(existsSync(join(home, "replaced"))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// `orb stop "$(vm_name "$(repo_root)")"` kept going after repo_root failed: the failure
// stayed inside the nested substitution and the commands ran with an empty VM name.
test("down and rm stop outside a Git repository instead of acting on an empty VM name", () => {
  const home = mkdtempSync(join(tmpdir(), "devvm-"));
  try {
    for (const tool of ["orb", "herdr"]) {
      writeFileSync(join(home, tool), `#!/bin/bash\necho "${tool} $*" >> "$HOME/calls"\n`, { mode: 0o755 });
    }
    const env = { HOME: home, PATH: `${home}:/usr/bin:/bin`, GIT_CEILING_DIRECTORIES: tmpdir() };
    for (const command of ["down", "rm"]) {
      const r = Bun.spawnSync([devvm, command], { cwd: home, env, stdin: Buffer.from("y\n") });
      expect({ command, failed: r.exitCode !== 0, stderr: r.stderr.toString() }).toEqual({
        command,
        failed: true,
        stderr: "devvm: run inside the project's Git repository\n",
      });
    }
    expect(existsSync(join(home, "calls"))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
