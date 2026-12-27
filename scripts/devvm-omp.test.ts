import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { cloudModels } from "./devvm-omp-models.ts";

const filter = join(import.meta.dir, "devvm-usage.jq");

test("only project quota fields leave the host and windows come from a single usable account", () => {
  const meter = (id: string, usedFraction: number) => ({
    id,
    label: "private-label",
    amount: { usedFraction },
    window: { resetsAt: Date.now() + 60000 },
  });
  const report = (weekly: number, short: number) => ({
    provider: "anthropic",
    metadata: { email: "private-account" },
    fetchedAt: Date.now(),
    limits: [meter("anthropic:7d", weekly), meter("anthropic:5h", short), meter("private-id", 0.1)],
  });
  const reports = [
    report(0.1, 0.95),
    report(0.4, 0.6),
    { ...report(0, 0), fetchedAt: Date.now() - 3600000 },
    { ...report(0, 0), provider: "private-provider" },
    report(3, 0),
    {
      ...report(0, 0),
      provider: "xai-oauth",
      limits: [meter("xai-oauth:credits:1w", 0.32), meter("xai-oauth:product:grokbuild:1w", 0.91)],
    },
    { ...report(0, 0), provider: "xai-oauth", limits: [meter("openai-codex:primary", 0)] },
  ];
  const result = Bun.spawnSync(["jq", "-ec", "--argjson", "grok", "true", "-f", filter], {
    stdin: Buffer.from(JSON.stringify({ reports })),
  });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).not.toContain("private-");
  expect(JSON.parse(result.stdout.toString())).toMatchObject([
    { provider: "anthropic", limits: [{ amount: { usedFraction: 0.4 } }, { amount: { usedFraction: 0.6 } }] },
    { provider: "xai-oauth", limits: [{ id: "xai-oauth:credits:1w", amount: { usedFraction: 0.32 } }] },
  ]);
});

test.each(["models.yml", "models.yaml", "models.json", "local-login"])(
  "guest preserves %s without starting a forward",
  (name: string) => {
    const home = mkdtempSync(join(tmpdir(), "devvm-guest-"));
    try {
      const agent = join(home, ".omp/agent");
      const bin = join(home, ".local/state/nix/profiles/dotfiles/bin");
      mkdirSync(agent, { recursive: true });
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, "flock"), "#!/bin/bash\nexit 0\n", { mode: 0o700 });
      const local = name === "local-login";
      const previous = join(agent, "devvm-grok.json");
      writeFileSync(previous, "stale snapshot");
      if (local) {
        const db = new Database(join(agent, "agent.db"));
        db.run("CREATE TABLE auth_credentials (provider TEXT, disabled_cause TEXT)");
        db.run("INSERT INTO auth_credentials VALUES ('anthropic',NULL)");
        db.close();
        const sqlite = Bun.which("sqlite3");
        if (!sqlite) throw Error("sqlite3 required");
        symlinkSync(sqlite, join(bin, "sqlite3"));
      } else writeFileSync(join(agent, name), "custom settings");
      const result = Bun.spawnSync(["/bin/bash", join(import.meta.dir, "devvm-omp-guest")], {
        env: { HOME: home, PATH: `${bin}:${process.env.PATH}`, XDG_RUNTIME_DIR: home },
      });
      expect(result.exitCode).toBe(0);
      expect(result.stdout.toString().trim()).toBe(local ? "local-login" : "custom");
      expect(existsSync(previous)).toBe(false);
      if (!local) expect(readFileSync(join(agent, name), "utf8")).toBe("custom settings");
      if (name !== "models.yml") expect(existsSync(join(agent, "models.yml"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);

const productionGrants = [
  "anthropic/claude-fable-5-2",
  "anthropic/claude-haiku-5-5",
  "anthropic/claude-opus-5-6",
  "anthropic/claude-sonnet-5-6",
  "google-ai-ultra/gemini-4-hydrogen",
  "google-ai-ultra/gemini-4-neon",
  "openai-codex/gpt-6-astra",
  "openai-codex/gpt-6-luna",
  "openai-codex/gpt-6.1-sol",
  "openai-codex/gpt-6.1-terra",
  "openai-codex/gpt-6.3-astra",
  "xai-oauth/grok-4.7",
];

test("the shared settings grant the cloud models they name, and no Antigravity model", () => {
  const yaml = readFileSync(join(import.meta.dir, "../omp/config.yml"), "utf8");
  expect(cloudModels(yaml).sort()).toEqual(productionGrants);
});

const settings = (roles: string, chains: string) =>
  `modelRoles: ${roles}\nretry:\n  fallbackChains: ${chains}\nenabledProviders: [anthropic/unrelated]\n`;
const [opus, astra, neon] = ["anthropic/opus", "openai-codex/astra", "google-ai-ultra/neon"];

test.each([
  ["every comma-separated candidate", `{a: "${opus}, ${astra}"}`, `{x: [${opus}]}`, [opus, astra]],
  ["a chain key that names a model", `{a: ${opus}}`, `{${astra}: [${neon}]}`, [opus, neon, astra]],
  ["nothing for a wildcard", `{a: ${neon}}`, "{google-ai-ultra/*: [anthropic/*, xai-oauth/*]}", [neon]],
  ["no Antigravity model", `{a: "antigravity-cli/x,${neon}"}`, "{x: [antigravity-cli/x, antigravity-cli/*]}", [neon]],
  ["no other provider", `{a: ${opus}}`, `{x: [openrouter/opus, ${astra}], google/neon: [${opus}]}`, [opus, astra]],
  ["no search engine or local model", `{a: ${opus}, t: local/x}`, `{web: [web/google, ${astra}]}`, [opus, astra]],
])("grants cover %s", (_name, roles, chains, expected) => {
  expect(cloudModels(settings(roles, chains)).sort()).toEqual(expected);
});

const unshared = "no shared cloud model";
const unsupported = "unsupported model selector";

test.each([
  ["an empty file", "", "modelRoles must be"],
  ["broken YAML", `modelRoles: [${opus}`, ""],
  ["missing roles", `retry: {fallbackChains: {x: [${opus}]}}`, "modelRoles must be"],
  ["missing chains", `modelRoles: {a: ${opus}}`, "retry.fallbackChains must be"],
  ["empty roles", settings("{}", `{x: [${opus}]}`), "modelRoles must be"],
  ["a list instead of roles", settings(`[${opus}]`, `{x: [${opus}]}`), "modelRoles must be"],
  ["a role that is not text", settings("{a: 1}", `{x: [${opus}]}`), "must hold model names"],
  ["a chain that is not a list", settings(`{a: ${opus}}`, `{x: ${astra}}`), "must be a list"],
  ["a whole provider as a role", settings("{a: anthropic/*}", `{x: [${opus}]}`), unsupported],
  ["every provider", settings(`{a: ${opus}}`, '{x: ["*"]}'), unsupported],
  ["a model without a provider", settings("{a: opus}", `{x: [${opus}]}`), unsupported],
  ["an unsupported suffix", settings(`{a: "${opus}:high"}`, `{x: [${astra}]}`), unsupported],
  ["only local models", settings("{a: local/x}", "{x: [web/google]}"), unshared],
  ["only Antigravity", settings("{a: antigravity-cli/x}", "{google-ai-ultra/*: [antigravity-cli/*]}"), unshared],
])("%s grants nothing and stops the connection", (_name, yaml, reason) => {
  expect(() => cloudModels(yaml)).toThrow(reason);
});

const key = "ab".repeat(32);

function guestHome(catalog: object, logins: string[]) {
  const home = mkdtempSync(join(tmpdir(), "devvm-guest-"));
  const agent = join(home, ".omp/agent");
  const bin = join(home, ".local/state/nix/profiles/dotfiles/bin");
  mkdirSync(agent, { recursive: true });
  mkdirSync(bin, { recursive: true });
  const stub = (name: string, body: string) =>
    writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o700 });
  stub("flock", "exit 0");
  stub("devvm-nc", "exit 0");
  stub("devvm-sshd", "echo $$ >sshd.pid; exec sleep 30");
  stub("curl", 'cat >"$HOME/curl-stdin"; echo "$@" >"$HOME/curl-argv"; exec cat "$HOME/catalog.json"');
  stub("ln", `exec ${Bun.which("gln") ?? "/bin/ln"} "$@"`);
  for (const tool of ["jq", "sqlite3"]) symlinkSync(Bun.which(tool) ?? tool, join(bin, tool));
  writeFileSync(join(home, "catalog.json"), JSON.stringify(catalog));
  const db = new Database(join(agent, "agent.db"));
  db.run("CREATE TABLE auth_credentials (provider TEXT, disabled_cause TEXT)");
  const login = (provider: string) => db.run("INSERT INTO auth_credentials VALUES (?,NULL)", [provider]);
  logins.forEach(login);
  const child = Bun.spawn(["/bin/bash", join(import.meta.dir, "devvm-omp-guest")], {
    env: { HOME: home, PATH: `${bin}:${process.env.PATH}`, XDG_RUNTIME_DIR: home },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
  const lines = createInterface({ input: Readable.fromWeb(child.stdout as never) })[Symbol.asyncIterator]();
  const send = async (text: string) => {
    child.stdin.write(`${text}\n`);
    await child.stdin.flush();
    return (await lines.next()).value;
  };
  const providers = () => {
    const models = Bun.YAML.parse(readFileSync(join(agent, "models.yml"), "utf8")) as { providers: object };
    return Object.entries(models.providers);
  };
  const close = async () => {
    child.stdin.end();
    await child.exited;
    db.close();
  };
  return { home, agent, send, login, providers, close };
}

const rows = (...providers: string[]) => ({ data: providers.map((owned_by) => ({ id: `${owned_by}/x`, owned_by })) });

const weekly = JSON.stringify([{ provider: "xai-oauth", limits: [{ id: "xai-oauth:credits:1w" }] }]);

test.each([false, true])("Grok display follows a VM login, with local Claude: %s", async (local) => {
  const vm = guestHome(rows("openai-codex", "xai-oauth"), local ? ["anthropic"] : []);
  const file = join(vm.agent, "devvm-grok.json");
  const state = join(vm.home, ".local/state/devvm");
  try {
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, "applied"), "managed");
    const reply = await vm.send("ssh-ed25519 test");
    if (local) {
      expect(reply).toBe("usage-only");
      expect(existsSync(join(vm.home, "devvm-omp/sshd.pid"))).toBe(false);
      expect(existsSync(join(vm.agent, "models.yml"))).toBe(false);
    } else {
      expect(await vm.send(key)).toBe("ready");
    }
    expect(await vm.send(`[]\t${weekly}`)).toBe("synced");
    expect(readFileSync(file, "utf8").trim()).toBe(weekly);
    vm.login("xai-oauth");
    expect(await vm.send(`[]\t${weekly}`)).toBe(local ? "local-login" : "synced");
    if (!local) expect(existsSync(file)).toBe(false);
  } finally {
    await vm.close();
    expect(existsSync(file)).toBe(false);
    rmSync(vm.home, { recursive: true, force: true });
  }
});

test("the guest routes the providers the gateway lists, except one with its own VM login", async () => {
  const vm = guestHome(rows("openai-codex", "xai-oauth", "google-ai-ultra", "openai-codex"), ["xai-oauth"]);
  try {
    await vm.send("ssh-ed25519 test");
    expect(await vm.send(key)).toBe("ready");
    const route = { transport: "pi-native", apiKey: key, baseUrl: "http://127.0.0.1:41876" };
    expect(vm.providers()).toEqual([
      ["google-ai-ultra", route],
      ["openai-codex", route],
    ]);
    expect(readFileSync(join(vm.home, "curl-argv"), "utf8")).not.toContain(key);

    vm.login("google-ai-ultra");
    expect(await vm.send(`[]\t${weekly}`)).toBe("synced");
    expect(existsSync(join(vm.agent, "devvm-grok.json"))).toBe(false);
    expect(vm.providers().map(([name]) => name)).toEqual(["openai-codex"]);

    vm.login("openai-codex");
    expect(await vm.send("[]")).toBe("local-login");
  } finally {
    await vm.close();
    expect(existsSync(join(vm.agent, "models.yml"))).toBe(false);
    rmSync(vm.home, { recursive: true, force: true });
  }
});

const granted = [...new Set(productionGrants.map((model) => model.split("/")[0]))];

test.each([
  ["routes every provider that the Mac shares", granted, [], granted],
  ["leaves Antigravity to the VM", ["antigravity-cli", "openai-codex"], [], ["openai-codex"]],
  ["ignores a name that could add settings", ["openai-codex", "x:\n  apiKey"], [], ["openai-codex"]],
])("the guest %s", async (_name, listed, logins, routed) => {
  const vm = guestHome(rows(...listed), logins);
  try {
    await vm.send("ssh-ed25519 test");
    expect(await vm.send(key)).toBe("ready");
    expect(vm.providers().map(([name]) => name)).toEqual(routed);
  } finally {
    await vm.close();
    rmSync(vm.home, { recursive: true, force: true });
  }
});

test.each([
  ["before the connection", ["google-ai-ultra", "xai-oauth"], ["local-login"]],
  ["during the connection", ["xai-oauth"], ["ready", "local-login"]],
])("VM logins to every listed provider made %s end the sharing", async (_name, logins, replies) => {
  const vm = guestHome(rows("google-ai-ultra", "xai-oauth"), logins);
  try {
    await vm.send("ssh-ed25519 test");
    const seen = [await vm.send(key)];
    if (seen[0] === "ready") {
      vm.login("google-ai-ultra");
      seen.push(await vm.send("[]"));
    }
    expect(seen).toEqual(replies);
  } finally {
    await vm.close();
    expect(existsSync(join(vm.agent, "models.yml"))).toBe(false);
    rmSync(vm.home, { recursive: true, force: true });
  }
});

test.each([
  ["no model", rows()],
  ["only Antigravity", rows("antigravity-cli")],
  ["no model list", {}],
])("the guest configures nothing when the gateway lists %s", async (_name, catalog) => {
  const vm = guestHome(catalog, []);
  try {
    await vm.send("ssh-ed25519 test");
    expect(await vm.send(key)).toBeUndefined();
    expect(existsSync(join(vm.agent, "models.yml"))).toBe(false);
  } finally {
    await vm.close();
    rmSync(vm.home, { recursive: true, force: true });
  }
});
