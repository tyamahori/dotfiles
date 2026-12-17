import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { introductions, skillLifecycle } from "./agent-reform-lifecycle.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "reform-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const skills = ["heavy", "light", "manual", "routed", "new", "unknown"].map((name) => ({
  name,
  listed: 42,
  body: name === "heavy" ? 8192 : 8191,
  routed: name !== "manual",
}));
const start = Date.UTC(2024, 1, 27) / 86_400_000;
const dates = new Map([
  ["heavy", start],
  ["light", start],
  ["manual", start - 1],
  ["routed", start],
  ["new", start + 1],
]);
const empty = "(対象期間に発火シグナルなし)";
const header = "agent\tskill\tactivations\tsessions\tsignal";
const signal = "OMP\theavy\t2\t1\tskill_file_read";
const other = "Claude Code\tprivate:plugin\t1\t1\tskill_tool";
const now = new Date(2024, 2, 26);

function snapshot(period: string, rows: string) {
  return `# usage snapshot ${period}

## 日次合計 (agent 別)
private-before
## スキル発火シグナル

> 明示的な skill 起動、または SKILL.md / skill:// の読込を集計する。

${header}
${rows}

## ツール鮮度 (brew outdated)
private-after
`;
}

function fourWeeks([first, second, third, latest] = [other, other, signal, other]) {
  writeFileSync(join(dir, "weekly-2024-03-04.md"), snapshot("20240227..20240304", first));
  writeFileSync(join(dir, "weekly-2024-03-11.md"), snapshot("20240305..20240311", second));
  writeFileSync(join(dir, "weekly-2024-03-18.md"), snapshot("20240312..20240318", third));
  writeFileSync(join(dir, "weekly-2024-03-25.md"), snapshot("20240319..20240325", latest));
}

test("only the newest four nonoverlapping weeks contribute, combining clients without disclosing noncatalog input", () => {
  fourWeeks([
    other,
    other,
    signal,
    [
      "Claude Code\theavy\t2\t2\tskill_tool",
      "Codex\theavy\t1\t2\tskill_file_read",
      "OMP\theavy\t3\t1\tskill_prompt,skill_file_read",
      "OMP\tlight\t8\t4\tskill_file_read,skill_prompt",
      "Claude Code\tprivate:plugin\t99\t1\tskill_tool",
    ].join("\n"),
  ]);
  writeFileSync(join(dir, "weekly-2024-02-26.md"), snapshot("20240220..20240226", signal));
  writeFileSync(join(dir, "weekly-2024-03-24.md"), snapshot("20240318..20240324", signal));
  writeFileSync(join(dir, "weekly-2024-04-01.md"), snapshot("20240326..20240401", signal));
  const text = skillLifecycle(skills, dates, dir, now).join("\n");
  expect(text).toContain("Weekly reports: 4/4");
  expect(text).not.toContain("complete");
  expect(text).toContain("Monday after the weekly run");
  expect(text).toContain("SKILL.md path reads by Claude Code and OMP");
  expect(text).toContain("heavy | 42 | 8192 | true | established | 8 | 6 | compare shorter body");
  expect(text).toContain("light | 42 | 8191 | true | established | 8 | 4 | —");
  expect(text).toContain("manual | 42 | 8191 | false | established | ? | ? | check coverage |");
  expect(text).toContain("routed | 42 | 8191 | true | established | ? | ? | check coverage |");
  expect(text).toContain("young | ? | ? | hold: young");
  expect(text).toContain("unknown | ? | ? | hold: unknown");
  expect(text).not.toContain("private");
  expect(text).not.toContain(dir);
});

test("an empty signal section can mean collection failed, even when all four reports exist", () => {
  fourWeeks([empty, empty, empty, empty]);
  const text = skillLifecycle(skills, dates, dir, now).join("\n");
  expect(text).toContain("4/4; unverified");
  expect(text).toContain("established | ? | ? | hold: coverage");
  expect(text).not.toContain("check coverage");
  expect(text).not.toContain("| 0 | 0 |");
});

test("one unverified week blocks comparisons but preserves recorded counts from the other weeks", () => {
  fourWeeks([signal, empty, signal, "Codex\theavy\t4\t2\tskill_file_read"]);
  const text = skillLifecycle(skills, dates, dir, now).join("\n");
  expect(text).toContain("4/4; unverified");
  expect(text).toContain("established | 8 | 4 | hold: coverage");
  expect(text).not.toContain("compare shorter body");
});

test("missing history, missing weeks, gaps and stale weeks cannot establish inactivity", () => {
  expect(introductions(dir).size).toBe(0);
  expect(skillLifecycle(skills, dates, join(dir, "absent"), now).join("\n")).toContain("0/4; missing");
  fourWeeks();
  const stale = skillLifecycle(skills, dates, dir, new Date(2024, 3, 1)).join("\n");
  expect(stale).toContain("4/4; stale");
  expect(stale).toContain("? | ? | hold: coverage");
  rmSync(join(dir, "weekly-2024-03-11.md"));
  const sparse = skillLifecycle(skills, dates, dir, now).join("\n");
  expect(sparse).toContain("3/4; missing, gap");
  expect(sparse).not.toContain("| 0 | 0 |");
  writeFileSync(join(dir, "weekly-2024-02-26.md"), snapshot("20240220..20240226", signal));
  expect(skillLifecycle(skills, dates, dir, now).join("\n")).toContain("4/4; gap");
});

test("a malformed or unfinished week cannot contribute even its valid rows or leak diagnostics", () => {
  fourWeeks();
  const valid = snapshot("20240319..20240325", signal);
  for (const bad of [
    valid.replace("20240319", "20240318"),
    valid.replace("20240325", "20240326"),
    valid.replace(header, "private-header"),
    valid.split("## ツール鮮度")[0],
    valid.replace(signal, ""),
    valid.replace(signal, `${signal}\n${empty}`),
    valid.replace(signal, `${signal}\n${signal}`),
    valid.replace(signal, `${signal}\nprivate-malformed`),
    valid.replace("skill_file_read", "private-signal"),
    valid.replace("OMP", "__proto__"),
    valid.replace("\t2\t1", "\t1\t0"),
    valid.replace("\t2\t1", "\t-1\t1"),
    valid.replace("\t2\t1", "\t9007199254740993\t1"),
    valid + "x".repeat(512 * 1024),
  ]) {
    writeFileSync(join(dir, "weekly-2024-03-25.md"), bad);
    const text = skillLifecycle(skills, dates, dir, now).join("\n");
    expect(text).toContain("3/4; malformed");
    expect(text).toContain("2 | 1 | hold: coverage");
    expect(text).not.toContain("private");
    expect(text).not.toContain("| 0 | 0 |");
  }
});

test("a dated symlink cannot supply evidence", () => {
  const path = join(dir, "private-file");
  writeFileSync(path, snapshot("20240319..20240325", signal));
  symlinkSync(path, join(dir, "weekly-2024-03-25.md"));
  const text = skillLifecycle(skills, dates, dir, now).join("\n");
  expect(text).toContain("0/4; unreadable");
  expect(text).not.toContain(path);
});

test("a reintroduced skill dates from its latest addition, on any installed git", () => {
  const skill = join(dir, "agents/skills/alpha");
  const identity = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid" };
  const commit = (message: string, date: string) => {
    const env = { ...process.env, ...identity, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
    env.GIT_COMMITTER_NAME = identity.GIT_AUTHOR_NAME;
    env.GIT_COMMITTER_EMAIL = identity.GIT_AUTHOR_EMAIL;
    execFileSync("git", ["add", "-A"], { cwd: dir });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-qm", message], { cwd: dir, env });
  };
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["config", "core.hooksPath", "/dev/null"], { cwd: dir });
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, "SKILL.md"), "first");
  commit("add", "2024-01-10T12:00:00");
  rmSync(skill, { recursive: true });
  writeFileSync(join(dir, "placeholder"), "");
  commit("remove", "2024-02-10T12:00:00");
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, "SKILL.md"), "second");
  commit("add again", "2024-03-10T12:00:00");
  expect([...introductions(dir)]).toEqual([["alpha", Date.UTC(2024, 2, 10) / 86_400_000]]);
});
