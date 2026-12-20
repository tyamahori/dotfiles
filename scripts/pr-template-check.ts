import { closeSync, constants, existsSync, fstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { commandIndex, segments } from "./command-policy.ts";

const TEMPLATES = [
  ".github/pull_request_template.md",
  ".github/PULL_REQUEST_TEMPLATE.md",
  "pull_request_template.md",
  "PULL_REQUEST_TEMPLATE.md",
  "docs/pull_request_template.md",
  "docs/PULL_REQUEST_TEMPLATE.md",
];
export const TOPICS = {
  summary: ["概要", "変更概要", "summary", "overview"],
  impact: ["影響範囲", "影響", "impact", "scope"],
  verification: ["検証結果", "検証サマリー", "動作確認", "test plan", "testing", "verification"],
  merge: ["マージ判断", "マージ可否", "merge readiness", "merge decision"],
  why: ["背景・変更理由", "背景", "変更理由", "why", "motivation", "background"],
  what: ["変更内容", "変更点", "what", "changes"],
  evidence: ["検証詳細", "検証証拠", "evidence", "test results"],
  risk: ["リスク・懸念事項", "リスク", "risk", "risks"],
  rollback: ["リリース・切り戻し", "切り戻し", "rollback", "rollout and rollback"],
  review: ["レビュー観点", "レビュアーに確認してほしいこと", "review focus", "review notes"],
};
const OPTIONAL_MARKER = "<!-- pr-template:optional -->";
const UNREADABLE = "inspectable PR body";
const MAX_BYTES = 1024 * 1024;

// A pre-tool hook must not block on a pipe or echo file contents into a denial.
function readMarkdown(path: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES) return;
    const bytes = Buffer.alloc(stat.size);
    if (readSync(fd, bytes) === stat.size) return bytes.toString("utf8");
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Nearest ancestor of `cwd` holding `.git` (a file in a linked worktree); `cwd` itself outside a checkout. */
function checkoutRoot(cwd: string): string {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dir === dirname(dir)) return cwd;
  }
}

interface Section {
  title: string;
  topics: string[];
  optional: boolean;
  filled: boolean;
  invalid: boolean;
}

// Only a mapping on the heading itself has meaning. Hidden examples must not count.
function stripComments(raw: string, comment: boolean) {
  if (!comment && raw.trim() === OPTIONAL_MARKER) return { line: OPTIONAL_MARKER, comment };
  let line = "";
  let start = 0;
  while (start < raw.length) {
    const marker = comment ? "-->" : "<!--";
    const end = raw.indexOf(marker, start);
    if (!comment) line += raw.slice(start, end < 0 ? undefined : end);
    if (end < 0) break;
    start = end + marker.length;
    comment = !comment;
  }
  return { line, comment };
}

function visibleLines(markdown: string) {
  let fence = "";
  let comment = false;
  const lines: string[] = [];
  for (const raw of markdown.split("\n")) {
    if (fence) {
      if (raw.trimStart().startsWith(fence)) fence = "";
      continue;
    }
    const visible = stripComments(raw, comment);
    const mapping = !comment && /^#[^<]*(<!-- pr:[a-z ]+ -->)/.exec(raw);
    if (mapping) visible.line += mapping[1];
    comment = visible.comment;
    fence = /^(`{3,}|~{3,})/.exec(visible.line.trimStart())?.[1] ?? "";
    if (!fence && visible.line.trim()) lines.push(visible.line);
  }
  return lines;
}

const PLACEHOLDERS: Record<string, true> = {
  xxx: true,
  "n/a": true,
  na: true,
  none: true,
  未確認: true,
  未実施: true,
  未検証: true,
  なし: true,
  対象外: true,
  影響なし: true,
  テスト済み: true,
  確認待ち: true,
  マージ可能: true,
  マージ不可: true,
  条件付き: true,
  成功: true,
  pass: true,
  pending: true,
};

function isScaffolding(text: string, next: string): boolean {
  return (
    text === OPTIONAL_MARKER ||
    text.startsWith("[ ]") ||
    /^<\/?(?:details|summary)\b/i.test(text) ||
    (text.startsWith("|") && /^\|[ :|-]+\|$/.test(next.trim()))
  );
}

function content(line: string, next = ""): "filled" | "invalid" | "empty" {
  const text = line.trim().replace(/^[-*+]\s+/, "");
  if (isScaffolding(text, next)) return "empty";
  const value = text.replace(/[*_`~|#]/g, "").trim();
  if (!value || /^[-: ]+$/.test(value) || /[:：]$/.test(value)) return "empty";
  if (Object.hasOwn(PLACEHOLDERS, value.toLowerCase()) || /\b(?:todo|tbd|fixme)\b|未記入|^[.。…?？-]+$/i.test(value))
    return "invalid";
  return "filled";
}

function sections(markdown: string, repositoryHeadings?: Set<string>): Section[] {
  const lines = visibleLines(markdown);
  const result: Section[] = [];
  const parents: Section[] = [];
  for (const [index, line] of lines.entries()) {
    // Folded appendices are siblings of the decision above them, regardless of heading depth.
    if (/^<\/?details\b/i.test(line.trimStart())) parents.length = 0;
    const heading = /^(#{1,6})\s+(.+)/.exec(line);
    if (heading) {
      const [name, mapping] = heading[2].split("<!-- pr:");
      const section = {
        title: name.trim().toLowerCase(),
        topics: mapping?.split(" -->")[0].split(" ") ?? [],
        optional: lines[index + 1] === OPTIONAL_MARKER,
        filled: false,
        invalid: false,
      };
      parents.length = heading[1].length - 1;
      parents.push(section);
      result.push(section);
    } else {
      const current = parents.at(-1);
      if (!current) continue;
      const state = content(line, lines[index + 1]);
      if (state === "invalid") current.invalid = true;
      if (state === "filled") {
        current.filled = true;
        // A repository may group its own checks under e.g. Testing > Manual.
        parents.forEach((section) => {
          if (repositoryHeadings?.has(section.title)) section.filled = true;
        });
      }
    }
  }
  return result;
}

function checkBody(body: string | undefined, cwd: string): string[] {
  if (!body || body.length > MAX_BYTES) return [UNREADABLE];
  const root = checkoutRoot(cwd);
  const template = TEMPLATES.map((name) => join(root, name)).find((path) => existsSync(path));
  const source = template ? readMarkdown(template) : "";
  if (source === undefined) return ["readable repository template"];
  const required = sections(source).filter((section) => !section.optional);
  const repositoryHeadings = new Set(required.map((section) => section.title));
  const present = new Set<string>();
  const topics = new Set<string>();
  for (const section of sections(body, repositoryHeadings)) {
    if (!section.filled || section.invalid) continue;
    present.add(section.title);
    for (const topic of section.topics) topics.add(topic);
  }
  const missing = Object.entries(TOPICS)
    .filter(([key, aliases]) => !topics.has(key) && !aliases.some((alias) => present.has(alias)))
    .map(([, aliases]) => aliases[0]);
  if (required.some((section) => !present.has(section.title))) {
    missing.push("required repository sections");
  }
  return missing;
}

function skipRepo(words: string[], index: number): number {
  if (["-R", "--repo"].includes(words[index])) return index + 2;
  return /^(?:-R.|--repo=)/.test(words[index] ?? "") ? index + 1 : index;
}

function prArguments(words: string[]): string[] | undefined {
  const start = commandIndex(words);
  if (basename(words[start] ?? "") !== "gh") return;
  const pr = skipRepo(words, start + 1);
  if (words[pr] !== "pr") return;
  const action = skipRepo(words, pr + 1);
  if (["create", "new", "edit"].includes(words[action])) return words.slice(action);
}

function bodyFlag(arg: string) {
  const flag = /^(--body-file|--body)(?:=(.*))?$|^(-[Fb])(?:=?(.+))?$/s.exec(arg);
  if (!flag) return;
  return { file: flag[1] === "--body-file" || flag[3] === "-F", value: flag[2] ?? flag[4] };
}

function checkArguments(args: string[], cwd: string): string[] {
  let input: { file: boolean; value: string } | undefined;
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (/^(?:-t|--title|-B|--base|-H|--head|-R|--repo)$/.test(arg)) {
      i++;
      continue;
    }
    if (/^(?:--web|--editor|-w|-e)$/.test(arg)) return [UNREADABLE];
    const flag = bodyFlag(arg);
    if (!flag) continue;
    if (input) return [UNREADABLE];
    input = { file: flag.file, value: flag.value ?? args[++i] ?? "" };
  }
  if (!input) return args[0] === "edit" ? [] : [UNREADABLE];
  return checkBody(resolveBody(input.value, input.file, cwd), cwd);
}

function resolveBody(body: string, file: boolean, cwd: string) {
  if (body === "-" || /\$[({\w]/.test(body)) return;
  return file ? readMarkdown(resolve(cwd, body.replace(/^~(?=\/|$)/, homedir()))) : body;
}

/** Check every PR write, not shell prose, unrelated flags or another segment's body. */
export function missingTemplateHeadings(command: string, cwd: string): string[] {
  if (!command.includes("gh")) return [];
  for (const { words } of segments(command)) {
    const args = prArguments(words);
    if (!args) continue;
    const missing = checkArguments(args, cwd);
    if (missing.length) return missing;
  }
  return [];
}

export function templateReason(missing: string[]): string {
  // The reason has to be enough on its own: a session without the skill stopped
  // here when the message only named it.
  if (missing.includes(UNREADABLE)) {
    return "PR body could not be read. Write it to a file and pass --body-file with a literal path to that existing regular file (up to 1 MiB), or pass --body; the check cannot read shell variables, stdin, --web or --editor.";
  }
  return `PR body is missing these sections, or they hold only a placeholder: ${missing.join(", ")}. Give each a "## <name>" heading with verified content and keep the repository template's headings. The global template is ~/dotfiles/agents/references/pr-template.md; a heading with another title can end with "<!-- pr:NAME -->" (${Object.keys(TOPICS).join(", ")}). Check without posting: bun ~/dotfiles/scripts/pr-template-check.ts <body.md>.`;
}

if (import.meta.main) {
  const path = process.argv[2];
  const missing = checkBody(path ? readMarkdown(path) : undefined, process.cwd());
  if (missing.length) {
    console.error(templateReason(missing));
    process.exitCode = 1;
  } else console.log("PR body: required sections filled");
}
