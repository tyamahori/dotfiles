// One Mac broker owns refreshes. Each live VM gets its own disposable gateway,
// client grant and SSH connection. The control socket never leaves the Mac.
import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { cloudModels } from "./devvm-omp-models.ts";

const socket = join(process.cwd(), "control.sock");
const routing = join(import.meta.dir, "../omp/config.yml");
const guest = readFileSync(join(import.meta.dir, "devvm-omp-guest"), "utf8");
const env = { PATH: process.env.PATH, SHELL: "/bin/sh", HOME: homedir() };
const projects = new Map<string, Project>();
type Service = { child: ChildProcess; dir: string; address: string; url: string; ready(): Promise<void> };
let broker: Service | undefined;

function isolated(name: string) {
  const result = Bun.spawnSync(["orb", "list", "-f", "json"], { timeout: 5000, stderr: "ignore" });
  if (result.exitCode !== 0) return false;
  return JSON.parse(result.stdout.toString()).some(
    (vm: { name: string; state: string; config: { isolated: boolean; isolate_network: boolean } }) =>
      vm.name === name && vm.state === "running" && vm.config.isolated === true && vm.config.isolate_network === true,
  );
}

function serveOmp(kind: "broker" | "gateway", dir: string, options: string[], extra: Record<string, string>) {
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const address = `127.0.0.1:${listener.port}`;
  listener.stop();
  const child = spawn("omp", [`auth-${kind}`, "serve", `--bind=${address}`, "--no-extensions", ...options], {
    cwd: dir,
    env: { ...env, HOME: dir, ...extra },
    stdio: "ignore",
  });
  const url = `http://${address}`;
  const ready = async () => {
    const path = kind === "broker" ? "/v1/healthz" : "/healthz";
    for (let i = 0; i < 80 && child.exitCode === null; i++) {
      const res = await fetch(url + path, { signal: AbortSignal.timeout(500) }).catch(() => null);
      if (res?.ok) return;
      await delay(100);
    }
    throw Error(kind);
  };
  return { child, address, url, ready, dir };
}

function getBroker() {
  if (broker) return broker;
  const dir = mkdtempSync(join(process.cwd(), "broker-"));
  const instance = serveOmp("broker", dir, [], { PI_CODING_AGENT_DIR: join(env.HOME, ".omp/agent") });
  broker = instance;
  instance.child.once("exit", () => {
    if (broker === instance) {
      broker = undefined;
      for (const project of projects.values()) project.close();
    }
    rmSync(instance.dir, { recursive: true, force: true });
  });
  return instance;
}

async function line(lines: AsyncIterator<string>) {
  const result = await Promise.race([lines.next(), delay(12000, undefined, { ref: false })]);
  if (!result || result.done) throw Error("connection closed");
  return result.value;
}

function tunnel(name: string, dir: string, host: string, address: string) {
  const match = /^([a-z_][a-z0-9_-]{0,31}) (AAAA[A-Za-z0-9+/=]{60,72})$/.exec(host);
  if (!match) throw Error("host key");
  writeFileSync(join(dir, "known_hosts"), `devvm ssh-ed25519 ${match[2]}\n`);
  const proxy = `orb run -m ${name} -p=false /bin/bash -c 'exec "$HOME/.local/state/nix/profiles/dotfiles/bin/devvm-nc" 127.0.0.1 41875'`;
  const options = [
    "BatchMode=yes",
    "ForwardAgent=no",
    "IdentityAgent=none",
    "IdentitiesOnly=yes",
    "StrictHostKeyChecking=yes",
    "UserKnownHostsFile=known_hosts",
    "GlobalKnownHostsFile=/dev/null",
    "HostKeyAlias=devvm",
    "ExitOnForwardFailure=yes",
    "ConnectTimeout=5",
    "ServerAliveInterval=15",
    "ServerAliveCountMax=2",
    `ProxyCommand=${proxy}`,
    "PermitLocalCommand=yes",
    "LocalCommand=echo connected",
  ];
  return spawn(
    "/usr/bin/ssh",
    [
      "-F",
      "/dev/null",
      "-NT",
      "-i",
      "key",
      ...options.flatMap((o) => ["-o", o]),
      "-R",
      `127.0.0.1:41876:${address}`,
      "-l",
      match[1],
      "-p",
      "41875",
      "devvm",
    ],
    { cwd: dir, env, stdio: ["ignore", "pipe", "ignore"] },
  );
}

// OMP client grants cannot read /v1/usage. Send only the allowlisted meters,
// never identities, unrelated providers or the credential-bearing broker API.
type Snapshot = { gateway: string; grok: string };
let nextSnapshot = Date.now() + 120000;
async function snapshot() {
  const proc = Bun.spawn(["omp", "usage", "--no-extensions", "--json"], {
    env,
    timeout: 15000,
    stdout: "pipe",
    stderr: "ignore",
    stdin: "ignore",
  });
  const result = Bun.spawn(["jq", "-ec", "--argjson", "grok", "true", "-f", join(import.meta.dir, "devvm-usage.jq")], {
    stdin: proc.stdout,
    stderr: "ignore",
    stdout: "pipe",
    timeout: 16000,
  });
  const data = await new Response(result.stdout).text();
  const reports = (await result.exited) === 0 && (await proc.exited) === 0 ? JSON.parse(data) : [];
  // OMP can reuse a cached report. Refresh at its five-minute boundary
  // instead of waiting for the next two-minute tick with expired quotas.
  const gateway = [];
  const grok = [];
  for (const report of reports) {
    nextSnapshot = Math.min(nextSnapshot, report.fetchedAt + 300000);
    (report.provider === "xai-oauth" ? grok : gateway).push(report);
  }
  return { gateway: JSON.stringify(gateway), grok: JSON.stringify(grok) };
}

class Project {
  readonly dir = mkdtempSync(join(process.cwd(), "vm-"));
  readonly children: ChildProcess[] = [];
  stage = "cloud model list in omp/config.yml";
  channel?: ChildProcess;
  lines?: AsyncIterator<string>;

  constructor(readonly name: string) {}

  watch(child: ChildProcess) {
    this.children.push(child);
    child.once("exit", () => this.close());
    child.once("error", () => this.close());
  }

  close() {
    if (projects.get(this.name) !== this) return;
    projects.delete(this.name);
    this.channel?.stdin?.end();
    for (const child of this.children) {
      if (child !== this.channel && child.exitCode === null) child.kill();
    }
    rmSync(this.dir, { recursive: true, force: true });
  }

  async send(data: string) {
    if (!this.lines || !this.channel?.stdin || projects.get(this.name) !== this) throw Error("closed");
    this.channel.stdin.write(data);
    return line(this.lines);
  }

  usageOnly = false;
  shareGrok = false;

  async synchronize({ gateway, grok }: Snapshot) {
    // Two compact JSON fields; never send other pools to a local-login VM.
    const usage = this.usageOnly ? "[]" : gateway;
    const weekly = this.shareGrok ? grok : "[]";
    const status = await this.send(`${usage}\t${weekly}\n`);
    if (status === "custom" || status === "local-login") {
      this.close();
      return `keeping VM settings (${status})`;
    }
    if (status !== "synced") throw Error("sync");
    if (this.usageOnly) return "keeping VM settings (local-login); Grok usage only";
    return usage === "[]" ? "connected; usage unavailable" : "connected";
  }

  async connect() {
    const models = cloudModels(readFileSync(routing, "utf8"));
    this.shareGrok = models.some((model) => model.startsWith("xai-oauth/"));
    this.stage = "VM profile or SSH listener";
    const gen = Bun.spawnSync(["/usr/bin/ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", "key"], { cwd: this.dir });
    if (gen.exitCode !== 0) throw Error("keygen");
    const channel = spawn("orb", ["run", "-m", this.name, "-p=false", "/bin/bash", "-c", guest], {
      env,
      stdio: ["pipe", "pipe", "ignore"],
    });
    this.channel = channel;
    this.watch(channel);
    channel.stdin.on("error", () => this.close());
    this.lines = createInterface({ input: channel.stdout })[Symbol.asyncIterator]();
    const host = await this.send(readFileSync(join(this.dir, "key.pub"), "utf8"));
    if (["custom", "local-login"].includes(host)) return host;
    if (host === "usage-only") {
      if (!this.shareGrok) return "local-login";
      this.usageOnly = true;
      return "connected";
    }
    this.stage = "Mac broker";
    const upstream = getBroker();
    await upstream.ready();
    this.stage = "Mac gateway";
    const key = randomBytes(32).toString("hex");
    const tokenSha256 = createHash("sha256").update(key).digest("hex");
    mkdirSync(join(this.dir, ".omp"));
    symlinkSync(join(upstream.dir, ".omp/auth-broker.token"), join(this.dir, ".omp/auth-broker.token"));
    writeFileSync(join(this.dir, "clients.json"), JSON.stringify({ [this.name]: { tokenSha256, models } }));
    const gateway = serveOmp("gateway", this.dir, ["--clients=clients.json"], { OMP_AUTH_BROKER_URL: upstream.url });
    this.watch(gateway.child);
    await gateway.ready();
    if (projects.get(this.name) !== this || !isolated(this.name)) throw Error("isolation");
    this.stage = "SSH forward";
    const ssh = tunnel(this.name, this.dir, host, gateway.address);
    this.watch(ssh);
    const signal = createInterface({ input: ssh.stdout })[Symbol.asyncIterator]();
    if ((await line(signal)) !== "connected") throw Error("forward");
    this.stage = "model catalog";
    const catalog = await this.send(`${key}\n`);
    if (catalog === "local-login") return catalog;
    if (catalog !== "ready") throw Error("catalog");
    this.stage = "usage sync";
    return "connected";
  }
}

async function request(action: string, name: string) {
  const current = projects.get(name);
  if (action === "down") {
    current?.close();
    return "stopped";
  }
  if (!isolated(name)) {
    current?.close();
    throw Error("isolation");
  }
  const project = current ?? new Project(name);
  projects.set(name, project);
  try {
    if (!current) {
      const status = await project.connect();
      if (status !== "connected") {
        project.close();
        return `keeping VM settings (${status})`;
      }
    }
    return await project.synchronize(await snapshot());
  } catch {
    project.close();
    return new Response(`devvm: failed at ${project.stage}`, { status: 503 });
  }
}

function supervise() {
  let busy = false;
  const server = Bun.serve({
    unix: socket,
    idleTimeout: 60,
    async fetch(req) {
      const route = /^\/(up|down)\/([a-z0-9][a-z0-9-]*)$/.exec(new URL(req.url).pathname);
      if (!route || route[2] === "dev-base" || req.method !== "POST" || busy)
        return new Response(null, { status: 409 });
      busy = true;
      try {
        const result = await request(route[1], route[2]);
        return result instanceof Response ? result : new Response(result);
      } catch {
        return new Response(null, { status: 503 });
      } finally {
        busy = false;
      }
    },
  });
  function shutdown() {
    clearInterval(timer);
    void server.stop();
    for (const project of projects.values()) project.close();
    broker?.child.kill("SIGTERM"); // allow any in-flight OAuth refresh to finish
  }
  const timer = setInterval(async () => {
    if (busy) return;
    if (!projects.size) return shutdown();
    if (Date.now() < nextSnapshot) return;
    nextSnapshot = Date.now() + 120000;
    const clients = [...projects.values()];
    for (const project of clients) {
      if (!isolated(project.name)) project.close();
    }
    if (!projects.size) return;
    const data = await snapshot();
    for (const project of clients) {
      if (busy) break;
      if (projects.get(project.name) === project) await project.synchronize(data).catch(() => project.close());
    }
  }, 5000);
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

async function startWorker() {
  rmSync(socket, { force: true });
  const worker = spawn(process.execPath, ["run", "--no-install", import.meta.path, "serve"], {
    detached: true,
    stdio: "ignore",
    env,
  });
  worker.unref();
  for (let i = 0; i < 50 && !existsSync(socket); i++) await delay(50);
}

function refused(error: unknown) {
  return (
    error instanceof Error &&
    "code" in error &&
    ["ENOENT", "ECONNREFUSED", "ConnectionRefused"].includes(String(error.code))
  );
}

async function client(action: string, name: string) {
  const url = `http://localhost/${action}/${name}`;
  const send = () => fetch(url, { unix: socket, method: "POST", signal: AbortSignal.timeout(55000) });
  let response: Response;
  if (!existsSync(socket)) {
    if (action === "down") return;
    await startWorker();
  }
  try {
    response = await send();
  } catch (error) {
    if (!refused(error)) throw error;
    if (action === "down") return;
    await startWorker();
    response = await send();
  }
  if (!response.ok) {
    console.error(await response.text());
    throw Error("service");
  }
  if (action === "up") console.log(`devvm: OMP Gateway: ${await response.text()}`);
}

if (process.argv[2] === "serve") supervise();
else
  await client(process.argv[2], process.argv[3]).catch(() => {
    process.exitCode = 1;
  });
