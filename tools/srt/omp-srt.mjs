#!/usr/bin/env node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

function parseArgs(args) {
  const json = args[0] === "--json";
  if (json) args.shift();
  if (args.length !== 1 || !args[0].trim() || args[0].startsWith("-")) {
    throw new Error("usage: omp-srt [--json] 'prompt' (disposable Git root only)");
  }
  return { prompt: args[0], json };
}

function printOutput({ stdout, stderr }, key) {
  if (stdout) process.stdout.write(stdout.replaceAll(key, "[redacted]"));
  if (stderr) process.stderr.write(stderr.replaceAll(key, "[redacted]"));
}

export async function runTrial(root, bridge, { prompt, json }) {
  const { agent, run, extension } = sandbox(root, bridge.port);
  const repo = await run(["git", "remote"]);
  if (repo.stdout.trim()) throw new Error("refusing a repository with remotes");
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
    bridge.key,
  );
}

async function main(args) {
  const options = parseArgs(args);
  // Keep the full daemon socket path below Darwin's sockaddr_un limit.
  const root = mkdtempSync("/private/tmp/omp-srt-");
  let bridge;
  try {
    bridge = await gateway(root);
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
    console.error(`omp-srt: ${err.message}`);
    process.exitCode = 1;
  });
}
