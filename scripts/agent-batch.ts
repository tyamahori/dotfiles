// agent-batch: run several briefs unattended, each in its own worktree, and
// report which ones met their done contract.
//
// Why: one interactive session finishes one task at a time, and the person is
// the clock. Independent tasks do not need that: each brief here carries its
// goal, checks, and scope, the runner opens the done contract from it (so the
// acceptance checks are the person's, not the agent's), starts a headless agent
// per worktree, and afterwards runs `done-contract verify` itself. The verdict
// in the summary is that verification, never the agent's own report.
//
// It never pushes, merges, or deletes: the result is a branch per brief for
// the person to review. docs/agent-batch.md has the usage.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

export type Brief = {
  slug: string;
  goal: string;
  checks: string[];
  evidence: string[];
  scope: string[];
  guard: boolean;
  body: string;
};
type Verdict = "met" | "unmet" | "not started";
export type Result = {
  slug: string;
  verdict: Verdict;
  branch: string;
  worktree: string;
  note: string;
  minutes: number;
};
type Settings = { root: string; agent: string[]; jobs: number; timeoutMinutes: number };

const DONE_CONTRACT = join(import.meta.dir, "done-contract");
const WORKTREE_COPY = join(import.meta.dir, "worktree-include-copy");
// Each argv was run against its installed CLI; see docs/agent-batch.md.
const AGENTS: Record<string, string[]> = {
  claude: ["claude", "-p", "{prompt}"],
  codex: ["codex", "exec", "{prompt}"],
  omp: ["omp", "-p", "--no-session", "{prompt}"],
};
export function promptTail(timeoutMinutes: number, startedAt = new Date()): string {
  const deadline = new Date(startedAt.getTime() + timeoutMinutes * 60_000).toISOString();
  return `

---
You are running unattended in a dedicated Git worktree on its own branch.
Time budget: ${timeoutMinutes} minutes (started ${startedAt.toISOString()}, hard stop at ${deadline}; each \`done-contract verify\` check times out after 600s).
A done contract is already open for this task: run \`done-contract status\` first. Pace your work so \`done-contract verify\` passes and you commit your work on this branch (with a message that says why) before the hard stop. Do not push, open a pull request, or touch other branches. If the task cannot be finished, stop and say exactly what blocks it.`;
}

class UsageError extends Error {}

function strings(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new UsageError(`${field} must be a list of strings`);
  }
  return value as string[];
}

function frontMatter(path: string, text: string): Record<string, unknown> {
  try {
    const meta = Bun.YAML.parse(text);
    if (meta !== null && typeof meta === "object" && !Array.isArray(meta)) return meta as Record<string, unknown>;
  } catch (error) {
    // A YAML mistake is the brief's author's to fix, not a crash of the runner.
    throw new UsageError(
      `${path}: the front matter is not valid YAML: ${error instanceof Error ? error.message : error}`,
    );
  }
  throw new UsageError(`${path}: the front matter must be a YAML mapping (goal, checks, scope)`);
}

export function parseBrief(path: string): Brief {
  const slug = basename(path).replace(/\.md$/, "");
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) throw new UsageError(`${path}: name the brief <lowercase-and-dashes>.md`);
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(readFileSync(path, "utf8"));
  if (!match) throw new UsageError(`${path}: a brief starts with a front matter block (goal, checks, scope)`);
  const meta = frontMatter(path, match[1]);
  if (typeof meta.goal !== "string" || !meta.goal.trim()) throw new UsageError(`${path}: goal is required`);
  if (!match[2].trim()) throw new UsageError(`${path}: the body, which is the prompt, is empty`);
  const checks = strings(meta.checks, "checks");
  // Without a check the runner cannot tell a finished unit from an untouched one.
  if (checks.length === 0) throw new UsageError(`${path}: checks needs at least one command`);
  return {
    slug,
    goal: meta.goal,
    checks,
    evidence: strings(meta.evidence, "evidence"),
    scope: strings(meta.scope, "scope"),
    guard: meta.guard === true,
    body: match[2].trim(),
  };
}

const GLOB_SYNTAX = /[*?[\]{}!]/;

/**
 * Why two briefs could touch the same file, if they could. Both branches would pass and then
 * conflict at merge, so the batch refuses before any agent starts. The matcher is the one
 * `done-contract verify` applies to changed files (Bun.Glob), over the files at HEAD. Globs are
 * not intersected in general: a file neither brief names and HEAD does not hold goes unseen.
 */
export function scopeOverlap(a: Brief, b: Brief, tracked: string[]): string | undefined {
  const open = [a, b].find((brief) => brief.scope.length === 0);
  if (open) return `${open.slug} declares no scope, so it may touch any file`;
  const same = a.scope.find((pattern) => b.scope.includes(pattern));
  if (same) return `both list ${same}`;
  const within = (brief: Brief) => {
    const globs = brief.scope.map((pattern) => new Bun.Glob(pattern));
    return (path: string) => globs.some((glob) => glob.match(path));
  };
  const inA = within(a);
  const inB = within(b);
  // A path written out in a scope may be a file the brief creates, so HEAD need not hold it.
  const named = [...a.scope, ...b.scope].filter((pattern) => !GLOB_SYNTAX.test(pattern));
  const shared = [...named, ...tracked].find((path) => inA(path) && inB(path));
  return shared === undefined ? undefined : `both may touch ${shared}`;
}

function overlaps(briefs: Brief[], root: string): string[] {
  if (briefs.length < 2) return [];
  // -z keeps non-ASCII names unquoted; --full-tree lists from the root whatever the cwd.
  const listed = spawnSync("git", ["ls-tree", "-r", "-z", "--name-only", "--full-tree", "HEAD"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  // An empty list would pass every pair of globs, so a failed listing stops the batch.
  if (listed.status !== 0) throw new UsageError(`cannot list the files at HEAD: ${listed.stderr.trim()}`);
  const tracked = listed.stdout.split("\0").filter((path) => path !== "");
  const found: string[] = [];
  for (const [index, a] of briefs.entries()) {
    for (const b of briefs.slice(index + 1)) {
      const why = scopeOverlap(a, b, tracked);
      if (why) found.push(`${a.slug} and ${b.slug} overlap: ${why}`);
    }
  }
  return found;
}

function run(command: string, args: string[], cwd: string): { ok: boolean; output: string } {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}${result.error?.message ?? ""}`.trim();
  return { ok: result.status === 0, output };
}

/** Create the branch and worktree and open the contract. Returns why it could not, if so. */
function prepare(root: string, brief: Brief, worktree: string): string | undefined {
  const branch = `batch/${brief.slug}`;
  if (run("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], root).ok) {
    return `branch ${branch} already exists; review and remove it, or rename the brief`;
  }
  mkdirSync(dirname(worktree), { recursive: true });
  const added = run("git", ["worktree", "add", "-q", "-b", branch, worktree, "HEAD"], root);
  if (!added.ok) return added.output;
  // Gitignored local files the project lists in .worktreeinclude (.env and the like).
  const copied = run(WORKTREE_COPY, [root, worktree], root);
  if (!copied.ok) return copied.output;
  const flags = [
    ...brief.checks.flatMap((check) => ["--check", check]),
    ...brief.evidence.flatMap((path) => ["--evidence", path]),
    ...brief.scope.flatMap((glob) => ["--scope", glob]),
    ...(brief.guard ? ["--guard"] : []),
  ];
  const opened = run(DONE_CONTRACT, ["new", "--goal", brief.goal, ...flags], worktree);
  return opened.ok ? undefined : opened.output;
}

async function runAgent(settings: Settings, brief: Brief, worktree: string, log: string): Promise<string> {
  const tail = promptTail(settings.timeoutMinutes);
  const argv = settings.agent.map((part) => (part === "{prompt}" ? brief.body + tail : part));
  let child: ReturnType<typeof Bun.spawn>;
  try {
    child = Bun.spawn(argv, {
      cwd: worktree,
      // An explicit stdin, so a CLI that reads it cannot wait forever.
      stdin: "ignore",
      stdout: Bun.file(log),
      stderr: Bun.file(`${log}.err`),
    });
  } catch (error) {
    // A missing CLI must not take the other briefs, or the summary, down with it.
    return `agent could not start: ${error instanceof Error ? error.message : String(error)}`;
  }
  const timer = setTimeout(() => child.kill(), settings.timeoutMinutes * 60_000);
  const exit = await child.exited;
  clearTimeout(timer);
  if (child.signalCode) return `agent stopped by ${child.signalCode} (time limit ${settings.timeoutMinutes} min)`;
  return exit === 0 ? "" : `agent exited ${exit}`;
}

async function runJob(settings: Settings, briefPath: string): Promise<Result> {
  const started = Date.now();
  const brief = parseBrief(briefPath);
  const worktree = `${settings.root}.batch/${brief.slug}`;
  const result = (verdict: Verdict, note: string): Result => ({
    slug: brief.slug,
    verdict,
    branch: `batch/${brief.slug}`,
    worktree,
    note,
    minutes: Math.round((Date.now() - started) / 6000) / 10,
  });

  const refused = prepare(settings.root, brief, worktree);
  if (refused) return result("not started", refused.split("\n")[0]);

  const logDir = join(settings.root, ".agent-msgs/batch");
  mkdirSync(logDir, { recursive: true });
  const agentNote = await runAgent(settings, brief, worktree, join(logDir, `${brief.slug}.log`));

  // The verdict: the runner's own verification, whatever the agent reported.
  const verified = run(DONE_CONTRACT, ["verify"], worktree);
  writeFileSync(join(logDir, `${brief.slug}.verify.txt`), `${verified.output}\n`);
  const dirty = run("git", ["status", "--porcelain", "--", ".", ":(exclude).agent-msgs"], worktree).output !== "";
  const notes = [agentNote, dirty ? "uncommitted changes left in the worktree" : ""].filter((note) => note !== "");
  return result(verified.ok ? "met" : "unmet", notes.join("; "));
}

/** Run the briefs with at most `jobs` agents at a time, keeping the input order in the results. */
export async function runBatch(settings: Settings, briefs: string[]): Promise<Result[]> {
  const results: Result[] = Array.from({ length: briefs.length });
  let next = 0;
  const worker = async () => {
    while (next < briefs.length) {
      const index = next;
      next += 1;
      results[index] = await runJob(settings, briefs[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(settings.jobs, briefs.length) }, worker));
  return results;
}

const ESCAPED_PIPE = String.raw`\|`;

export function summary(results: Result[]): string {
  const rows = results.map(
    (r) =>
      `| ${r.slug} | ${r.verdict} | ${r.minutes} | \`${r.branch}\` | ${r.note.replaceAll("|", ESCAPED_PIPE) || "—"} |`,
  );
  const met = results.filter((r) => r.verdict === "met").length;
  return [
    `${met} of ${results.length} briefs met their done contract.`,
    "",
    "| brief | verdict | minutes | branch | note |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
    "",
    "Agent output and each verification are under .agent-msgs/batch/. Nothing was pushed.",
    "Review a branch with `git log -p main..batch/<brief>`; drop one with `git worktree remove <path>`",
    "and `git branch -D batch/<brief>`.",
  ].join("\n");
}

const USAGE = `agent-batch: run briefs unattended, one worktree and one done contract each.

  agent-batch [--agent claude|codex|omp] [--agent-cmd "<argv with {prompt}>"] [--jobs N]
              [--timeout-minutes M] <brief.md>...

A brief is a Markdown file named <slug>.md:

  ---
  goal: CSV import rejects duplicate rows
  checks:
    - bun test ./src/import.test.ts
  scope:
    - src/import*
  ---
  The prompt for the agent: background, what to build, what to leave alone.

Run it from the repository's main checkout, on the commit the work should start from. Each brief
gets the branch batch/<slug> in a worktree next to the repository. The verdict per brief is
\`done-contract verify\` run by this script after the agent exits. Defaults: --agent claude,
--jobs 3, --timeout-minutes 60. Exits 1 when any brief is not met. Two briefs that could touch the same
file (overlapping scope, or no scope at all) are refused before any agent starts, with exit 2.`;

function numberFlag(flags: Map<string, string>, name: string, fallback: number): number {
  const value = Number(flags.get(name) ?? fallback);
  if (Number.isNaN(value) || value <= 0) throw new UsageError(`${name} takes a positive number`);
  return value;
}

/** How many agents run at once: below one, no worker would start and the summary would have no rows. */
function jobsFlag(flags: Map<string, string>): number {
  const value = numberFlag(flags, "--jobs", 3);
  if (!Number.isInteger(value)) throw new UsageError("--jobs takes a whole number, 1 or more");
  return value;
}

const OPTIONS = new Set(["--agent", "--agent-cmd", "--jobs", "--timeout-minutes", "--help"]);

function agentCommand(flags: Map<string, string>): string[] {
  const custom = flags.get("--agent-cmd");
  const agent = custom ? custom.trim().split(/\s+/) : AGENTS[flags.get("--agent") ?? "claude"];
  if (!agent) throw new UsageError(`--agent is one of ${Object.keys(AGENTS).join(", ")}`);
  if (!agent.includes("{prompt}")) throw new UsageError("--agent-cmd needs a {prompt} argument");
  return agent;
}

function parseArgs(args: string[]): { flags: Map<string, string>; briefs: string[] } {
  const flags = new Map<string, string>();
  const briefs: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith("--")) {
      briefs.push(resolve(arg));
      continue;
    }
    // An unknown option used to be dropped together with the argument after it,
    // so a mistyped flag in front of a brief skipped that brief and ran the rest.
    if (!OPTIONS.has(arg)) throw new UsageError(`unknown option ${arg}; see agent-batch --help`);
    index += 1;
    flags.set(arg, args[index] ?? "");
  }
  return { flags, briefs };
}

async function main(args: string[]): Promise<number> {
  const { flags, briefs } = parseArgs(args);
  if (briefs.length === 0 || flags.has("--help")) throw new UsageError(USAGE);
  const missing = briefs.find((brief) => !existsSync(brief));
  if (missing) throw new UsageError(`no such brief: ${missing}`);
  const top = run("git", ["rev-parse", "--show-toplevel"], process.cwd());
  if (!top.ok) throw new UsageError("agent-batch runs inside a Git repository");
  const clashes = overlaps(briefs.map(parseBrief), top.output);
  if (clashes.length > 0) {
    throw new UsageError(
      [...clashes, "Narrow the scopes so no two briefs share a file, or run those briefs one after the other."].join(
        "\n",
      ),
    );
  }

  const settings: Settings = {
    root: top.output,
    agent: agentCommand(flags),
    jobs: jobsFlag(flags),
    timeoutMinutes: numberFlag(flags, "--timeout-minutes", 60),
  };
  console.error("agent-batch: keep this machine awake (lid open) until the summary prints.");
  const results = await runBatch(settings, briefs);
  console.log(summary(results));
  return results.every((r) => r.verdict === "met") ? 0 : 1;
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(error.message);
    process.exitCode = 2;
  }
}
