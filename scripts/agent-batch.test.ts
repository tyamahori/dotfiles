import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promptTail } from "./agent-batch.ts";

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
const worker = agent(
  "worker",
  'printf "%s\\n" "$1" >prompt.seen\necho done >src/app.txt\ngit add src/app.txt\ngit -c core.hooksPath=/dev/null commit -q -m work',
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

test("each brief gets its own branch and worktree, and the verdict is the runner's verification", () => {
  const p = project("two");
  const a = p.brief("first", RED);
  const b = p.brief("second", RED);
  const r = p.batch("--agent-cmd", `${worker} {prompt}`, "--jobs", "2", a, b);

  expect(r.status).toBe(0);
  expect(r.out).toContain("2 of 2 briefs met their done contract.");
  expect(r.out).toMatch(/\| first \| met \|/);
  // The work is on the batch branches; the checkout the person is using is untouched.
  expect(p.git("show", "batch/first:src/app.txt")).toBe("done");
  expect(p.git("show", "batch/second:src/app.txt")).toBe("done");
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
  const weak = p.brief("weak", "goal: g\nchecks:\n  - 'true'");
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

test("an agent that outlives the time limit is stopped and the brief stays unmet", () => {
  const p = project("slow");
  const sleeper = agent("sleeper", "sleep 30");
  const r = p.batch("--agent-cmd", `${sleeper} {prompt}`, "--timeout-minutes", "0.01", p.brief("slow", RED));
  expect(r.status).toBe(1);
  expect(r.out).toMatch(/\| slow \| unmet \| .*time limit/);
});
