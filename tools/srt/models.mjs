import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { routes } from "./inference.mjs";

const execute = promisify(execFile);
const families = { "openai-codex": "codex", anthropic: "claude", "xai-oauth": "grok" };
const roles = ["default", "task", "smol", "slow", "plan", "commit", "advisor", "xreview", "widget"];

export async function hostPolicy(omp, cwd) {
  // Run in the new private session directory, never in the writable checkout.
  async function read(args) {
    try {
      const { stdout } = await execute(omp, [...args, "--json"], { cwd, timeout: 15000, maxBuffer: 8 * 1024 * 1024 });
      return JSON.parse(stdout);
    } catch {
      throw new Error(`Cannot read host OMP ${args[0]}; check 'omp ${args.join(" ")}' on the Mac`);
    }
  }
  const [config, catalog] = await Promise.all([
    read(["config", "list", "--scope", "global"]),
    read(["models", "--no-extensions"]),
  ]);
  return {
    ...modelPolicy(config.modelRoles?.value, config["retry.fallbackChains"]?.value, catalog.models),
    ignoredSkills: config["skills.ignoredSkills"]?.value ?? [],
  };
}

function chain(chains, model) {
  return chains[model] ?? chains[`${model.split("/")[0]}/*`] ?? [];
}

function allowedModels(catalog, candidates, chains) {
  const available = new Set();
  for (const { provider, id, kind } of catalog) {
    if (kind === "chat" && Object.hasOwn(families, provider) && /^[a-z0-9][a-z0-9._-]*$/i.test(id)) {
      available.add(`${provider}/${id}`);
    }
  }
  const models = new Map();
  for (const name of candidates) {
    if (!available.has(name)) continue;
    const id = name.split("/")[1];
    if (models.has(id)) throw new Error("ambiguous model ID in host catalog");
    models.set(id, name);
    for (const next of chain(chains, name)) candidates.add(next);
  }
  return models;
}

function rolePicks(assignments) {
  return roles.map((role) => [role, (assignments[role] ?? "").split(",").map((name) => name.trim())]);
}

export function modelPolicy(assignments = {}, chains = {}, catalog) {
  const picks = rolePicks(assignments);
  const candidates = new Set(Object.values(families).map((client) => routes[client].model));
  for (const name of picks.flatMap(([, names]) => names)) candidates.add(name);
  const models = allowedModels(catalog, candidates, chains);
  const local = new Map();
  const agents = {};
  // --offline keeps child agents and fallback within the active local provider.
  for (const [id, name] of models) {
    const family = families[name.split("/")[0]];
    local.set(name, `srt/${id}`);
    agents[family] ??= local.get(name);
  }
  const select = (names) => names.filter((name) => local.has(name)).map((name) => local.get(name));
  const modelRoles = {};
  for (const [role, names] of picks) {
    const selected = select(names);
    if (selected.length) modelRoles[role] = selected.join(",");
  }
  modelRoles.default ??= local.values().next().value;
  const fallbackChains = {};
  for (const [name, alias] of local) fallbackChains[alias] = select(chain(chains, name));
  return { models, modelRoles, fallbackChains, agents };
}

export function configureModels(agent, policy, base) {
  const ids = policy ? [...policy.models.keys()] : ["trial"];
  if (!ids.length) throw new Error("No supported chat models available; sign in to OMP on the Mac");
  const models = ids.map((id) => ({
    id,
    name: id,
    reasoning: false,
    input: ["text"],
    contextWindow: 100000,
    maxTokens: 4096,
  }));
  if (!policy) return { local: { ...base, models } };
  const dir = join(agent, "agents");
  mkdirSync(dir);
  for (const [name, model] of Object.entries(policy.agents)) {
    const definition = `---
name: ${name}
description: Delegate to ${name} through the host OMP gateway.
model: "${model}"
tools: read, grep, glob, bash, edit, write
memory: false
---
Complete the assigned task within the sandbox and return the result to the parent.\n`;
    writeFileSync(join(dir, `${name}.md`), definition, { flag: "wx" });
  }
  return { srt: { ...base, models } };
}
