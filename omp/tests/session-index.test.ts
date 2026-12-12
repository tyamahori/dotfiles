import { afterAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Handler = (event: unknown, ctx: unknown) => void;

const stateHome = mkdtempSync(join(tmpdir(), "session-index-ext-"));
const index = join(stateHome, "agent-sessions", "sessions.jsonl");

// extension は読み込まれた時点で索引の置き場所を決めるので、読み込む前に差し替える。
const savedStateHome = process.env.XDG_STATE_HOME;
process.env.XDG_STATE_HOME = stateHome;
const { default: sessionIndex } = await import("../extensions/session-index");

afterAll(() => {
  if (savedStateHome === undefined) delete process.env.XDG_STATE_HOME;
  else process.env.XDG_STATE_HOME = savedStateHome;
  rmSync(stateHome, { recursive: true, force: true });
});

// どのテストも空の索引から始める。
beforeEach(() => rmSync(join(stateHome, "agent-sessions"), { recursive: true, force: true }));

// OMP がセッションを開始したときと同じ呼び出しをする。file が無いのは transcript を持たないセッション。
function start(session: { file?: string; id?: string }, event: unknown = { reason: "startup" }) {
  let handler: Handler | undefined;
  sessionIndex({
    on(name: string, registered: Handler) {
      if (name === "session_start") handler = registered;
    },
  });
  handler?.(event, { sessionManager: { getSessionFile: () => session.file, getSessionId: () => session.id } });
  const lines = existsSync(index) ? readFileSync(index, "utf8").trimEnd().split("\n") : [];
  return lines.map((line) => JSON.parse(line));
}

test("a session start is recorded with its identifiers and paths, timestamped to the second like the Claude and Codex hook", () => {
  expect(start({ file: "/t/s1.jsonl", id: "s1" }, { reason: "resume" })).toEqual([
    {
      ts: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/),
      agent: "omp",
      session_id: "s1",
      source: "resume",
      cwd: process.cwd(),
      transcript_path: "/t/s1.jsonl",
    },
  ]);
});

test("a session without an id is recorded under its transcript's file name, and a missing reason as null", () => {
  expect(start({ file: "/t/from-file.jsonl" }, {})).toMatchObject([{ session_id: "from-file", source: null }]);
});

test("a later session start adds a line and keeps the earlier one", () => {
  start({ file: "/t/first.jsonl", id: "first" });
  const records = start({ file: "/t/second.jsonl", id: "second" });
  expect(records.map((record) => record.session_id)).toEqual(["first", "second"]);
});

test("a session without a transcript writes nothing", () => {
  expect(start({ id: "ephemeral" })).toEqual([]);
  expect(existsSync(index)).toBe(false);
});

test("the session starts even when the index cannot be written", () => {
  writeFileSync(join(stateHome, "agent-sessions"), "a file where the directory should be");
  expect(start({ file: "/t/blocked.jsonl", id: "blocked" })).toEqual([]);
  // 同じ入力でも、置き場所が空いていれば書かれる。上の空の結果は書き込みの失敗によるもの。
  rmSync(join(stateHome, "agent-sessions"));
  mkdirSync(join(stateHome, "agent-sessions"));
  expect(start({ file: "/t/blocked.jsonl", id: "blocked" })).toHaveLength(1);
});
