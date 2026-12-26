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
  ];
  const result = Bun.spawnSync(["jq", "-ec", "-f", filter], { stdin: Buffer.from(JSON.stringify({ reports })) });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).not.toContain("private-");
  expect(JSON.parse(result.stdout.toString())).toMatchObject([
    { provider: "anthropic", limits: [{ amount: { usedFraction: 0.4 } }, { amount: { usedFraction: 0.6 } }] },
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
      if (!local) expect(readFileSync(join(agent, name), "utf8")).toBe("custom settings");
      if (name !== "models.yml") expect(existsSync(join(agent, "models.yml"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);

test("the shared settings grant every cloud model that OMP can route to and nothing else", () => {
  const yaml = readFileSync(join(import.meta.dir, "../omp/config.yml"), "utf8");
  const models = cloudModels(yaml);
  const { modelRoles, retry } = Bun.YAML.parse(yaml) as {
    modelRoles: Record<string, string>;
    retry: { fallbackChains: Record<string, string[]> };
  };
  const written = [...Object.values(modelRoles).join().split(","), ...Object.values(retry.fallbackChains).flat()];
  const exact = written.filter((item) => !/^(web|local)\/|\*$/.test(item));
  expect(models).toEqual(expect.arrayContaining(exact));
  expect(models.filter((model) => !yaml.includes(model)).sort()).toEqual(["antigravity-cli/gemini-4-hydrogen"]);
  expect(models.filter((model) => /[*]|^(web|local)\//.test(model))).toEqual([]);
  expect(new Set(models).size).toBe(models.length);
});

const settings = (roles: string, chains: string) =>
  `modelRoles: ${roles}\nretry:\n  fallbackChains: ${chains}\nenabledProviders: [other/unrelated]\n`;

test.each([
  ["every comma-separated candidate", "{a: 'p/one, q/two'}", "{x: [p/one]}", ["p/one", "q/two"]],
  ["a chain key that names a model", "{a: p/one}", "{p/two: [q/three]}", ["p/one", "p/two", "q/three"]],
  ["the same ID on another provider", "{a: p/one, b: q/two}", "{p/*: [r/*]}", ["p/one", "q/two", "r/one"]],
  ["same-ID retries that lead to another", "{a: p/one}", "{p/*: [q/*], q/*: [r/*]}", ["p/one", "q/one", "r/one"]],
  ["a model's own chain before its provider's", "{a: p/one}", "{p/one: [q/two], p/*: [r/*]}", ["p/one", "q/two"]],
  ["no search engine or local model", "{a: p/one, t: local/x}", "{web: [web/google, q/two]}", ["p/one", "q/two"]],
])("grants cover %s", (_name, roles, chains, expected) => {
  expect(cloudModels(settings(roles, chains)).sort()).toEqual(expected);
});

test.each([
  ["an empty file", ""],
  ["broken YAML", "modelRoles: [p/one"],
  ["missing roles", "retry: {fallbackChains: {x: [p/one]}}"],
  ["missing chains", "modelRoles: {a: p/one}"],
  ["empty roles", settings("{}", "{x: [p/one]}")],
  ["a list instead of roles", settings("[p/one]", "{x: [p/one]}")],
  ["a role that is not text", settings("{a: 1}", "{x: [p/one]}")],
  ["a chain that is not a list", settings("{a: p/one}", "{x: q/two}")],
  ["a whole provider as a role", settings("{a: p/*}", "{x: [p/one]}")],
  ["every provider", settings("{a: p/one}", "{x: ['*']}")],
  ["a model without a provider", settings("{a: opus}", "{x: [p/one]}")],
  ["an unsupported suffix", settings("{a: 'p/one:high'}", "{x: [p/one]}")],
  ["only local models", settings("{a: local/x}", "{x: [web/google]}")],
])("%s grants nothing and stops the connection", (_name, yaml) => {
  expect(() => cloudModels(yaml)).toThrow();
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
    expect(await vm.send("[]")).toBe("synced");
    expect(vm.providers().map(([name]) => name)).toEqual(["openai-codex"]);

    vm.login("openai-codex");
    expect(await vm.send("[]")).toBe("local-login");
  } finally {
    await vm.close();
    expect(existsSync(join(vm.agent, "models.yml"))).toBe(false);
    rmSync(vm.home, { recursive: true, force: true });
  }
});

test.each([
  ["no model", rows()],
  ["a provider name that could add settings", rows("openai-codex", "x:\n  apiKey")],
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
