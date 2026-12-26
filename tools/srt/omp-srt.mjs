#!/usr/bin/env node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { clients } from "./clients.mjs";
import { gateway, omp } from "./gateway.mjs";
import { sandbox } from "./sandbox.mjs";

function configure(agent, port) {
  const model = "local/trial";
  const provider = {
    api: "openai-completions",
    baseUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: "SRT_INFERENCE_KEY",
    models: [{ id: "trial", name: "trial", reasoning: false, input: ["text"], contextWindow: 100000, maxTokens: 4096 }],
  };
  const config = {
    commit: { enabled: true },
    modelRoles: { default: model, smol: model, task: model, slow: model },
    retry: { enabled: false },
    updates: { enabled: false },
  };
  writeFileSync(join(agent, "models.yml"), JSON.stringify({ providers: { local: provider } }));
  writeFileSync(join(agent, "config.yml"), JSON.stringify(config));
  return model;
}

const command = basename(process.argv[1], ".mjs");

function parseArgs(args) {
  const client = command.replace(/-srt$/, "");
  if (client !== "omp" && client !== "antigravity" && !Object.hasOwn(clients, client)) {
    throw new Error("unknown sandbox launcher");
  }
  const json = args[0] === "--json";
  if (json) args.shift();
  if (args.length !== 1 || !args[0].trim() || args[0].startsWith("-")) {
    throw new Error(`usage: ${command} [--json] 'prompt' (disposable Git root only)`);
  }
  return { client, prompt: args[0], json };
}

function printOutput({ stdout, stderr }, key) {
  if (stdout) process.stdout.write(stdout.replaceAll(key, "[redacted]"));
  if (stderr) process.stderr.write(stderr.replaceAll(key, "[redacted]"));
}

export async function runTrial(root, bridge, options) {
  const { client = "omp", prompt, json } = options;
  const box = sandbox(root, bridge.port, client);
  const repo = await box.run(["git", "remote"]);
  if (repo.stdout.trim()) throw new Error("refusing a repository with remotes");
  if (Object.hasOwn(clients, client)) {
    return clients[client](box, `http://127.0.0.1:${bridge.port}`, bridge.key, options);
  }
  const { agent, run, extension } = box;
  const model = configure(agent, bridge.port);
  return run(
    [
      omp,
      "--offline",
      "--no-extensions",
      "--trusted-extension",
      extension,
      "--no-skills",
      "--no-rules",
      "--no-context-files",
      "--no-prewalk",
      "--no-lsp",
      "--tools",
      "read,edit,bash,eval",
      "--no-title",
      "--session-dir",
      join(agent, "sessions"),
      "--no-pty",
      "--model",
      model,
      "--mode",
      json ? "json" : "text",
      "--max-time",
      "180s",
      "-p",
      prompt,
    ],
    { SRT_INFERENCE_KEY: bridge.key },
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
