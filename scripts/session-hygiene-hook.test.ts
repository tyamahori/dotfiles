import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const hook = resolve(import.meta.dir, "session-hygiene-hook");
const dir = mkdtempSync(join(tmpdir(), "session-hygiene-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const HOUR = 60 * 60 * 1000;
// The hook compares calendar days in local time. Run it in a zone where it is about noon now, so
// a transcript written two hours ago is still today's at whatever hour the suite runs.
// POSIX reads `XXX<n>` as n hours west of UTC.
const hoursWestOfUtc = new Date().getUTCHours() - 12;

// Starts a session the way Claude Code and Codex do; `warning` is the text the agent is given.
function start(payload: unknown) {
  const r = Bun.spawnSync([hook], {
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      XDG_CACHE_HOME: join(dir, "cache"),
      TZ: `XXX${hoursWestOfUtc}`,
    },
    stdin: Buffer.from(typeof payload === "string" ? payload : JSON.stringify(payload)),
  });
  const out = r.stdout.toString();
  const warning: string = out ? JSON.parse(out).hookSpecificOutput.additionalContext : "";
  return { code: r.exitCode, warning, stderr: r.stderr.toString() };
}

function resume(name: string, bytes: number, idleMs: number) {
  const file = join(dir, `${name}.jsonl`);
  writeFileSync(file, "");
  truncateSync(file, bytes);
  const lastWrite = new Date(Date.now() - idleMs);
  utimesSync(file, lastWrite, lastWrite);
  return start({ source: "resume", transcript_path: file });
}

const silent = { code: 0, warning: "", stderr: "" };

test("the second compaction of a session warns, the first does not", () => {
  expect(start({ source: "compact", session_id: "s1" })).toEqual(silent);
  expect(start({ source: "compact", session_id: "s1" }).warning).toContain("compacted 2 times");
  // Another session has its own count.
  expect(start({ source: "compact", session_id: "s2" })).toEqual(silent);
});

test("resuming a transcript last written on an earlier day warns with that day", () => {
  const lastDay = new Date(Date.now() - 48 * HOUR - hoursWestOfUtc * HOUR).toISOString().slice(0, 10);
  expect(resume("days-old", 10, 48 * HOUR).warning).toContain(`last activity ${lastDay}`);
});

test.each([
  ["over 5MB, idle two hours", 5_000_001, 2 * HOUR, "~5MB"],
  ["exactly 5MB, idle two hours", 5_000_000, 2 * HOUR, ""],
  ["over 5MB, idle half an hour", 5_000_001, HOUR / 2, ""],
])("same-day resume of a transcript %s", (name, bytes, idleMs, want) => {
  const { code, warning } = resume(name, bytes, idleMs);
  expect(code).toBe(0);
  if (want) expect(warning).toContain(want);
  else expect(warning).toBe("");
});

test.each([
  ["a new session", { source: "startup", session_id: "s3" }],
  ["a resume whose transcript is gone", { source: "resume", transcript_path: join(dir, "gone.jsonl") }],
  ["a payload that is not JSON", "not json"],
])("stays silent and never fails on %s", (_name, payload) => {
  expect(start(payload)).toEqual(silent);
});
