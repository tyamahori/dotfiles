import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const hook = resolve(import.meta.dir, "session-index-hook");
const dir = mkdtempSync(join(tmpdir(), "session-index-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const PATH = process.env.PATH ?? "/usr/bin:/bin";
const indexUnder = (stateHome: string) => join(stateHome, "agent-sessions", "sessions.jsonl");

// Starts a session the way Claude Code and Codex do. Each test gets its own state directory.
function start(name: string, payload: unknown, agent = "claude") {
  const stateHome = join(dir, name);
  const r = Bun.spawnSync([hook, agent], {
    env: { PATH, XDG_STATE_HOME: stateHome },
    stdin: Buffer.from(typeof payload === "string" ? payload : JSON.stringify(payload)),
  });
  const index = indexUnder(stateHome);
  const lines = existsSync(index) ? readFileSync(index, "utf8").trimEnd().split("\n") : [];
  return { code: r.exitCode, records: lines.map((line) => JSON.parse(line)) };
}

test("a session start is recorded with its identifiers and paths, and nothing else from the payload", () => {
  const { code, records } = start(
    "full",
    { session_id: "s1", source: "resume", cwd: "/work", transcript_path: "/t/s1.jsonl", prompt: "secret words" },
    "codex",
  );
  expect(code).toBe(0);
  expect(records).toEqual([
    {
      ts: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/),
      agent: "codex",
      session_id: "s1",
      source: "resume",
      cwd: "/work",
      transcript_path: "/t/s1.jsonl",
    },
  ]);
});

test("a payload with only a session id records null for what it does not carry", () => {
  const { records } = start("bare", { session_id: "s2" });
  expect(records).toMatchObject([{ session_id: "s2", source: null, cwd: null, transcript_path: null }]);
});

test("a later session start adds a line and keeps the earlier one", () => {
  start("twice", { session_id: "first" });
  const { records } = start("twice", { session_id: "second" });
  expect(records.map((record) => record.session_id)).toEqual(["first", "second"]);
});

test.each([
  ["no session id", { source: "startup", cwd: "/work" }],
  ["an empty session id", { session_id: "" }],
  ["a payload that is not JSON", "not json"],
])("writes nothing and never fails on %s", (name, payload) => {
  expect(start(name, payload)).toEqual({ code: 0, records: [] });
});

test("an index location that cannot be written does not fail the session", () => {
  mkdirSync(join(dir, "blocked"));
  writeFileSync(join(dir, "blocked", "agent-sessions"), "a file where the directory should be");
  expect(start("blocked", { session_id: "s3" }).code).toBe(0);
});

test("without XDG_STATE_HOME the index goes under ~/.local/state", () => {
  const home = join(dir, "home");
  const r = Bun.spawnSync([hook, "claude"], {
    env: { PATH, HOME: home },
    stdin: Buffer.from(JSON.stringify({ session_id: "s4" })),
  });
  expect(r.exitCode).toBe(0);
  expect(readFileSync(indexUnder(join(home, ".local/state")), "utf8")).toContain('"session_id":"s4"');
});

test("with neither HOME nor XDG_STATE_HOME the session still starts", () => {
  // An empty HOME would resolve to the filesystem root, which a root user can write to.
  const rootIndex = indexUnder("/.local/state");
  const rootIndexBefore = existsSync(rootIndex) ? readFileSync(rootIndex, "utf8") : undefined;
  const r = Bun.spawnSync([hook, "claude"], {
    env: { PATH },
    stdin: Buffer.from(JSON.stringify({ session_id: "s5" })),
    cwd: dir,
  });
  expect({ code: r.exitCode, stderr: r.stderr.toString() }).toEqual({ code: 0, stderr: "" });
  // Nothing may land in the working directory or the filesystem root instead.
  expect(existsSync(join(dir, ".local"))).toBe(false);
  expect(existsSync(rootIndex) ? readFileSync(rootIndex, "utf8") : undefined).toBe(rootIndexBefore);
});
