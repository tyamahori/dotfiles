import { execFile } from "node:child_process";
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

export function sandbox(root, port, client = "omp") {
  const repo = checkout();
  const tools = toolchain(root, client);
  const home = join(root, "home");
  const daemon = join(root, "daemon");
  const tmp = join(home, "tmp");
  const agent = join(home, ".omp/agent");
  for (const dir of [daemon, tmp, agent]) mkdirSync(dir, { recursive: true });
  const paths = [{ path: repo, literal: true }, home, daemon];
  const bridge = client === "omp" || client === "antigravity" ? stageBridge(root) : undefined;
  const sockets = [daemon];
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
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Sandbox Trial",
    GIT_AUTHOR_EMAIL: "trial@example.invalid",
    GIT_COMMITTER_NAME: "Sandbox Trial",
    GIT_COMMITTER_EMAIL: "trial@example.invalid",
  };
  function run(args, extra = {}) {
    const child = ["/bin/bash", "-c", 'export TMPDIR="$HOME/tmp"; exec "$@" </dev/null', "srt", ...args];
    const options = { cwd: repo, env: { ...env, ...extra }, timeout: 195000, maxBuffer: 8 * 1024 * 1024 };
    return forwardSignals(execute(process.execPath, [runtime, "-s", settings, "--", ...child], options));
  }
  return { home, daemon, agent, run, extension: bridge && join(bridge, "python-bridge.mjs") };
}

// Wait for srt to shut its child down before the launcher removes the temporary home.
async function forwardSignals(result) {
  const stop = () => result.child.kill("SIGTERM");
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const output = await result;
    // srt 0.0.84 exits zero when its child receives SIGINT or SIGTERM, even during the remote check.
    if (result.child.killed) throw Object.assign(new Error("sandbox interrupted or timed out"), output);
    return output;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
