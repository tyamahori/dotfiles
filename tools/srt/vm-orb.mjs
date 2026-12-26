import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { refuse } from "./remote-common.mjs";

const execute = promisify(execFile);
const home = homedir();
const orb = join(home, ".orbstack/bin/orb");
const options = { cwd: "/", env: { HOME: home, PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" } };
const registry = join(home, ".local/state/srt-vms");
const guest = (id, user, cwd) => ["run", "-m", id, "-p=false", "-u", user, "-w", cwd];

async function run(args, signal, input) {
  const job = execute(orb, args, { ...options, signal, timeout: 300000, maxBuffer: 1024 * 1024 });
  job.child.stdin.on("error", (error) => {
    if (error.code !== "EPIPE") job.child.kill();
  });
  job.child.stdin.end(input);
  return (await job).stdout;
}

export function checkMachine(record, id) {
  const { config } = record;
  if (
    record.id !== id ||
    !/^[a-zA-Z0-9-]+$/.test(id) ||
    config.isolated !== true ||
    config.isolate_network !== true ||
    config.forward_ssh_agent !== false ||
    Object.keys(config).some((key) => /mount|share/i.test(key))
  )
    refuse("SRT VM identity or isolation changed");
  return record;
}

async function machine(name, signal) {
  const path = join(registry, name);
  const list = JSON.parse(await run(["list", "-f", "json"], signal));
  const found = list.find((item) => item.name === name);
  if (!found && !existsSync(path)) return;
  if (!found || !existsSync(path)) refuse("SRT VM registration mismatch; check the machine on the Mac");
  return checkMachine(found, readFileSync(path, "utf8").trim());
}

async function clone(name, signal) {
  const base = await machine("srt-base", signal);
  if (base?.state !== "stopped") refuse("set up and stop srt-base on the Mac first");
  await run(["clone", base.name, name], signal);
  const { record } = JSON.parse(await run(["info", "-f", "json", name], signal));
  checkMachine(record, record.id);
  writeFileSync(join(registry, name), `${record.id}\n`, { flag: "wx", mode: 0o600 });
  return record;
}

async function start(name, previous, signal) {
  let current = await machine(name, signal);
  if (current?.id !== previous?.id) refuse("SRT VM changed during approval");
  current ??= await clone(name, signal);
  if (current.state === "stopped") await run(["start", name], signal);
  const ready = await machine(name, signal);
  if (ready?.state !== "running" || ready.id !== current.id) refuse("SRT VM failed to start");
  return ready.id;
}

// Only installed code travels in argv. The approved file contents travel on stdin, never via a Mac mount.
const deploy = `set -euo pipefail
exec 2>&1
systemctl start docker
cd "$(mktemp -d /srv/srt/release-XXXXXXXX)"
node --input-type=module -e "$1"
chmod 755 .
shift
docker compose -p srt config --quiet
docker compose -p srt up --wait --wait-timeout 90 "$@" 2>&1 | tail -c 4096`;

async function compose(id, args, source, signal) {
  const prefix = guest(id, "root", "/");
  if (!source) return run([...prefix, "docker", "compose", "-p", "srt", ...args], signal);
  const reader = readFileSync(new URL("./vm-source.mjs", import.meta.url), "utf8");
  const code = `${reader}\nunpack(JSON.parse((await import('node:fs')).readFileSync(0, 'utf8')));`;
  const build = args.includes("--build") ? ["--build"] : [];
  try {
    await run([...prefix, "bash", "-c", deploy, "srt", code, ...build], signal, source);
  } catch (error) {
    // Only the bounded guest output, never the host command, paths or environment.
    const detail = error.stdout
      ?.slice(-4096)
      .replace(/\p{Cc}/gu, " ")
      .trim();
    if (detail) refuse(`docker compose up failed: ${detail}`);
    throw error;
  }
  return run([...prefix, "docker", "compose", "-p", "srt", "ps"], signal);
}

async function response(stream) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 12 * 1024 * 1024) refuse("browser response too large");
    chunks.push(chunk);
    if (chunk.includes(10)) return JSON.parse(Buffer.concat(chunks).toString());
  }
  refuse("SRT browser closed; open a new page");
}

function browser(id, port, session) {
  const code = readFileSync(new URL("./vm-browser.mjs", import.meta.url), "utf8");
  const args = [...guest(id, "srt-browser", "/opt/srt"), "node", "--input-type=module", "-e", code, "srt", port];
  const child = spawn(orb, args, { ...options, stdio: ["pipe", "pipe", "ignore"] });
  const closed = once(child, "close").catch(() => {});
  child.stdin.on("error", () => child.kill());
  const close = () => {
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 3000);
    closed.then(() => clearTimeout(timer));
  };
  session.addEventListener("abort", close, { once: true });
  closed.then(() => session.removeEventListener("abort", close));
  return async (commands, signal) => {
    if (child.exitCode !== null || child.stdin.destroyed) refuse("SRT browser closed; open a new page");
    const cancel = AbortSignal.any([signal, AbortSignal.timeout(25000)]);
    cancel.throwIfAborted();
    const kill = () => child.kill();
    cancel.addEventListener("abort", kill, { once: true });
    try {
      child.stdin.write(`${JSON.stringify(commands)}\n`);
      return await response(child.stdout);
    } catch (error) {
      child.kill();
      throw error;
    } finally {
      cancel.removeEventListener("abort", kill);
    }
  };
}

export const orbStack = { machine, start, compose, browser };
