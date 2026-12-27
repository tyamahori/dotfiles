import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { Database } from "bun:sqlite";
import ruleTable from "../agents/command-rules.json";

const root = resolve(import.meta.dir, "..");
const snapshot = resolve(root, "agents/skills/agent-usage-review/scripts/snapshot.sh");
const reason = (id: string, client: "claude" | "codex" | "omp") => {
  const rule = ruleTable.rules.find((r) => r.id === id)!;
  return (rule.reasons as Record<string, string> | undefined)?.[client] ?? rule.reason!;
};

test("snapshot counts repeated failures per client, class, and session from all three log formats", () => {
  const scratch = resolve(root, ".agent-msgs/scratch");
  mkdirSync(scratch, { recursive: true });
  const home = mkdtempSync(resolve(scratch, "usage-snapshot-"));
  const now = new Date().toISOString();
  const old = "2020-01-01T00:00:00.000Z";
  const jsonl = (path: string, rows: unknown[]) => {
    mkdirSync(dirname(resolve(home, path)), { recursive: true });
    writeFileSync(resolve(home, path), rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  };

  const claudeResult = (text: string, isError: boolean, timestamp = now) => ({
    type: "user",
    timestamp,
    message: { content: [{ type: "tool_result", is_error: isError, content: text }] },
  });
  const commitReject = "commit-msg: subject-only message for a 12-line change";
  jsonl(".claude/projects/p/a.jsonl", [
    claudeResult(`PreToolUse:Bash hook error: ${reason("shell-read-search", "claude")}`, true),
    claudeResult(`PreToolUse:Bash hook error: ${reason("shell-read-search", "claude")}`, true),
    claudeResult(commitReject, true),
    // Not an error: printing the rule text must not count.
    claudeResult(reason("bare-python", "claude"), false),
    // Reading the hook source shows the pattern, not a numbered rejection.
    claudeResult("commit-msg: subject-only message for a [0-9]+-line change", true),
    // Before the window.
    claudeResult(commitReject, true, old),
  ]);
  // A second CLAUDE_CONFIG_DIR profile: its sessions count like the default one's.
  jsonl(".claude-team/projects/p/b.jsonl", [
    claudeResult(`PreToolUse:Bash hook error: ${reason("shell-read-search", "claude")}`, true),
    claudeResult("<tool_use_error>File has not been read yet. Read it first.</tool_use_error>", true),
  ]);

  const codexOutput = (output: string) => ({ timestamp: now, payload: { type: "function_call_output", output } });
  jsonl(".codex/sessions/2026/x.jsonl", [
    codexOutput(`Command blocked by PreToolUse hook: ${reason("bare-python", "codex")}`),
    codexOutput("Script error:\nCommand blocked by PreToolUse hook: something this table has no rule for"),
    codexOutput("ordinary output"),
    { timestamp: now, payload: { type: "item_completed", item: { type: "HookPrompt" } } },
  ]);

  const ompMessage = (role: string, text: string, toolName?: string) => ({
    type: "message",
    timestamp: now,
    message: { role, toolName, content: [{ type: "text", text }] },
  });
  jsonl(".omp/agent/sessions/s.jsonl", [
    ompMessage("toolResult", reason("brew-upgrade", "omp"), "bash"),
    ompMessage(
      "user",
      "[lint-on-edit] shellcheck found issues in the file you just edited — fix them now:\nx.sh:1:6: note: Double quote [SC2086]",
    ),
  ]);

  // Only jq and the base system: ccusage and omp stay out of the run, so
  // their sections come out empty instead of reaching the network.
  const bin = resolve(home, "bin");
  mkdirSync(bin);
  symlinkSync(Bun.which("jq")!, resolve(bin, "jq"));

  try {
    const run = spawnSync(Bun.which("bash")!, [snapshot, "--days", "7"], {
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LC_ALL: "C" },
      encoding: "utf8",
    });
    expect(run.status).toBe(0);
    const table = run.stdout.split("### 繰り返し失敗")[1].split("###")[0];
    const rows = table.split("\n").filter((line) => /^(OMP|Claude|Codex)\t/.test(line));
    // Sorted by sessions, then events (both descending), then client and class.
    expect(rows).toEqual([
      "Claude\tdeny:shell-read-search\t3\t2",
      "Claude\tcommit-msg-why\t1\t1",
      "Claude\tedit-before-read\t1\t1",
      "Codex\tdeny:bare-python\t1\t1",
      "Codex\tdeny:other\t1\t1",
      "Codex\tstop-hook\t1\t1",
      "OMP\tdeny:brew-upgrade\t1\t1",
      "OMP\tlint:shellcheck\t1\t1",
      "OMP\tlint:shellcheck:SC2086\t1\t1",
    ]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);

test("sandbox counts pair permission failures and retries without leaking commands or inferring approval", () => {
  const scratch = resolve(root, ".agent-msgs/scratch");
  mkdirSync(scratch, { recursive: true });
  const home = mkdtempSync(resolve(scratch, "usage-sandbox-"));
  const timestamp = new Date(Date.now() - 900_000).toISOString();
  const later = new Date(Date.parse(timestamp) + 600_000).toISOString();
  const command = "uv run private-argument";
  const log = (path: string, rows: unknown[]) => {
    mkdirSync(dirname(resolve(home, path)), { recursive: true });
    writeFileSync(resolve(home, path), rows.map((row) => JSON.stringify(row)).join("\n"));
  };
  const call = (id: string, outside = false, time = timestamp) => ({
    type: "assistant",
    timestamp: time,
    message: {
      content: [{ type: "tool_use", name: "Bash", id, input: { command, dangerouslyDisableSandbox: outside } }],
    },
  });
  const result = (id: string, error: boolean) => ({
    type: "user",
    timestamp,
    message: {
      content: [
        { type: "tool_result", tool_use_id: id, is_error: error, content: "Operation not permitted: private-path" },
      ],
    },
  });
  const execution = (id: string, cwd: string, exitCode: number) => ({
    timestamp,
    payload: {
      type: "item_completed",
      item: { type: "CommandExecution", id, cwd, command: [command], exit_code: exitCode, aggregated_output: "EPERM" },
    },
  });
  try {
    log(".claude-personal/projects/a/a.jsonl", [
      call("a"),
      result("a", true),
      call("b", true),
      result("b", false),
      call("c", true),
      result("c", false),
      call("d"),
      result("d", true),
      call("e", true, later),
    ]);
    log(".claude/projects/b/b.jsonl", [
      call("f", true),
      result("f", true),
      call("g"),
      result("g", true),
      call("h", true),
      { ...result("h", false), toolUseResult: { backgroundTaskId: "task" } },
    ]);
    log(".codex/sessions/a.jsonl", [execution("a", "x", 1), execution("b", "y", 0), execution("c", "x", 0)]);
    const omp = (id: string, isError: boolean) => [
      {
        type: "message",
        timestamp,
        message: { role: "assistant", content: [{ type: "toolCall", name: "bash", id, arguments: { command } }] },
      },
      {
        type: "message",
        timestamp,
        message: { role: "toolResult", toolName: "bash", toolCallId: id, isError, content: [{ text: "EACCES" }] },
      },
    ];
    const running = omp("d", false);
    log(".omp/agent/sessions/a.jsonl", [
      ...omp("a", true),
      ...omp("b", false),
      ...omp("c", true),
      running[0],
      { ...running[1], message: { ...running[1].message, details: { async: { state: "running" } } } },
    ]);
    const bin = resolve(home, "bin");
    mkdirSync(bin);
    symlinkSync(Bun.which("jq")!, resolve(bin, "jq"));
    const run = spawnSync(Bun.which("bash")!, [snapshot], {
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LC_ALL: "C" },
      encoding: "utf8",
    });
    expect(run.status).toBe(0);
    const table = run.stdout.split("### 繰り返し失敗")[1].split("###")[0];
    expect(table).not.toMatch(/private-|records-incomplete\t/);
    expect(
      table
        .split("\n")
        .filter((line) => line.includes("\tsandbox:"))
        .sort(),
    ).toEqual([
      "Claude\tsandbox:outside-unmatched\t3\t2",
      "Claude\tsandbox:permission-error\t3\t2",
      "Claude\tsandbox:retry-outside\t2\t2",
      "Claude\tsandbox:retry-outside-ok\t1\t1",
      "Codex\tsandbox:permission-error\t1\t1",
      "Codex\tsandbox:retry\t1\t1",
      "Codex\tsandbox:retry-ok\t1\t1",
      "OMP\tsandbox:permission-error\t2\t1",
      "OMP\tsandbox:retry\t2\t1",
      "OMP\tsandbox:retry-ok\t1\t1",
    ]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);

test("snapshot counts days spanned by human input in local time, not UTC", () => {
  const scratch = resolve(root, ".agent-msgs/scratch");
  mkdirSync(scratch, { recursive: true });
  const home = mkdtempSync(resolve(scratch, "usage-snapshot-"));
  // A JST calendar day two days ago, inside the --days 7 window.
  const day = new Date(Date.now() - 2 * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
  const next = new Date(Date.parse(`${day}T12:00:00+09:00`) + 86_400_000).toLocaleDateString("sv-SE", {
    timeZone: "Asia/Tokyo",
  });
  const at = (date: string, time: string) => new Date(`${date}T${time}:00+09:00`).toISOString();
  const session = (name: string, first: string, second: string) => {
    const path = resolve(home, `.claude/projects/p/${name}.jsonl`);
    mkdirSync(dirname(path), { recursive: true });
    const human = (timestamp: string) => ({
      type: "user",
      timestamp,
      origin: { kind: "human" },
      message: { content: "hi" },
    });
    const rows = [
      human(first),
      { type: "assistant", timestamp: first, message: { id: `${name}-1`, model: "m", usage: { input_tokens: 10 } } },
      human(second),
    ];
    writeFileSync(path, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  };
  // 08:30 and 09:30 JST fall on two UTC dates but one local day.
  session("same-local-day", at(day, "08:30"), at(day, "09:30"));
  // 23:30 and 00:30 JST fall on one UTC date but two local days.
  session("crosses-local-midnight", at(day, "23:30"), at(next, "00:30"));

  const bin = resolve(home, "bin");
  mkdirSync(bin);
  symlinkSync(Bun.which("jq")!, resolve(bin, "jq"));

  try {
    const run = spawnSync(Bun.which("bash")!, [snapshot, "--days", "7"], {
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LC_ALL: "C", TZ: "Asia/Tokyo" },
      encoding: "utf8",
    });
    expect(run.status).toBe(0);
    const section = run.stdout.split("## 警告フラグ: Claude セッション")[1].split("\n## ")[0];
    const flagged = section
      .split("\n")
      .filter((line) => line.includes("\tdays="))
      .map((line) => line.split("\t").slice(0, 2).join("\t"));
    expect(flagged).toEqual(["crosses-local-midnight\tdays=2"]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);

test("snapshot reports a failed stats freshness check when stats.db cannot be queried", () => {
  const scratch = resolve(root, ".agent-msgs/scratch");
  mkdirSync(scratch, { recursive: true });
  const home = mkdtempSync(resolve(scratch, "usage-snapshot-"));
  const now = new Date().toISOString();
  const sessions = resolve(home, ".omp/agent/sessions");
  mkdirSync(sessions, { recursive: true });
  writeFileSync(
    resolve(sessions, "s.jsonl"),
    JSON.stringify({
      type: "message",
      timestamp: now,
      message: { role: "assistant", content: [{ type: "text", text: "hi" }] },
    }) + "\n",
  );
  // The freshness query reads tool_calls too; a DB without it makes sqlite3 fail.
  const db = resolve(home, ".omp/stats.db");
  const created = spawnSync("sqlite3", [db, "CREATE TABLE messages (timestamp INTEGER);"]);
  expect(created.status).toBe(0);

  const bin = resolve(home, "bin");
  mkdirSync(bin);
  // Linux keeps jq and sqlite3 in the Nix profile, outside /usr/bin.
  for (const tool of ["jq", "sqlite3"]) symlinkSync(Bun.which(tool)!, resolve(bin, tool));
  const omp = resolve(bin, "omp");
  writeFileSync(omp, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

  try {
    const run = spawnSync(Bun.which("bash")!, [snapshot, "--days", "7"], {
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LC_ALL: "C" },
      encoding: "utf8",
    });
    expect(run.status).toBe(0);
    const line = run.stdout.split("\n").find((l) => l.startsWith("- stats freshness:"))!;
    expect(line).toContain("失敗");
    expect(run.stdout).toContain("OMP stats:** 取得不能");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);

test("snapshot reports outdated and missing OMP plugins but omits matching pins", () => {
  const scratch = resolve(root, ".agent-msgs/scratch");
  mkdirSync(scratch, { recursive: true });
  const home = mkdtempSync(resolve(scratch, "usage-pins-"));
  try {
    const script = resolve(home, "agents/skills/agent-usage-review/scripts/snapshot.sh");
    mkdirSync(dirname(script), { recursive: true });
    writeFileSync(script, readFileSync(snapshot));
    mkdirSync(resolve(home, "omp"));
    writeFileSync(resolve(home, "omp/plugins.txt"), "@example/old 2.0.0\ncurrent 1.0.0\nmissing 3.0.0");
    const bin = resolve(home, "bin");
    mkdirSync(bin);
    symlinkSync(Bun.which("jq")!, resolve(bin, "jq"));
    writeFileSync(
      resolve(bin, "omp"),
      `#!/bin/sh
echo '{"npm":[{"name":"@example/old","version":"1.0.0"},{"name":"current","version":"1.0.0"}]}'`,
      { mode: 0o755 },
    );
    const run = spawnSync(Bun.which("bash")!, [script], {
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LC_ALL: "C" },
      encoding: "utf8",
    });
    expect(run.status).toBe(0);
    const line = run.stdout.split("\n").find((row) => row.startsWith("- plugins:"));
    expect(line).toContain("@example/old (expected 2.0.0, installed 1.0.0)");
    expect(line).toContain("missing (expected 3.0.0, installed (absent))");
    expect(line).not.toContain("current");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);

test("snapshot marks the ccusage sections unavailable when ccusage prints nothing", () => {
  const scratch = resolve(root, ".agent-msgs/scratch");
  mkdirSync(scratch, { recursive: true });
  const home = mkdtempSync(resolve(scratch, "usage-snapshot-"));
  const bin = resolve(home, "bin");
  mkdirSync(bin);
  symlinkSync(Bun.which("jq")!, resolve(bin, "jq"));
  writeFileSync(resolve(bin, "ccusage"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });

  try {
    const run = spawnSync(Bun.which("bash")!, [snapshot, "--days", "7"], {
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LC_ALL: "C" },
      encoding: "utf8",
    });
    expect(run.status).toBe(0);
    const body = (heading: string) => run.stdout.split(heading)[1].split("\n## ")[0].trim().split("\n").slice(1);
    expect(body("## 日次合計 (agent 別)")).toEqual(["(取得不能: `ccusage daily` が出力を返さない)"]);
    expect(body("## コスト上位セッション")).toEqual(["(取得不能: `ccusage session` が出力を返さない)"]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);

test("snapshot counts closed and active WAL generations for agy and distinguishes missing data", () => {
  const scratch = resolve(root, ".agent-msgs/scratch");
  mkdirSync(scratch, { recursive: true });
  const home = mkdtempSync(resolve(scratch, "usage-snapshot-"));
  const conversation = (id: string, generations: number, store = "antigravity-cli") => {
    const conversations = resolve(home, ".gemini", store, "conversations");
    mkdirSync(conversations, { recursive: true });
    const db = new Database(resolve(conversations, `${id}.db`));
    if (id === "bloated" || id === "active") db.run("pragma journal_mode=wal");
    db.run("create table gen_metadata (idx integer primary key, data blob)");
    for (let i = 0; i < generations; i++) db.run("insert into gen_metadata (idx) values (?)", [i]);
    return db;
  };
  const closed = resolve(home, ".gemini/antigravity-cli/conversations/bloated.db");
  const bloated = conversation("bloated", 2);
  // Bun can leave both sidecars behind on close. Flush the rows before removing them.
  bloated.run("pragma wal_checkpoint(truncate)");
  bloated.close();
  rmSync(`${closed}-wal`, { force: true });
  rmSync(`${closed}-shm`, { force: true });
  conversation("lean", 4).close();
  conversation("lean", 1, "antigravity").close(); // Same ID: prefer the CLI count.
  conversation("desktop", 2, "antigravity").close();
  conversation("empty", 0).close();
  writeFileSync(resolve(home, ".gemini/antigravity-cli/conversations/broken.db"), "invalid");
  // "missing" has no DB: its generations stay unknown.
  const sessions = {
    session: [
      { agent: "antigravity", period: "lean", totalTokens: 200_000, totalCost: 0 },
      { agent: "claude", period: "c", totalTokens: 900_000, totalCost: 5 },
      { agent: "antigravity", period: "bloated", totalTokens: 400_000, totalCost: 0 },
      { agent: "antigravity", period: "active", totalTokens: 450_000, totalCost: 0 },
      { agent: "antigravity", period: "missing", totalTokens: 50_000, totalCost: 0 },
      { agent: "antigravity", period: "desktop", totalTokens: 350_000, totalCost: 0 },
      { agent: "antigravity", period: "empty", totalTokens: 20_000, totalCost: 0 },
      { agent: "antigravity", period: "broken", totalTokens: 10_000, totalCost: 0 },
    ],
  };
  writeFileSync(resolve(home, "sessions.json"), JSON.stringify(sessions));
  const bin = resolve(home, "bin");
  mkdirSync(bin);
  symlinkSync(Bun.which("jq")!, resolve(bin, "jq"));
  writeFileSync(resolve(bin, "ccusage"), '#!/bin/sh\n[ "$1" = session ] && cat "$HOME/sessions.json"\n', {
    mode: 0o755,
  });

  const temp = resolve(home, "tmp");
  mkdirSync(temp);
  const original = readFileSync(closed);
  const active = conversation("active", 3); // Committed in the WAL, exactly at the threshold.
  try {
    const run = spawnSync(Bun.which("bash")!, [snapshot, "--days", "7"], {
      env: { HOME: home, TMPDIR: temp, PATH: `${bin}:/usr/bin:/bin`, LC_ALL: "C" },
      encoding: "utf8",
    });
    expect(run.status).toBe(0);
    expect(readFileSync(closed)).toEqual(original);
    expect([...new Bun.Glob("**/session.db").scanSync(temp)]).toEqual([]);
    // Drop the criteria comment and the blank line under it.
    const body = run.stdout.split("## agy (Antigravity) セッション")[1].split("\n## ")[0].trim().split("\n").slice(2);
    expect(body).toEqual([
      "sessions\tknown_generations\ttotal_tokens\tover_per_gen_limit\tunknown_sessions",
      "7\t11\t1480000\t2\t2",
      "",
      "session\tgenerations\ttotal_tokens\ttokens_per_gen",
      "active\t3\t450000\t150000",
      "bloated\t2\t400000\t200000",
      "desktop\t2\t350000\t175000",
      "lean\t4\t200000\t50000",
      "missing\t-\t50000\t-",
      "empty\t0\t20000\t-",
      "broken\t-\t10000\t-",
    ]);
  } finally {
    active.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);

test("snapshot flags a Codex session by its peak context and counts truncated tool outputs", () => {
  const scratch = resolve(root, ".agent-msgs/scratch");
  mkdirSync(scratch, { recursive: true });
  const home = mkdtempSync(resolve(scratch, "usage-snapshot-"));
  const now = new Date().toISOString();
  const tokens = (input: number) => ({
    type: "event_msg",
    timestamp: now,
    payload: {
      type: "token_count",
      info: { last_token_usage: { input_tokens: input, cached_input_tokens: input - 1000, total_tokens: input + 100 } },
    },
  });
  const output = (text: string) => ({
    type: "response_item",
    timestamp: now,
    payload: { type: "custom_tool_call_output", output: [{ type: "input_text", text }] },
  });
  const session = (name: string, rows: unknown[]) => {
    const path = resolve(home, `.codex/sessions/2026/${name}.jsonl`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  };
  // Grew past 200k inside a turn, then ended small after compaction.
  session("peaked", [
    tokens(250_000),
    tokens(50_000),
    output("Script completed\nhead…46182 tokens truncated…tail"),
    output("Script completed\nall of it"),
  ]);
  session("steady", [tokens(60_000), tokens(70_000)]);

  const bin = resolve(home, "bin");
  mkdirSync(bin);
  symlinkSync(Bun.which("jq")!, resolve(bin, "jq"));

  try {
    const run = spawnSync(Bun.which("bash")!, [snapshot, "--days", "7"], {
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LC_ALL: "C" },
      encoding: "utf8",
    });
    expect(run.status).toBe(0);
    const body = (heading: string) => run.stdout.split(heading)[1].split("\n## ")[0].trim().split("\n");
    const flagged = body("## 警告フラグ: Codex セッション").filter((line) => line.includes("\tin="));
    expect(flagged).toEqual(["peaked\tin=300000\tcached=298000\thit=99%\tfinal_ctx=50100\tpeak_ctx=250000"]);
    expect(body("## Codex tool 出力の切り詰め").slice(-2)).toEqual([
      "tool_outputs\ttruncated\ttruncated_share\tdropped_tokens",
      "2\t1\t50%\t46182",
    ]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);

test("snapshot hands every existing Claude profile to ccusage", () => {
  const scratch = resolve(root, ".agent-msgs/scratch");
  mkdirSync(scratch, { recursive: true });
  const home = mkdtempSync(resolve(scratch, "usage-snapshot-"));
  // .claude-team is absent on this machine; a missing profile is skipped.
  for (const profile of [".claude", ".claude-personal"])
    mkdirSync(resolve(home, profile, "projects"), { recursive: true });
  const bin = resolve(home, "bin");
  mkdirSync(bin);
  symlinkSync(Bun.which("jq")!, resolve(bin, "jq"));
  writeFileSync(resolve(bin, "ccusage"), '#!/bin/sh\nprintf "%s" "$CLAUDE_CONFIG_DIR" > "$HOME/profiles"\n', {
    mode: 0o755,
  });

  try {
    const run = spawnSync(Bun.which("bash")!, [snapshot, "--days", "7"], {
      // The caller's own profile must not narrow the scan.
      env: {
        HOME: home,
        PATH: `${bin}:/usr/bin:/bin`,
        LC_ALL: "C",
        CLAUDE_CONFIG_DIR: resolve(home, ".claude-personal"),
      },
      encoding: "utf8",
    });
    expect(run.status).toBe(0);
    expect(readFileSync(resolve(home, "profiles"), "utf8")).toBe(`${home}/.claude,${home}/.claude-personal`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);

test("snapshot counts main sessions that answered first on a non-default model without choosing one", () => {
  const scratch = resolve(root, ".agent-msgs/scratch");
  mkdirSync(scratch, { recursive: true });
  const home = mkdtempSync(resolve(scratch, "usage-snapshot-"));
  const now = new Date().toISOString();
  const jsonl = (path: string, rows: unknown[]) => {
    mkdirSync(dirname(resolve(home, path)), { recursive: true });
    writeFileSync(resolve(home, path), rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  };
  const reply = (provider: string, model: string) => ({
    type: "message",
    timestamp: now,
    message: { role: "assistant", provider, model, content: [] },
  });
  const sol = reply("openai-codex", "gpt-6.1-sol");
  mkdirSync(resolve(home, ".omp/agent"), { recursive: true });
  writeFileSync(
    resolve(home, ".omp/agent/config.yml"),
    "modelRoles:\n  default: openai-codex/gpt-6.3-astra , anthropic/claude-opus-5-5\n",
  );
  jsonl(".omp/agent/sessions/p/first.jsonl", [reply("openai-codex", "gpt-6.3-astra")]);
  // Inherited the fallback model through a handoff: counted, twice.
  jsonl(".omp/agent/sessions/p/a.jsonl", [sol, sol]);
  jsonl(".omp/agent/sessions/p/b.jsonl", [sol]);
  // Started on the default, then fell back later in the session: not a start on another model.
  jsonl(".omp/agent/sessions/p/c.jsonl", [reply("anthropic", "claude-opus-5-5"), sol]);
  // The user picked the model before the first answer.
  jsonl(".omp/agent/sessions/p/d.jsonl", [
    { type: "model_change", timestamp: now, model: "openai-codex/gpt-6.1-sol" },
    sol,
  ]);
  // A subagent runs on its own role's model.
  jsonl(".omp/agent/sessions/p/a/Reviewer.jsonl", [reply("openai-codex", "gpt-6-astra")]);

  const bin = resolve(home, "bin");
  mkdirSync(bin);
  symlinkSync(Bun.which("jq")!, resolve(bin, "jq"));

  try {
    const run = spawnSync(Bun.which("bash")!, [snapshot, "--days", "7"], {
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LC_ALL: "C" },
      encoding: "utf8",
    });
    expect(run.status).toBe(0);
    const section = run.stdout.split("### 既定外モデルで始まった main セッション")[1].split("###")[0];
    const rows = section.split("\n").filter((line) => line.includes("\t") && !line.startsWith("model\t"));
    expect(rows).toEqual(["openai-codex/gpt-6.1-sol\t2"]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);

test("snapshot measures conversation growth across auxiliary calls but bills all calls", () => {
  const scratch = resolve(root, ".agent-msgs/scratch");
  mkdirSync(scratch, { recursive: true });
  const home = mkdtempSync(resolve(scratch, "usage-snapshot-"));
  mkdirSync(resolve(home, ".omp/agent/sessions"), { recursive: true });
  const db = new Database(resolve(home, ".omp/stats.db"));
  db.exec(`
    CREATE TABLE messages (
      session_file TEXT, timestamp INTEGER, input_tokens INTEGER, purpose TEXT,
      model TEXT DEFAULT 'sample', agent_type TEXT DEFAULT 'main', cache_read_tokens INTEGER DEFAULT 0,
      cache_write_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0, cost_total REAL DEFAULT 1
    );
    CREATE TABLE tool_calls (timestamp INTEGER);
    INSERT INTO messages (session_file, timestamp, input_tokens, purpose) VALUES
      ('steady', unixepoch()*1000-4, 80000, NULL),
      ('steady', unixepoch()*1000-3, 250000, 'summary'),
      ('steady', unixepoch()*1000-2, 1000, 'title'),
      ('steady', unixepoch()*1000-1, 81000, NULL),
      ('jump', unixepoch()*1000-3, 20000, NULL),
      ('jump', unixepoch()*1000-2, 70000, 'summary'),
      ('jump', unixepoch()*1000-1, 70000, NULL),
      ('peak', unixepoch()*1000-1, 200000, NULL);
  `);
  db.close();
  const bin = resolve(home, "bin");
  mkdirSync(bin);
  for (const tool of ["jq", "sqlite3"]) symlinkSync(Bun.which(tool)!, resolve(bin, tool));
  writeFileSync(resolve(bin, "omp"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });

  try {
    const run = spawnSync(Bun.which("bash")!, [snapshot, "--days", "7"], {
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LC_ALL: "C" },
      encoding: "utf8",
    });
    expect(run.status).toBe(0);
    const section = run.stdout.split("### Context growth")[1].split("###")[0];
    const rows = section.split("\n").filter((line) => line.includes("\t") && !line.startsWith("session_file\t"));
    expect(rows).toEqual(["peak\tmain\t1\t200000\t0\t1", "jump\tmain\t2\t70000\t50000\t1"]);
    expect(run.stdout).toContain("sample\tmain\t8\t3\t772000\t0\t0\t0.0%\t0\t8.0");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);
