import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import * as childProcess from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type usageGuard from "../extensions/anthropic-usage-guard.ts";

const fixtureHome = mkdtempSync(join(tmpdir(), "omp-usage-guard-"));
const fixtureDir = join(fixtureHome, ".omp/agent");
mkdirSync(fixtureDir, { recursive: true });
const fixtureDb = join(fixtureDir, "agent.db");
// @oh-my-pi/pi-utils is bundled inside the omp binary, not installed here, so
// the active profile's agent dir is stubbed at the module boundary.
mock.module("@oh-my-pi/pi-utils", () => ({ getAgentDir: () => fixtureDir }));

const db = new Database(fixtureDb);
db.run(`
  CREATE TABLE usage_history (
    provider TEXT NOT NULL,
    account_key TEXT,
    limit_id TEXT NOT NULL,
    used_fraction REAL NOT NULL,
    resets_at INTEGER,
    recorded_at INTEGER NOT NULL
  )
`);
// Only the logged-in organisations: a usage row whose org has no credential was logged out.
db.run(`CREATE TABLE auth_credentials (provider TEXT NOT NULL, data TEXT NOT NULL, disabled_cause TEXT)`);
db.run(
  `INSERT INTO auth_credentials (provider, data) VALUES
    ('anthropic', '{"orgId":"org-p","orgName":"me@example.com''s Organization"}'),
    ('anthropic', '{"orgId":"org-t","orgName":"acme"}')`,
);
db.close();

// A static import would cache the first terminal's icons for every case.
async function loadUsageGuard(terminal: string): Promise<typeof usageGuard> {
  const { AGY_REQUIRE_AUTHENTICATED_UI_BOOTSTRAP: agy, TERM_PROGRAM: program } = process.env;
  try {
    if (terminal === "Apple_Terminal") delete process.env.AGY_REQUIRE_AUTHENTICATED_UI_BOOTSTRAP;
    else process.env.AGY_REQUIRE_AUTHENTICATED_UI_BOOTSTRAP = "1";
    process.env.TERM_PROGRAM = terminal;
    return (await import(`../extensions/anthropic-usage-guard.ts?terminal=${terminal}`)).default;
  } finally {
    if (agy === undefined) delete process.env.AGY_REQUIRE_AUTHENTICATED_UI_BOOTSTRAP;
    else process.env.AGY_REQUIRE_AUTHENTICATED_UI_BOOTSTRAP = agy;
    if (program === undefined) delete process.env.TERM_PROGRAM;
    else process.env.TERM_PROGRAM = program;
  }
}

const installUsageGuard = await loadUsageGuard("herdr");
const codexLabel = process.platform === "linux" ? ">_ Codex" : "\uec81  Codex";
const claudeIcon = process.platform === "linux" ? "✳" : "\uec82";

type UsageRow = {
  provider: string;
  account?: string;
  limitId: string;
  pct: number;
  resetsAt?: number | null;
};
type Model = { provider?: string; id?: string };
type SessionStart = (event: unknown, ctx: unknown) => Promise<void> | void;

let recordedAt = Date.now();
let restoreFetch: (() => void) | undefined;

afterEach(() => {
  restoreFetch?.();
  restoreFetch = undefined;
});

afterAll(() => {
  rmSync(fixtureHome, { force: true, recursive: true });
});

function blockNetwork() {
  const fetch = spyOn(globalThis, "fetch");
  restoreFetch = () => fetch.mockRestore();
  fetch.mockRejectedValue(new Error("unexpected ollama request"));
  return fetch;
}

function seedUsage(rows: UsageRow[]): void {
  const fixture = new Database(fixtureDb);
  try {
    fixture.run("DELETE FROM usage_history");
    const insert = fixture.query(
      "INSERT INTO usage_history (provider, account_key, limit_id, used_fraction, resets_at, recorded_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    );
    for (const row of rows) {
      const resetsAt = row.resetsAt === undefined ? Date.now() + 60 * 60 * 1000 : row.resetsAt;
      insert.run(row.provider, row.account ?? null, row.limitId, row.pct / 100, resetsAt, ++recordedAt);
    }
  } finally {
    fixture.close();
  }
}

function usageHarness(
  current: () => Model,
  resolve: (spec: string) => Model | undefined,
  install: typeof installUsageGuard = installUsageGuard,
) {
  const selected: Model[] = [];
  const notifications: string[] = [];
  const widgets: string[][] = [];
  let sessionStart: SessionStart | undefined;
  const api = {
    setLabel() {},
    on(event: string, handler: SessionStart) {
      if (event === "session_start") sessionStart = handler;
    },
    setModel: async (model: Model) => {
      selected.push(model);
      return true;
    },
  };
  install(api);
  const context = {
    hasUI: true,
    models: {
      current,
      resolve: async (spec: string) => resolve(spec),
    },
    ui: {
      notify: (message: string) => notifications.push(message),
      setWidget: (_key: string, content?: string[]) => widgets.push(content ?? []),
    },
  };
  return {
    notifications,
    selected,
    sessionStart: async () => {
      if (!sessionStart) throw new Error("usage guard did not register session_start");
      await sessionStart({}, context);
    },
    widgets,
  };
}

test("gateway checks fresh Mac quota at each prompt and keeps the current model when usage is unknown", async () => {
  const runtime = join(fixtureDir, "devvm-omp");
  const config = join(fixtureDir, "models.yml");
  mkdirSync(runtime);
  writeFileSync(join(runtime, "models.yml"), "providers: {}");
  symlinkSync(join(runtime, "models.yml"), config);
  const opus = { provider: "anthropic", id: "claude-opus-5-6" };
  const astra = { provider: "openai-codex", id: "gpt-6.3-astra" };
  const selected: Model[] = [];
  const hooks = new Map<string, SessionStart>();
  const limits = (id: string, usedFraction: number, resetsAt = Date.now() + 60000) => ({
    id,
    amount: { usedFraction },
    window: { resetsAt },
  });
  try {
    installUsageGuard({
      on: (event, handler) => hooks.set(event, handler as SessionStart),
      setModel: async (model) => {
        selected.push(model);
        return true;
      },
    });
    const before = hooks.get("before_agent_start");
    if (!before) throw Error("missing preflight");
    let current = astra;
    const check = async (used: number, claude: number, age = 0, reset = Date.now() + 60000) => {
      const reports = [
        { provider: "openai-codex", fetchedAt: Date.now() - age, limits: [limits("openai-codex:primary", used)] },
        {
          provider: "anthropic",
          fetchedAt: Date.now(),
          limits: [limits("anthropic:7d", claude, reset), limits("anthropic:7d:fable", 1)],
        },
      ];
      writeFileSync(join(runtime, "usage.json"), JSON.stringify(reports));
      selected.length = 0;
      await before(
        {},
        {
          models: {
            current: () => current,
            resolve: (id: string) => (id === "anthropic/claude-opus-5-6" ? opus : undefined),
          },
        },
      );
      return [...selected];
    };
    expect(await check(0.79, 0.03)).toEqual([]);
    for (const used of [0.8, 0.81, 1]) expect(await check(used, 0.03)).toEqual([opus]);
    expect(await check(1, 0.8)).toEqual([]);
    expect(await check(1, 0.1, 301000)).toEqual([]);
    expect(await check(1, 0.1, 0, Date.now() - 1)).toEqual([]);
    current = opus;
    expect(await check(1, 0.1)).toEqual([]);
    rmSync(join(runtime, "usage.json"));
    await before({}, { models: { current: () => astra, resolve: () => opus } });
    expect(selected).toEqual([]);
  } finally {
    rmSync(config);
    rmSync(runtime, { recursive: true });
  }
});

test("a shared Grok week replaces old history without replacing local Codex or hiding a VM login", async () => {
  const file = join(fixtureDir, "devvm-grok.json");
  const home = process.env.HOME;
  mkdirSync(join(fixtureDir, ".local/state/devvm"), { recursive: true });
  writeFileSync(join(fixtureDir, ".local/state/devvm/applied"), "managed");
  const id = "xai-oauth:credits:1w";
  const now = Date.now();
  const limits = [{ id, amount: { usedFraction: 0.32 }, window: { resetsAt: now + 3600000 } }];
  seedUsage([
    { provider: "openai-codex", limitId: "openai-codex:primary", pct: 3 },
    { provider: "xai-oauth", limitId: id, pct: 90 },
  ]);
  const guard = usageHarness(
    () => ({}),
    () => undefined,
  );
  const lines = async () => {
    await guard.sessionStart();
    return guard.widgets.at(-1)?.map(stripVTControlCharacters);
  };
  try {
    const snapshot = (fetchedAt: number) =>
      writeFileSync(file, JSON.stringify([{ provider: "xai-oauth", fetchedAt, limits }]));
    process.env.HOME = fixtureDir;
    snapshot(now);
    const codex = `${codexLabel}      left: 97%(60m)`;
    expect(await lines()).toEqual([codex, "𝕏  Grok       left: 68%(60m)"]);
    snapshot(now - 301000);
    expect(await lines()).toEqual([codex]);
    rmSync(file);
    expect(await lines()).toEqual([codex]);
    const guest = new Database(fixtureDb);
    guest.run("INSERT INTO auth_credentials (provider, data) VALUES ('xai-oauth', '{}')");
    guest.close();
    snapshot(now);
    expect(await lines()).toEqual([codex, "𝕏  Grok       left: 10%(60m)"]);
  } finally {
    if (home === undefined) delete process.env.HOME;
    else process.env.HOME = home;
    const guest = new Database(fixtureDb);
    guest.run("DELETE FROM auth_credentials WHERE provider = 'xai-oauth'");
    guest.close();
    rmSync(file, { force: true });
  }
});

test("shows remaining quota per Claude organisation, then Codex, Grok and Google AI", async () => {
  const guard = usageHarness(
    () => ({ provider: "anthropic", id: "claude-opus-5-5" }),
    () => undefined,
  );
  blockNetwork();

  seedUsage([
    { provider: "anthropic", account: "oauth|account:a|org:org-p", limitId: "anthropic:7d", pct: 10 },
    { provider: "anthropic", account: "oauth|account:a|org:org-t", limitId: "anthropic:7d", pct: 60 },
    { provider: "anthropic", account: "oauth|account:a|org:org-gone", limitId: "anthropic:7d", pct: 95 },
    { provider: "openai-codex", account: "codex", limitId: "openai-codex:primary", pct: 3 },
    { provider: "xai-oauth", account: "grok", limitId: "xai-oauth:product:grokbuild:1w", pct: 27 },
    { provider: "xai-oauth", account: "grok", limitId: "xai-oauth:credits:1w", pct: 32 },
    { provider: "google-ai-ultra", account: "ultra", limitId: "monthly", pct: 44 },
    { provider: "antigravity-cli", account: "agy", limitId: "antigravity-cli:gemini-5h", pct: 51 },
    { provider: "antigravity-cli", account: "agy", limitId: "antigravity-cli:3p-weekly", pct: 0, resetsAt: null },
  ]);
  await guard.sessionStart();
  const lines = (guard.widgets.at(-1) ?? []).map(stripVTControlCharacters);
  expect(lines).toEqual([
    `${claudeIcon}  Claude P   left: A:90%(60m)`,
    `${claudeIcon}  Claude T   left: A:40%(60m)`,
    `${codexLabel}      left: 97%(60m)`,
    "𝕏  Grok       left: 68%(60m)",
    `${process.platform === "linux" ? "✦" : "\uf1a0"}  Google AI  left: Ultra:56%(60m) G5:49%(60m) CW:100%(-)`,
  ]);

  for (const terminal of ["", "Apple_Terminal"]) {
    const portable = usageHarness(
      () => ({ provider: "anthropic", id: "claude-opus-5-5" }),
      () => undefined,
      await loadUsageGuard(terminal),
    );
    await portable.sessionStart();
    expect(portable.widgets.at(-1)?.map(stripVTControlCharacters)).toEqual([
      "✳  Claude P   left: A:90%(60m)",
      "✳  Claude T   left: A:40%(60m)",
      ">_ Codex      left: 97%(60m)",
      "𝕏  Grok       left: 68%(60m)",
      "✦  Google AI  left: Ultra:56%(60m) G5:49%(60m) CW:100%(-)",
    ]);
  }
});

test("the default profile shows fresh terminal agy quotas alongside Ultra only when OMP lacks agy data", async () => {
  const home = process.env.HOME;
  const cache = join(fixtureHome, ".cache/agent-quota/agy");
  mkdirSync(join(fixtureHome, ".cache/agent-quota"), { recursive: true });
  const guard = usageHarness(
    () => ({}),
    () => undefined,
  );
  const google = async () => {
    await guard.sessionStart();
    const line = guard.widgets.at(-1)?.find((text) => text.includes("Google AI"));
    return line && stripVTControlCharacters(line);
  };
  try {
    process.env.HOME = fixtureHome;
    const reset = Math.floor(Date.now() / 1000) + 3600;
    writeFileSync(cache, `GW\t2\t${reset}\nG5\t100\t${reset}\nCW\t0\t0\nC5\t5\t1\nC5\t101\t${reset}\n`);
    seedUsage([]);
    expect(await google()).toEndWith("left: GW:98%(60m) G5:0%(60m) CW:100%(-)");
    symlinkSync(join(fixtureHome, ".cache"), join(fixtureDir, ".cache"));
    process.env.HOME = fixtureDir;
    expect(await google()).toBeUndefined();
    process.env.HOME = fixtureHome;
    const ultra = { provider: "google-ai-ultra", limitId: "monthly", pct: 44 };
    seedUsage([ultra]);
    expect(await google()).toContain("Ultra:56%(60m) GW:98%(60m)");
    seedUsage([ultra, { provider: "antigravity-cli", limitId: "antigravity-cli:gemini-5h", pct: 10 }]);
    expect(await google()).toEndWith("Ultra:56%(60m) G5:90%(60m)");
    seedUsage([{ provider: "antigravity-cli", limitId: "antigravity-cli:3p-weekly", pct: 0, resetsAt: null }]);
    const history = new Database(fixtureDb);
    history.run("UPDATE usage_history SET recorded_at = recorded_at - 3700000");
    history.close();
    expect(await google()).toContain("GW:98%(60m)");
    await withUnreadableHistory(async () => expect(await google()).toBeUndefined());
    seedUsage([]);
    utimesSync(cache, 1, 1);
    expect(await google()).toBeUndefined();
  } finally {
    if (home === undefined) delete process.env.HOME;
    else process.env.HOME = home;
    rmSync(cache, { force: true });
  }
});

test("a background agy result fills the widget but never replaces a newer OMP reading", async () => {
  const home = process.env.HOME;
  const cache = join(fixtureHome, ".cache/agent-quota/agy");
  const bin = join(fixtureHome, ".local/state/nix/profiles/dotfiles/bin");
  const scripts = join(fixtureHome, "dotfiles/scripts");
  mkdirSync(bin, { recursive: true });
  mkdirSync(scripts, { recursive: true });
  mkdirSync(join(fixtureHome, ".local/bin"), { recursive: true });
  mkdirSync(join(fixtureHome, ".cache/agent-quota"), { recursive: true });
  symlinkSync("/bin/sh", join(bin, "zsh"));
  writeFileSync(join(fixtureHome, ".local/bin/agy"), "");
  writeFileSync(join(scripts, "prompt-quota.zsh"), `echo 'CW 0 0' > "$HOME/.cache/agent-quota/$1"`);
  const guard = usageHarness(
    () => ({}),
    () => undefined,
  );
  const spawn = spyOn(childProcess, "execFile");
  try {
    process.env.HOME = fixtureHome;
    seedUsage([]);
    await guard.sessionStart();
    expect(guard.widgets.at(-1)).toEqual([]);
    await once(spawn.mock.results[0].value, "close");
    expect(stripVTControlCharacters(guard.widgets.at(-1)![0])).toContain("CW:100%(-)");
    await guard.sessionStart();
    const pending = once(spawn.mock.results[1].value, "close");
    seedUsage([{ provider: "antigravity-cli", limitId: "antigravity-cli:gemini-5h", pct: 10 }]);
    await guard.sessionStart();
    await pending;
    expect(stripVTControlCharacters(guard.widgets.at(-1)![0])).toEndWith("left: G5:90%(60m)");
  } finally {
    spawn.mockRestore();
    if (home === undefined) delete process.env.HOME;
    else process.env.HOME = home;
    rmSync(cache, { force: true });
    rmSync(join(fixtureHome, ".local/bin/agy"));
  }
});

type AgyUsageProvider = {
  fetchUsage(
    params: { credential: { type: string; accessToken?: string; email?: string } },
    ctx: { fetch: typeof fetch },
  ): Promise<{
    limits: { id: string; window: { resetsAt?: number }; amount: { usedFraction: number } }[];
  } | null>;
};

function agyUsageProvider(): AgyUsageProvider {
  let usage: AgyUsageProvider | undefined;
  installUsageGuard({
    on() {},
    setModel: async () => true,
    registerProvider(name: string, config: { usage: AgyUsageProvider }) {
      if (name === "antigravity-cli") usage = config.usage;
    },
  });
  if (!usage) throw new Error("usage guard did not register an antigravity-cli usage provider");
  return usage;
}

const agyLogin = { credential: { type: "oauth", accessToken: "token", email: "me@example.com" } };

test("reports agy quota from the daily host as used fractions, an omitted fraction as used up", async () => {
  const requested: string[] = [];
  const fakeFetch = (async (url: string) => {
    requested.push(url);
    return new Response(
      JSON.stringify({
        groups: [
          {
            displayName: "Gemini Models",
            buckets: [
              {
                bucketId: "gemini-weekly",
                window: "weekly",
                resetTime: "2026-12-15T11:16:21Z",
                remainingFraction: 0.75,
              },
              // Google omits remainingFraction when it is 0.
              { bucketId: "gemini-5h", window: "5h", resetTime: "2026-12-09T01:54:14Z" },
            ],
          },
          {
            displayName: "Claude and GPT models",
            buckets: [{ bucketId: "3p-weekly", window: "weekly", remainingFraction: 1 }],
          },
        ],
      }),
    );
  }) as unknown as typeof fetch;

  const report = await agyUsageProvider().fetchUsage(agyLogin, { fetch: fakeFetch });

  // Other Cloud Code hosts answer "100% left" for every bucket, so only the daily host is real data.
  expect(requested).toEqual(["https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary"]);
  expect(report?.limits.map((l) => [l.id, l.amount.usedFraction, l.window.resetsAt])).toEqual([
    ["antigravity-cli:gemini-weekly", 0.25, Date.UTC(2026, 11, 15, 11, 16, 21)],
    ["antigravity-cli:gemini-5h", 1, Date.UTC(2026, 11, 9, 1, 54, 14)],
    ["antigravity-cli:3p-weekly", 0, undefined],
  ]);
});

test("reports no agy usage when Google refuses the quota request", async () => {
  const refused = (async () => new Response('{"error":{"code":403}}', { status: 403 })) as unknown as typeof fetch;

  expect(await agyUsageProvider().fetchUsage(agyLogin, { fetch: refused })).toBeNull();
});

test("skips malformed agy buckets instead of reporting NaN or failing", async () => {
  const answer = (body: string) => (async () => new Response(body)) as unknown as typeof fetch;
  const malformed = JSON.stringify({
    groups: [
      null,
      { displayName: "Odd", buckets: "none" },
      { displayName: "Gemini Models", buckets: [null, { bucketId: "gemini-5h", remainingFraction: "half" }] },
      { displayName: "Gemini Models", buckets: [{ bucketId: "gemini-weekly", remainingFraction: 0.5 }] },
    ],
  });

  const report = await agyUsageProvider().fetchUsage(agyLogin, { fetch: answer(malformed) });

  expect(report?.limits.map((l) => [l.id, l.amount.usedFraction])).toEqual([["antigravity-cli:gemini-weekly", 0.5]]);
  expect(await agyUsageProvider().fetchUsage(agyLogin, { fetch: answer("<html>") })).toBeNull();
});

test("shows each pool's newest usage sample, not an older higher one", async () => {
  const guard = usageHarness(
    () => ({ provider: "anthropic", id: "claude-opus-5-5" }),
    () => undefined,
  );
  blockNetwork();

  seedUsage([
    { provider: "anthropic", account: "oauth|account:a|org:org-p", limitId: "anthropic:7d", pct: 90 },
    { provider: "anthropic", account: "oauth|account:a|org:org-p", limitId: "anthropic:7d", pct: 10 },
  ]);
  await guard.sessionStart();
  const lines = (guard.widgets.at(-1) ?? []).map(stripVTControlCharacters);
  expect(lines).toEqual([`${claudeIcon}  Claude P   left: A:90%(60m)`]);
});

test("colors remaining quota after rounding usage, including empty and full pools", async () => {
  const guard = usageHarness(
    () => ({}),
    () => undefined,
  );
  for (const [pct, expected] of [
    [0, "100%"],
    [49, "51%"],
    [49.5, "\x1b[33m50%\x1b[39m"],
    [79, "\x1b[33m21%\x1b[39m"],
    [80, "\x1b[31m20%\x1b[39m"],
    [100, "\x1b[31m0%\x1b[39m"],
  ] as const) {
    seedUsage([{ provider: "openai-codex", limitId: "openai-codex:primary", pct }]);
    await guard.sessionStart();
    expect(guard.widgets.at(-1)?.[0]).toContain(`left: ${expected}`);
  }
});

test("warns about the Codex weekly pool once each time it crosses the reserve line", async () => {
  blockNetwork();
  const guard = usageHarness(
    () => ({ provider: "anthropic", id: "claude-opus-5-5" }),
    () => undefined,
  );
  for (const pct of [85, 90, 50, 85]) {
    seedUsage([{ provider: "openai-codex", limitId: "openai-codex:primary", pct }]);
    await guard.sessionStart();
  }
  expect(guard.notifications.map((m) => m.match(/\d+%/)?.[0])).toEqual(["85%", "85%"]);
});

const local = { provider: "ollama", id: "qwen3.6:35b-mlx" };

function opusGuard() {
  return usageHarness(
    () => ({ provider: "anthropic", id: "claude-opus-5-5" }),
    (spec) => (spec === "ollama/qwen3.6:35b-mlx" ? local : undefined),
  );
}

function seedWeekly(codex: number, shared: number, fable: number) {
  const account = "oauth|account:a|org:org-p";
  seedUsage([
    { provider: "openai-codex", limitId: "openai-codex:primary", pct: codex },
    { provider: "anthropic", account, limitId: "anthropic:7d", pct: shared },
    { provider: "anthropic", account, limitId: "anthropic:7d:fable", pct: fable },
  ]);
}

function* triples<T>(values: T[]) {
  for (const a of values) {
    for (const b of values) {
      for (const c of values) yield [a, b, c] as const;
    }
  }
}

test("only depleted shared Claude and Codex weeks trigger rescue, regardless of Fable usage", async () => {
  const fetch = blockNetwork();
  fetch.mockImplementation(async () => Response.json({ models: [{ name: local.id }] }));
  for (const [codex, shared, fable] of triples([30, 97, 98, 99])) {
    fetch.mockClear();
    const guard = opusGuard();
    seedWeekly(codex, shared, fable);
    await guard.sessionStart();
    const rescue = codex >= 98 && shared >= 98;
    const label = `Codex ${codex}, shared ${shared}, Fable ${fable}`;
    expect(fetch, label).toHaveBeenCalledTimes(rescue ? 1 : 0);
    expect(guard.selected, label).toEqual(rescue ? [local] : []);
  }
});

test("a depleted Fable week alone is not evidence of shared Claude exhaustion", async () => {
  const fetch = blockNetwork();
  const guard = opusGuard();
  seedUsage([
    { provider: "anthropic", account: "oauth|account:a|org:org-p", limitId: "anthropic:7d:fable", pct: 99 },
    { provider: "openai-codex", limitId: "openai-codex:primary", pct: 99 },
  ]);
  await guard.sessionStart();
  expect(fetch).not.toHaveBeenCalled();
});

test.each([80, 98])(
  "checks the raw Codex percentage around %i before rounding for display",
  async (threshold: number) => {
    const fetch = blockNetwork();
    fetch.mockImplementation(async () => Response.json({ models: [{ name: local.id }] }));
    for (let tenth = -10; tenth <= 10; tenth++) {
      const pct = threshold + tenth / 10;
      const guard = opusGuard();
      seedWeekly(pct, 99, 0);
      await guard.sessionStart();
      expect(guard.notifications, `${pct}%`).toHaveLength(Number(pct >= 80) + Number(pct >= 98));
      expect(guard.selected, `${pct}%`).toEqual(pct >= 98 ? [local] : []);
      const codexLine = stripVTControlCharacters(guard.widgets[0][1]);
      expect(codexLine).toContain(`left: ${100 - Math.round(pct)}%`);
    }
  },
);

test("Claude usage rounding up to 98% does not trigger local rescue", async () => {
  const fetch = blockNetwork();
  seedWeekly(99, 97.9, 99);
  await opusGuard().sessionStart();
  expect(fetch).not.toHaveBeenCalled();
});

async function withUnreadableHistory(check: () => Promise<void>) {
  const fixture = new Database(fixtureDb);
  try {
    fixture.run("ALTER TABLE usage_history RENAME TO unavailable");
    try {
      await check();
    } finally {
      fixture.run("ALTER TABLE unavailable RENAME TO usage_history");
    }
  } finally {
    fixture.close();
  }
}

test.each([85, 99])(
  "read failures preserve warning and rescue suppression at %i%% until recovery",
  async (high: number) => {
    const fetch = blockNetwork();
    fetch.mockImplementation(async () => Response.json({ models: [{ name: local.id }] }));
    for (const events of triples(["low", "high", "error"])) {
      const guard = opusGuard();
      let crossings = 0;
      let last = "low";
      for (const event of events) {
        if (last === "low" && event === "high") crossings++;
        if (event === "error") {
          await withUnreadableHistory(guard.sessionStart);
          expect(guard.widgets.at(-1)).toEqual([]);
        } else {
          last = event;
          seedWeekly(event === "high" ? high : 50, 99, 0);
          await guard.sessionStart();
        }
        const rescues = high === 99 ? crossings : 0;
        expect(guard.notifications, events.join(",")).toHaveLength(crossings + rescues);
        expect(guard.selected, events.join(",")).toHaveLength(rescues);
      }
    }
  },
);

test("an empty history after a successful read clears the widget and allows a new warning", async () => {
  blockNetwork();
  const guard = opusGuard();
  seedWeekly(85, 30, 0);
  await guard.sessionStart();
  seedUsage([]);
  await guard.sessionStart();
  expect(guard.widgets.at(-1)).toEqual([]);
  seedWeekly(85, 30, 0);
  await guard.sessionStart();
  expect(guard.notifications).toHaveLength(2);
});

test("leaves the model unchanged when the local rescue is unavailable", async () => {
  seedUsage([
    { provider: "anthropic", account: "oauth|account:a|org:org-p", limitId: "anthropic:7d", pct: 99 },
    { provider: "openai-codex", limitId: "openai-codex:primary", pct: 99 },
  ]);
  const guard = usageHarness(
    () => ({ provider: "anthropic", id: "claude-sonnet-5" }),
    () => undefined,
  );
  const fetch = blockNetwork();
  fetch.mockRejectedValue(new Error("ollama is offline"));

  await guard.sessionStart();

  expect(guard.selected).toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("an unused Claude account (null reset) keeps the local rescue off", async () => {
  seedUsage([
    { provider: "anthropic", account: "oauth|account:a|org:org-p", limitId: "anthropic:7d", pct: 99 },
    { provider: "anthropic", account: "oauth|account:b|org:org-t", limitId: "anthropic:7d", pct: 0, resetsAt: null },
    { provider: "openai-codex", limitId: "openai-codex:primary", pct: 99 },
  ]);
  const guard = usageHarness(
    () => ({ provider: "anthropic", id: "claude-sonnet-5" }),
    (spec) => (spec === "ollama/qwen3.6:35b-mlx" ? { provider: "ollama", id: "qwen3.6:35b-mlx" } : undefined),
  );
  const fetch = blockNetwork();
  fetch.mockResolvedValue(new Response(JSON.stringify({ models: [{ name: "qwen3.6:35b-mlx" }] })));

  await guard.sessionStart();

  expect(fetch).not.toHaveBeenCalled();
  expect(guard.selected).toEqual([]);
});

test("a logged-out Claude organisation at low usage does not mask depleted pools", async () => {
  seedUsage([
    { provider: "anthropic", account: "oauth|account:a|org:org-p", limitId: "anthropic:7d", pct: 99 },
    { provider: "anthropic", account: "oauth|account:a|org:org-gone", limitId: "anthropic:7d", pct: 5 },
    { provider: "openai-codex", limitId: "openai-codex:primary", pct: 99 },
  ]);
  const rescueModel = { provider: "ollama", id: "qwen3.6:35b-mlx" };
  const guard = usageHarness(
    () => ({ provider: "anthropic", id: "claude-sonnet-5" }),
    (spec) => (spec === "ollama/qwen3.6:35b-mlx" ? rescueModel : undefined),
  );
  const fetch = blockNetwork();
  fetch.mockResolvedValue(new Response(JSON.stringify({ models: [{ name: "qwen3.6:35b-mlx" }] })));

  await guard.sessionStart();

  expect(guard.selected).toEqual([rescueModel]);
});

// Ollama's own parsing: no scheme means http and port 11434; an explicit http:// keeps port 80.
test.each([
  ["127.0.0.1:11434", "http://127.0.0.1:11434/api/tags"],
  ["127.0.0.1", "http://127.0.0.1:11434/api/tags"],
  ["http://127.0.0.1", "http://127.0.0.1/api/tags"],
])("OLLAMA_HOST=%s is probed at %s", async (host, probed) => {
  seedUsage([
    { provider: "anthropic", account: "oauth|account:a|org:org-p", limitId: "anthropic:7d", pct: 99 },
    { provider: "openai-codex", limitId: "openai-codex:primary", pct: 99 },
  ]);
  const saved = process.env.OLLAMA_HOST;
  process.env.OLLAMA_HOST = host;
  // A static import cannot work: OLLAMA_HOST is read when the module initializes, so load a fresh copy.
  // The query is encoded: a "/" in it would make Bun resolve the module's relative imports from the wrong directory.
  const { default: freshGuard } = await import(
    `../extensions/anthropic-usage-guard.ts?host=${encodeURIComponent(host)}`
  );
  if (saved === undefined) delete process.env.OLLAMA_HOST;
  else process.env.OLLAMA_HOST = saved;
  const guard = usageHarness(
    () => ({ provider: "anthropic", id: "claude-sonnet-5" }),
    () => undefined,
    freshGuard,
  );
  const fetch = blockNetwork();
  fetch.mockResolvedValue(new Response(JSON.stringify({ models: [] })));

  await guard.sessionStart();

  expect(String(fetch.mock.calls[0]?.[0])).toBe(probed);
});
