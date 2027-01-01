// done-contract: the acceptance checks of a task, declared before the first
// edit and enforced when the agent tries to end its turn.
//
// Why: "verify against the real artifact, not a self-report" was a prose rule
// that every host had to remember at the end of every task. Here the agent
// states the goal, the checks, and the scope once; `verify` runs the checks and
// records the worktree state they passed on; the Stop hook (Claude Code, Codex)
// and omp/extensions/done-gate.ts hold the turn open while a check is missing,
// failing, or older than the last edit. docs/done-contract.md has the usage.
//
// Not a security boundary: the agent can edit the contract file. It guards
// against forgetting and drift, the same way the lint hooks do.

import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { denyCommand } from "./command-policy.ts";

type CommandCheck = {
  id: string;
  kind: "cmd";
  run: string;
  status: "pending" | "pass" | "fail";
  /** Result on the worktree as it was when the check was declared. */
  baseline?: "pass" | "fail";
  /** Worktree state the last run saw; a pass on another state is stale. */
  state?: string;
  exit?: number | null;
  tail?: string;
};
type EvidenceCheck = { id: string; kind: "evidence"; path: string };
type Check = CommandCheck | EvidenceCheck;

export type Contract = {
  version: 1;
  id: string;
  goal: string;
  createdAt: string;
  /** Commit the task started from; changes are measured against it. */
  base: string;
  /** Paths already dirty at creation: the user's work, outside the scope check. */
  preexisting: string[];
  /** Globs the task may touch; empty means unrestricted. */
  scope: string[];
  checks: Check[];
  /** Declared with --guard: no check was failing first, so a pass only shows nothing broke. */
  guard?: true;
  /** Every change to the contract after creation, for the final report. */
  amendments: { at: string; what: string; why: string }[];
  parked?: { why: string; at: string };
  /** Consecutive blocked stops on one worktree state. */
  blocks?: { state: string; count: number };
  /** Every stop the gate refused: how often the turn would have ended unverified. */
  blockedStops?: number;
};

export type Worktree = { state: string; changed: string[] };

const CONTRACT_PATH = ".agent-msgs/done-contract.json";
const ARCHIVE_DIR = ".agent-msgs/done-contracts";
const AGENT_OUTPUT = ":(exclude).agent-msgs";
/** After this many blocked stops with no change to the worktree, let the turn end. */
const MAX_BLOCKS = 2;
const DEFAULT_TIMEOUT_SECONDS = 600;

class UsageError extends Error {}

// Absolute paths, not PATH lookups: a git, bash, or grep planted in a writable
// PATH directory must not run as the gate (Sonar S4036).
function git(root: string, args: string[], input?: string): string {
  const result = spawnSync("/usr/bin/git", ["-C", root, ...args], {
    encoding: "utf8",
    input,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim() || result.error?.message}`);
  return result.stdout;
}

function lines(output: string): string[] {
  return output.split("\0").filter((line) => line !== "");
}

export function toplevel(cwd: string): string | undefined {
  const result = spawnSync("/usr/bin/git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

function changedPaths(root: string, base: string): string[] {
  const tracked = lines(git(root, ["diff", "--name-only", "-z", base, "--", ".", AGENT_OUTPUT]));
  const untracked = lines(git(root, ["ls-files", "--others", "--exclude-standard", "-z", "--", ".", AGENT_OUTPUT]));
  // Code-unit order, as before: the worktree digest depends on it.
  return [...new Set([...tracked, ...untracked])].sort((a, b) => (a < b ? -1 : 1));
}

/**
 * Content identity of everything that differs from `base`. Keyed on file
 * content, not on HEAD, so committing verified work does not make it stale.
 */
export function worktree(root: string, base: string): Worktree {
  const changed = changedPaths(root, base);
  const present = changed.filter((path) => existsSync(join(root, path)) && statSync(join(root, path)).isFile());
  const hashes =
    present.length > 0
      ? git(root, ["hash-object", "--stdin-paths"], `${present.join("\n")}\n`)
          .trim()
          .split("\n")
      : [];
  const digest = createHash("sha256");
  for (const path of changed) {
    const index = present.indexOf(path);
    digest.update(`${path}\0${index === -1 ? "absent" : hashes[index]}\n`);
  }
  return { state: digest.digest("hex"), changed };
}

export function load(root: string, archivedId?: string): Contract | undefined {
  if (archivedId !== undefined && !/^dc-[a-f0-9]{8}$/.test(archivedId)) throw Error("Invalid archive id");
  const file = archivedId ? join(root, ARCHIVE_DIR, `${archivedId}.json`) : join(root, CONTRACT_PATH);
  if (!existsSync(file)) return undefined;
  return JSON.parse(readFileSync(file, "utf8")) as Contract;
}

function save(root: string, contract: Contract): void {
  mkdirSync(join(root, ".agent-msgs"), { recursive: true });
  writeFileSync(join(root, CONTRACT_PATH), `${JSON.stringify(contract, null, 2)}\n`);
}

function archive(root: string, contract: Contract): void {
  mkdirSync(join(root, ARCHIVE_DIR), { recursive: true });
  renameSync(join(root, CONTRACT_PATH), join(root, ARCHIVE_DIR, `${contract.id}.json`));
}

function outOfScope(contract: Contract, changed: string[]): string[] {
  if (contract.scope.length === 0) return [];
  const globs = contract.scope.map((pattern) => new Bun.Glob(pattern));
  const preexisting = new Set(contract.preexisting);
  return changed.filter((path) => !preexisting.has(path) && !globs.some((glob) => glob.match(path)));
}

function unmetCheck(root: string, check: Check, state: string, createdAt: string): string | undefined {
  if (check.kind === "evidence") {
    const file = join(root, check.path);
    const fresh = existsSync(file) && statSync(file).size > 0 && statSync(file).mtimeMs >= Date.parse(createdAt);
    return fresh ? undefined : `${check.id} evidence missing or older than the contract: ${check.path}`;
  }
  if (check.status === "pending") return `${check.id} not run: ${check.run}`;
  if (check.status === "fail") return `${check.id} failed (exit ${check.exit}): ${check.run}`;
  return check.state === state ? undefined : `${check.id} passed before the latest edits: ${check.run}`;
}

/** What still separates the worktree from "done"; empty when the contract is met. */
export function unmet(root: string, contract: Contract, tree: Worktree): string[] {
  const checks = contract.checks.flatMap((check) => unmetCheck(root, check, tree.state, contract.createdAt) ?? []);
  const stray = outOfScope(contract, tree.changed).map((path) => `outside the declared scope: ${path}`);
  return [...checks, ...stray];
}

export type StopDecision = { block: string } | { warn: string } | undefined;

/**
 * Decide whether a turn may end. Mutates and saves the contract (park is
 * single-use; blocked stops are counted per worktree state).
 */
export function decideStop(root: string, contract: Contract): StopDecision {
  if (contract.parked) {
    delete contract.parked;
    save(root, contract);
    return undefined;
  }
  const tree = worktree(root, contract.base);
  const open = unmet(root, contract, tree);
  if (open.length === 0) return undefined;
  const count = contract.blocks?.state === tree.state ? contract.blocks.count : 0;
  if (count >= MAX_BLOCKS) {
    return { warn: `done-contract ${contract.id} is still unmet (${contract.goal}):\n- ${open.join("\n- ")}` };
  }
  contract.blocks = { state: tree.state, count: count + 1 };
  contract.blockedStops = (contract.blockedStops ?? 0) + 1;
  save(root, contract);
  return {
    block: [
      `done-contract ${contract.id} is not met yet (${contract.goal}):`,
      ...open.map((item) => `- ${item}`),
      "",
      "Run `done-contract verify` and fix what fails. A file outside the scope is either reverted or,",
      'if the user agreed to it, declared with `done-contract add --scope <glob> --why "<reason>"`.',
      'If only the user can unblock this, run `done-contract park --why "<question>"` and ask them.',
      "Do not edit the contract file by hand, and do not report the task as complete while this stands.",
    ].join("\n"),
  };
}

// --- CLI ------------------------------------------------------------------

type Options = { checks: string[]; evidence: string[]; scope: string[]; flags: Map<string, string>; rest: string[] };

const LIST_OPTIONS: Record<string, "checks" | "evidence" | "scope"> = {
  "--check": "checks",
  "--evidence": "evidence",
  "--scope": "scope",
};
const BOOLEAN_FLAGS = new Set(["--replace", "--abandon", "--guard"]);

function parse(args: string[]): Options {
  const options: Options = { checks: [], evidence: [], scope: [], flags: new Map(), rest: [] };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith("--")) {
      options.rest.push(arg);
    } else if (BOOLEAN_FLAGS.has(arg)) {
      options.flags.set(arg, "true");
    } else {
      index += 1;
      const value = args[index];
      if (value === undefined) throw new UsageError(`${arg} needs a value`);
      const list = LIST_OPTIONS[arg];
      if (list) options[list].push(value);
      else options.flags.set(arg, value);
    }
  }
  return options;
}

function required(options: Options, flag: string): string {
  const value = options.flags.get(flag);
  if (!value?.trim()) throw new UsageError(`${flag} "<text>" is required`);
  return value;
}

function timeoutSeconds(options: Options): number {
  const timeout = Number(options.flags.get("--timeout") ?? DEFAULT_TIMEOUT_SECONDS);
  if (Number.isNaN(timeout) || timeout <= 0) throw new UsageError("--timeout takes seconds");
  return timeout;
}

function appendChecks(root: string, contract: Contract, options: Options): void {
  const timeout = timeoutSeconds(options);
  for (const run of options.checks) {
    // The shared command policy applies to check commands too: they run from
    // this script, where the PreToolUse deny hook no longer sees them.
    const denied = denyCommand(run, "codex", root);
    if (denied) throw new UsageError(`check refused by the command policy: ${run}\n${denied}`);
    const check: CommandCheck = { id: `c${contract.checks.length + 1}`, kind: "cmd", run, status: "pending" };
    // Run it once before any work: a check that already passes cannot show the
    // task was done, only that nothing broke.
    runCheck(root, check, timeout);
    contract.checks.push({ id: check.id, kind: "cmd", run, status: "pending", baseline: check.status });
  }
  for (const path of options.evidence) {
    contract.checks.push({ id: `c${contract.checks.length + 1}`, kind: "evidence", path });
  }
}

function describe(root: string, contract: Contract): string {
  const tree = worktree(root, contract.base);
  const open = unmet(root, contract, tree);
  const rows = contract.checks.map((check) => {
    if (check.kind !== "cmd") return `  ${check.id} [evidence] ${check.path}`;
    const before = check.baseline === "fail" ? "red before the work" : "already green before the work";
    return `  ${check.id} [${check.status}, ${before}] ${check.run}`;
  });
  return [
    `done-contract ${contract.id}: ${contract.goal}`,
    `scope: ${contract.scope.join(", ") || "(unrestricted)"}`,
    ...(contract.guard
      ? ["guard only: no check failed before the work, so passing shows nothing broke, not that the goal is met"]
      : []),
    "checks:",
    ...rows,
    ...contract.amendments.map((entry) => `amended: ${entry.what} — ${entry.why}`),
    open.length === 0 ? "status: met" : `status: unmet\n- ${open.join("\n- ")}`,
  ].join("\n");
}

function requireContract(root: string): Contract {
  const contract = load(root);
  if (!contract)
    throw new UsageError('no open contract here; start one with `done-contract new --goal "..." --check "..."`');
  return contract;
}

function commandNew(root: string, options: Options): string {
  const goal = required(options, "--goal");
  if (options.checks.length + options.evidence.length === 0) {
    throw new UsageError("a contract needs at least one --check <command> or --evidence <path>");
  }
  const previous = load(root);
  if (previous) {
    const open = unmet(root, previous, worktree(root, previous.base));
    if (open.length > 0 && !options.flags.has("--replace")) {
      throw new UsageError(
        `contract ${previous.id} (${previous.goal}) is still unmet; it may belong to another session.\n` +
          "Finish it, or pass --replace to archive it and start this one.",
      );
    }
  }
  const base = git(root, ["rev-parse", "HEAD"]).trim();
  const contract: Contract = {
    version: 1,
    id: `dc-${randomBytes(4).toString("hex")}`,
    goal,
    createdAt: new Date().toISOString(),
    base,
    preexisting: changedPaths(root, base),
    scope: options.scope,
    checks: [],
    amendments: [],
  };
  appendChecks(root, contract, options);
  const proves = contract.checks.some((check) => check.kind === "evidence" || check.baseline === "fail");
  if (!proves && !options.flags.has("--guard")) {
    throw new UsageError(
      "every check already passes before the work, so passing later proves nothing about the goal.\n" +
        "Declare a check that fails now and passes when the goal is met (a new test, a grep for the new behaviour).\n" +
        "For a change that must only keep behaviour (a refactor, a move), pass --guard to say so.",
    );
  }
  if (!proves) contract.guard = true;
  // Only now, so a refused contract leaves the previous one in place.
  if (previous) archive(root, previous);
  save(root, contract);
  return describe(root, contract);
}

function commandAdd(root: string, options: Options): string {
  const contract = requireContract(root);
  const why = required(options, "--why");
  const added = [...options.checks, ...options.evidence, ...options.scope.map((glob) => `scope ${glob}`)];
  if (added.length === 0) throw new UsageError("add needs --check, --evidence, or --scope");
  appendChecks(root, contract, options);
  contract.scope.push(...options.scope);
  contract.amendments.push({ at: new Date().toISOString(), what: `added ${added.join("; ")}`, why });
  save(root, contract);
  return describe(root, contract);
}

function commandDrop(root: string, options: Options): string {
  const contract = requireContract(root);
  const why = required(options, "--why");
  const dropped = contract.checks.filter((check) => options.rest.includes(check.id));
  if (dropped.length === 0) throw new UsageError("drop needs the id of an existing check (see `done-contract status`)");
  contract.checks = contract.checks.filter((check) => !dropped.includes(check));
  const what = dropped.map((check) => (check.kind === "cmd" ? check.run : check.path)).join("; ");
  contract.amendments.push({ at: new Date().toISOString(), what: `dropped ${what}`, why });
  save(root, contract);
  return describe(root, contract);
}

function runCheck(root: string, check: CommandCheck, timeoutSeconds: number): void {
  const result = spawnSync("/bin/bash", ["-c", check.run], {
    cwd: root,
    encoding: "utf8",
    timeout: timeoutSeconds * 1000,
    maxBuffer: 256 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trimEnd();
  check.exit = result.status;
  check.status = result.status === 0 ? "pass" : "fail";
  check.tail = result.error ? `${result.error.message}\n${output}`.slice(-2000) : output.slice(-2000);
}

function commandVerify(root: string, options: Options): { text: string; ok: boolean } {
  const contract = requireContract(root);
  const timeout = timeoutSeconds(options);
  const report = [`done-contract ${contract.id}`];
  let tree: Worktree | undefined;
  for (const check of contract.checks) {
    if (check.kind !== "cmd") continue;
    runCheck(root, check, timeout);
    // A later formatter or snapshot update can invalidate an earlier pass.
    tree = worktree(root, contract.base);
    check.state = tree.state;
    report.push(`${check.id} ${check.status}: ${check.run}`);
    if (check.status === "fail") report.push(check.tail ?? "");
  }
  delete contract.blocks;
  save(root, contract);
  const open = unmet(root, contract, tree ?? worktree(root, contract.base));
  report.push(open.length === 0 ? "contract met" : `contract unmet:\n- ${open.join("\n- ")}`);
  return { text: report.join("\n"), ok: open.length === 0 };
}

function commandPark(root: string, options: Options): string {
  const contract = requireContract(root);
  contract.parked = { why: required(options, "--why"), at: new Date().toISOString() };
  save(root, contract);
  return `parked ${contract.id}: the next stop passes once. Ask the user now: ${contract.parked.why}`;
}

function commandClose(root: string, options: Options): string {
  const contract = requireContract(root);
  const open = unmet(root, contract, worktree(root, contract.base));
  if (open.length > 0) {
    if (!options.flags.has("--abandon")) {
      throw new UsageError(
        `contract unmet; verify first, or close with --abandon --why "<reason>":\n- ${open.join("\n- ")}`,
      );
    }
    contract.amendments.push({ at: new Date().toISOString(), what: "abandoned", why: required(options, "--why") });
    save(root, contract);
  }
  archive(root, contract);
  return `closed ${contract.id} (${open.length === 0 ? "met" : "abandoned"}); archived under ${ARCHIVE_DIR}/`;
}

/** True when this session's transcript shows it created or verified the contract. */
function ownedBy(transcriptPath: unknown, contractId: string): boolean {
  if (typeof transcriptPath !== "string" || !existsSync(transcriptPath)) return false;
  const full = transcriptPath.endsWith("/transcript.jsonl")
    ? transcriptPath.replace(/\/transcript\.jsonl$/, "/transcript_full.jsonl")
    : undefined;
  const files = full && existsSync(full) ? [transcriptPath, full] : [transcriptPath];
  return spawnSync("/usr/bin/grep", ["-qF", "--", contractId, ...files]).status === 0;
}

function isNormalAgyStop(input: { terminationReason?: unknown; fullyIdle?: unknown }): boolean {
  if (input.fullyIdle === false) return false;
  return input.terminationReason === undefined || input.terminationReason === "NO_TOOL_CALL";
}

function agyStop(input: { cwd?: unknown; transcriptPath?: unknown; terminationReason?: unknown; fullyIdle?: unknown }) {
  if (!isNormalAgyStop(input)) return { decision: "stop" };
  const root = toplevel(typeof input.cwd === "string" ? input.cwd : process.cwd());
  const contract = root ? load(root) : undefined;
  if (!root || !contract || !ownedBy(input.transcriptPath, contract.id)) return { decision: "stop" };
  const decision = decideStop(root, contract);
  return decision && "block" in decision ? { decision: "continue", reason: decision.block } : { decision: "stop" };
}

/**
 * Stop hook for Claude Code, Codex, and Antigravity. Two sessions can share a
 * checkout, so the gate applies only to the session whose transcript carries
 * the contract id.
 */
export function stopHook(payload: string, client = "claude"): Record<string, unknown> | undefined {
  const input = JSON.parse(payload) as {
    cwd?: unknown;
    transcript_path?: unknown;
    transcriptPath?: unknown;
    terminationReason?: unknown;
    fullyIdle?: unknown;
  };
  if (client === "agy") return agyStop(input);
  const root = toplevel(typeof input.cwd === "string" ? input.cwd : process.cwd());
  if (!root) return undefined;
  const contract = load(root);
  if (!contract || !ownedBy(input.transcript_path, contract.id)) return undefined;
  const decision = decideStop(root, contract);
  if (!decision) return undefined;
  return "block" in decision ? { decision: "block", reason: decision.block } : { systemMessage: decision.warn };
}

const USAGE = `done-contract: declare what "done" means before editing; the harness checks it before the turn ends.

  done-contract new --goal "<outcome>" --check "<command>"... [--evidence <path>]... [--scope <glob>]...
      Start a contract in this Git worktree, before the first edit. Each --check is a shell command
      that exits 0 when the behaviour holds; it is run once now, and at least one must fail now
      (red before the work, green after). --guard instead declares a behaviour-preserving change
      whose checks already pass. --evidence is a file the task must produce (a screenshot, a
      report); --scope lists the paths the task may touch. --replace archives an unmet contract.
  done-contract verify [--timeout <seconds>]
      Run every check from the repository root and record the worktree state they passed on.
  done-contract status
  done-contract add [--check ...] [--evidence ...] [--scope ...] --why "<reason>"
  done-contract drop <check-id>... --why "<reason>"
      Change the contract. Every change is logged and belongs in the final report.
  done-contract park --why "<question for the user>"
      Let the next stop through once, to ask the user something only they can decide.
  done-contract close [--abandon --why "<reason>"]

While a contract is open, ending the turn is refused until every check has passed on the current
worktree state and no changed file lies outside the scope.`;

function dispatch(root: string, command: string, options: Options): { text: string; ok: boolean } {
  const done = (text: string) => ({ text, ok: true });
  switch (command) {
    case "new":
      return done(commandNew(root, options));
    case "add":
      return done(commandAdd(root, options));
    case "drop":
      return done(commandDrop(root, options));
    case "verify":
      return commandVerify(root, options);
    case "status":
      return done(describe(root, requireContract(root)));
    case "park":
      return done(commandPark(root, options));
    case "close":
      return done(commandClose(root, options));
    default:
      throw new UsageError(USAGE);
  }
}

async function main(args: string[]): Promise<number> {
  const [command, ...rest] = args;
  if (command === "stop") {
    const response = stopHook(await Bun.stdin.text(), rest[0]);
    if (response) console.log(JSON.stringify(response));
    return 0;
  }
  if (command === undefined || command === "help" || command === "--help") {
    console.log(USAGE);
    return 0;
  }
  const root = toplevel(process.cwd());
  if (!root) throw new UsageError("done-contract needs a Git worktree; skip it here and say so.");
  const result = dispatch(root, command, parse(rest));
  console.log(result.text);
  return result.ok ? 0 : 1;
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
