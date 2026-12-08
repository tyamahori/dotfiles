import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { isEnvPath } from "../omp/extensions/deny-env-reads.ts";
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
type AgyDecision = { decision: "allow" | "deny" | "ask"; reason?: string };

const COPILOT_READ_TOOLS: Record<string, true> = { view: true, grep: true, rg: true };
const COPILOT_ENV_READ_REASON =
  "`.env`-style credential files are blocked from the view/grep tools. These files hold plaintext secrets — don't load one into context unless the user explicitly asked you to inspect that exact file.";
const COPILOT_GREP_SCOPE_REASON =
  "The grep/rg tools only search explicitly listed regular files on this machine: a directory, a missing path, or no path at all can pull `.env`-style credential files into context whatever the glob says. List the specific files to search in `path`/`paths`.";
const AGY_ENV_READ_REASON =
  "`.env`-style credential files are blocked from read_file and shell readers. These files hold plaintext secrets — don't load one into context unless the user explicitly asked you to inspect that exact file.";
const AGY_OP_REASON = "1Password CLI (`op`) is blocked for agents on this machine.";
const ENV_NAME = /(?:^|\/)(?:\.env(?:\.[^/]*)?|[^/]+\.env)$/i;
const SHELL_ENV_READERS = new Set(["grep", "egrep", "fgrep", "zgrep", "rg", "awk", "gawk", "sed", "gsed"]);
const RESTRICTED_HOME_DIRS = [".ssh", ".aws", ".config/gh", ".gnupg"];

// Mirrors omp/extensions/deny-env-reads.ts for Copilot's native readers, by
// name and by symlink target. grep/rg is limited to explicit regular files
// because no glob can be shown to exclude every .env name: copilot 1.0.91 sent
// the directory in `paths` and the file in `glob`, and globs such as `[.]e[n]v`
// or `.{e,x}{n,x}{v,x}.staging` defeat any filename match.
function copilotEnvRead(toolName: string, args: unknown, cwd: unknown): string | undefined {
  if (!isPlainObject(args)) throw new TypeError("hook input toolArgs must be a JSON object");
  const targets = [args.path, args.paths].flat().filter((value): value is string => typeof value === "string");
  const base = typeof cwd === "string" ? cwd : process.cwd();
  if (targets.some((target) => isEnvPath(target, base) || ENV_NAME.test(target))) return COPILOT_ENV_READ_REASON;
  if (toolName !== "view" && targets.length === 0) return COPILOT_GREP_SCOPE_REASON;
  for (const target of targets) {
    const absolute = resolve(base, target.replace(/^~(?=\/|$)/, homedir()));
    const real = existsSync(absolute) ? realpathSync(absolute) : undefined;
    if (real && ENV_NAME.test(real)) return COPILOT_ENV_READ_REASON;
    if (toolName !== "view" && (real === undefined || !statSync(real).isFile())) return COPILOT_GREP_SCOPE_REASON;
  }
  return undefined;
}

function commandReason(command: string, client: HookClient, cwd: unknown): string | undefined {
  // Copilot shares Codex's rule set and wording, plus its own rules for the
  // shell paths its native tools already cover.
  const reason =
    client === "copilot"
      ? (denyCommand(command, "codex") ?? denyCommand(command, "copilot"))
      : denyCommand(command, client);
  if (reason) return reason;
  const missing = missingTemplateHeadings(command, typeof cwd === "string" ? cwd : process.cwd());
  return missing.length > 0 ? templateReason(missing) : undefined;
}

// Walks up to the nearest existing directory while rejecting any dangling
// symlink or non-directory component along the missing tail.
function canonicalPath(path: string): string | undefined {
  try {
    const tail: string[] = [];
    let cursor = path;
    while (!existsSync(cursor)) {
      if (lstatSync(cursor, { throwIfNoEntry: false })?.isSymbolicLink()) return undefined;
      const parent = dirname(cursor);
      if (parent === cursor) return undefined;
      tail.unshift(basename(cursor));
      cursor = parent;
    }
    const base = realpathSync(cursor);
    if (tail.length > 0 && !statSync(base).isDirectory()) return undefined;
    return tail.length > 0 ? join(base, ...tail) : base;
  } catch {
    return undefined;
  }
}

function workspaceRoots(raw: unknown, fallback: string): string[] {
  const listed = Array.isArray(raw)
    ? raw.filter((item): item is string => typeof item === "string" && item !== "")
    : [];
  return listed.length > 0 ? listed : [fallback];
}

function underPrefix(actual: string, root: string): boolean {
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  return actual === root || actual.startsWith(prefix);
}

function isRestrictedHomePath(actual: string): boolean {
  const home = canonicalPath(homedir()) ?? homedir();
  return RESTRICTED_HOME_DIRS.some((rel) => underPrefix(actual, join(home, rel)));
}

function agyTargetPath(args: Record<string, unknown>): string | undefined {
  const target = typeof args.Path === "string" ? args.Path : args.AbsolutePath;
  if (typeof target !== "string" || target === "" || /[\r\n\0]/.test(target)) return undefined;
  return target;
}

function isAnyEnvName(...paths: (string | undefined)[]): boolean {
  return paths.some((candidate) => candidate !== undefined && ENV_NAME.test(candidate));
}

function withinRoots(actual: string, roots: string[]): boolean {
  return roots.some((root) => {
    const canonRoot = canonicalPath(resolve(root));
    return canonRoot !== undefined && underPrefix(actual, canonRoot);
  });
}

function agyReadDecision(args: Record<string, unknown>, base: string, roots: string[]): AgyDecision {
  const target = agyTargetPath(args);
  if (!target) return { decision: "ask" };
  const expanded = resolve(base, target.replace(/^~(?=\/|$)/, homedir()));
  const actual = canonicalPath(expanded);
  if (isAnyEnvName(target, expanded, actual)) return { decision: "deny", reason: AGY_ENV_READ_REASON };
  if (!actual || isRestrictedHomePath(actual)) return { decision: "ask" };
  return { decision: withinRoots(actual, roots) ? "allow" : "ask" };
}

function isEnvOperand(word: string, base: string): boolean {
  const clean = word.replace(/^--?[^=]*=/, "");
  if (ENV_NAME.test(clean)) return true;
  if (/[*?[{]/.test(clean)) {
    const glob = new Bun.Glob(clean.slice(clean.lastIndexOf("/") + 1).toLowerCase());
    if ([".env", ".env.local", "x.env"].some((sample) => glob.match(sample))) return true;
  }
  const actual = canonicalPath(resolve(base, clean.replace(/^~(?=\/|$)/, homedir())));
  return actual !== undefined && ENV_NAME.test(actual);
}

function agyShellEnvOrOpReason(command: string, base: string): string | undefined {
  for (const { words } of segments(command)) {
    const index = commandIndex(words);
    const exe = (words[index] ?? "").slice((words[index] ?? "").lastIndexOf("/") + 1);
    if (exe === "op") return AGY_OP_REASON;
    const isGitGrep = exe === "git" && words.slice(index + 1).includes("grep");
    if (!SHELL_ENV_READERS.has(exe) && !isGitGrep) continue;
    const start = isGitGrep ? words.indexOf("grep", index + 1) + 1 : index + 1;
    const operands = words.slice(start).filter((word) => !word.startsWith("-"));
    // First non-flag word is the pattern or awk/sed script; remaining words are target paths.
    if (operands.slice(1).some((word) => isEnvOperand(word, base))) return AGY_ENV_READ_REASON;
  }
  return undefined;
}

function isDestructiveGit(args: string[]): boolean {
  const sub = args.find((word) => !word.startsWith("-"));
  if (sub === "reset") return args.includes("--hard");
  if (sub === "clean") return args.some((word) => /^-[a-z]*f/i.test(word) || word === "--force");
  if (sub === "push") {
    return args.some((word) => word.startsWith("--force") || /^-[a-z]*f/i.test(word) || /^\+\S/.test(word));
  }
  if (sub === "checkout") return args.includes("--") || args.includes(".") || args.some((w) => /^-[a-z]*f/i.test(w));
  return false;
}

function isDestructiveRm(args: string[]): boolean {
  const hasR = args.some((w) => /^-[a-z]*r/i.test(w) || w === "--recursive");
  const hasF = args.some((w) => /^-[a-z]*f/i.test(w) || w === "--force");
  return hasR && hasF;
}

function isDestructiveDocker(args: string[]): boolean {
  if (args[0] === "volume") return args[1] === "rm" || args[1] === "prune";
  return args[0] === "system" && args[1] === "prune";
}

function isDestructiveGh(args: string[]): boolean {
  if (args[0] === "repo") return ["delete", "archive", "rename", "edit"].includes(args[1] ?? "");
  if (args[0] !== "api") return false;
  return args.some((w, i) => w === "-XDELETE" || ((w === "-X" || w === "--method") && args[i + 1] === "DELETE"));
}

const DESTRUCTIVE_HANDLERS: Record<string, (args: string[]) => boolean> = {
  docker: isDestructiveDocker,
  gh: isDestructiveGh,
  git: isDestructiveGit,
  rm: isDestructiveRm,
};

function needsAgyConfirmation(command: string): boolean {
  for (const { words } of segments(command)) {
    const index = commandIndex(words);
    const exe = (words[index] ?? "").slice((words[index] ?? "").lastIndexOf("/") + 1);
    const check = Object.hasOwn(DESTRUCTIVE_HANDLERS, exe) ? DESTRUCTIVE_HANDLERS[exe] : undefined;
    if (check?.(words.slice(index + 1))) return true;
  }
  return false;
}

function agyRunCommandDecision(args: Record<string, unknown>, base: string): AgyDecision {
  if (typeof args.CommandLine !== "string") {
    throw new TypeError("hook input toolCall.args.CommandLine must be a string");
  }
  const reason = commandReason(args.CommandLine, "agy", base) ?? agyShellEnvOrOpReason(args.CommandLine, base);
  if (reason) return { decision: "deny", reason };
  if (args.BypassSandbox || needsAgyConfirmation(args.CommandLine)) {
    return { decision: "ask" };
  }
  return { decision: "allow" };
}

// Antigravity requires an explicit decision string on PreToolUse stdout.
// Never auto-allow BypassSandbox commands, destructive commands, out-of-workspace
// file reads, or external MCP calls: return "ask" so Antigravity's own
// confirmation and "Always Allow" cache remain in charge.
function agyDecision(input: Record<string, unknown>): AgyDecision {
  if (!isPlainObject(input.toolCall) || typeof input.toolCall.name !== "string") {
    throw new TypeError("hook input toolCall.name must be a string");
  }
  const args = input.toolCall.args ?? {};
  if (!isPlainObject(args)) throw new TypeError("hook input toolCall.args must be a JSON object");
  const name = input.toolCall.name;
  const base = typeof input.cwd === "string" ? input.cwd : process.cwd();
  if (name === "run_command") return agyRunCommandDecision(args, base);
  if (name === "read_file" || name === "view_file") {
    return agyReadDecision(args, base, workspaceRoots(input.workspacePaths, base));
  }
  const reason = slackNoticeViolation(name, args);
  return reason ? { decision: "deny", reason } : { decision: "ask" };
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
      console.log(JSON.stringify(denyCommandHook("agy", await Bun.stdin.text())));
    } catch {
      console.log(JSON.stringify({ decision: "ask" }));
    }
  } else {
    const response = denyCommandHook(client, await Bun.stdin.text());
    if (response) console.log(JSON.stringify(response));
  }
}
