import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isEnvPath } from "../omp/extensions/deny-env-reads.ts";
import {
  type AgyHookDecision,
  canonicalPath,
  evaluateAgyWorkspaceCommand,
  resolveBothPaths,
  underPrefix,
} from "./agy-workspace-permissions.ts";
import { commandIndex, denyCommand, segments } from "./command-policy.ts";
import { missingTemplateHeadings, templateReason } from "./pr-template-check.ts";
import { slackNoticeViolation } from "./slack-notice.ts";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}

function toolCommand(toolInput: unknown): string | undefined {
  if (toolInput === undefined) return undefined;
  if (!isPlainObject(toolInput)) {
    throw new TypeError("hook input tool_input must be a JSON object");
  }
  const command = toolInput.command;
  if (command !== undefined && typeof command !== "string") {
    throw new TypeError("hook input tool_input.command must be a string");
  }
  return command;
}

export type HookClient = "claude" | "codex" | "copilot" | "agy";
type AgyDecision = AgyHookDecision;

const COPILOT_READ_TOOLS: Record<string, true> = { view: true, grep: true, rg: true };
const COPILOT_ENV_READ_REASON =
  "`.env`-style credential files are blocked from the view/grep tools. These files hold plaintext secrets — don't load one into context unless the user explicitly asked you to inspect that exact file.";
const COPILOT_RESTRICTED_READ_REASON =
  "Credential directories under $HOME (.ssh, .aws, .gnupg, .config/gh, .config/gcloud, .config/op, .config/sonar-quality-gate) are blocked from the view/grep tools.";
const COPILOT_GREP_SCOPE_REASON =
  "The grep/rg tools only search explicitly listed regular files on this machine: a directory, a missing path, or no path at all can pull `.env`-style credential files into context whatever the glob says. List the specific files to search in `path`/`paths`.";
const AGY_ENV_READ_REASON =
  "`.env`-style credential files are blocked from read_file and shell readers. These files hold plaintext secrets — don't load one into context unless the user explicitly asked you to inspect that exact file.";
const AGY_RESTRICTED_READ_REASON =
  "Credential directories under $HOME (.ssh, .aws, .gnupg, .config/gh, .config/gcloud, .config/op, .config/sonar-quality-gate) are blocked from read_file.";
const SHELL_ENV_READ_REASON =
  "`.env`-style credential files are blocked from shell readers. These files hold plaintext secrets — don't load one into context unless the user explicitly asked you to inspect that exact file.";
const SHELL_RESTRICTED_READ_REASON =
  "Credential directories under $HOME (.ssh, .aws, .gnupg, .config/gh, .config/gcloud, .config/op, .config/sonar-quality-gate) are blocked from shell readers.";
const AGY_OP_REASON = "1Password CLI (`op`) is blocked for agents on this machine.";
const AGY_GH_REPO_DELETE_REASON = "`gh repo delete` is blocked for agents on this machine.";
const ENV_NAME = /(?:^|\/)(?:\.env(?:\.[^/]*)?|[^/]+\.env)$/i;
const SHELL_ENV_READERS = new Set(["grep", "egrep", "fgrep", "zgrep", "rg", "awk", "gawk", "sed", "gsed"]);
export const RESTRICTED_HOME_DIRS = [
  ".ssh",
  ".aws",
  ".config/gcloud",
  ".config/gh",
  ".config/op",
  ".config/sonar-quality-gate",
  ".gnupg",
];
const GIT_VALUE_FLAGS = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
]);
const GH_VALUE_FLAGS = new Set(["-R", "--repo", "--hostname"]);
const DOCKER_VALUE_FLAGS = new Set(["-c", "--context", "-H", "--host", "--config", "-l", "--log-level"]);

// Mirrors omp/extensions/deny-env-reads.ts for Copilot's native readers, by
// name and by symlink target. grep/rg is limited to explicit regular files
// because no glob can be shown to exclude every .env name: copilot 1.0.91 sent
// the directory in `paths` and the file in `glob`, and globs such as `[.]e[n]v`
// or `.{e,x}{n,x}{v,x}.staging` defeat any filename match.
function copilotSingleTargetReason(toolName: string, target: string, base: string): string | undefined {
  if (isEnvPath(target, base) || ENV_NAME.test(target)) return COPILOT_ENV_READ_REASON;
  const { expanded, kernel, lexical } = resolveBothPaths(base, target, userHome());
  if (isAnyEnvName(target, expanded, kernel, lexical)) return COPILOT_ENV_READ_REASON;
  if (isAnyRestrictedPath(expanded, kernel, lexical)) return COPILOT_RESTRICTED_READ_REASON;
  if (
    toolName !== "view" &&
    (kernel === undefined || kernel !== lexical || !statSync(kernel, { throwIfNoEntry: false })?.isFile())
  ) {
    return COPILOT_GREP_SCOPE_REASON;
  }
  return undefined;
}

function copilotEnvRead(toolName: string, args: unknown, cwd: unknown): string | undefined {
  if (!isPlainObject(args)) throw new TypeError("hook input toolArgs must be a JSON object");
  const targets = [args.path, args.paths].flat().filter((value): value is string => typeof value === "string");
  if (toolName !== "view" && targets.length === 0) return COPILOT_GREP_SCOPE_REASON;
  const base = typeof cwd === "string" ? cwd : process.cwd();
  for (const target of targets) {
    const hit = copilotSingleTargetReason(toolName, target, base);
    if (hit) return hit;
  }
  return undefined;
}

function baseCommandReason(command: string, client: HookClient | "omp", base: string): string | undefined {
  // Copilot shares Codex's rule set and wording, plus its own rules for the
  // shell paths its native tools already cover.
  return client === "copilot"
    ? (denyCommand(command, "codex", base) ?? denyCommand(command, "copilot", base))
    : denyCommand(command, client, base);
}

function commandReason(command: string, client: HookClient, cwd: unknown): string | undefined {
  const base = typeof cwd === "string" ? cwd : process.cwd();
  const reason = baseCommandReason(command, client, base) ?? shellGuardDenyReason(command, client, base);
  if (reason) return reason;
  const missing = missingTemplateHeadings(command, base);
  return missing.length > 0 ? templateReason(missing) : undefined;
}

function userHome(): string {
  return process.env.HOME || homedir();
}

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function augmentAgyGuiPath(currentPath: string, home = userHome()): string {
  const entries = currentPath.split(":").filter(Boolean);
  const usrIdx = entries.indexOf("/usr/bin");
  if (usrIdx === -1) return currentPath;
  const dataHome =
    process.platform === "darwin" ? join(home, "Library") : process.env.XDG_DATA_HOME || join(home, ".local/share");
  const orbBin = join(home, ".orbstack/bin");
  const candidates = [
    join(home, ".npm-global/bin"),
    join(process.env.PNPM_HOME || join(dataHome, "pnpm"), "bin"),
    join(home, "go/bin"),
    join(home, ".local/bin"),
    join(home, ".local/state/nix/profiles/dotfiles/bin"),
    ...(isExecutableFile(join(orbBin, "orb")) ? [orbBin] : []),
    "/nix/var/nix/profiles/default/bin",
    join(home, ".bun/bin"),
    join(home, ".dotnet/tools"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  const seen = new Set(entries);
  const added = candidates.filter((dir) => {
    if (seen.has(dir)) return false;
    try {
      return statSync(dir).isDirectory();
    } catch {
      return false;
    }
  });
  if (added.length === 0) return currentPath;
  return [...entries.slice(0, usrIdx), ...added, ...entries.slice(usrIdx)].join(":");
}

function isRestrictedHomePath(candidate: string): boolean {
  const rawHome = userHome();
  const realHome = canonicalPath(rawHome) ?? rawHome;
  return RESTRICTED_HOME_DIRS.some(
    (rel) => underPrefix(candidate, join(rawHome, rel)) || underPrefix(candidate, join(realHome, rel)),
  );
}

function isAnyRestrictedPath(...paths: (string | undefined)[]): boolean {
  return paths.some((candidate) => candidate !== undefined && isRestrictedHomePath(candidate));
}

function agyTargetPaths(args: Record<string, unknown>): string[] | undefined {
  const present = [args.Path, args.AbsolutePath].filter((v) => v !== undefined);
  if (present.length === 0) return undefined;
  const strings = present.filter((v): v is string => typeof v === "string" && v !== "" && !/[\r\n\0]/.test(v));
  return strings.length === present.length ? strings : undefined;
}

function isAnyEnvName(...paths: (string | undefined)[]): boolean {
  return paths.some((candidate) => candidate !== undefined && ENV_NAME.test(candidate));
}

function agySinglePathDecision(target: string, base: string): AgyDecision {
  const { expanded, kernel, lexical } = resolveBothPaths(base, target, userHome());
  if (isAnyEnvName(target, expanded, kernel, lexical)) return { decision: "deny", reason: AGY_ENV_READ_REASON };
  if (isAnyRestrictedPath(expanded, kernel, lexical)) {
    return { decision: "deny", reason: AGY_RESTRICTED_READ_REASON };
  }
  return { decision: kernel && kernel === lexical ? "allow" : "ask" };
}

function agyReadDecision(args: Record<string, unknown>, base: string): AgyDecision {
  const targets = agyTargetPaths(args);
  if (!targets) return { decision: "ask" };
  let fallback: AgyDecision = { decision: "allow" };
  for (const target of targets) {
    const res = agySinglePathDecision(target, base);
    if (res.decision === "deny") return res;
    if (res.decision === "ask") fallback = res;
  }
  return fallback;
}

function matchesRestrictedGlobUnder(root: string, patternPath: string): boolean {
  const prefix = `${root}/`;
  if (!patternPath.startsWith(prefix)) return false;
  const relParts = patternPath.slice(prefix.length).split("/");
  return RESTRICTED_HOME_DIRS.some((rel) => {
    const depth = rel.split("/").length;
    if (relParts.length < depth) return false;
    return new Bun.Glob(relParts.slice(0, depth).join("/")).match(rel);
  });
}

function matchesRestrictedGlob(patternPath: string): boolean {
  const home = userHome();
  const realHome = canonicalPath(home) ?? home;
  return matchesRestrictedGlobUnder(home, patternPath) || matchesRestrictedGlobUnder(realHome, patternPath);
}

function secretOperandReason(word: string, base: string): string | undefined {
  const stripped = word.replace(/^--?[^=]*=/, "");
  const clean = stripped.replace(/^\$(?:HOME|\{HOME\})(?=\/|$)/, () => userHome());
  if (ENV_NAME.test(clean)) return SHELL_ENV_READ_REASON;
  const { expanded, kernel, lexical } = resolveBothPaths(base, clean, userHome());
  if (/[*?[{]/.test(clean)) {
    const baseGlob = new Bun.Glob(clean.slice(clean.lastIndexOf("/") + 1).toLowerCase());
    if ([".env", ".env.local", "x.env"].some((sample) => baseGlob.match(sample))) return SHELL_ENV_READ_REASON;
    if (matchesRestrictedGlob(expanded)) return SHELL_RESTRICTED_READ_REASON;
  }
  if (isAnyEnvName(kernel, lexical)) return SHELL_ENV_READ_REASON;
  if (isAnyRestrictedPath(expanded, kernel, lexical)) return SHELL_RESTRICTED_READ_REASON;
  return undefined;
}

function skipGlobalFlags(args: string[], valueFlags: Set<string>): string[] {
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index] ?? "";
    if (valueFlags.has(word)) {
      index += 1;
      continue;
    }
    if (word === "--") return args.slice(index + 1);
    if (!word.startsWith("-")) return args.slice(index);
  }
  return [];
}

const ENV_WRAPPER_VALUE_FLAGS = new Set(["-u", "--unset", "-C", "--chdir", "-P"]);
const TIMEOUT_VALUE_FLAGS = new Set(["-k", "--kill-after", "-s", "--signal"]);

function splitEnvPayload(payload: string): string[] {
  return segments(payload)[0]?.words ?? [];
}

function splitEnvOption(w: string, next: string | undefined): { words: string[]; skip: number } | undefined {
  if (w === "-S" || w === "--split-string") return { words: splitEnvPayload(next ?? ""), skip: 2 };
  if (w.startsWith("-S") && w.length > 2) return { words: splitEnvPayload(w.slice(2)), skip: 1 };
  if (w.startsWith("--split-string=")) return { words: splitEnvPayload(w.slice(15)), skip: 1 };
  return undefined;
}

function unwrapEnv(rest: string[]): string[] {
  for (let i = 0; i < rest.length; i += 1) {
    const w = rest[i] ?? "";
    const split = splitEnvOption(w, rest[i + 1]);
    if (split) return [...split.words, ...rest.slice(i + split.skip)];
    if (ENV_WRAPPER_VALUE_FLAGS.has(w)) i += 1;
    else if (w === "--") return rest.slice(i + 1);
    else if (!w.startsWith("-") && !w.includes("=")) return rest.slice(i);
  }
  return [];
}

function unwrapNice(rest: string[]): string[] {
  for (let i = 0; i < rest.length; i += 1) {
    const w = rest[i] ?? "";
    if (w === "-n" || w === "--adjustment") i += 1;
    else if (w === "--") return rest.slice(i + 1);
    else if (!w.startsWith("-")) return rest.slice(i);
  }
  return [];
}

function unwrapCommandBuiltin(rest: string[]): string[] {
  for (let i = 0; i < rest.length; i += 1) {
    const w = rest[i] ?? "";
    if (/^-p*[vV]/.test(w)) return ["command", ...rest];
    if (w === "--") return rest.slice(i + 1);
    if (!w.startsWith("-")) return rest.slice(i);
  }
  return [];
}

function unwrapTimeout(rest: string[]): string[] {
  for (let i = 0; i < rest.length; i += 1) {
    const w = rest[i] ?? "";
    if (TIMEOUT_VALUE_FLAGS.has(w)) i += 1;
    else if (w === "--") return rest.slice(i + 2);
    else if (!w.startsWith("-")) return rest.slice(i + 1);
  }
  return [];
}

const WRAPPER_UNWRAPPERS: Record<string, (rest: string[]) => string[]> = {
  command: unwrapCommandBuiltin,
  env: unwrapEnv,
  nice: unwrapNice,
  nohup: (rest) => (rest[0] === "--" ? rest.slice(1) : rest),
  timeout: unwrapTimeout,
};

function initialSegmentWords(words: string[]): string[] {
  const start = commandIndex(words);
  return start > 0 && words[start - 1] === "command" ? words.slice(start - 1) : words.slice(start);
}

// Antigravity's permission engine unwraps transparent wrappers (env, timeout,
// nohup, nice); unwrap them here too so wrapped destructive or secret commands
// cannot ride an inner command's allow rule.
function unwrapSegmentWords(words: string[]): string[] {
  let current = initialSegmentWords(words);
  for (let depth = 0; depth < 6 && current.length > 0; depth += 1) {
    const exe = (current[0] ?? "").slice((current[0] ?? "").lastIndexOf("/") + 1);
    const unwrap = Object.hasOwn(WRAPPER_UNWRAPPERS, exe) ? WRAPPER_UNWRAPPERS[exe] : undefined;
    if (!unwrap) break;
    const next = unwrap(current.slice(1));
    if (next.length === 0 || (next[0] === current[0] && next.length === current.length)) break;
    current = initialSegmentWords(next);
  }
  return current;
}

function ghPositionals(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const w = args[i] ?? "";
    if (GH_VALUE_FLAGS.has(w)) i += 1;
    else if (!w.startsWith("-")) out.push(w);
  }
  return out;
}

function isGhRepoDelete(exe: string, args: string[]): boolean {
  if (exe !== "gh") return false;
  const pos = ghPositionals(args);
  return pos[0] === "repo" && pos[1] === "delete";
}

const SHELL_DIRECT_READERS = new Set(["cat", "head", "tail", "less", "more", "strings", "od", "xxd", "base64", "tee"]);
const SEARCH_VALUE_FLAGS = new Set([
  "-A",
  "-B",
  "-C",
  "-m",
  "-t",
  "-T",
  "--after-context",
  "--before-context",
  "--context",
  "--max-count",
  "--type",
  "--type-not",
]);
const SEARCH_PATTERN_FLAGS = new Set(["-e", "--regexp", "--expression"]);
const SEARCH_FILE_GLOB_FLAGS = new Set(["-f", "--file", "-g", "--glob", "--iglob", "--include"]);

function checkAttachedSearchFlag(w: string, base: string): { isPattern: boolean; hit?: string } {
  if (/^--(?:i?glob|include|file)=/.test(w)) {
    return { isPattern: w.startsWith("--file="), hit: secretOperandReason(w, base) };
  }
  const shortMatch = /^-[A-Za-z]*?([gf])(.+)$/.exec(w);
  if (shortMatch) {
    return { isPattern: shortMatch[1] === "f", hit: secretOperandReason(shortMatch[2] ?? "", base) };
  }
  return { isPattern: /^-(?:[A-Za-z]*e|--?(?:regexp|expression)=)/.test(w) };
}

function checkDirectOperands(operands: string[], base: string): string | undefined {
  for (const operand of operands) {
    const hit = secretOperandReason(operand, base);
    if (hit) return hit;
  }
  return undefined;
}

type SearchTokenStep = { skip: number; isPattern: boolean; hit?: string; operand?: string };

const isSearchPatternFlag = (w: string) => SEARCH_PATTERN_FLAGS.has(w) || /^-[A-Za-z]+e$/.test(w);
const isSearchFileGlobFlag = (w: string) => SEARCH_FILE_GLOB_FLAGS.has(w) || /^-[A-Za-z]+[gf]$/.test(w);

function stepSearchToken(tokens: string[], i: number, base: string): SearchTokenStep {
  const w = tokens[i] ?? "";
  if (isSearchPatternFlag(w)) return { skip: 1, isPattern: true };
  if (isSearchFileGlobFlag(w)) {
    return {
      hit: secretOperandReason(tokens[i + 1] ?? "", base),
      isPattern: w === "--file" || w.endsWith("f"),
      skip: 1,
    };
  }
  if (SEARCH_VALUE_FLAGS.has(w)) return { skip: 1, isPattern: false };
  if (w.startsWith("-")) return { skip: 0, ...checkAttachedSearchFlag(w, base) };
  return { operand: w, skip: 0, isPattern: false };
}

function checkSearchTokens(tokens: string[], base: string): string | undefined {
  let hasExplicitPattern = false;
  let afterDoubleDash = false;
  const operands: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] ?? "";
    if (!afterDoubleDash && token === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (afterDoubleDash) {
      operands.push(token);
      continue;
    }
    const step = stepSearchToken(tokens, i, base);
    if (step.hit) return step.hit;
    if (step.isPattern) hasExplicitPattern = true;
    if (step.operand !== undefined) operands.push(step.operand);
    i += step.skip;
  }
  return checkDirectOperands(hasExplicitPattern ? operands : operands.slice(1), base);
}

function shellQuote(word: string): string {
  return `'${word.replaceAll("'", "'\\''")}'`;
}

function expandHomeToken(raw: string): string {
  return raw.replace(/^\$(?:HOME|\{HOME\})(?=\/|$)/, () => userHome());
}

function resolveDirShift(base: string, target: string): string {
  return resolveBothPaths(base, expandHomeToken(target), userHome()).expanded;
}

function directReaderOperands(rest: string[]): string[] {
  const out: string[] = [];
  for (const w of rest) {
    if (!w.startsWith("-") || /^--[^=]+=/.test(w)) out.push(w);
    else if (/^-i.+/.test(w)) out.push(w.slice(2));
  }
  return out;
}

function gitEffectiveBase(rest: string[], base: string): string {
  let current = base;
  for (let i = 0; i < rest.length; i += 1) {
    const w = rest[i] ?? "";
    if (w === "-C" && rest[i + 1]) {
      current = resolveDirShift(current, rest[i + 1] ?? "");
      i += 1;
    } else if (GIT_VALUE_FLAGS.has(w)) i += 1;
    else if (!w.startsWith("-")) break;
  }
  return current;
}

function stepEnvChdir(start: string[], i: number, current: string): { nextBase: string; skip: number; stop: boolean } {
  const w = start[i] ?? "";
  if ((w === "-C" || w === "--chdir") && start[i + 1]) {
    return { nextBase: resolveDirShift(current, start[i + 1] ?? ""), skip: 1, stop: false };
  }
  if (w.startsWith("--chdir=")) return { nextBase: resolveDirShift(current, w.slice(8)), skip: 0, stop: false };
  if (ENV_WRAPPER_VALUE_FLAGS.has(w)) return { nextBase: current, skip: 1, stop: false };
  return { nextBase: current, skip: 0, stop: w === "--" || (!w.startsWith("-") && !w.includes("=")) };
}

function envChdirBase(words: string[], base: string): string {
  const start = initialSegmentWords(words);
  const exe = (start[0] ?? "").slice((start[0] ?? "").lastIndexOf("/") + 1);
  if (exe !== "env") return base;
  let current = base;
  for (let i = 1; i < start.length; i += 1) {
    const step = stepEnvChdir(start, i, current);
    current = step.nextBase;
    i += step.skip;
    if (step.stop) break;
  }
  return current;
}

function shellSecretReadReason(exe: string, rest: string[], base: string): string | undefined {
  if (SHELL_DIRECT_READERS.has(exe)) return checkDirectOperands(directReaderOperands(rest), base);
  if (SHELL_ENV_READERS.has(exe)) return checkSearchTokens(rest, base);
  if (exe !== "git") return undefined;
  const gitBase = gitEffectiveBase(rest, base);
  const gitRest = skipGlobalFlags(rest, GIT_VALUE_FLAGS);
  if (gitRest[0] === "grep") return checkSearchTokens(gitRest.slice(1), gitBase);
  if (gitRest[0] === "diff" && gitRest.includes("--no-index")) {
    return checkDirectOperands(directReaderOperands(gitRest.slice(1)), gitBase);
  }
  return undefined;
}

type GuardSegment = { words: string[]; followsPipe: boolean; redirected: boolean; stdin: boolean };

function wrappedPolicyReason(
  seg: GuardSegment,
  unwrapped: string[],
  client: HookClient | "omp",
  base: string,
): string | undefined {
  const head = unwrapped[0] ?? "";
  if (head === (seg.words[commandIndex(seg.words)] ?? "")) return undefined;
  const quoted = unwrapped.map(shellQuote).join(" ");
  const synthetic = `${seg.followsPipe ? "true | " : ""}${quoted}${seg.stdin && !seg.followsPipe ? " </dev/null" : ""}${seg.redirected ? " >/dev/null" : ""}`;
  const policy = baseCommandReason(synthetic, client, base);
  if (policy) return policy;
  const missing = missingTemplateHeadings(quoted, base);
  return missing.length > 0 ? templateReason(missing) : undefined;
}

function segmentGuardDenyReason(seg: GuardSegment, client: HookClient | "omp", base: string): string | undefined {
  const segBase = envChdirBase(seg.words, base);
  const unwrapped = unwrapSegmentWords(seg.words);
  const head = unwrapped[0] ?? "";
  const exe = head.slice(head.lastIndexOf("/") + 1);
  const rest = unwrapped.slice(1);
  if (exe === "op") return AGY_OP_REASON;
  if ((client === "agy" || client === "claude") && isGhRepoDelete(exe, rest)) return AGY_GH_REPO_DELETE_REASON;
  return wrappedPolicyReason(seg, unwrapped, client, segBase) ?? shellSecretReadReason(exe, rest, segBase);
}

export function shellGuardDenyReason(command: string, client: HookClient | "omp", base: string): string | undefined {
  let currentBase = base;
  for (const seg of segments(command)) {
    const hit = segmentGuardDenyReason(seg, client, currentBase);
    if (hit) return hit;
    const unwrapped = unwrapSegmentWords(seg.words);
    if (unwrapped[0] === "cd" && unwrapped[1] && !unwrapped[1].startsWith("-")) {
      currentBase = resolveDirShift(currentBase, unwrapped[1]);
    }
  }
  return undefined;
}

const hasForceFlag = (args: string[]) => args.some((word) => /^-[a-z0-9]*f/i.test(word) || word === "--force");
const PKG_PUBLISH_VALUE_FLAGS = new Set([
  "-C",
  "--dir",
  "--cwd",
  "--prefix",
  "-F",
  "--filter",
  "-w",
  "--workspace",
  "--config",
  "--userconfig",
  "--registry",
  "--directory",
  "--project",
  "--manifest-path",
  "--target-dir",
  "--color",
  "-Z",
]);

const GIT_CONFIRM_HANDLERS: Record<string, (rest: string[]) => boolean> = {
  checkout: (rest) => rest.includes("--") || rest.includes(".") || hasForceFlag(rest),
  clean: hasForceFlag,
  push: () => true,
  reset: (rest) => rest.includes("--hard"),
  restore: (rest) => !rest.includes("--staged") || rest.includes("--worktree") || rest.includes("-W"),
  worktree: (rest) => rest[0] === "remove" && hasForceFlag(rest.slice(1)),
};

function isPackagePublish(args: string[]): boolean {
  const trimmed = args[0]?.startsWith("+") ? args.slice(1) : args;
  const [sub] = skipGlobalFlags(trimmed, PKG_PUBLISH_VALUE_FLAGS);
  return sub === "publish";
}

function isDestructiveGit(args: string[]): boolean {
  const [sub, ...rest] = skipGlobalFlags(args, GIT_VALUE_FLAGS);
  const check = sub && Object.hasOwn(GIT_CONFIRM_HANDLERS, sub) ? GIT_CONFIRM_HANDLERS[sub] : undefined;
  return check?.(rest) ?? false;
}

function isDestructiveDocker(args: string[]): boolean {
  const [sub, action] = skipGlobalFlags(args, DOCKER_VALUE_FLAGS);
  if (sub === "volume") return action === "rm" || action === "prune";
  return sub === "system" && action === "prune";
}

function isGhApiDelete(args: string[]): boolean {
  return args.some((w, i) => {
    if (/^--method=delete$/i.test(w) || /^-[a-z]*xdelete$/i.test(w)) return true;
    if ((w === "--method" || /^-[A-Za-z]*X$/.test(w)) && /^delete$/i.test(args[i + 1] ?? "")) return true;
    return false;
  });
}

function isDestructiveGh(args: string[]): boolean {
  const [sub, action] = ghPositionals(args);
  if (sub === "pr") return action === "ready";
  if (sub === "repo") return ["archive", "rename", "edit"].includes(action ?? "");
  if (sub === "api") return isGhApiDelete(args);
  return false;
}

const DESTRUCTIVE_HANDLERS: Record<string, (args: string[]) => boolean> = {
  bun: isPackagePublish,
  cargo: isPackagePublish,
  docker: isDestructiveDocker,
  gh: isDestructiveGh,
  git: isDestructiveGit,
  npm: isPackagePublish,
  pnpm: isPackagePublish,
  uv: isPackagePublish,
  yarn: isPackagePublish,
};

function needsAgyConfirmation(command: string): boolean {
  for (const { words } of segments(command)) {
    const unwrapped = unwrapSegmentWords(words);
    const head = unwrapped[0] ?? "";
    const exe = head.slice(head.lastIndexOf("/") + 1);
    const check = Object.hasOwn(DESTRUCTIVE_HANDLERS, exe) ? DESTRUCTIVE_HANDLERS[exe] : undefined;
    if (check?.(unwrapped.slice(1))) return true;
  }
  return false;
}

function agyRunCommandDecision(args: Record<string, unknown>, base: string, workspacePaths: unknown): AgyDecision {
  if (typeof args.CommandLine !== "string") {
    throw new TypeError("hook input toolCall.args.CommandLine must be a string");
  }
  const reason = commandReason(args.CommandLine, "agy", base);
  if (reason) return { decision: "deny", reason };
  if (needsAgyConfirmation(args.CommandLine)) return { decision: "ask" };
  return evaluateAgyWorkspaceCommand(args.CommandLine, base, workspacePaths, unwrapSegmentWords);
}

function agyCallMcpDecision(args: Record<string, unknown>): AgyDecision {
  const server = typeof args.ServerName === "string" ? args.ServerName : "";
  const tool = typeof args.ToolName === "string" ? args.ToolName : "";
  const combined = `${server}_${tool}`;
  if (!/slack/i.test(combined)) return { decision: "allow" };
  const reason = slackNoticeViolation(combined, args.Arguments);
  return reason ? { decision: "deny", reason } : { decision: "allow" };
}

function agyToolDecision(
  name: string,
  args: Record<string, unknown>,
  base: string,
  workspacePaths: unknown,
): AgyDecision {
  if (name === "run_command") return agyRunCommandDecision(args, base, workspacePaths);
  if (name === "read_file" || name === "view_file") return agyReadDecision(args, base);
  if (name === "call_mcp_tool") return agyCallMcpDecision(args);
  const reason = slackNoticeViolation(name, args);
  return reason ? { decision: "deny", reason } : { decision: "allow" };
}

// Antigravity PreToolUse `"allow"` delegates to the next hook and Antigravity's
// own permission engine (`Deny > Ask > Allow` in settings.json plus `agentMode`),
// while `"auto_approve"` skips prompts for verified workspace scripts and rules
// imported from `.claude/settings*.json` and `.codex/rules/*.rules`.
function agyDecision(input: Record<string, unknown>): AgyDecision {
  if (!isPlainObject(input.toolCall) || typeof input.toolCall.name !== "string") {
    throw new TypeError("hook input toolCall.name must be a string");
  }
  const args = input.toolCall.args ?? {};
  if (!isPlainObject(args)) throw new TypeError("hook input toolCall.args must be a JSON object");
  const base = typeof input.cwd === "string" ? input.cwd : process.cwd();
  return agyToolDecision(input.toolCall.name, args, base, input.workspacePaths);
}

// Copilot CLI sends camelCase toolName/toolArgs for every tool (no matcher),
// and a non-zero exit denies the call, so only its shell, read, and Slack MCP
// tools are parsed.
function parseCopilotArgs(raw: unknown): unknown {
  return typeof raw === "string" ? JSON.parse(raw) : raw;
}

function evaluateCopilotCall(input: Record<string, unknown>): string | undefined {
  const toolName = typeof input.toolName === "string" ? input.toolName : "";
  if (toolName === "bash") {
    const command = toolCommand(parseCopilotArgs(input.toolArgs));
    return command === undefined ? undefined : commandReason(command, "copilot", input.cwd);
  }
  if (Object.hasOwn(COPILOT_READ_TOOLS, toolName)) {
    return copilotEnvRead(toolName, parseCopilotArgs(input.toolArgs), input.cwd);
  }
  if (/slack/i.test(toolName)) {
    return slackNoticeViolation(toolName, parseCopilotArgs(input.toolArgs));
  }
  return undefined;
}

export function denyCommandHook(client: HookClient, payload: string) {
  const input: unknown = JSON.parse(payload);
  if (!isPlainObject(input)) {
    throw new TypeError("hook input must be a JSON object");
  }
  if (client === "agy") return agyDecision(input);
  if (client === "copilot") {
    const reason = evaluateCopilotCall(input);
    return reason ? { permissionDecision: "deny", permissionDecisionReason: reason } : undefined;
  }

  let reason: string | undefined;
  if (typeof input.tool_name === "string" && /slack/i.test(input.tool_name)) {
    reason = slackNoticeViolation(input.tool_name, input.tool_input);
  } else {
    const command = toolCommand(input.tool_input);
    if (typeof command === "string") {
      reason = commandReason(command, client, input.cwd);
    }
  }
  if (!reason) return;
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  };
}

if (import.meta.main) {
  const client = process.argv[2];
  if (client !== "claude" && client !== "codex" && client !== "copilot" && client !== "agy") {
    throw new Error("usage: deny-command-hook.ts <claude|codex|copilot|agy>");
  }
  if (client === "agy") {
    try {
      process.env.PATH = augmentAgyGuiPath(process.env.PATH ?? "");
      console.log(JSON.stringify(denyCommandHook("agy", await Bun.stdin.text())));
    } catch {
      console.log(JSON.stringify({ decision: "deny", reason: "Could not evaluate the tool call." }));
    }
  } else {
    const response = denyCommandHook(client, await Bun.stdin.text());
    if (response) console.log(JSON.stringify(response));
  }
}
