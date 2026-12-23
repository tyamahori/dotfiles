import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type Brief, promptTail, scopeOverlap } from "./agent-batch.ts";

const cli = resolve(import.meta.dir, "agent-batch");
const dir = mkdtempSync(join(tmpdir(), "agent-batch-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
  GIT_CONFIG_GLOBAL: "/dev/null",
};

// Stand-ins for a headless agent: they run in the worktree with the prompt as their argument.
function agent(name: string, script: string): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/bash\nset -eu\n${script}\n`);
  chmodSync(path, 0o755);
  return path;
}
// The worker edits the file its prompt names ("Make <file> say done.").
const worker = agent(
  "worker",
  [
    'printf "%s\\n" "$1" >prompt.seen',
    String.raw`file=$(printf '%s\n' "$1" | sed -n 's/^Make \(.*\) say done\.$/\1/p')`,
    'mkdir -p "$(dirname "$file")"',
    'echo done >"$file"',
    'git add -- "$file"',
    "git -c core.hooksPath=/dev/null commit -q -m work",
  ].join("\n"),
);
const idler = agent("idler", "echo 'I am finished'");

function project(name: string) {
  const root = join(dir, name);
  mkdirSync(join(root, "src"), { recursive: true });
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(["git", "-c", "core.hooksPath=/dev/null", ...args], { cwd: root, env });
    if (r.exitCode !== 0) throw new Error(r.stderr.toString());
    return r.stdout.toString().trim();
  };
  git("init", "-q", "-b", "main");
  writeFileSync(join(root, "src/app.txt"), "todo\n");
  writeFileSync(join(root, ".gitignore"), "prompt.seen\n.agent-msgs/\n");
  git("add", "-A");
  git("commit", "-q", "-m", "start");
  const brief = (slug: string, meta: string, body = "Make src/app.txt say done.") => {
    const path = join(dir, name + "-briefs", `${slug}.md`);
    mkdirSync(join(dir, name + "-briefs"), { recursive: true });
    writeFileSync(path, `---\n${meta}\n---\n${body}\n`);
    return path;
  };
  const batch = (...args: string[]) => {
    const r = Bun.spawnSync([cli, ...args], { cwd: root, env });
    return { status: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
  };
  return { root, git, brief, batch };
}

const RED = "goal: app says done\nchecks:\n  - grep -q done src/app.txt\nscope:\n  - src/**";
/** A brief for one file of its own, so it shares nothing with RED or with another `own`. */
const own = (file: string): [string, string] => [
  `goal: ${file} says done\nchecks:\n  - grep -q done ${file}\nscope:\n  - ${file}`,
  `Make ${file} say done.`,
];

test("each brief gets its own branch and worktree, and the verdict is the runner's verification", () => {
  const p = project("two");
  const a = p.brief("first", RED);
  const b = p.brief("second", ...own("lib/second.txt"));
  const r = p.batch("--agent-cmd", `${worker} {prompt}`, "--jobs", "2", a, b);

  expect(r.status).toBe(0);
  expect(r.out).toContain("2 of 2 briefs met their done contract.");
  expect(r.out).toMatch(/\| first \| met \|/);
  // The work is on the batch branches; the checkout the person is using is untouched.
  expect(p.git("show", "batch/first:src/app.txt")).toBe("done");
  expect(p.git("show", "batch/second:lib/second.txt")).toBe("done");
  expect(readFileSync(join(p.root, "src/app.txt"), "utf8")).toBe("todo\n");
  expect(p.git("status", "--porcelain")).toBe("");
  // The agent received the brief's body, the time budget, and the standing instructions.
  const prompt = readFileSync(`${p.root}.batch/first/prompt.seen`, "utf8");
  expect(prompt).toContain("Make src/app.txt say done.");
  expect(prompt).toContain("Time budget: 60 minutes (started ");
  expect(prompt).toContain("done-contract verify");
  expect(readFileSync(join(p.root, ".agent-msgs/batch/first.verify.txt"), "utf8")).toContain("contract met");
});

test("promptTail exposes elapsed-time boundaries and deadline to unattended runs", () => {
  const tail = promptTail(45, new Date("2026-12-09T10:00:00.000Z"));
  expect(tail).toContain(
    "Time budget: 45 minutes (started 2026-12-09T10:00:00.000Z, hard stop at 2026-12-09T10:45:00.000Z",
  );
  expect(tail).toContain("600s");
});

test("an agent that reports success without doing the work is recorded as unmet", () => {
  const p = project("idle");
  const r = p.batch("--agent-cmd", `${idler} {prompt}`, p.brief("lazy", RED));
  expect(r.status).toBe(1);
  expect(r.out).toContain("0 of 1 briefs met");
  expect(r.out).toMatch(/\| lazy \| unmet \|/);
  expect(readFileSync(join(p.root, ".agent-msgs/batch/lazy.log"), "utf8")).toContain("I am finished");
});

test("a brief whose checks already pass is not started, and the others still run", () => {
  const p = project("weak");
  const weak = p.brief("weak", "goal: g\nchecks:\n  - 'true'\nscope:\n  - lib/**");
  const good = p.brief("good", RED);
  const r = p.batch("--agent-cmd", `${worker} {prompt}`, weak, good);
  expect(r.status).toBe(1);
  expect(r.out).toMatch(/\| weak \| not started \|.*every check already passes/);
  expect(r.out).toMatch(/\| good \| met \|/);
});

test("a second run does not overwrite a branch that is waiting for review", () => {
  const p = project("rerun");
  const a = p.brief("task", RED);
  expect(p.batch("--agent-cmd", `${worker} {prompt}`, a).status).toBe(0);
  const again = p.batch("--agent-cmd", `${worker} {prompt}`, a);
  expect(again.status).toBe(1);
  expect(again.out).toMatch(/\| task \| not started \| .*already exists/);
});

test("a malformed brief stops the batch before any agent starts", () => {
  const p = project("malformed");
  const good = p.brief("good", RED);
  expect(p.batch("--agent-cmd", `${worker} {prompt}`, good, p.brief("no-goal", "checks:\n  - 'false'")).status).toBe(2);
  const noChecks = p.batch(
    "--agent-cmd",
    `${worker} {prompt}`,
    good,
    p.brief("no-checks", "goal: g\nscope:\n  - src/**"),
  );
  expect(noChecks.status).toBe(2);
  expect(noChecks.err).toContain("checks needs at least one command");
  expect(p.batch("--agent-cmd", `${worker}`, good).status).toBe(2);
  expect(p.batch("--agent", "nobody", good).status).toBe(2);
  expect(p.git("branch", "--list", "batch/*")).toBe("");
});

test("a mistyped option, a fractional --jobs, or broken YAML is a usage error and starts nothing", () => {
  const p = project("usage");
  const [meta, body] = own("src/a.txt");
  const a = p.brief("a", meta, body);
  const b = p.brief("b", ...own("src/b.txt"));
  const run = (...args: string[]) => p.batch("--agent-cmd", `${worker} {prompt}`, ...args);

  // Before the check, `--dry-run a.md b.md` dropped a.md as the option's value and ran b.md.
  const unknown = run("--dry-run", a, b);
  expect(unknown.status).toBe(2);
  expect(unknown.err).toContain("unknown option --dry-run");
  expect(run("--jobs=2", a, b).status).toBe(2);
  expect(run("--job", "1", a).err).toContain("unknown option --job");

  const half = run("--jobs", "0.5", a);
  expect(half.status).toBe(2);
  expect(half.err).toContain("--jobs takes a whole number");

  const broken = run(p.brief("broken", "goal: g\nchecks: [unclosed"));
  expect(broken.status).toBe(2);
  expect(broken.err).toContain("not valid YAML");
  expect(broken.err).not.toContain("    at ");
  expect(run(p.brief("list", "- goal")).status).toBe(2);

  expect(p.git("branch", "--list", "batch/*")).toBe("");
});

test("an agent that outlives the time limit is stopped and the brief stays unmet", () => {
  const p = project("slow");
  const sleeper = agent("sleeper", "sleep 30");
  const r = p.batch("--agent-cmd", `${sleeper} {prompt}`, "--timeout-minutes", "0.01", p.brief("slow", RED));
  expect(r.status).toBe(1);
  expect(r.out).toMatch(/\| slow \| unmet \| .*time limit/);
});

// Two briefs that can touch one file both pass and then conflict at merge.

const scoped = (slug: string, ...scope: string[]): Brief => ({
  slug,
  goal: "g",
  checks: ["false"],
  evidence: [],
  scope,
  guard: false,
  body: "b",
});
const HEAD_FILES = ["src/app.txt", "src/a/one.txt", "src/sub/x.txt", "docs/日本語 メモ.md", ".env.example"];

test.each([
  ["the same glob", ["src/**"], ["src/**"]],
  ["a glob and a file at HEAD it matches", ["src/**"], ["src/app.txt"]],
  ["different globs that share a file at HEAD", ["src/*.txt"], ["**/app.txt"]],
  ["brace alternatives", ["src/{a,b}/one.txt"], ["src/a/**"]],
  ["a dotfile", [".env*"], ["**/.env.example"]],
  ["a non-ASCII name with a space", ["docs/日本語*"], ["docs/*メモ.md"]],
  ["a file one brief creates, matched by the other's glob", ["src/new-a.ts"], ["src/new-*.ts"]],
  ["the same new file", ["gen/out.json"], ["gen/out.json"]],
  ["no scope on one side", [], ["lib/**"]],
])("scopes overlap: %s", (_name, a, b) => {
  expect(scopeOverlap(scoped("a", ...a), scoped("b", ...b), HEAD_FILES)).toBeString();
  expect(scopeOverlap(scoped("b", ...b), scoped("a", ...a), HEAD_FILES)).toBeString();
});

test.each([
  ["separate directories", ["src/a/**"], ["src/sub/**"]],
  ["a single star stays in its directory", ["src/*"], ["src/sub/**"]],
  ["a new file outside the other's glob", ["gen/out.json"], ["src/**"]],
])("scopes do not overlap: %s", (_name, a, b) => {
  expect(scopeOverlap(scoped("a", ...a), scoped("b", ...b), HEAD_FILES)).toBeUndefined();
});

test("overlapping briefs are refused before any agent starts, naming each pair", () => {
  const p = project("overlap");
  mkdirSync(join(p.root, "docs"));
  writeFileSync(join(p.root, "docs/日本語 メモ.md"), "todo\n");
  p.git("add", "-A");
  p.git("commit", "-q", "-m", "docs");
  const launched = join(dir, "overlap.launched");
  const marker = agent("marker", `echo x >>${launched}`);
  const refused = (...briefs: string[]) => {
    const r = p.batch("--agent-cmd", `${marker} {prompt}`, ...briefs);
    expect(r.status).toBe(2);
    expect(p.git("branch", "--list", "batch/*")).toBe("");
    expect(() => readFileSync(launched)).toThrow();
    return r.err;
  };

  const first = p.brief("first", ...own("lib/first.txt"));
  const err = refused(first, p.brief("second", RED), p.brief("third", ...own("src/app.txt")));
  expect(err).toContain("second and third overlap: both may touch src/app.txt");
  expect(err).not.toContain("first and");

  // -z listing: Git would otherwise quote this name and no glob would match it.
  const ja = (slug: string, glob: string) => p.brief(slug, `goal: g\nchecks:\n  - 'false'\nscope:\n  - "${glob}"`);
  expect(refused(ja("ja-one", "docs/日本語*"), ja("ja-two", "docs/*メモ.md"))).toContain("ja-one and ja-two overlap");

  // Without a scope a brief may touch anything, so it cannot share a batch.
  expect(refused(first, p.brief("open", "goal: g\nchecks:\n  - 'false'"))).toContain("open declares no scope");

  // Worktrees start from HEAD, so a file dropped from the index alone still counts.
  p.git("rm", "-q", "--cached", "src/app.txt");
  const glob = (slug: string, pattern: string) =>
    p.brief(slug, `goal: g\nchecks:\n  - 'false'\nscope:\n  - "${pattern}"`);
  expect(refused(glob("star", "src/*"), glob("deep", "**/app.txt"))).toContain("star and deep overlap");
});

test("a brief alone runs whatever its scope, and its own globs may overlap", () => {
  const p = project("alone");
  const unscoped = p.brief("unscoped", "goal: g\nchecks:\n  - grep -q done src/app.txt");
  expect(p.batch("--agent-cmd", `${worker} {prompt}`, unscoped).status).toBe(0);
  const twice = p.brief(
    "twice",
    "goal: g\nchecks:\n  - grep -q done lib/a.txt\nscope:\n  - lib/**\n  - lib/a.txt",
    "Make lib/a.txt say done.",
  );
  expect(p.batch("--agent-cmd", `${worker} {prompt}`, twice).status).toBe(0);
});

test("an agent command that cannot start leaves the brief unmet and the summary intact", () => {
  const p = project("missing-agent");
  const r = p.batch("--agent-cmd", "no-such-agent-binary {prompt}", p.brief("lost", RED));
  expect(r.status).toBe(1);
  expect(r.out).toMatch(/\| lost \| unmet \| .*agent could not start/);
});

test("overlap is not judged from an empty list when HEAD cannot be read", () => {
  const root = join(dir, "no-commit");
  mkdirSync(root);
  Bun.spawnSync(["git", "init", "-q", "-b", "main"], { cwd: root, env });
  const briefs = project("no-commit-briefs");
  const r = Bun.spawnSync(
    [cli, "--agent-cmd", `${idler} {prompt}`, briefs.brief("a", ...own("a.txt")), briefs.brief("b", ...own("b.txt"))],
    { cwd: root, env },
  );
  expect(r.exitCode).toBe(2);
  expect(r.stderr.toString()).toContain("cannot list the files at HEAD");
});
