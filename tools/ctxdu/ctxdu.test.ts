import { expect, test, beforeAll, afterAll } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "ctxdu-"));
const candidate = process.env.CTXDU_TEST_BINARY;
const binary = candidate || join(home, "ctxdu");
beforeAll(() => {
  if (candidate) return;
  const build = Bun.spawnSync(["blood", "build", "--release", "-o", binary], { cwd: import.meta.dir });
  expect(build.exitCode, build.stderr.toString()).toBe(0);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));
const root = join(home, ".omp/agent/sessions");
mkdirSync(join(root, "nested"), { recursive: true });
function invoke(...args: string[]) {
  return Bun.spawnSync([binary, ...args], { env: { ...process.env, HOME: home, TZ: "Asia/Tokyo" } });
}
function report(...args: string[]) {
  const r = invoke("--json", ...args);
  expect(r.exitCode, r.stderr.toString()).toBe(0);
  return JSON.parse(r.stdout.toString());
}
const now = new Date();
function message(payload: object, date = now) {
  return JSON.stringify({ type: "message", timestamp: date, message: payload });
}
const call = (id: string, path: string) => ({ type: "toolCall", id, name: "read", arguments: { path } });
const result = (
  toolName: string,
  content: unknown,
  extra: { toolCallId?: string; isError?: boolean } = {},
  date = now,
) => message({ role: "toolResult", toolName, content, ...extra, details: "hidden" }, date);
const sample = join(home, "one.jsonl");
const source = [
  JSON.stringify({ type: "session", cwd: "/demo" }),
  message({
    role: "assistant",
    content: [
      call("a", "a:1-2"),
      call("b", "/demo/a:3+5"),
      call("c", "a"),
      { type: "toolCall", name: "bash", arguments: { command: "hidden" } },
    ],
  }),
  result(
    "read",
    [
      { type: "image", data: "hidden" },
      { type: "text", text: "猫" },
      { type: "text", text: "\n" },
    ],
    { toolCallId: "b" },
  ),
  result("bash", "hidden"),
  result("read", "xyz", { toolCallId: "a" }),
  result("read", "!", { toolCallId: "c", isError: true }),
  result("zero", []),
  "",
  "{broken",
  result("bash", "extra") + "trailing",
  '{"type":',
].join("\r\n");
writeFileSync(sample, source);

test("counts UTF-8 bytes once, links out-of-order reads and omits bodies", () => {
  const r = report(sample);
  expect([r.sessions, r.calls, r.bytes, r.skipped]).toEqual([1, 5, 14, 3]);
  expect(r.tools).toEqual([
    { name: "read", calls: 3, bytes: 8 },
    { name: "bash", calls: 1, bytes: 6 },
    { name: "zero", calls: 1, bytes: 0 },
  ]);
  expect(r.repeated).toEqual([{ path: "/demo/a", calls: 2 }]);
  expect(r.largest.map((o: { line: number }) => o.line)).toEqual([4, 3, 5, 6]);
  expect(JSON.stringify(r)).not.toContain("hidden");
  expect(readFileSync(sample, "utf8")).toBe(source);
});

test("filters records inside mixed sessions; latest by mtime; ignores directory symlinks", () => {
  const recent = join(root, "nested", "new.jsonl");
  const older = join(root, "old.jsonl");
  const prior = new Date(now.getTime() - 3 * 86400000);
  const old = new Date(now.getTime() - 9 * 86400000);
  writeFileSync(older, result("grep", "1234", {}, prior));
  utimesSync(older, prior, prior);
  writeFileSync(recent, [result("read", "a"), result("bash", "bb", {}, old)].join("\n"));
  symlinkSync(root, join(root, "nested", "back"));
  symlinkSync(sample, join(root, "alias.jsonl"));
  expect(report().bytes).toBe(5);
  expect(report("--agent", "omp", "--days", "7").sessions).toBe(2);
  expect(report("--today").bytes).toBe(1);
  expect(report("--days", "10").bytes).toBe(7);
  expect(report("--session", "latest").bytes).toBe(3);
  expect(report(root).bytes).toBe(7);
});

test("today splits two records on the same UTC date at local midnight", () => {
  const file = join(home, "midnight.jsonl");
  const jst = 9 * 3600000;
  const midnight = Math.floor((Date.now() + jst) / 86400000) * 86400000 - jst;
  writeFileSync(
    file,
    [result("bash", "previous", {}, new Date(midnight - 1)), result("read", "current", {}, new Date(midnight))].join(
      "\n",
    ),
  );
  expect(report("--today", file).tools).toEqual([{ name: "read", calls: 1, bytes: 7 }]);
});

test("ranks repeated reads by count and limits the report to ten paths", () => {
  const file = join(home, "paths.jsonl");
  const rows = [JSON.stringify({ type: "session", cwd: "/project" })];
  for (let n = 2; n <= 12; n++) {
    for (let i = 0; i < n; i++) {
      const toolCallId = `${n}-${i}`;
      rows.push(
        message({ role: "assistant", content: [call(toolCallId, `p${n}`)] }),
        result("read", "ok", { toolCallId }),
      );
    }
  }
  writeFileSync(file, rows.join("\n"));
  expect(report(file).repeated).toEqual(
    Array.from({ length: 10 }, (_, i) => ({
      path: `/project/p${12 - i}`,
      calls: 12 - i,
    })),
  );
  const [largest, repeated] = invoke(file).stdout.toString().split("\nRepeated reads\n");
  expect(largest).toContain("paths.jsonl:3 /project/p2");
  expect(repeated).toContain("12  /project/p12");
  expect(repeated).not.toContain("/project/p2\n");
});

test("keeps largest ten and escapes control characters in text", () => {
  const file = join(home, "sizes.jsonl");
  writeFileSync(file, Array.from({ length: 13 }, (_, i) => result("a\x1b[2J", "x".repeat(i))).join("\n"));
  expect(report(file).largest.map((o: { bytes: number }) => o.bytes)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
  const out = invoke(file).stdout.toString();
  expect(out).not.toContain("\x1b");
  expect(out).toContain("78 UTF-8 bytes");
});

test("empty and zero text do not divide by zero; errors have nonzero status", () => {
  const file = join(home, "empty.jsonl");
  writeFileSync(file, "");
  expect(report(file).calls).toBe(0);
  writeFileSync(file, result("image", [{ type: "image", data: "base64" }]));
  expect(invoke(file).stdout.toString()).toContain("0 UTF-8 bytes");
  for (const args of [
    ["--days"],
    ["--days", "0"],
    ["--today", "--days", "1"],
    ["--session", "latest", "--today"],
    ["--agent", "other"],
    ["--bad"],
  ]) {
    expect(invoke(...args).exitCode).toBe(2);
  }
  expect(invoke(join(home, "absent")).exitCode).toBe(1);
});
