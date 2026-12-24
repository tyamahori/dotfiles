import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import agyPermissions from "../antigravity/permissions.json";
import { commandIndex, segments } from "./command-policy.ts";

export type AgyHookDecision = { decision: "allow" | "auto_approve" | "ask" | "deny"; reason?: string };

type CodexDecision = "allow" | "prompt" | "forbidden";
type CodexPatternItem = string | string[];
type CodexRule = { pattern: CodexPatternItem[]; decision: CodexDecision };
type ClaudeRules = { allow: RegExp[]; ask: RegExp[]; deny: RegExp[] };
type BaselinePrefixes = { allow: string[]; ask: string[]; deny: string[] };
type RuleSet = { baseline: BaselinePrefixes; claude: ClaudeRules; codex: CodexRule[] };
type RuleTok = { kind: "str" | "id" | "punct"; val: string };
type SegmentEval = { words: string[]; rawText: string; unwrapped: string[]; separator?: string };

const MAX_CONFIG_BYTES = 262_144;
const ENV_NAME = /(?:^|\/)(?:\.env(?:\.[^/]*)?|[^/]+\.env)$/i;
const DOT_LEAVES = new Set(["", ".", ".."]);
const TRAILING_DOT_SEGMENT = /(?:^|\/)\.\.?$/;
const META_EXECUTORS = new Set(["eval", "exec", "source", ".", "xargs", "sudo", "su", "doas", "ssh"]);
const SHELL_INTERPRETERS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);
const FIND_EXEC_FLAGS = new Set(["-exec", "-execdir", "-ok", "-okdir", "-delete"]);
const GIT_EXEC_FLAG_RE = /^(?:-c.*|--(?:exec-path|config-env)(?:=.*)?)$/;
const GIT_SKIP_VALUE_FLAGS = new Set(["-C", "--git-dir", "--work-tree", "--namespace", "--super-prefix"]);
const ENV_SPLIT_FLAG_RE = /^(?:-S.*|--split-string(?:=.*)?)$/;
const CODEX_DECISIONS = new Set<string>(["allow", "prompt", "forbidden"]);
function realOrResolve(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

const repoRoot = realOrResolve(resolve(import.meta.dir, ".."));

export function underPrefix(actual: string, root: string): boolean {
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  return actual === root || actual.startsWith(prefix);
}

function trimTrailingSlashes(path: string): string {
  let end = path.length;
  while (end > 1 && path[end - 1] === "/") end -= 1;
  return end === path.length ? path : path.slice(0, end);
}

function isInvalidMissingLeaf(cursor: string): string | undefined {
  const slash = cursor.lastIndexOf("/");
  const leaf = slash === -1 ? cursor : cursor.slice(slash + 1);
  if (DOT_LEAVES.has(leaf)) return undefined;
  if (lstatSync(cursor, { throwIfNoEntry: false })?.isSymbolicLink()) return undefined;
  return leaf;
}

function walkMissingTail(initial: string): { cursor: string; tail: string[] } | undefined {
  const tail: string[] = [];
  let cursor = trimTrailingSlashes(initial);
  while (!existsSync(cursor)) {
    const leaf = isInvalidMissingLeaf(cursor);
    const parent = dirname(cursor);
    if (!leaf || parent === cursor) return undefined;
    tail.unshift(leaf);
    cursor = parent;
  }
  return { cursor, tail };
}

// Walks up to the nearest existing directory while rejecting dangling symlinks
// and uncollapsed `.` / `..` segments along any missing tail.
export function canonicalPath(target: string): string | undefined {
  if (!target || TRAILING_DOT_SEGMENT.test(target)) return undefined;
  try {
    const walked = walkMissingTail(target);
    if (!walked) return undefined;
    const base = realpathSync(walked.cursor);
    if (walked.tail.length === 0) return base;
    return statSync(base).isDirectory() ? join(base, ...walked.tail) : undefined;
  } catch {
    return undefined;
  }
}

function stepExistingChild(current: string, part: string): { current: string; missing: boolean } | undefined {
  const next = current === "/" ? `/${part}` : `${current}/${part}`;
  if (existsSync(next)) return { current: realpathSync(next), missing: false };
  if (lstatSync(next, { throwIfNoEntry: false })?.isSymbolicLink()) return undefined;
  return statSync(current).isDirectory() ? { current: next, missing: true } : undefined;
}

// Steps remaining segments after the longest dot-free prefix so `dir_symlink/..`
// follows the symlink target like the OS kernel without probing `/` ancestors
// blocked by the macOS terminal sandbox.
function stepKernelSegment(
  state: { current: string; missing: boolean },
  part: string,
): { current: string; missing: boolean } | undefined {
  if (!part || part === ".") return state.missing ? undefined : state;
  if (part === "..") return state.missing ? undefined : { current: dirname(state.current), missing: false };
  if (state.missing) return { current: `${state.current}/${part}`, missing: true };
  return stepExistingChild(state.current, part);
}

function walkKernelTail(anchor: string, tailParts: string[]): string | undefined {
  if (!existsSync(anchor)) return undefined;
  let state: { current: string; missing: boolean } | undefined = { current: realpathSync(anchor), missing: false };
  for (const part of tailParts) {
    state = stepKernelSegment(state, part);
    if (!state) return undefined;
  }
  return state?.current;
}

export function kernelCanonicalPath(absoluteTarget: string): string | undefined {
  if (!absoluteTarget.startsWith("/") || TRAILING_DOT_SEGMENT.test(absoluteTarget)) return undefined;
  const trimmed = trimTrailingSlashes(absoluteTarget);
  const parts = trimmed === "/" ? [] : trimmed.slice(1).split("/");
  const dotIdx = parts.findIndex((p) => p === "." || p === "..");
  if (dotIdx === -1) return canonicalPath(trimmed);
  try {
    const anchor = dotIdx === 0 ? "/" : `/${parts.slice(0, dotIdx).join("/")}`;
    return walkKernelTail(anchor, parts.slice(dotIdx));
  } catch {
    return undefined;
  }
}

export function resolveBothPaths(
  base: string,
  raw: string,
  home: string,
): { expanded: string; kernel?: string; lexical?: string } {
  const tilde = raw.replace(/^~(?=\/|$)/, home);
  const absBase = resolve(base);
  const joined = tilde.startsWith("/") ? tilde : `${absBase}/${tilde}`;
  const expanded = resolve(absBase, tilde);
  return { expanded, kernel: kernelCanonicalPath(joined), lexical: canonicalPath(expanded) };
}

function readBoundedUnderRoot(filePath: string, allowedRoot: string): string | undefined {
  try {
    if (!existsSync(filePath)) return undefined;
    const real = realpathSync(filePath);
    const st = statSync(real);
    if (!underPrefix(real, allowedRoot) || !st.isFile() || st.size > MAX_CONFIG_BYTES) return undefined;
    return readFileSync(real, "utf8");
  } catch {
    return undefined;
  }
}

function extractCommandPrefixes(entries: string[], home: string): string[] {
  const out: string[] = [];
  for (const raw of entries) {
    const expanded = raw.replaceAll("@HOME@", home).replaceAll("@REPO_ROOT@", repoRoot);
    if (/^command\((?!regex:).+\)$/.test(expanded)) {
      out.push(expanded.slice("command(".length, -1));
    }
  }
  return out;
}

function loadBaselinePrefixes(home: string): BaselinePrefixes {
  const perms = agyPermissions.permissions;
  return {
    allow: extractCommandPrefixes(perms.allow, home),
    ask: extractCommandPrefixes(perms.ask, home),
    deny: extractCommandPrefixes(perms.deny, home),
  };
}

function matchesPrefixList(commandText: string, prefixes: string[]): boolean {
  return prefixes.some((prefix) => commandText === prefix || commandText.startsWith(`${prefix} `));
}

function escapeGlobSegment(segment: string): string {
  return segment.replace(/[.+?^${}()|[\]\\]/g, String.raw`\$&`).replaceAll("*", ".*");
}

function unwrapClaudeBashSpec(entry: unknown): string | undefined {
  if (typeof entry !== "string" || !/^Bash\([^\r\n\0]+\)$/.test(entry)) return undefined;
  const inner = entry.slice(5, -1).trim();
  if (!inner) return undefined;
  return inner.endsWith(":*") ? `${inner.slice(0, -2)} *` : inner;
}

function hasConcreteCommandHead(normalized: string): boolean {
  const head = normalized.split(/\s+/)[0] ?? "";
  return !head.startsWith("*") && /[A-Za-z0-9_./@-]/.test(head);
}

function compileClaudeBashRule(entry: unknown, allowWildcardHead: boolean): RegExp | undefined {
  const normalized = unwrapClaudeBashSpec(entry);
  if (!normalized) return undefined;
  if (!allowWildcardHead && !hasConcreteCommandHead(normalized)) return undefined;
  if (normalized.endsWith(" *")) {
    return new RegExp(`^${escapeGlobSegment(normalized.slice(0, -2))}(?: .*)?$`);
  }
  return new RegExp(`^${escapeGlobSegment(normalized)}$`);
}

function compileClaudeList(items: unknown, allowWildcardHead: boolean, out: RegExp[]): void {
  if (!Array.isArray(items)) return;
  for (const item of items) {
    const rx = compileClaudeBashRule(item, allowWildcardHead);
    if (rx) out.push(rx);
  }
}

function appendClaudeFileRules(rawJson: string | undefined, target: ClaudeRules): void {
  if (!rawJson) return;
  try {
    const parsed: unknown = JSON.parse(rawJson);
    const perms =
      typeof parsed === "object" && parsed !== null ? (parsed as { permissions?: unknown }).permissions : null;
    if (typeof perms !== "object" || perms === null) return;
    const rec = perms as { allow?: unknown; ask?: unknown; deny?: unknown };
    compileClaudeList(rec.allow, false, target.allow);
    compileClaudeList(rec.ask, true, target.ask);
    compileClaudeList(rec.deny, true, target.deny);
  } catch {
    // Ignore malformed workspace settings; fail closed with no extra allow grants.
  }
}

function readQuotedToken(src: string, start: number): { val: string; next: number } | undefined {
  const quote = src[start];
  let out = "";
  for (let i = start + 1; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === "\\") {
      out += src[i + 1] ?? "";
      i += 1;
    } else if (ch === quote) {
      return { val: out, next: i + 1 };
    } else {
      out += ch;
    }
  }
  return undefined;
}

function readWordOrPunctToken(src: string, i: number): { tok?: RuleTok; next: number } {
  const ch = src[i] ?? "";
  if ("()[],=".includes(ch)) return { tok: { kind: "punct", val: ch }, next: i + 1 };
  const idMatch = /^[A-Za-z_]\w*/.exec(src.slice(i))?.[0];
  return idMatch ? { tok: { kind: "id", val: idMatch }, next: i + idMatch.length } : { next: i + 1 };
}

function readNextRuleToken(src: string, i: number): { tok?: RuleTok; next: number } | undefined {
  const ch = src[i] ?? "";
  if (/\s/.test(ch)) return { next: i + 1 };
  if (ch === "#") {
    const nl = src.indexOf("\n", i);
    return { next: nl === -1 ? src.length : nl + 1 };
  }
  if (ch === '"' || ch === "'") {
    const str = readQuotedToken(src, i);
    return str ? { tok: { kind: "str", val: str.val }, next: str.next } : undefined;
  }
  return readWordOrPunctToken(src, i);
}

function tokenizeCodexRules(src: string): RuleTok[] {
  const tokens: RuleTok[] = [];
  let i = 0;
  while (i < src.length) {
    const step = readNextRuleToken(src, i);
    if (!step) break;
    if (step.tok) tokens.push(step.tok);
    i = step.next;
  }
  return tokens;
}

function isPunct(tok: RuleTok | undefined, val: string): boolean {
  return tok?.kind === "punct" && tok.val === val;
}

function parseStringArray(tokens: RuleTok[], start: number): { items: string[]; next: number } | undefined {
  const items: string[] = [];
  for (let i = start; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (isPunct(tok, "]")) return { items, next: i + 1 };
    if (tok.kind === "str") items.push(tok.val);
    else if (!isPunct(tok, ",")) return undefined;
  }
  return undefined;
}

function parsePatternElement(tokens: RuleTok[], i: number): { item?: CodexPatternItem; next: number } | undefined {
  const tok = tokens[i];
  if (isPunct(tok, ",")) return { next: i + 1 };
  if (tok?.kind === "str") return { item: tok.val, next: i + 1 };
  if (!isPunct(tok, "[")) return undefined;
  const sub = parseStringArray(tokens, i + 1);
  return sub && sub.items.length > 0 ? { item: sub.items, next: sub.next } : undefined;
}

function parsePatternList(tokens: RuleTok[], start: number): { pattern: CodexPatternItem[]; next: number } | undefined {
  if (!isPunct(tokens[start], "[")) return undefined;
  const pattern: CodexPatternItem[] = [];
  let i = start + 1;
  while (i < tokens.length) {
    if (isPunct(tokens[i], "]")) return { pattern, next: i + 1 };
    const elem = parsePatternElement(tokens, i);
    if (!elem) return undefined;
    if (elem.item !== undefined) pattern.push(elem.item);
    i = elem.next;
  }
  return undefined;
}

function bracketDelta(tok: RuleTok): number {
  if (tok.kind !== "punct") return 0;
  if (tok.val === "(" || tok.val === "[") return 1;
  if (tok.val === ")" || tok.val === "]") return -1;
  return 0;
}

function skipBalancedExpr(tokens: RuleTok[], start: number): number {
  let depth = 0;
  for (let i = start; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const delta = bracketDelta(tok);
    if (depth === 0 && (delta < 0 || isPunct(tok, ","))) return i;
    depth += delta;
  }
  return tokens.length;
}

function parseKeywordArg(
  tokens: RuleTok[],
  i: number,
  state: { pattern?: CodexPatternItem[]; decision?: CodexDecision },
): number {
  const key = tokens[i]?.val;
  if (key === "pattern") {
    const parsed = parsePatternList(tokens, i + 2);
    state.pattern = parsed?.pattern;
    return parsed ? parsed.next : skipBalancedExpr(tokens, i + 2);
  }
  const valTok = tokens[i + 2];
  if (key === "decision" && valTok?.kind === "str" && CODEX_DECISIONS.has(valTok.val)) {
    state.decision = valTok.val as CodexDecision;
    return i + 3;
  }
  return skipBalancedExpr(tokens, i + 2);
}

function parseSinglePrefixRule(tokens: RuleTok[], openParen: number): { rule?: CodexRule; next: number } {
  const state: { pattern?: CodexPatternItem[]; decision?: CodexDecision } = {};
  let i = openParen + 1;
  while (i < tokens.length) {
    const tok = tokens[i];
    if (isPunct(tok, ")")) {
      const rule =
        state.pattern?.length && state.decision ? { pattern: state.pattern, decision: state.decision } : undefined;
      return { rule, next: i + 1 };
    }
    if (isPunct(tok, ",")) i += 1;
    else if (tok.kind === "id" && isPunct(tokens[i + 1], "=")) i = parseKeywordArg(tokens, i, state);
    else i = skipBalancedExpr(tokens, i);
  }
  return { next: i };
}

export function parseCodexRules(src: string): CodexRule[] {
  const tokens = tokenizeCodexRules(src);
  const rules: CodexRule[] = [];
  let i = 0;
  while (i < tokens.length) {
    if (tokens[i]?.kind === "id" && tokens[i]?.val === "prefix_rule" && isPunct(tokens[i + 1], "(")) {
      const parsed = parseSinglePrefixRule(tokens, i + 1);
      if (parsed.rule) rules.push(parsed.rule);
      i = parsed.next;
    } else {
      i += 1;
    }
  }
  return rules;
}

function shouldSkipRepoRuleFile(candidate: string, skipRepoDefault: boolean): boolean {
  if (!skipRepoDefault || !existsSync(candidate)) return false;
  return underPrefix(realpathSync(candidate), join(repoRoot, "codex/rules"));
}

function appendCodexRulesDir(rulesDir: string, allowedRoot: string, skipRepoDefault: boolean, out: CodexRule[]): void {
  try {
    if (!existsSync(rulesDir)) return;
    const realDir = realpathSync(rulesDir);
    if (!underPrefix(realDir, allowedRoot) || !statSync(realDir).isDirectory()) return;
    for (const name of readdirSync(realDir).sort()) {
      if (!name.endsWith(".rules")) continue;
      const candidate = join(realDir, name);
      if (shouldSkipRepoRuleFile(candidate, skipRepoDefault)) continue;
      const content = readBoundedUnderRoot(candidate, allowedRoot);
      if (content) out.push(...parseCodexRules(content));
    }
  } catch {
    // Ignore unreadable rules directory.
  }
}

function collectWorkspaceRoots(base: string, workspacePaths: unknown): string[] {
  const rawList =
    Array.isArray(workspacePaths) && workspacePaths.length > 0
      ? workspacePaths.filter((p): p is string => typeof p === "string" && p !== "")
      : [base];
  const out: string[] = [];
  for (const root of rawList) {
    const canon = canonicalPath(root);
    if (canon && !out.includes(canon)) out.push(canon);
  }
  return out;
}

function loadRuleSet(canonWorkspaces: string[], home: string): RuleSet {
  const claude: ClaudeRules = { allow: [], ask: [], deny: [] };
  const codex: CodexRule[] = [];
  const canonHome = canonicalPath(home) ?? home;
  appendClaudeFileRules(readBoundedUnderRoot(join(home, ".claude/settings.local.json"), canonHome), claude);
  appendCodexRulesDir(join(home, ".codex/rules"), canonHome, true, codex);

  for (const ws of canonWorkspaces) {
    appendClaudeFileRules(readBoundedUnderRoot(join(ws, ".claude/settings.json"), ws), claude);
    appendClaudeFileRules(readBoundedUnderRoot(join(ws, ".claude/settings.local.json"), ws), claude);
    appendCodexRulesDir(join(ws, ".codex/rules"), ws, false, codex);
  }
  return { baseline: loadBaselinePrefixes(home), claude, codex };
}

function matchesCodexRule(words: string[], rule: CodexRule): boolean {
  if (words.length < rule.pattern.length) return false;
  return rule.pattern.every((item, idx) => {
    const word = words[idx] ?? "";
    return typeof item === "string" ? word === item : item.includes(word);
  });
}

const SAFE_FD_DUP_RE = /^>&[12](?:$|[\s;|)])/;
const SAFE_DEV_NULL_RE = /^(?:>>|>&|&>|>)[ \t]*\/dev\/null(?:$|[\s;|)&])/;
const REDIRECT_OP_RE = /^(?:>>|>&|&>|>)/;

function isSafeRedirectTail(tail: string): boolean {
  return SAFE_FD_DUP_RE.test(tail) || SAFE_DEV_NULL_RE.test(tail);
}

function isStandaloneAmpersand(command: string, i: number): boolean {
  if (command[i] !== "&" || command[i + 1] === "&") return false;
  const prev = command[i - 1] ?? "";
  return prev !== "&" && prev !== ">" && prev !== "|";
}

function checkUnquotedSyntaxAt(command: string, i: number): { unsafe: boolean; advance: number } {
  const tail = command.slice(i);
  if (tail.startsWith("#")) {
    const nl = command.indexOf("\n", i);
    return { unsafe: false, advance: (nl === -1 ? command.length : nl) - i };
  }
  if (tail.startsWith("<(") || tail.startsWith(">(") || isStandaloneAmpersand(command, i)) {
    return { unsafe: true, advance: 0 };
  }
  const redir = REDIRECT_OP_RE.exec(tail)?.[0];
  if (redir) return { unsafe: !isSafeRedirectTail(tail), advance: redir.length - 1 };
  return { unsafe: false, advance: 0 };
}

function isCommandSubstitutionAt(command: string, i: number): boolean {
  return command[i] === "`" || command.startsWith("$(", i);
}

function stepQuotedSyntax(
  command: string,
  i: number,
  quote: "'" | '"',
): { nextQuote?: "'" | '"'; unsafe: boolean; advance: number } {
  const ch = command[i] ?? "";
  if (ch === "\\" && quote === '"') return { advance: 1, nextQuote: quote, unsafe: false };
  if (ch === quote) return { advance: 0, nextQuote: undefined, unsafe: false };
  return { advance: 0, nextQuote: quote, unsafe: quote === '"' && isCommandSubstitutionAt(command, i) };
}

export function hasUnsafeAutoApproveSyntax(command: string): boolean {
  let quote: "'" | '"' | undefined;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i] ?? "";
    if (quote) {
      const qStep = stepQuotedSyntax(command, i, quote);
      if (qStep.unsafe) return true;
      quote = qStep.nextQuote;
      i += qStep.advance;
    } else if (ch === "\\") {
      i += 1;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (isCommandSubstitutionAt(command, i)) {
      return true;
    } else {
      const step = checkUnquotedSyntaxAt(command, i);
      if (step.unsafe) return true;
      i += step.advance;
    }
  }
  return quote !== undefined;
}

function gitHasExecFlag(args: string[]): boolean {
  for (let i = 0; i < args.length; i += 1) {
    const w = args[i] ?? "";
    if (w === "--" || !w.startsWith("-")) return false;
    if (GIT_EXEC_FLAG_RE.test(w)) return true;
    if (GIT_SKIP_VALUE_FLAGS.has(w)) i += 1;
  }
  return false;
}

function envHasSplitString(rawWords: string[]): boolean {
  const start = commandIndex(rawWords);
  const head = rawWords[start] ?? "";
  if (head.slice(head.lastIndexOf("/") + 1) !== "env") return false;
  return rawWords.slice(start + 1).some((w) => ENV_SPLIT_FLAG_RE.test(w));
}

function hasBlockedMetaExecution(rawWords: string[], unwrapped: string[]): boolean {
  if (unwrapped.length === 0 || envHasSplitString(rawWords)) return true;
  const head = unwrapped[0] ?? "";
  const exe = head.slice(head.lastIndexOf("/") + 1);
  if (META_EXECUTORS.has(exe)) return true;
  if (SHELL_INTERPRETERS.has(exe)) return (unwrapped[1] ?? "-").startsWith("-");
  if (exe === "find") return unwrapped.slice(1).some((w) => FIND_EXEC_FLAGS.has(w));
  return exe === "git" && gitHasExecFlag(unwrapped.slice(1));
}

function isWorkspaceRegularFile(
  rawTarget: string,
  effectiveCwd: string,
  canonWorkspaces: string[],
  home: string,
): boolean {
  if (!rawTarget || ENV_NAME.test(rawTarget)) return false;
  const { kernel, lexical } = resolveBothPaths(effectiveCwd, rawTarget, home);
  if (!kernel || kernel !== lexical || ENV_NAME.test(kernel)) return false;
  if (!canonWorkspaces.some((ws) => underPrefix(kernel, ws))) return false;
  try {
    return statSync(kernel).isFile();
  } catch {
    return false;
  }
}

function isWorkspaceScriptCall(
  unwrapped: string[],
  effectiveCwd: string,
  canonWorkspaces: string[],
  home: string,
): boolean {
  const head = unwrapped[0] ?? "";
  const exe = head.slice(head.lastIndexOf("/") + 1);
  if (SHELL_INTERPRETERS.has(exe)) {
    const script = unwrapped[1] ?? "";
    return !script.startsWith("-") && isWorkspaceRegularFile(script, effectiveCwd, canonWorkspaces, home);
  }
  return head.includes("/") && isWorkspaceRegularFile(head, effectiveCwd, canonWorkspaces, home);
}

function resolveWorkspaceCd(
  unwrapped: string[],
  effectiveCwd: string,
  canonWorkspaces: string[],
  home: string,
): string | undefined {
  if (unwrapped[0] !== "cd" || unwrapped.length !== 2) return undefined;
  const { kernel, lexical } = resolveBothPaths(effectiveCwd, unwrapped[1] ?? "", home);
  if (!kernel || kernel !== lexical || !canonWorkspaces.some((ws) => underPrefix(kernel, ws))) return undefined;
  try {
    return statSync(kernel).isDirectory() ? kernel : undefined;
  } catch {
    return undefined;
  }
}

function matchesTier(
  rawText: string,
  unwrappedText: string,
  unwrapped: string[],
  tier: { rx: RegExp[]; codex: CodexRule[]; decision: CodexDecision; prefixes: string[] },
): boolean {
  return (
    tier.rx.some((r) => r.test(rawText) || r.test(unwrappedText)) ||
    tier.codex.some((r) => r.decision === tier.decision && matchesCodexRule(unwrapped, r)) ||
    matchesPrefixList(unwrappedText, tier.prefixes)
  );
}

function segmentRuleOutcome(
  rawText: string,
  unwrapped: string[],
  rules: RuleSet,
): "deny" | "ask" | "workspace_allow" | "baseline_allow" | undefined {
  const unwrappedText = unwrapped.join(" ");
  if (
    matchesTier(rawText, unwrappedText, unwrapped, {
      codex: rules.codex,
      decision: "forbidden",
      prefixes: rules.baseline.deny,
      rx: rules.claude.deny,
    })
  ) {
    return "deny";
  }
  if (
    matchesTier(rawText, unwrappedText, unwrapped, {
      codex: rules.codex,
      decision: "prompt",
      prefixes: rules.baseline.ask,
      rx: rules.claude.ask,
    })
  ) {
    return "ask";
  }
  const wsAllowed =
    rules.claude.allow.some((rx) => rx.test(unwrappedText)) ||
    rules.codex.some((r) => r.decision === "allow" && matchesCodexRule(unwrapped, r));
  if (wsAllowed) return "workspace_allow";
  return matchesPrefixList(unwrappedText, rules.baseline.allow) ? "baseline_allow" : undefined;
}

function checkDenyOrAsk(segs: SegmentEval[], rules: RuleSet): AgyHookDecision | undefined {
  let sawAsk = false;
  for (const seg of segs) {
    const outcome = segmentRuleOutcome(seg.rawText, seg.unwrapped, rules);
    if (outcome === "deny") {
      return {
        decision: "deny",
        reason: `Blocked by existing workspace/local permission rule: \`${seg.unwrapped.join(" ")}\`.`,
      };
    }
    if (outcome === "ask") sawAsk = true;
  }
  return sawAsk ? { decision: "ask" } : undefined;
}

type WalkState = {
  canonWorkspaces: string[];
  cwdUncertain: boolean;
  effectiveCwd: string;
  home: string;
  rules: RuleSet;
  sawWorkspaceApproval: boolean;
};

function stepAutoApproveSegment(seg: SegmentEval, state: WalkState): boolean {
  if (hasBlockedMetaExecution(seg.words, seg.unwrapped)) return false;
  const nextDir = !state.cwdUncertain
    ? resolveWorkspaceCd(seg.unwrapped, state.effectiveCwd, state.canonWorkspaces, state.home)
    : undefined;
  if (nextDir) {
    if (seg.separator === "&&") state.effectiveCwd = nextDir;
    else state.cwdUncertain = true;
    return true;
  }
  const outcome = segmentRuleOutcome(seg.rawText, seg.unwrapped, state.rules);
  const isScript =
    !state.cwdUncertain && isWorkspaceScriptCall(seg.unwrapped, state.effectiveCwd, state.canonWorkspaces, state.home);
  if (outcome === "workspace_allow" || isScript) {
    state.sawWorkspaceApproval = true;
    return true;
  }
  return outcome === "baseline_allow";
}

export function evaluateAgyWorkspaceCommand(
  command: string,
  base: string,
  workspacePaths: unknown,
  unwrap: (words: string[]) => string[],
): AgyHookDecision {
  const home = process.env.HOME || homedir();
  const canonWorkspaces = collectWorkspaceRoots(base, workspacePaths);
  const rules = loadRuleSet(canonWorkspaces, home);
  const parsed = segments(command);
  if (parsed.length === 0) return { decision: "allow" };

  const segs: SegmentEval[] = parsed.map(({ words, separator }) => ({
    rawText: words.slice(commandIndex(words)).join(" "),
    separator,
    unwrapped: unwrap(words),
    words,
  }));

  const gated = checkDenyOrAsk(segs, rules);
  if (gated) return gated;
  if (hasUnsafeAutoApproveSyntax(command)) return { decision: "allow" };

  const state: WalkState = {
    canonWorkspaces,
    cwdUncertain: false,
    effectiveCwd: canonicalPath(base) ?? base,
    home,
    rules,
    sawWorkspaceApproval: false,
  };
  for (const seg of segs) {
    if (!stepAutoApproveSegment(seg, state)) return { decision: "allow" };
  }
  return { decision: state.sawWorkspaceApproval ? "auto_approve" : "allow" };
}
