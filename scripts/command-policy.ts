import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import ruleTable from "../agents/command-rules.json";

type Client = "claude" | "codex" | "omp" | "copilot" | "agy";
type CommandMatch = {
  executables: string[];
  // Narrows this entry to some of the rule's clients. Claude Code's native
  // build has no Grep/Glob tool (grep and find in its Bash are its embedded
  // search, verified 2.1.332), so denying them there leaves no way to search.
  clients?: Client[];
  // One word, or a path of them (`context use`).
  subcommand?: string;
  // Global options whose next word is their value (`docker --context x`,
  // `ctx7 --base-url <url>`). With it, the subcommand is looked for after the
  // executable's leading options; without it, right after the executable.
  globalValueFlags?: string;
  nextArgPattern?: string;
  anyArgPattern?: string;
  // The shell expands a glob operand (`.env*`, `.e?v`) before the command
  // runs, so one that could match any of these names also counts as an
  // anyArgPattern hit.
  anyArgGlobSamples?: string[];
  noArgPattern?: string;
  // Exempt the command when every operand after the first `skipOperands`
  // (e.g. grep's search pattern) matches. Unlike noArgPattern, one allowed
  // path cannot carry a source path along with it.
  operandPattern?: string;
  skipOperands?: number;
  // Options whose next word is their value, not an operand (`head -n 50`,
  // `rg -t ts`, `grep -e x`).
  valueFlags?: string;
  // Options that supply the pattern (`-e`, `-f`); with one, skipOperands is 0.
  patternFlags?: string;
  requireNoRedirection?: boolean;
  // Match only when nothing feeds the command's stdin: no pipe before it, no
  // `<` (or `0<`) file, no heredoc or here-string.
  requireNoStdin?: boolean;
};

type Rule = {
  id: string;
  matcher: "command" | "biome-directory" | "curl-web-fetch" | "git-commit-subject-only" | "search-allowlist";
  commands: CommandMatch[];
  excludeAfterPipe?: boolean;
  clients: Client[];
  // Applies only when every listed variable has exactly this value (e.g. a
  // rule that only makes sense inside a Herdr pane).
  requireEnv?: Record<string, string>;
  replacement: { type: "command"; value: string } | { type: "native-tool" };
  // One shared `reason`, or per-client `reasons` when the wording must name
  // that client's tools.
  reason?: string;
  reasons?: Partial<Record<Client, string>>;
};

type RuleTable = { rules: Rule[] };

const rules = (ruleTable as RuleTable).rules.map((rule) => ({
  ...rule,
  commands: rule.commands.map(
    ({
      nextArgPattern,
      anyArgPattern,
      noArgPattern,
      operandPattern,
      valueFlags,
      patternFlags,
      globalValueFlags,
      ...match
    }) => ({
      ...match,
      globalValueFlags: globalValueFlags ? new RegExp(globalValueFlags) : undefined,
      nextArgPattern: nextArgPattern ? new RegExp(nextArgPattern) : undefined,
      anyArgPattern: anyArgPattern ? new RegExp(anyArgPattern) : undefined,
      noArgPattern: noArgPattern ? new RegExp(noArgPattern) : undefined,
      operandPattern: operandPattern ? new RegExp(operandPattern) : undefined,
      valueFlags: valueFlags ? new RegExp(valueFlags) : undefined,
      patternFlags: patternFlags ? new RegExp(patternFlags) : undefined,
    }),
  ),
}));
type CompiledMatch = (typeof rules)[number]["commands"][number];
function realOrResolve(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

const repoRoot = realOrResolve(resolve(import.meta.dir, ".."));

/**
 * This is intentionally a token scanner, not a shell parser. It recognizes
 * quotes, comments, separators, redirections, and the first heredoc per line.
 * ponytail: first heredoc per line, no shell expansion, wrapper unwrapping
 * (except `command`), or recursive script-body inspection. Unsupported shell
 * constructs may pass through; this is tool guidance, not a security sandbox.
 */
type Operator = ";" | "&" | "&&" | "|" | "|&" | "||" | "(" | ")" | "<" | ">" | "<<" | ">>" | ">&" | "&>" | "newline";
type Token = { type: "word"; value: string } | { type: "operator"; value: Operator; fd?: string };
type OperatorToken = Extract<Token, { type: "operator" }>;
type Segment = {
  words: string[];
  followsPipe: boolean;
  redirected: boolean;
  // A `<`, heredoc, or here-string on fd 0. A pipe is `followsPipe`.
  stdin: boolean;
  separator?: Operator;
};

// `<<` inside `$((…))` or `((…))` is a left shift, not a heredoc.
function heredocIndex(tokens: Token[]): number {
  let arithmetic = 0;
  for (let at = 0; at < tokens.length; at += 1) {
    const token = tokens[at];
    const after = tokens[at + 1];
    if (token.type !== "operator") continue;
    const doubled = after?.type === "operator" && after.value === token.value;
    if (token.value === "(" && doubled) arithmetic += 1;
    else if (token.value === ")" && doubled && arithmetic > 0) arithmetic -= 1;
    else if (token.value === "<<" && arithmetic === 0) return at;
  }
  return -1;
}

function heredocOpening(line: string): { delimiter: string; stripTabs: boolean } | undefined {
  const tokens = tokenize(line);
  const opening = heredocIndex(tokens);
  const next = tokens[opening + 1];
  if (opening === -1 || next?.type !== "word") return undefined;
  const stripTabs = next.value.startsWith("-");
  let delimiter = stripTabs ? next.value.slice(1) : next.value;
  if (next.value === "-" && tokens[opening + 2]?.type === "word") {
    delimiter = tokens[opening + 2].value;
  }
  return { delimiter, stripTabs };
}

function stripHeredocs(command: string): string {
  const kept: string[] = [];
  let delimiter: string | undefined;
  let stripTabs = false;

  for (const line of command.split("\n")) {
    if (delimiter) {
      const candidate = stripTabs ? line.replace(/^\t+/, "") : line;
      if (candidate === delimiter) delimiter = undefined;
      continue;
    }

    kept.push(line);
    const opening = heredocOpening(line);
    if (opening) ({ delimiter, stripTabs } = opening);
  }

  return kept.join("\n");
}

function tokenize(command: string): Token[] {
  const tokens: Token[] = [];
  let word = "";
  let quote: "'" | '"' | undefined;
  let escaped = false;
  let atWordStart = true;

  const pushWord = () => {
    if (!atWordStart) tokens.push({ type: "word", value: word });
    word = "";
    atWordStart = true;
  };
  const pushOperator = (value: Operator) => {
    // Digits glued to a redirection name a file descriptor (`2>`), not a word.
    const fd = /^[<>]/.test(value) && /^\d+$/.test(word) ? word : undefined;
    if (fd !== undefined) {
      word = "";
      atWordStart = true;
    }
    pushWord();
    tokens.push({ type: "operator", value, fd });
  };

  const consumeQuotedCharacter = (character: string): boolean => {
    if (escaped) {
      if (character !== "\n") {
        word += character;
        atWordStart = false;
      }
      escaped = false;
      return true;
    }
    if (character === "\\" && quote !== "'") {
      escaped = true;
      return true;
    }
    if (quote) {
      if (character === quote) quote = undefined;
      else word += character;
      atWordStart = false;
      return true;
    }
    if (character === "'" || character === '"') {
      quote = character;
      atWordStart = false;
      return true;
    }
    return false;
  };

  const consumeUnquotedCharacter = (index: number): number => {
    const character = command[index];
    if (character === "#" && atWordStart) {
      while (index + 1 < command.length && command[index + 1] !== "\n") index += 1;
      return index;
    }
    if (character === "\n") {
      pushOperator("newline");
      return index;
    }
    if (character === " " || character === "\t" || character === "\r") {
      pushWord();
      return index;
    }

    const pair = command.slice(index, index + 2);
    if (["&&", "||", "|&", "<<", ">>", ">&", "&>"].includes(pair)) {
      pushOperator(pair as Operator);
      return index + 1;
    }
    if (";&|()<>".includes(character)) {
      pushOperator(character as Operator);
      return index;
    }

    word += character;
    atWordStart = false;
    return index;
  };

  let index = 0;
  while (index < command.length) {
    const consumed = consumeQuotedCharacter(command[index]);
    index = (consumed ? index : consumeUnquotedCharacter(index)) + 1;
  }
  pushWord();
  return tokens;
}

// An output target is not an argument. Only stdout sent to a file makes a
// reader write-mode: `2>/dev/null` and `>&2` still print to the agent.
function writesStdoutToFile(redirection: OperatorToken, target: string): boolean {
  if (redirection.value === "&>") return true;
  if (redirection.fd !== undefined && redirection.fd !== "1") return false;
  return redirection.value !== ">&" || !/^(?:\d+|-)$/.test(target);
}

export function segments(command: string): Segment[] {
  const result: Segment[] = [];
  let words: string[] = [];
  let followsPipe = false;
  let redirected = false;
  let stdin = false;
  let output: OperatorToken | undefined;

  const finish = (separator?: Operator) => {
    if (words.length) result.push({ words, followsPipe, redirected, stdin, separator });
    words = [];
    redirected = false;
    stdin = false;
  };

  for (const token of tokenize(stripHeredocs(command))) {
    if (token.type === "word") {
      if (output) redirected ||= writesStdoutToFile(output, token.value);
      else words.push(token.value);
      output = undefined;
      continue;
    }
    // `<` stays a read (its target remains a word); `<<` feeds literal text.
    if (token.value === "<" || token.value === "<<") {
      // `3<file` opens another descriptor and leaves stdin as it was.
      stdin ||= token.fd === undefined || token.fd === "0";
      redirected ||= token.value === "<<";
      continue;
    }
    if (token.value === ">" || token.value === ">>" || token.value === ">&" || token.value === "&>") {
      output = token;
      continue;
    }
    output = undefined;
    const continuedPipe: boolean = token.value === "newline" && followsPipe && words.length === 0;
    finish(token.value);
    followsPipe = token.value === "|" || token.value === "|&" || continuedPipe;
  }
  finish();
  return result;
}

// Shell state the scratch exemption needs, so `cd <scratch> && tail x` and
// `S=<scratch>; grep e $S/x` are judged by the path the shell reads: the
// directory set by `cd`, and variables assigned literal values. Whenever the
// state is uncertain, operands get only the literal check.
type PathContext = { cwd?: string; uncertain?: boolean; vars: Map<string, string> };
const LITERAL_ONLY: PathContext = { vars: new Map() };
// Words that can move the shell somewhere this scanner does not follow.
const DIRECTORY_CHANGERS = new Set(["cd", "pushd", "popd", "builtin", "command", "eval", "source", ".", "exec"]);
// Separators after which the next segment always runs in the current shell.
const LIST_STARTS = new Set<string | undefined>([undefined, ";", "newline", "&"]);

// Only `$NAME` / `${NAME}` with known values; anything else (`${X:-y}`, an
// unknown name, a brace expansion) leaves the word unresolved.
function expandVariables(word: string, vars: Map<string, string>): string | undefined {
  const expanded = word.replace(/\$(?:\{(\w+)\}|(\w+))/g, (whole, braced, bare) => vars.get(braced ?? bare) ?? whole);
  return /[$`{]/.test(expanded) ? undefined : expanded;
}

// Joined as text, not path.resolve: a `..` stays visible to operandPattern.
function joinPath(cwd: string | undefined, path: string): string {
  return cwd === undefined || /^[/~]/.test(path) ? path : `${cwd}/${path}`;
}

// A segment of only `NAME=value` words (optionally after `export`) that is
// sure to run binds them. Any other mention of a name (`unset S`, `read S`,
// `S[0]=x`, `S+=x`, an assignment after `&&`/`||`) may rebind it, so it is
// forgotten. Quoting hides whether a word is an assignment at all (`'S=x'`
// runs a command), and a value with blanks or glob characters splits or
// expands when used unquoted, so neither is tracked.
function trackVariables(words: string[], vars: Map<string, string>, reliable: boolean): void {
  const assignments = words[0] === "export" ? words.slice(1) : words;
  const isAssignment = assignments.length > 0 && assignments.every((word) => /^[A-Za-z_]\w*=/.test(word));
  if (!isAssignment || !reliable) {
    for (const word of words) vars.delete(/^[A-Za-z_]\w*/.exec(word)?.[0] ?? "");
    return;
  }
  for (const word of assignments) bindVariable(word, vars);
}

function bindVariable(assignment: string, vars: Map<string, string>): void {
  const name = assignment.slice(0, assignment.indexOf("="));
  const value = expandVariables(assignment.slice(name.length + 1), vars);
  if (value === undefined || /[\s*?[]/.test(value)) vars.delete(name);
  else vars.set(name, value);
}

// A bare relative cd may use CDPATH. Keep its local candidate for directory
// denials, but never grant a scratch exemption on that assumption.
function followDirectory(
  words: string[],
  state: { cwd?: string; lost: boolean },
  vars: Map<string, string>,
  reliable: boolean,
): void {
  const target = reliable && words[0] === "cd" && words.length === 2 ? expandVariables(words[1], vars) : undefined;
  if (target && !target.startsWith("-")) {
    state.cwd = joinPath(state.cwd, target);
    state.lost = !/^(?:\/|~\/|~$)/.test(target) && (state.lost || !target.startsWith("./"));
  } else if (words.some((word) => DIRECTORY_CHANGERS.has(word))) {
    state.cwd = undefined;
    state.lost = true;
  }
}

function pathContexts(command: string, parsed: Segment[]): PathContext[] {
  // A subshell, function body, or substitution can confine or hide a `cd` or
  // an assignment; a changed IFS splits expansions differently.
  if (/[(`]|IFS/.test(command)) return parsed.map(() => LITERAL_ONLY);
  const quoted = /['"\\]/.test(command);
  const state: { cwd?: string; lost: boolean } = { lost: false };
  const vars = new Map<string, string>();
  let previous: Operator | undefined;
  return parsed.map(({ words, followsPipe, separator }) => {
    const context = { cwd: state.cwd, uncertain: state.lost, vars: new Map(vars) };
    // A pipeline member or `&` job runs in a subshell: nothing it sets survives.
    const inSubshell = followsPipe || separator === "|" || separator === "|&" || separator === "&";
    // After `||` a segment may be skipped; after `&&` a skipped `cd` also
    // skips everything chained to it, but a skipped assignment does not.
    trackVariables(words, vars, !inSubshell && !quoted && LIST_STARTS.has(previous));
    followDirectory(words, state, vars, !inSubshell && previous !== "||");
    // After `;` or a newline, cd may have failed. Keep both candidates for
    // directory denials, but only `&&` can justify a scratch exemption.
    if (state.cwd !== undefined && separator !== "&&") state.lost = true;
    previous = separator;
    return context;
  });
}

// Options and the value right after a value-taking one (`-n 50`, `-t ts`) are
// not operands; anything else is, including the pattern and a file named `1k`.
// A pattern given by flag (`-e x`) leaves no pattern operand to skip.
function operandsMatch(args: string[], match: CompiledMatch, context: PathContext): boolean {
  const skip = args.some((word) => match.patternFlags?.test(word)) ? 0 : (match.skipOperands ?? 0);
  const operands = args
    .filter((word, at) => !word.startsWith("-") && !match.valueFlags?.test(args[at - 1] ?? ""))
    .slice(skip);
  const pattern = match.operandPattern;
  return (
    pattern !== undefined &&
    operands.length > 0 &&
    operands.every((word) => {
      const expanded = expandVariables(word, context.vars);
      const cwd = context.uncertain ? undefined : context.cwd;
      return pattern.test(word) || (expanded !== undefined && pattern.test(joinPath(cwd, expanded)));
    })
  );
}

// Flags that cannot widen what a search reads or prints: no -e/-f (a pattern
// can then hide a file operand), no -r/-R/-L (recursion, rg's symlink follow),
// and the context/max-count flags only with an attached number (`-A2`).
const SAFE_SHORT_FLAGS = /^-(?:[ivncowxFqsHhl]+|[ABCm]\d+)$/;
const SAFE_LONG_FLAGS: Record<string, true> = {
  "--ignore-case": true,
  "--invert-match": true,
  "--line-number": true,
  "--count": true,
  "--only-matching": true,
  "--word-regexp": true,
  "--line-regexp": true,
  "--fixed-strings": true,
  "--quiet": true,
  "--silent": true,
  "--files-with-matches": true,
};

// Allowlist for the `search-allowlist` matcher: a post-pipe filter whose one
// operand is the pattern (it reads stdin), or a file-names-only `-l` search.
function isSafeSearch(args: string[], followsPipe: boolean, redirected: boolean): boolean {
  if (redirected) return false;
  const operands: string[] = [];
  let listOnly = false;
  for (const argument of args) {
    if (!argument.startsWith("-")) {
      operands.push(argument);
      continue;
    }
    if (!SAFE_SHORT_FLAGS.test(argument) && !Object.hasOwn(SAFE_LONG_FLAGS, argument)) return false;
    if (argument === "--files-with-matches" || /^-[^-]*l/.test(argument)) listOnly = true;
  }
  return (followsPipe && operands.length === 1) || (listOnly && operands.length > 0);
}

const SHELL_PREFIXES = new Set(["!", "{", "do", "elif", "else", "if", "then", "time", "until", "while"]);

export function commandIndex(words: string[]): number {
  let index = 0;
  while (SHELL_PREFIXES.has(words[index]) || /^[A-Za-z_]\w*=/.test(words[index] ?? "")) index += 1;
  if (words[index] === "command") index += 1;
  return index;
}

// `/usr/bin/python3` and `/tmp/python3` run the same kind of tool as
// `python3`. Only this repo's own scripts (`scripts/python` installs Python)
// merely share a name with a guarded tool.
function executableName(word = ""): string {
  const name = word.slice(word.lastIndexOf("/") + 1);
  if (name === word) return name;
  return realOrResolve(word.replace(/^~(?=\/)/, homedir())).startsWith(`${repoRoot}/scripts/`) ? word : name;
}

// git's global options that take the next word as their value; every other
// leading option (`-P`, `--no-pager`, `-C<path>`, `--git-dir=<path>`) stands
// alone. Other tools differ per tool (`uv --directory <dir>`), so a rule names
// theirs in `globalValueFlags`; without it the subcommand must come right
// after the executable.
const GIT_VALUE_OPTIONS = /^(?:-C|-c|--exec-path|--git-dir|--work-tree|--namespace|--config-env|--super-prefix)$/;

function subcommandMatches(words: string[], index: number, subcommand: string, valueFlags?: RegExp): boolean {
  const path = subcommand.split(" ");
  const valueOptions = executableName(words[index]) === "git" ? GIT_VALUE_OPTIONS : valueFlags;
  let cursor = index + 1;
  while (valueOptions && words[cursor]?.startsWith("-")) {
    const option = words[cursor];
    cursor += option !== "--" && valueOptions.test(option) ? 2 : 1;
    if (option === "--") break;
  }
  return path.every((word, offset) => words[cursor + offset] === word);
}

function isSimpleWebFetch(args: string[]): boolean {
  // Unknown options stay with curl: ax cannot preserve their semantics.
  const urls: string[] = [];
  for (const argument of args) {
    if (/^-[fsSL]+$/.test(argument) || ["--fail", "--silent", "--show-error", "--location"].includes(argument))
      continue;
    if (argument.startsWith("-")) return false;
    urls.push(argument);
  }
  if (urls.length !== 1) return false;

  try {
    // curl assumes http:// for a bare host (`example.com`, `host:8080`), and so
    // does this check; any other scheme (`file:`) stays as written.
    const url = new URL(/^[A-Za-z][\w+.-]*:(?!\d)/.test(urls[0]) ? urls[0] : `http://${urls[0]}`);
    const filename = url.pathname.slice(url.pathname.lastIndexOf("/") + 1);
    const extension = filename.includes(".") ? filename.slice(filename.indexOf(".") + 1) : "";
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.search &&
      !url.hash &&
      !/^(?:(?:.+\.)?localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[::1\])$/i.test(url.hostname) &&
      !/(^|[.-])api([.-]|$)/i.test(url.hostname) &&
      !/\/(?:api|v\d+|graphql|health|healthz|metrics|status|download|downloads)(?:\/|$)/i.test(url.pathname) &&
      (!extension || /^html?$/i.test(extension))
    );
  } catch {
    return false;
  }
}

// Mirrors git/global-hooks/checks/commit-msg-why before the commit runs, so the
// pre-commit checks are not paid for a message the hook will reject. Only one
// literal single-line `-m` counts: a second `-m`, a quoted newline, or any `$`
// (`$(cat <<EOF …)`, `$'…'`, variables) may carry a body this scanner cannot see.
function isSubjectOnlyCommit(args: string[]): boolean {
  const messages: string[] = [];
  for (let cursor = 0; cursor < args.length; cursor += 1) {
    if (args[cursor] === "--") break;
    const kind = commitArgument(args[cursor]);
    if (kind === "exempt") return false;
    if (kind === "next") {
      cursor += 1;
      messages.push(args[cursor] ?? "");
    } else if (kind) {
      messages.push(kind.message);
    }
  }
  return (
    messages.length === 1 &&
    !/[\n$]/.test(messages[0]) &&
    !/^(?:fixup!|squash!|amend!|Merge |Revert )/.test(messages[0])
  );
}

// One `git commit` argument: "exempt" ends the scan (commit-msg-why passes it
// too), "next" means the following argument is a message.
function commitArgument(argument: string): "exempt" | "next" | { message: string } | undefined {
  if (
    /^--(?:file|reuse-message|reedit-message|fixup|squash|no-verify|template|edit|signoff|trailer)(?:=|$)/.test(
      argument,
    )
  )
    return "exempt";
  if (argument === "--message") return "next";
  if (argument.startsWith("--message=")) return { message: argument.slice("--message=".length) };
  if (!/^-[A-Za-z]/.test(argument)) return undefined;
  // A short-option cluster ends at the first letter that takes a value.
  for (let offset = 1; offset < argument.length; offset += 1) {
    const letter = argument[offset];
    if ("FCctnes".includes(letter)) return "exempt"; // message file, reused message, template, --no-verify, editor, signoff trailer
    if (letter === "m") return offset + 1 < argument.length ? { message: argument.slice(offset + 1) } : "next";
  }
  return undefined;
}

function replacementAvailable(rule: Pick<Rule, "replacement">): boolean {
  if (rule.replacement.type === "native-tool") return true;
  const replacement = rule.replacement.value.startsWith("scripts/")
    ? resolve(repoRoot, rule.replacement.value)
    : rule.replacement.value;
  return Bun.which(replacement, { PATH: process.env.PATH }) !== null;
}

// Piping into `sh`, `tar`, or `jq` installs, unpacks, or parses data; only a
// text reader means the agent is reading the page.
const PAGE_READERS = new Set(["awk", "cat", "grep", "head", "less", "more", "rg", "sed", "tail"]);

function outputIsRead(next: Segment | undefined): boolean {
  return !next?.followsPipe || PAGE_READERS.has(executableName(next.words[commandIndex(next.words)]));
}

function globMatchesSample(word: string, samples: string[] | undefined): boolean {
  const base = word.slice(word.lastIndexOf("/") + 1).toLowerCase();
  if (!samples || !/[*?[{]/.test(base)) return false;
  const glob = new Bun.Glob(base);
  return samples.some((name) => glob.match(name));
}

function isDirectoryTarget(base: string, path: string): boolean {
  if (/(?:^|\/)\.{1,2}$|\/$/.test(path)) return true;
  // Preserve symlink/.. traversal for stat rather than normalizing it away.
  const target = joinPath(base, path).replace(/^~(?=\/|$)/, homedir);
  try {
    return statSync(target, { throwIfNoEntry: false })?.isDirectory() ?? false;
  } catch {
    // Refuse inaccessible paths and symlink loops without exposing their names.
    return true;
  }
}

function directoryOperand(word: string, context: PathContext, base: string): boolean {
  const path = expandVariables(word, context.vars) ?? word;
  if (isDirectoryTarget(base, joinPath(context.cwd, path))) return true;
  return context.uncertain === true && isDirectoryTarget(base, path);
}

function isBiomeSubcommand(args: string[], index: number): boolean {
  if (index === 0) return /^[a-z-]+$/.test(args[0]);
  return args[0] === "migrate" && /^(?:eslint|prettier)$/.test(args[index]);
}

function biomeDirectory(args: string[], context: PathContext, base: string, valueFlags?: RegExp): boolean {
  let options = true;
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (options && word.startsWith("-")) {
      if (word === "--") options = false;
      else if (valueFlags?.test(word)) i++;
      continue;
    }
    if (!isBiomeSubcommand(args, i) && directoryOperand(word, context, base)) return true;
  }
  return false;
}

/** Returns the client-specific denial reason, or undefined when the command is allowed. */
export function denyCommand(command: string, client: Client, base = process.cwd()): string | undefined {
  const parsed = segments(command);
  const contexts = pathContexts(command, parsed);
  for (const rule of rules) {
    if (!rule.clients.includes(client)) continue;
    if (rule.requireEnv && Object.entries(rule.requireEnv).some(([name, value]) => process.env[name] !== value))
      continue;
    const commands = rule.commands.filter((match) => !match.clients || match.clients.includes(client));
    const matched = parsed.some(({ words, followsPipe, redirected, stdin }, at) => {
      if (rule.excludeAfterPipe && followsPipe) return false;
      if (rule.matcher === "search-allowlist") {
        // Any word naming a searcher counts, so `env`, `command`, `xargs`,
        // `sudo`, and absolute paths cannot hide it.
        const at = words.findIndex((word) =>
          rule.commands[0].executables.includes(word.slice(word.lastIndexOf("/") + 1)),
        );
        return at !== -1 && !(at === 0 && isSafeSearch(words.slice(1), followsPipe, redirected));
      }
      const index = commandIndex(words);
      const executable = executableName(words[index]);
      if (rule.matcher === "biome-directory") {
        return commands.some(
          (match) =>
            match.executables.includes(executable) &&
            biomeDirectory(words.slice(index + 1), contexts[at], base, match.valueFlags),
        );
      }
      return commands.some(
        (match) =>
          match.executables.includes(executable) &&
          (!match.subcommand || subcommandMatches(words, index, match.subcommand, match.globalValueFlags)) &&
          (!match.nextArgPattern || match.nextArgPattern.test(words[index + 1] ?? "")) &&
          (!match.anyArgPattern ||
            words
              .slice(index + 1)
              .some((word) => match.anyArgPattern!.test(word) || globMatchesSample(word, match.anyArgGlobSamples))) &&
          (!match.noArgPattern || !words.slice(index + 1).some((word) => match.noArgPattern!.test(word))) &&
          (!match.operandPattern || !operandsMatch(words.slice(index + 1), match, contexts[at])) &&
          (!match.requireNoRedirection || !redirected) &&
          (!match.requireNoStdin || !(followsPipe || stdin)) &&
          (rule.matcher !== "curl-web-fetch" ||
            (!redirected && outputIsRead(parsed[at + 1]) && isSimpleWebFetch(words.slice(index + 1)))) &&
          (rule.matcher !== "git-commit-subject-only" ||
            isSubjectOnlyCommit(words.slice(words.indexOf("commit", index) + 1))),
      );
    });
    if (!matched || !replacementAvailable(rule)) continue;
    return rule.reasons?.[client] ?? rule.reason;
  }
}
