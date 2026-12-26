#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, matchesGlob } from "node:path";
import { clients } from "./clients.mjs";
import { gateway, omp } from "./gateway.mjs";
import { routes } from "./inference.mjs";
import { configureModels } from "./models.mjs";
import { sandbox } from "./sandbox.mjs";
import { sessionRemote } from "./remote.mjs";

function skillFiles(git, client, ignored) {
  const agents = git(["rev-parse", "HEAD:agents"]).toString().trim();
  const { disabled, retired, hostOnly } = JSON.parse(git(["cat-file", "blob", `${agents}:skill-policy.json`]));
  const excluded = new Set([...disabled, ...retired]);
  for (const [host, names] of Object.entries(hostOnly)) {
    if (host === client) continue;
    for (const name of names) excluded.add(name);
  }
  const tree = git(["ls-tree", "-rz", `${agents}:skills`]).toString();
  const docs =
    /^100644 blob ([a-f0-9]+)\t(([a-z0-9-]+)\/(?:SKILL\.md|(?:references|templates|assets)\/(?:[\w-]+\/)*[\w-]+\.md))$/;
  const files = [];
  for (const entry of tree.split("\0")) {
    const match = docs.exec(entry);
    if (!match || excluded.has(match[3]) || ignored.some((pattern) => matchesGlob(match[3], pattern))) continue;
    files.push(match);
  }
  return files;
}

// Read committed blobs from the launcher's repo, never local notes, symlink targets or the session checkout.
function stageSkills(home, client, ignored = []) {
  const cwd = join(import.meta.dirname, "../..");
  const env = { PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  const git = (args, input) => execFileSync("/usr/bin/git", args, { cwd, env, input, maxBuffer: 8 * 1024 * 1024 });
  const files = skillFiles(git, client, ignored);
  const blobs = git(["cat-file", "--batch=%(objectsize)"], files.map(([, id]) => `${id}\n`).join(""));
  const skills = [];
  const dir = join(home, client === "claude" ? ".claude/skills" : ".agents/skills");
  let offset = 0;
  for (const [, , path, name] of files) {
    const newline = blobs.indexOf(10, offset);
    const size = Number(blobs.toString("ascii", offset, newline));
    offset = newline + 1;
    if (!Number.isSafeInteger(size) || size < 0 || blobs[offset + size] !== 10) throw new Error("Invalid skill blob");
    const dest = join(dir, path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, blobs.subarray(offset, offset + size), { flag: "wx" });
    offset += size + 1;
    if (path === `${name}/SKILL.md`) skills.push(dest);
  }
  return skills;
}

function configure(agent, { port, policy }) {
  const base = { api: "openai-completions", baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "SRT_INFERENCE_KEY" };
  const providers = configureModels(agent, policy, base);
  const modelRoles = policy?.modelRoles ?? {
    default: "local/trial",
    smol: "local/trial",
    task: "local/trial",
    slow: "local/trial",
  };
  const config = {
    commit: { enabled: true },
    modelRoles,
    retry: policy
      ? {
          enabled: true,
          modelFallback: true,
          fallbackOn: "usage-limit",
          rateLimitWalksChain: true,
          maxRetries: 1,
          fallbackChains: policy.fallbackChains,
        }
      : { enabled: false },
    providers: policy && { maxInFlightRequests: { srt: 2 } },
    task: policy && {
      maxRecursionDepth: 1,
      showResolvedModelBadge: true,
      agentModelOverrides: { scout: "@smol", reviewer: "@slow", "security-reviewer": "@slow" },
    },
    startup: { setupWizard: false },
    // No host spell-check service or background prediction requests in the sandbox.
    spelling: { typoDetection: false, autocomplete: "off" },
    composer: { predictions: false },
    updates: { enabled: false },
  };
  writeFileSync(join(agent, "models.yml"), JSON.stringify({ providers }));
  writeFileSync(join(agent, "config.yml"), JSON.stringify(config));
  return modelRoles.default.split(",")[0];
}

const command = basename(process.argv[1], ".mjs");

function parseArgs(args) {
  const client = command.replace(/-srt$/, "");
  if (!Object.hasOwn(routes, client)) {
    throw new Error("unknown sandbox launcher");
  }
  if (args.length === 0) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("interactive mode requires a terminal");
    return { client };
  }
  const json = args[0] === "--json";
  if (json) args.shift();
  if (args.length !== 1 || !args[0].trim() || args[0].startsWith("-")) {
    throw new Error(`usage: ${command} [[--json] 'prompt'] (disposable Git root only)`);
  }
  return { client, prompt: args[0], json };
}

function printOutput({ stdout, stderr }, key) {
  if (stdout) process.stdout.write(stdout.replaceAll(key, "[redacted]"));
  if (stderr) process.stderr.write(stderr.replaceAll(key, "[redacted]"));
}

export async function runTrial(root, bridge, options, makeCommands) {
  const box = sandbox(root, bridge.port, options.client);
  // The client can read .git/config. Reject embedded HTTP credentials without printing the URL.
  const { stdout } = await box.run([
    "/bin/bash",
    "-c",
    `git config --local --includes --name-only --get-regexp '^remote\\..+\\.(push)?url$' '^[Hh][Tt][Tt][Pp][Ss]?://[^/]*@' >/dev/null
case $? in
  1) ;;
  0) echo 'remove embedded credentials from Git remote URLs before starting' >&2; exit 1 ;;
  *) exit 2 ;;
esac
if git config --file .git/config --no-includes --get-all remote.origin.pushurl >/dev/null; then exit 0; fi
git config --file .git/config --no-includes -z --get-all remote.origin.url || test $? = 1`,
  ]);
  const close = await sessionRemote(root, stdout, makeCommands);
  try {
    return await launch(box, bridge, options);
  } finally {
    await close();
  }
}

function launch(box, bridge, options) {
  const { client = "omp", prompt, json } = options;
  const host = client === "antigravity" ? "omp" : client;
  const skills = stageSkills(box.home, host, bridge.policy?.ignoredSkills);
  if (Object.hasOwn(clients, client)) {
    return clients[client](box, `http://127.0.0.1:${bridge.port}`, bridge.key, { ...options, skills });
  }
  const { agent, run, extension } = box;
  const model = configure(agent, bridge);
  return run(
    [
      omp,
      "--offline",
      "--no-extensions",
      "--trusted-extension",
      extension,
      "--no-skills",
      ...skills.flatMap((path) => ["--skill", path]),
      "--no-rules",
      "--no-context-files",
      "--no-prewalk",
      "--no-lsp",
      "--tools",
      bridge.policy ? "read,edit,bash,eval,task,wait" : "read,edit,bash,eval",
      "--no-title",
      "--session-dir",
      join(agent, "sessions"),
      "--no-pty",
      "--model",
      model,
      ...(prompt ? ["--mode", json ? "json" : "text", "--max-time", "180s", "-p", prompt] : []),
    ],
    { SRT_INFERENCE_KEY: bridge.key },
    !prompt,
  );
}

async function main(args) {
  const options = parseArgs(args);
  // Keep the full daemon socket path below Darwin's sockaddr_un limit.
  const root = mkdtempSync("/private/tmp/omp-srt-");
  let bridge;
  try {
    bridge = await gateway(root, options.client);
    const result = await runTrial(root, bridge, options);
    printOutput(result, bridge.key);
  } catch (err) {
    if (bridge) printOutput(err, bridge.key);
    if (err.cmd) throw new Error(`sandbox command failed (${err.code ?? err.signal})`);
    throw err;
  } finally {
    bridge?.close();
    rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(`${command}: ${err.message}`);
    process.exitCode = 1;
  });
}
