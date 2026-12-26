import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { toolchain } from "./toolchain.mjs";

const execute = promisify(execFile);
const runtime = join(import.meta.dirname, "node_modules/@anthropic-ai/sandbox-runtime/dist/cli.js");

function stageBridge(root) {
  const dir = join(root, "bridge");
  mkdirSync(dir);
  copyFileSync(join(import.meta.dirname, "python-bridge.mjs"), join(dir, "python-bridge.mjs"));
  copyFileSync(join(import.meta.dirname, "python-client.py"), join(dir, "sitecustomize.py"));
  return dir;
}

function checkout() {
  const repo = realpathSync(".");
  if (process.platform !== "darwin" || !existsSync("/usr/bin/sandbox-exec")) throw new Error("macOS required");
  const homePath = realpathSync(homedir());
  if (
    !lstatSync(".git", { throwIfNoEntry: false })?.isDirectory() ||
    repo === homePath ||
    homePath.startsWith(`${repo}/`) ||
    repo === "/"
  ) {
    throw new Error("run in a disposable Git root, not a linked worktree or home directory");
  }
  return repo;
}

function stageHome(home, daemon, tmp, agent) {
  for (const dir of [daemon, tmp, agent]) mkdirSync(dir, { recursive: true });
  // macOS path_helper puts /usr/bin/git before the session gateway in login shells.
  for (const file of [".bash_profile", ".zprofile", ".profile"]) {
    writeFileSync(join(home, file), 'export PATH="${SRT_REMOTE_SOCKET%/*}:$PATH"\n', { flag: "wx", mode: 0o600 });
  }
}

export function sandbox(root, port, client = "omp") {
  const repo = checkout();
  const tools = toolchain(root, client);
  const home = join(root, "home");
  const daemon = join(root, "daemon");
  const tmp = join(home, "tmp");
  const agent = join(home, ".omp/agent");
  stageHome(home, daemon, tmp, agent);
  const paths = [{ path: repo, literal: true }, home, daemon];
  const bridge = client === "omp" || client === "antigravity" ? stageBridge(root) : undefined;
  const remote = join(root, "bin/remote.sock");
  const sockets = [daemon, remote];
  if (client === "grok") sockets.push(join(home, ".grok/agent-host"));
  const policy = {
    filesystem: {
      denyRead: ["/Users", "/Volumes", "/private/var/folders", "/private/var/root", "/private/tmp", "/private/var/tmp"],
      allowRead: [...paths, ...tools.read, ...(bridge ? [bridge] : [])],
      allowWrite: paths,
      denyWrite: ["/tmp/claude"],
    },
    network: { allowedDomains: [], deniedDomains: ["*"], allowLocalPorts: [port], allowUnixSockets: sockets },
  };
  // PHPStan enables OPcache for CLI; keep its lock out of the host's /tmp.
  const phpIni = join(root, "bin/php.ini");
  writeFileSync(phpIni, `opcache.lockfile_path="${tmp}"\n`, { flag: "wx" });
  const settings = join(root, "policy.json");
  writeFileSync(settings, JSON.stringify(policy), { flag: "wx", mode: 0o400 });
  const env = {
    HOME: home,
    TMPDIR: tmp,
    SHELL: "/bin/bash",
    LANG: "en_US.UTF-8",
    PATH: tools.path,
    PHPRC: phpIni,
    PHP_CHECK_SERIAL: "1",
    PI_CODING_AGENT_DIR: agent,
    OMP_DAEMON_DIR: daemon,
    PYTHONPATH: bridge,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(home, "session.gitconfig"),
    SRT_CHECKOUT: repo,
    SRT_APP_PORT: process.env.SRT_APP_PORT,
    SRT_REMOTE_SOCKET: remote,
    SRT_REAL_GIT: tools.git,
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: "",
    GIT_AUTHOR_NAME: "Sandbox Trial",
    GIT_AUTHOR_EMAIL: "trial@example.invalid",
    GIT_COMMITTER_NAME: "Sandbox Trial",
    GIT_COMMITTER_EMAIL: "trial@example.invalid",
  };
  function run(args, extra = {}, interactive = false) {
    const script = 'export TMPDIR="$HOME/tmp"; exec "$@"' + (interactive ? "" : " </dev/null");
    const argv = [runtime, "-s", settings, "--", "/bin/bash", "-c", script, "srt", ...args];
    const options = { cwd: repo, env: { ...env, ...extra } };
    if (interactive) return runInteractive(argv, options);
    const result = execute(process.execPath, argv, { ...options, timeout: 195000, maxBuffer: 8 * 1024 * 1024 });
    return forwardSignals(result.child, result);
  }
  return { home, daemon, agent, run, extension: bridge && join(bridge, "python-bridge.mjs") };
}

function runInteractive(argv, options) {
  options.env.TERM = process.env.TERM || "xterm-256color";
  const preload = new URL("./terminal.mjs", import.meta.url).href;
  const child = spawn(process.execPath, ["--import", preload, ...argv], { ...options, stdio: "inherit" });
  return forwardSignals(child, terminalExit(child));
}

async function terminalExit(child) {
  const [code, signal] = await once(child, "close");
  if (code !== 0) throw new Error(`sandbox command failed (${code ?? signal})`);
  return {};
}

// Wait for srt to shut its child down before the launcher removes the temporary home.
async function forwardSignals(child, result) {
  const stop = () => child.kill("SIGTERM");
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const output = await result;
    // srt 0.0.84 exits zero when its child receives SIGINT or SIGTERM.
    if (child.killed) throw Object.assign(new Error("sandbox interrupted or timed out"), output);
    return output;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
