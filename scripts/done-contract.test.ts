import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import doneGate from "../omp/extensions/done-gate";
import { type Contract, unmet } from "./done-contract.ts";

const cli = resolve(import.meta.dir, "done-contract");
const dir = mkdtempSync(join(tmpdir(), "done-contract-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
  GIT_CONFIG_GLOBAL: "/dev/null",
};

// A repository with one commit, and a session whose transcript the Stop hook reads.
function project(name: string) {
  const root = join(dir, name);
  mkdirSync(join(root, "src"), { recursive: true });
  const transcript = join(dir, `${name}.jsonl`);
  writeFileSync(transcript, "");
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(["git", "-c", "core.hooksPath=/dev/null", ...args], { cwd: root, env: gitEnv });
    if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  };
  const write = (path: string, text: string) => writeFileSync(join(root, path), text);
  const commit = () => {
    // Only src: naming .agent-msgs in a pathspec fails where it is ignored (git/ignore, linked globally).
    git("add", "-A", "--", "src");
    git("commit", "-q", "-m", "work");
  };
  git("init", "-q");
  write("src/app.txt", "v1\n");
  commit();

  // Runs the CLI as the session would: what it prints lands in the transcript.
  const run = (...args: string[]) => {
    const r = Bun.spawnSync([cli, ...args], { cwd: root, env: gitEnv });
    const out = r.stdout.toString() + r.stderr.toString();
    writeFileSync(transcript, readFileSync(transcript, "utf8") + out);
    return { status: r.exitCode, out };
  };
  const stopAs = (transcriptPath: string, client = "claude") => {
    const r = Bun.spawnSync([cli, "stop", client], {
      cwd: dir,
      env: gitEnv,
      stdin: Buffer.from(JSON.stringify({ cwd: root, transcript_path: transcriptPath, hook_event_name: "Stop" })),
    });
    expect(r.exitCode).toBe(0);
    const out = r.stdout.toString();
    return out === "" ? undefined : (JSON.parse(out) as { decision?: string; reason?: string; systemMessage?: string });
  };
  return { root, run, write, commit, stop: () => stopAs(transcript), stopAs };
}

test("a contract needs a goal and at least one check", () => {
  const p = project("needs-check");
  expect(p.run("new", "--goal", "g").status).toBe(2);
  expect(p.run("new", "--check", "true").status).toBe(2);
  expect(p.stop()).toBeUndefined();
});

test("a turn cannot end while a check has not passed, and can once it has", () => {
  const p = project("pending");
  expect(p.run("new", "--goal", "ship v2", "--check", "grep -q v2 src/app.txt").status).toBe(0);

  const blocked = p.stop();
  expect(blocked?.decision).toBe("block");
  expect(blocked?.reason).toContain("c1 not run: grep -q v2 src/app.txt");

  const failed = p.run("verify");
  expect(failed.status).toBe(1);
  expect(failed.out).toContain("c1 fail");
  expect(p.stop()?.reason).toContain("c1 failed (exit 1)");

  p.write("src/app.txt", "v2\n");
  const passed = p.run("verify");
  expect(passed).toMatchObject({ status: 0 });
  expect(passed.out).toContain("contract met");
  expect(p.stop()).toBeUndefined();
});

test("a pass goes stale when files change afterwards, but not when the verified work is committed", () => {
  const p = project("stale");
  p.run("new", "--goal", "g", "--check", "test -s src/app.txt", "--guard");
  p.write("src/new.txt", "added\n");
  expect(p.run("verify").status).toBe(0);

  p.commit();
  expect(p.stop()).toBeUndefined();

  p.write("src/app.txt", "edited after the check\n");
  expect(p.stop()?.reason).toContain("c1 passed before the latest edits");
  expect(p.run("verify").status).toBe(0);
  expect(p.stop()).toBeUndefined();
});

test("a later check editing a file invalidates only earlier passes until verification sees stable content", () => {
  const p = project("check-edits");
  const opened = p.run(
    "new",
    "--goal",
    "format",
    "--check",
    "test -s src/app.txt",
    "--check",
    "echo v2 > src/app.txt",
    "--guard",
  );
  expect(opened.status).toBe(0);
  // The baseline ran the formatter too. Give verify new input to format.
  p.write("src/app.txt", "unformatted\n");

  const changed = p.run("verify");
  expect(changed.status).toBe(1);
  expect(changed.out).toContain("c1 passed before the latest edits");
  expect(changed.out).not.toContain("c2 passed before the latest edits");
  expect(p.stop()?.reason).toContain("c1 passed before the latest edits");

  expect(p.run("verify").status).toBe(0);
  expect(p.stop()).toBeUndefined();
});

test.each(["claude", "codex"])("%s gates a second session from verify output alone", (client: string) => {
  const p = project(`verify-${client}`);
  p.run("new", "--goal", "ship v2", "--check", "grep -qx v2 src/app.txt");
  const other = join(dir, `verifier-${client}.jsonl`);
  writeFileSync(other, "unrelated session\n");
  expect(p.stopAs(other, client)).toBeUndefined();

  const failed = p.run("verify");
  expect(failed.status).toBe(1);
  writeFileSync(other, failed.out);
  expect(p.stopAs(other, client)).toMatchObject({ decision: "block", reason: expect.stringContaining("c1 failed") });

  p.write("src/app.txt", "v2\n");
  const passed = p.run("verify");
  expect(passed.status).toBe(0);
  writeFileSync(other, passed.out);
  expect(p.stopAs(other, client)).toBeUndefined();
  p.write("src/app.txt", "v3\n");
  expect(p.stopAs(other, client)?.reason).toContain("c1 passed before the latest edits");
});

test("another session in the same checkout is not held by a contract it did not open", () => {
  const p = project("other-session");
  p.run("new", "--goal", "g", "--check", "false");
  const other = join(dir, "other-session-b.jsonl");
  writeFileSync(other, "an unrelated conversation\n");
  expect(p.stopAs(other)).toBeUndefined();
  expect(p.stopAs(join(dir, "missing.jsonl"))).toBeUndefined();
  expect(p.stop()?.decision).toBe("block");
});

test("a changed file outside the scope blocks until it is reverted or declared with a reason", () => {
  const p = project("scope");
  p.write("notes.txt", "the user's own uncommitted work\n");
  p.run("new", "--goal", "g", "--check", "true", "--scope", "src/**", "--guard");
  p.write("src/app.txt", "v2\n");
  p.write("README.md", "drive-by\n");
  expect(p.run("verify").status).toBe(1);

  const blocked = p.stop()?.reason ?? "";
  expect(blocked).toContain("outside the declared scope: README.md");
  // Dirty before the contract existed: not this task's change.
  expect(blocked).not.toContain("notes.txt");
  // The agent's own by-products never count as changes.
  expect(blocked).not.toContain(".agent-msgs");

  expect(p.run("add", "--scope", "README.md").status).toBe(2);
  expect(p.run("add", "--scope", "README.md", "--why", "user asked for a README line").status).toBe(0);
  expect(p.stop()).toBeUndefined();
  expect(p.run("status").out).toContain("amended: added scope README.md — user asked for a README line");
});

test("completion reports every unmet check and scope violation together", () => {
  const root = mkdtempSync(join(dir, "matrix-"));
  for (const [path, text, seconds] of [
    ["old", "proof", 99],
    ["empty", "", 101],
    ["fresh", "proof", 100],
  ] as const) {
    writeFileSync(join(root, path), text);
    utimesSync(join(root, path), seconds, seconds);
  }
  const stale = "c1 passed before the latest edits: build";
  const failed = "c2 failed (exit 1): test";
  const missing = (path: string) => [`c3 evidence missing or older than the contract: ${path}`];
  // Expected reasons come from the completion rules in docs/done-contract.md.
  for (const [state, status, commands] of [
    ["now", "pass", []],
    ["before", "pass", [stale]],
    ["now", "pending", ["c2 not run: test"]],
    ["before", "pending", [stale, "c2 not run: test"]],
    ["now", "fail", [failed]],
    ["before", "fail", [stale, failed]],
  ] as const) {
    for (const [path, evidence] of [
      ["fresh", []],
      ["missing", missing("missing")],
      ["old", missing("old")],
      ["empty", missing("empty")],
    ] as const) {
      for (const [scope, violations] of [
        [[], []],
        [["src/**", "README"], []],
        [["src/**"], ["outside the declared scope: README"]],
      ] as const) {
        const contract: Contract = {
          version: 1,
          id: "dc-00000000",
          goal: "ship",
          base: "HEAD",
          amendments: [],
          createdAt: new Date(100_000).toISOString(),
          preexisting: ["notes"],
          scope: [...scope],
          checks: [
            { id: "c1", kind: "cmd", run: "build", status: "pass", state },
            {
              id: "c2",
              kind: "cmd",
              run: "test",
              status,
              exit: status === "fail" ? 1 : undefined,
              state: status === "pending" ? undefined : "now",
            },
            { id: "c3", kind: "evidence", path },
          ],
        };
        const reasons = unmet(root, contract, { state: "now", changed: ["src/app", "notes", "README"] });
        expect(reasons, JSON.stringify({ state, status, path, scope })).toEqual([
          ...commands,
          ...evidence,
          ...violations,
        ]);
      }
    }
  }
});

test("park lets exactly one stop through, to ask the user", () => {
  const p = project("park");
  p.run("new", "--goal", "g", "--check", "false");
  expect(p.run("park").status).toBe(2);
  expect(p.run("park", "--why", "which API version?").status).toBe(0);
  expect(p.run("close").status).toBe(2);
  expect(p.stop()).toBeUndefined();
  expect(p.run("close").status).toBe(2);
  expect(p.stop()?.decision).toBe("block");
});

test("repeated stops with no progress end the turn with a warning instead of looping", () => {
  const p = project("no-progress");
  p.run("new", "--goal", "g", "--check", "false");
  expect(p.stop()?.decision).toBe("block");
  expect(p.stop()?.decision).toBe("block");
  const third = p.stop();
  expect(third?.decision).toBeUndefined();
  expect(third?.systemMessage).toContain("still unmet");

  // Progress (a changed worktree) starts the count again.
  p.write("src/app.txt", "another attempt\n");
  expect(p.stop()?.decision).toBe("block");
});

test("evidence is a file the task must produce after the contract opened", () => {
  const p = project("evidence");
  p.run("new", "--goal", "g", "--evidence", ".agent-msgs/screenshots/after.png");
  expect(p.stop()?.reason).toContain("evidence missing");
  expect(p.run("verify").status).toBe(1);
  mkdirSync(join(p.root, ".agent-msgs/screenshots"), { recursive: true });
  p.write(".agent-msgs/screenshots/after.png", "png");
  expect(p.run("verify").status).toBe(0);
  expect(p.stop()).toBeUndefined();
});

test("an unmet contract is replaced only on request, and dropping a check needs a reason", () => {
  const p = project("replace");
  const first = p.run("new", "--goal", "first", "--check", "false", "--check", "true");
  expect(p.run("new", "--goal", "second", "--check", "true").status).toBe(2);

  expect(p.run("drop", "c1").status).toBe(2);
  expect(p.run("drop", "c1", "--why", "superseded by c2").out).toContain("amended: dropped false — superseded by c2");

  expect(p.run("close").status).toBe(2);
  expect(p.run("new", "--goal", "second", "--check", "true", "--replace", "--guard").status).toBe(0);
  const firstId = /dc-[0-9a-f]{8}/.exec(first.out)?.[0];
  expect(readFileSync(join(p.root, `.agent-msgs/done-contracts/${firstId}.json`), "utf8")).toContain('"first"');

  p.run("verify");
  expect(p.run("close").out).toContain("(met)");
  expect(p.run("status").status).toBe(2);
});

test("a check command the shared command policy refuses is not accepted", () => {
  const p = project("policy");
  const refused = p.run("new", "--goal", "g", "--check", "python3 check.py");
  expect(refused.status).toBe(2);
  expect(refused.out).toContain("uv run");
});

test("outside a Git worktree the CLI says so and the hook stays silent", () => {
  const r = Bun.spawnSync([cli, "new", "--goal", "g", "--check", "true"], { cwd: "/", env: gitEnv });
  expect(r.exitCode).toBe(2);
  const hook = Bun.spawnSync([cli, "stop", "claude"], {
    env: gitEnv,
    stdin: Buffer.from(JSON.stringify({ cwd: "/" })),
  });
  expect(hook.stdout.toString()).toBe("");
});

test("OMP holds a session only after it called done-contract itself", () => {
  const p = project("omp");
  p.run("new", "--goal", "g", "--check", "false");
  const handlers: Record<string, (event: unknown, ctx: unknown) => unknown> = {};
  doneGate({ on: (event, handler) => void (handlers[event] = handler as never) });
  const ctx = { cwd: p.root };
  const bash = (command: string, agent?: { kind: string }) =>
    handlers.tool_call({ toolName: "bash", input: { command } }, { ...ctx, agent });

  bash("done-contract status");
  bash("done-contract verify", { kind: "sub" });
  expect(handlers.session_stop({}, ctx)).toBeUndefined();

  bash("cd src && done-contract verify");
  expect(handlers.session_stop({}, ctx)).toMatchObject({ decision: "block" });

  handlers.session_switch({}, ctx);
  expect(handlers.session_stop({}, ctx)).toBeUndefined();
});

test("the archived contract keeps how many stops the gate refused", () => {
  const p = project("count");
  const opened = p.run("new", "--goal", "g", "--check", "test -e src/done.txt");
  p.stop();
  p.write("src/done.txt", "x\n");
  p.stop();
  p.run("verify");
  p.run("close");
  const id = /dc-[0-9a-f]{8}/.exec(opened.out)?.[0];
  const archived = JSON.parse(readFileSync(join(p.root, `.agent-msgs/done-contracts/${id}.json`), "utf8"));
  expect(archived.blockedStops).toBe(2);
});

test("a contract whose checks all pass before the work is refused unless declared as a guard", () => {
  const p = project("red-first");
  const refused = p.run("new", "--goal", "add v2", "--check", "true");
  expect(refused.status).toBe(2);
  expect(refused.out).toContain("proves nothing about the goal");
  expect(p.run("status").status).toBe(2);

  const mixed = p.run("new", "--goal", "add v2", "--check", "true", "--check", "grep -q v2 src/app.txt");
  expect(mixed.status).toBe(0);
  expect(mixed.out).toContain("c1 [pending, already green before the work] true");
  expect(mixed.out).toContain("c2 [pending, red before the work] grep -q v2 src/app.txt");

  // A refused replacement leaves the open contract as it was.
  expect(p.run("new", "--goal", "weaker", "--check", "true", "--replace").status).toBe(2);
  expect(p.run("status").out).toContain("add v2");

  const guard = p.run("new", "--goal", "rename only", "--check", "true", "--guard", "--replace");
  expect(guard.status).toBe(0);
  expect(guard.out).toContain("guard only");
});

test("Antigravity Stop hook continues on NO_TOOL_CALL when unmet, checks transcript_full.jsonl, and allows non-normal terminations", () => {
  const p = project("agy-stop");
  const opened = p.run("new", "--goal", "ship v2", "--check", "grep -q v2 src/app.txt");
  const match = /dc-[0-9a-f]{8}/.exec(opened.out);
  expect(match).not.toBeNull();
  const id = match![0];
  const logsDir = join(dir, "agy-logs");
  mkdirSync(logsDir, { recursive: true });
  const compact = join(logsDir, "transcript.jsonl");
  const full = join(logsDir, "transcript_full.jsonl");
  writeFileSync(compact, '{"truncated":true}\n');
  writeFileSync(full, `{"out":"${id}"}\n`);

  const stopAgy = (payload: Record<string, unknown>) => {
    const r = Bun.spawnSync([cli, "stop", "agy"], {
      cwd: dir,
      env: gitEnv,
      stdin: Buffer.from(JSON.stringify(payload)),
    });
    expect(r.exitCode).toBe(0);
    return JSON.parse(r.stdout.toString()) as { decision: string; reason?: string };
  };

  expect(stopAgy({ cwd: p.root, transcriptPath: compact, terminationReason: "USER_CANCELED" })).toEqual({
    decision: "stop",
  });
  // Background tasks or subagents still running: let the turn pause for wakeup.
  expect(
    stopAgy({ cwd: p.root, transcriptPath: compact, terminationReason: "NO_TOOL_CALL", fullyIdle: false }),
  ).toEqual({
    decision: "stop",
  });
  expect(stopAgy({ cwd: p.root, transcriptPath: join(dir, "other.jsonl"), terminationReason: "NO_TOOL_CALL" })).toEqual(
    { decision: "stop" },
  );
  const held = stopAgy({ cwd: p.root, transcriptPath: compact, terminationReason: "NO_TOOL_CALL" });
  expect(held.decision).toBe("continue");
  expect(held.reason).toContain("c1 not run");

  p.write("src/app.txt", "v2\n");
  expect(p.run("verify").status).toBe(0);
  expect(stopAgy({ cwd: p.root, transcriptPath: compact, terminationReason: "NO_TOOL_CALL" })).toEqual({
    decision: "stop",
  });
});
