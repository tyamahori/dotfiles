import { execFileSync } from "node:child_process";
import { closeSync, constants, fstatSync, openSync, opendirSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Skill } from "./agent-reform.ts";

const DAY = 86_400_000;
// Compare local calendar dates without DST arithmetic. The last day ends at collection time.
const localDay = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY;
const iso = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);

/** Latest addition of the current path (including a reintroduction), never filesystem mtime. */
export function introductions(root: string): Map<string, number> {
  const git = (args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      // The variable, not `--no-lazy-fetch`: a git older than 2.44 rejects the
      // flag, and every skill then reports an unknown age.
      env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
      maxBuffer: 1024 * 1024,
    });
  const dates = new Map<string, number>();
  try {
    if (git(["rev-parse", "--is-shallow-repository"]).trim() !== "false") return dates;
    const log = git([
      "log",
      "--no-renames",
      "--diff-filter=A",
      "--format=%ct",
      "--name-only",
      "--",
      "agents/skills/*/SKILL.md",
    ]);
    let date: number | undefined;
    for (const line of log.split("\n")) {
      if (/^\d+$/.test(line)) date = localDay(new Date(Number(line) * 1000));
      const name = /^agents\/skills\/([^/]+)\/SKILL\.md$/.exec(line)?.[1];
      if (name && date !== undefined && !dates.has(name)) dates.set(name, date);
    }
  } catch {
    // Without complete local history no skill qualifies as established.
    return new Map();
  }
  return dates;
}

// Bound scans and read only regular files so stray entries cannot exhaust memory, block or redirect the ledger.
function weeklyEnds(dir: string, today: number): number[] {
  const entries = opendirSync(dir);
  const ends: number[] = [];
  try {
    for (let i = 0; i < 4096; i++) {
      const entry = entries.readSync();
      if (!entry) return ends.sort((a, b) => b - a);
      const stamp = /^weekly-(\d{4}-\d\d-\d\d)\.md$/.exec(entry.name)?.[1];
      if (!stamp) continue;
      const day = Date.parse(stamp) / DAY;
      if (day <= today && iso(day) === stamp) ends.push(day);
    }
    throw new Error("Too many directory entries");
  } finally {
    entries.closeSync();
  }
}

function readSnapshot(path: string): string | undefined {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 512 * 1024) return;
    const bytes = Buffer.alloc(stat.size);
    if (readSync(fd, bytes) === bytes.length) return bytes.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

const signals: Record<string, string[]> = {
  "Claude Code": ["skill_tool"],
  Codex: ["skill_file_read"],
  OMP: ["skill_prompt", "skill_file_read", "skill_prompt,skill_file_read", "skill_file_read,skill_prompt"],
};

type Counts = { activations: number; sessions: number };
type Week = Map<string, Counts>;

function parseRow(line: string) {
  const fields = line.split("\t");
  const [agent, name, activations, sessions, signal] = fields;
  if (fields.length !== 5 || !Object.hasOwn(signals, agent) || !signals[agent].includes(signal)) return;
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(name)) return;
  if (![activations, sessions].every((value) => /^[1-9]\d{0,8}$/.test(value))) return;
  // The producer deduplicates events by ID and sessions by file independently.
  return { agent, name, activations: Number(activations), sessions: Number(sessions) };
}

function parseWeek(text: string, end: number, catalog: Set<string>): Week | "unverified" | undefined {
  const compact = (day: number) => iso(day).replaceAll("-", "");
  const lines = text.split(/\r?\n/);
  if (lines[0] !== `# usage snapshot ${compact(end - 6)}..${compact(end)}`) return;
  const section = lines.indexOf("## スキル発火シグナル");
  if (section < 0 || lines.lastIndexOf(lines[section]) !== section) return;
  // The weekly writer redirects stdout directly to the file. Require the next heading.
  const stop = lines.findIndex((line, i) => i > section && line.startsWith("## "));
  const header = lines.indexOf("agent\tskill\tactivations\tsessions\tsignal", section + 1);
  if (header < 0 || stop <= header) return;
  const rows = lines.slice(header + 1, stop).filter(Boolean);
  // The writer emits the same marker when collection fails and when no events were found.
  if (rows.length === 1 && rows[0] === "(対象期間に発火シグナルなし)") return "unverified";
  return parseRows(rows, catalog);
}

function parseRows(rows: string[], catalog: Set<string>): Week | undefined {
  const week: Week = new Map();
  if (!rows.length) return;
  const seen = new Set<string>();
  for (const line of rows) {
    const row = parseRow(line);
    if (!row || seen.has(`${row.agent}:${row.name}`)) return;
    seen.add(`${row.agent}:${row.name}`);
    if (!catalog.has(row.name)) continue;
    const total = week.get(row.name) ?? { activations: 0, sessions: 0 };
    total.activations += row.activations;
    total.sessions += row.sessions;
    week.set(row.name, total);
  }
  return week;
}

function selectWeeks(dir: string, today: number, catalog: Set<string>, issues: Set<string>) {
  const weeks: Week[] = [];
  let latest: number | undefined;
  let previous: number | undefined;
  for (const end of weeklyEnds(dir, today).slice(0, 32)) {
    if (previous !== undefined && previous - end < 7) continue;
    const text = readSnapshot(join(dir, `weekly-${iso(end)}.md`));
    const week = text && parseWeek(text, end, catalog);
    if (!week) {
      issues.add("malformed");
      continue;
    }
    latest ??= end;
    previous = end;
    if (week === "unverified") {
      issues.add(week);
      weeks.push(new Map());
    } else {
      weeks.push(week);
    }
    if (weeks.length === 4) break;
  }
  return { weeks, latest, previous };
}

function coverage(dir: string, today: number, catalog: Set<string>) {
  const issues = new Set<string>();
  try {
    const { weeks, latest, previous } = selectWeeks(dir, today, catalog, issues);
    if (weeks.length < 4) issues.add("missing");
    const end = latest ?? today;
    if (today - end >= 7) issues.add("stale");
    if (weeks.length && previous !== end - 7 * (weeks.length - 1)) issues.add("gap");
    return { weeks, issues, start: end - 27 };
  } catch (error) {
    const missing = error instanceof Error && "code" in error && error.code === "ENOENT";
    issues.add(missing ? "missing" : "unreadable");
    return { weeks: [], issues, start: today - 27 };
  }
}

function candidate(skill: Skill, activations: number, age: string, reportsReady: boolean): string {
  if (!reportsReady) return "hold: coverage";
  if (age !== "established") return `hold: ${age}`;
  if (activations === 0) return "check coverage";
  if (skill.body >= 8192 && activations >= 8) return "compare shorter body";
  return "—";
}

function totals(weeks: Week[], name: string): Counts {
  let activations = 0;
  let sessions = 0;
  for (const week of weeks) {
    const counts = week.get(name);
    if (!counts) continue;
    activations += counts.activations;
    sessions += counts.sessions;
  }
  return { activations, sessions };
}

export function skillLifecycle(
  skills: Skill[],
  dates: ReadonlyMap<string, number>,
  dir = join(homedir(), ".local/state/agent-usage"),
  now = new Date(),
): string[] {
  const { weeks, issues, start } = coverage(dir, localDay(now), new Set(skills.map((skill) => skill.name)));
  const reportsReady = issues.size === 0;
  const lines = [
    "## Skill lifecycle (review only)",
    `Weekly reports: ${weeks.length}/4${reportsReady ? "" : `; ${[...issues].join(", ")}`}.`,
    "Coverage: partial. Gaps include Monday after the weekly run and SKILL.md path reads by Claude Code and OMP.",
    "? means no signal was recorded; actual usage is unknown.",
    "Signals and session counts sum clients and weeks, not successes or unique tasks. Git age is relative to the window.",
    "",
    "| Skill | Listed B | Body B | Routed | Git age | Signals | Sessions | Review candidate |",
    "|---|---:|---:|---|---|---:|---:|---|",
  ];
  for (const skill of skills) {
    const added = dates.get(skill.name);
    const age = added === undefined ? "unknown" : added > start ? "young" : "established";
    const { activations, sessions } = totals(weeks, skill.name);
    const counts = activations ? `${activations} | ${sessions}` : "? | ?";
    const review = candidate(skill, activations, age, reportsReady);
    lines.push(
      `| ${skill.name} | ${skill.listed} | ${skill.body} | ${skill.routed} | ${age} | ${counts} | ${review} |`,
    );
  }
  return lines;
}
