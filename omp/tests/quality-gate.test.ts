import { afterEach, beforeEach, expect, test, vi } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installQuality } from "../extensions/quality-gate.ts";
import { type Judgment, type Packet, review } from "../lib/quality.ts";

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "omp-quality-test-"));
});
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});
const pass = { model: "claude-example", verdict: "PASS", items: [] } as const;
const incomplete = "未完了：独立検証を通過していません。";

type Api = Parameters<typeof installQuality>[0];
type Handler = Parameters<Api["on"]>[1];

// OMP discards a late return value, not the entire event's remaining listeners.
async function dispatch(handlers: Handler[], event: Parameters<Handler>[0], ctx: Parameters<Handler>[1]) {
  let result: unknown;
  for (const handler of handlers) {
    if (event.signal?.aborted) return;
    const timeout = Promise.withResolvers<undefined>();
    const timer = setTimeout(() => timeout.resolve(undefined), 30000);
    try {
      result = await Promise.race([handler(event, ctx), timeout.promise]);
    } finally {
      clearTimeout(timer);
    }
  }
  return result;
}

function session(judge: typeof review, work = cwd, mode = "tui") {
  const listeners = new Map<string, Handler[]>();
  const handlers = new Map<string, Handler>();
  const audit: unknown[] = [];
  const messages: Parameters<Api["sendMessage"]>[0][] = [];
  installQuality(
    {
      on(name, fn) {
        if (name !== "session_stop" && name !== "assistant_message") {
          handlers.set(name, fn);
          return;
        }
        const group = listeners.get(name) ?? [];
        group.push(fn);
        listeners.set(name, group);
        handlers.set(name, (event, ctx) => dispatch(group, event, ctx));
      },
      appendEntry: (_, data) => audit.push(data),
      sendMessage: (message) => messages.push(message),
    },
    judge,
  );
  const emit = (name: string, event: Parameters<Handler>[0] = {}, kind = "main") =>
    handlers.get(name)?.(event, { cwd: work, agent: { kind }, mode });
  const answer = (text: string) =>
    emit("message_end", {
      message: {
        role: "assistant",
        model: "gpt-example",
        content: [
          { type: "thinking", text: "hidden" },
          { type: "text", text },
        ],
      },
    });
  function edit(text: string) {
    writeFileSync(join(work, "value.txt"), text);
    emit("tool_result", { toolName: "write", input: { path: "value.txt" } });
  }
  return { emit, answer, edit, audit, messages };
}

function gitFixture() {
  const work = join(cwd, "local");
  const remote = join(cwd, "private-target.git");
  mkdirSync(work);
  function git(...args: string[]) {
    return execFileSync("/usr/bin/git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args], {
      cwd: work,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: cwd,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_ALLOW_PROTOCOL: "file",
      },
    }).trim();
  }
  git("init", "-q", "-b", "main");
  git("init", "-q", "--bare", remote);
  git("remote", "add", "origin", remote);
  return { work, git };
}

test("a removed scratch file still goes to review with the surviving evidence", async () => {
  const { work } = gitFixture();
  const packets: Packet[] = [];
  const { emit, answer, edit } = session(async (packet) => {
    packets.push(packet);
    return { ...pass, items: [] };
  }, work);
  const path = ".agent-msgs/scratch/probe.mjs";
  const event = { toolName: "write", input: { path } };
  emit("before_agent_start", { prompt: "Check the result and clean up the probe" });
  emit("tool_call", event);
  mkdirSync(join(work, ".agent-msgs/scratch"), { recursive: true });
  writeFileSync(join(work, path), "temporary content");
  emit("tool_result", event);
  rmSync(join(work, path));
  edit("result");
  answer("Checked and cleaned up");
  expect(await emit("session_stop")).toBeUndefined();
  expect(packets[0].evidence).toContain(`${path}: [absent before edit and at verification]`);
  expect(packets[0].evidence).toContain("value.txt:\nresult");
});

test.each(["file_missing", "file_oversized", "total_oversized", "git_failed", "unreadable"])(
  "reports evidence/%s without sending or logging private details",
  async (reason: string) => {
    const { work } = gitFixture();
    let sent = false;
    const { emit, answer, audit } = session(async () => {
      sent = true;
      return { ...pass, items: [] };
    }, work);
    emit("before_agent_start", { prompt: "Edit the file" });
    const path = "private-name.txt";
    emit("tool_result", { toolName: "write", input: { path } });
    if (reason === "git_failed") writeFileSync(join(work, ".git", "HEAD"), "invalid\n");
    if (reason === "unreadable") writeFileSync(join(work, path), "binary\0");
    if (reason === "file_oversized") writeFileSync(join(work, path), "x".repeat(128 * 1024 + 1));
    if (reason === "total_oversized") {
      for (let i = 0; i < 9; i++) writeFileSync(join(work, i ? `${i}.txt` : path), "x".repeat(120 * 1024));
    }
    answer("Edited");
    expect(await emit("session_stop")).toMatchObject({
      decision: "block",
      reason: expect.stringContaining(`evidence/${reason}`),
    });
    expect(sent).toBe(false);
    expect(audit).toEqual([{ attempt: 1, verdict: "INCONCLUSIVE", stage: "evidence", reason }]);
  },
);

test("a Git failure at task start remains visible even after the repository is repaired", async () => {
  const { work } = gitFixture();
  const { emit, answer, audit } = session(async () => ({ ...pass, items: [] }), work);
  const index = join(work, ".git", "index");
  writeFileSync(index, "invalid index");
  emit("before_agent_start", { prompt: "Edit the file" });
  rmSync(index);
  answer("Edited");
  expect(await emit("session_stop")).toMatchObject({ decision: "block" });
  expect(audit).toMatchObject([{ stage: "evidence", reason: "git_failed" }]);
});

const pushEvent = {
  toolName: "bash",
  toolCallId: "push",
  input: { command: "git push origin main" },
  content: [{ type: "text", text: "private output" }],
};

test("a real local edit, commit and push can all pass without forwarding Git output or identifiers", async () => {
  const { work, git } = gitFixture();
  let sent = "";
  const { emit, answer, edit, audit } = session(
    (packet, authors) =>
      review(packet, authors, async (_, __, data) => {
        sent = data;
        const items = [
          { requirement: "edit", evidence: "value = 8" },
          { requirement: "commit", evidence: "Git commit recorded at current HEAD" },
          { requirement: "push", evidence: "origin (same branch) tracking ref updated by push to current HEAD" },
        ].map((item) => ({ ...item, request: 1, verdict: "PASS" }));
        return { model: "claude-example", text: JSON.stringify({ items }) };
      }),
    work,
  );
  emit("before_agent_start", { prompt: "Edit, commit and push" });
  edit("value = 8");
  git("add", "value.txt");
  git("commit", "-qm", "private commit subject");
  const event = { ...pushEvent, input: { command: `git -C ${work} push origin HEAD:main && git status` } };
  emit("tool_call", event);
  git("push", "-q", "origin", "HEAD:main");
  emit("tool_result", event);
  answer("Done");
  await emit("agent_end");
  expect(await emit("session_stop")).toBeUndefined();
  expect(audit).toMatchObject([{ verdict: "PASS" }]);
  expect(sent).not.toContain("private");
  expect(sent).not.toContain(work);
  expect(sent).not.toContain(git("rev-parse", "HEAD"));
});

test("a differently named upstream can be verified without sending the compound command or output", async () => {
  const { work, git } = gitFixture();
  const packets: Packet[] = [];
  const { emit, edit, answer } = session(async (packet) => {
    packets.push(packet);
    return { ...pass, items: [] };
  }, work);
  emit("before_agent_start", { prompt: "Publish change" });
  edit("new value");
  git("add", "value.txt");
  git("commit", "-qm", "example");
  const event = { ...pushEvent, input: { command: "bun test && git push -u origin HEAD:private-branch" } };
  emit("tool_call", event);
  git("push", "-qu", "origin", "HEAD:private-branch");
  emit("tool_result", event);
  answer("Done");
  await emit("session_stop");
  const evidence = packets[0].evidence.join("\n");
  expect(evidence).toContain("configured upstream tracking ref updated by push");
  expect(evidence).not.toContain("private");
});

test("an up-to-date retry retains the same verified push but does not claim unrelated dirt", async () => {
  const { work, git } = gitFixture();
  writeFileSync(join(work, "private.txt"), "private");
  const packets: Packet[] = [];
  const { emit, edit, answer } = session(async (packet) => {
    packets.push(packet);
    return { ...pass, items: [] };
  }, work);
  emit("before_agent_start", { prompt: "Edit and push" });
  edit("value");
  git("add", "value.txt");
  git("commit", "-qm", "change");
  for (let i = 0; i < 2; i++) {
    emit("tool_call", pushEvent);
    git("push", "-q", "origin", "main");
    emit("tool_result", pushEvent);
  }
  answer("Done");
  await emit("session_stop");
  const evidence = packets[0].evidence.join("\n");
  expect(evidence).toContain("tracking ref updated by push");
  expect(evidence).toContain("Pre-existing working tree changes");
  expect(evidence).not.toContain("private");
});

test("Git and unrelated shell output is excluded even when a command starts with a check", async () => {
  const packets: Packet[] = [];
  const { emit, answer } = session(async (packet) => {
    packets.push(packet);
    return { ...pass, items: [] };
  });
  emit("before_agent_start", { prompt: "[要検証] run tests" });
  for (const command of [
    "bun test && git commit -m private",
    "bun test && git -c k=v push",
    "set -e; ts-js-check --changed; git status",
    "set -e; bun test; cat private",
    "bun test && echo private",
    "bun test | cat",
    "bun test < private",
    "bun test 2>&1 && cat private",
    "bun test 2>&1 | cat",
    "npm run release:unit",
    "set -e || bun test",
    "bun test $(cat private)",
    "bun test; php-check --changed",
    "set -e; bun test && php-check --changed; bun run lint",
    "set -e & bun test",
    "bun test",
  ]) {
    const event = { toolName: "bash", input: { command } };
    emit("tool_call", event);
    const text = command === "bun test" ? "3 pass" : "private";
    emit("tool_result", { ...event, content: [{ type: "text", text }] });
  }
  answer("Done");
  await emit("session_stop");
  expect(packets[0].evidence).toEqual([expect.stringContaining("3 pass")]);
});

test("check wrappers and fail-fast chains retain their combined status and output", async () => {
  const packets: Packet[] = [];
  const { emit, answer } = session(async (packet) => {
    packets.push(packet);
    return { ...pass, items: [] };
  });
  emit("before_agent_start", { prompt: "[要検証] run checks" });
  const checks = [
    "ts-js-check --changed",
    "./scripts/ts-js-check --staged",
    "php-check --changed",
    "scripts/php-check --staged",
    "set -e; bun test git.test.ts -t 'push|ref'; ts-js-check --changed",
    "set -eu; bun test",
    "set -euo pipefail\nphp-check --changed\nbun run lint",
    "bun test && biome check file.ts && ts-js-check --staged",
    "bun test 2>&1",
    "bun test\n",
    "bun test;\n",
    "npm run test:unit",
  ];
  for (const command of checks) {
    emit("tool_result", {
      toolName: "bash",
      input: { command },
      isError: command === checks[0],
      content: [{ type: "text", text: command === checks[0] ? "lint failed" : "ok" }],
    });
  }
  answer("Results");
  await emit("session_stop");
  expect(packets[0].evidence.map((text) => JSON.parse(text))).toEqual(
    checks.map((command, index) => ({ command, error: index === 0, tail: index === 0 ? "lint failed" : "ok" })),
  );
});

test.each(["stale", "failed", "other", "fetch", "dirty", "missing-log", "later-commit"])(
  "a %s push observation cannot prove the current work was published",
  async (state) => {
    const { work, git } = gitFixture();
    const packets: Packet[] = [];
    const { emit, answer, edit } = session((packet, authors) => {
      packets.push(packet);
      return review(packet, authors, async () => {
        const items = [{ request: 1, requirement: "push", verdict: "PASS", evidence: "Published" }];
        return { model: "claude-example", text: JSON.stringify({ items }) };
      });
    }, work);
    emit("before_agent_start", { prompt: "Edit and push" });
    edit("new value");
    git("add", "value.txt");
    git("commit", "-qm", "example");
    if (state === "stale") git("push", "-q", "origin", "main");
    if (state === "missing-log") git("config", "core.logAllRefUpdates", "false");
    emit("tool_call", pushEvent);
    if (state === "fetch") git("update-ref", "-m", "fetch", "refs/remotes/origin/main", "HEAD");
    else git("push", "-q", "origin", state === "other" ? "HEAD:other" : "main");
    emit("tool_result", { ...pushEvent, isError: state === "failed" });
    if (state === "dirty") edit("not committed");
    if (state === "later-commit") git("commit", "--allow-empty", "-qm", "after push");
    answer("Published");
    expect(await emit("session_stop")).toMatchObject({ decision: "block", reason: expect.stringContaining("push") });
    expect(packets[0].evidence.join("\n")).not.toContain("updated by push");
  },
);

test("a tracking ref that disappears during review invalidates the pending push verdict", async () => {
  const { work, git } = gitFixture();
  const { emit, edit, answer, audit } = session(async () => ({ ...pass, items: [] }), work);
  emit("before_agent_start", { prompt: "Edit and push" });
  edit("change");
  git("add", "value.txt");
  git("commit", "-qm", "change");
  emit("tool_call", pushEvent);
  git("push", "-q", "origin", "main");
  emit("tool_result", pushEvent);
  answer("Done");
  await emit("agent_end");
  git("update-ref", "-d", "refs/remotes/origin/main");
  emit("tool_result", { toolName: "bash", input: { command: "ts-js-check --changed" } });
  expect(await emit("session_stop")).toMatchObject({ decision: "block" });
  expect(audit).toMatchObject([{ stage: "binding", reason: "inputs_changed" }]);
});

test("removing an external worktree before verification blocks review", async () => {
  const { work } = gitFixture();
  const local = join(cwd, "session");
  mkdirSync(local);
  const { emit, answer, audit } = session(async () => ({ ...pass, items: [] }), local);
  const path = join(realpathSync(work), "result.txt");
  const event = { toolName: "write", input: { path } };
  emit("before_agent_start", { prompt: "Write the file" });
  emit("tool_call", event);
  writeFileSync(path, "result");
  emit("tool_result", event);
  rmSync(work, { recursive: true });
  answer("Written");
  expect(await emit("session_stop")).toMatchObject({ decision: "block" });
  expect(audit).toMatchObject([{ stage: "evidence", reason: "file_missing" }]);
});

test.each(["clean", "delegated", "broken", "ignored", "new-ignore", "replaced", "nonrepo"])(
  "writing into a missing external directory with %s Git state",
  async (state) => {
    const work = join(cwd, "work");
    mkdirSync(work);
    const other = join(realpathSync(cwd), "other");
    mkdirSync(other);
    if (state === "broken") writeFileSync(join(other, ".git"), "gitdir: missing\n");
    else if (state !== "nonrepo") execFileSync("/usr/bin/git", ["init", "-q"], { cwd: other });
    if (state === "ignored") writeFileSync(join(other, ".gitignore"), "new/\n");
    const packets: Packet[] = [];
    const { emit, answer, audit } = session(async (packet) => {
      packets.push(packet);
      return { ...pass, items: [] };
    }, work);
    const parent = join(other, "new", "nested");
    const path = join(parent, "file.txt");
    const event = { toolName: "write", input: { path } };
    emit("before_agent_start", { prompt: "write the file" });
    const kind = state === "delegated" ? "sub" : "main";
    expect(emit("tool_call", event, kind)).toBeUndefined();
    mkdirSync(parent, { recursive: true });
    if (state === "replaced") execFileSync("/usr/bin/git", ["init", "-q"], { cwd: parent });
    if (state === "new-ignore") writeFileSync(join(parent, ".gitignore"), "file.txt\n");
    writeFileSync(path, "written");
    emit("tool_result", event, kind);
    answer("written");
    const decision = await emit("session_stop");
    expect(readFileSync(path, "utf8")).toBe("written");
    if (state === "clean" || state === "delegated") {
      expect(decision).toBeUndefined();
      expect(packets[0].evidence).toEqual(["other/new/nested/file.txt:\nwritten"]);
    } else {
      expect(decision).toMatchObject({ decision: "block", reason: expect.stringContaining("INCONCLUSIVE") });
      expect(packets).toHaveLength(0);
    }
    if (state === "nonrepo") {
      expect(audit).toEqual([
        { attempt: 1, verdict: "INCONCLUSIVE", stage: "evidence", reason: "external_unverified" },
      ]);
    }
  },
);

test("a correction, current file and observed test result are checked again after a failed attempt", async () => {
  const packets: Packet[] = [];
  const { emit, edit, answer, audit } = session(async (packet, authors) => {
    expect(authors).toEqual(["gpt-example"]);
    packets.push(packet);
    return { ...pass, items: [], verdict: packets.length === 1 ? "FAIL" : "PASS" };
  });
  emit("before_agent_start", { prompt: "Set value to 7" });
  edit("7");
  emit("before_agent_start", { prompt: "Make it 8 instead" });
  answer("Done");
  const retry = await emit("session_stop");
  expect(retry).toMatchObject({ decision: "block" });
  await emit("agent_end");
  expect(packets).toHaveLength(1);
  if (!retry || typeof retry !== "object" || !("reason" in retry) || typeof retry.reason !== "string") {
    throw Error("missing correction prompt");
  }
  emit("before_agent_start", { prompt: retry.reason });
  edit("8");
  emit("tool_result", {
    toolName: "bash",
    input: { command: "bun test" },
    content: [{ type: "text", text: "3 pass" }],
  });
  answer("Now 8");
  expect(await emit("session_stop")).toBeUndefined();
  expect(packets[0].evidence).toEqual(["value.txt:\n7"]);
  expect(packets[1]).toEqual({
    requests: ["Set value to 7", "Make it 8 instead"],
    answer: "Now 8",
    evidence: ["value.txt:\n8", expect.stringContaining("3 pass")],
    kinds: ["full", "check"],
  });
  expect(audit).toMatchObject([
    { verdict: "FAIL", attempt: 1 },
    { verdict: "PASS", attempt: 2 },
  ]);
});

for (const { name, content, expected } of [
  { name: "no output", content: [], expected: "advisor" },
  { name: "partial text", content: [{ type: "text", text: "started" }], expected: "gemini" },
  { name: "a tool call", content: [{ type: "toolCall" }], expected: "gemini" },
]) {
  test(`GPT fallback after a Claude error with ${name} uses ${expected}`, async () => {
    const roles: string[] = [];
    const { emit, answer, audit } = session((packet, authors) =>
      review(packet, authors, async (role) => {
        roles.push(role);
        const item = { request: 1, requirement: "reply", verdict: "PASS", evidence: "done" };
        const model = role === "gemini" ? "agy/gemini-4-neon-high" : "claude-example";
        return { model, text: JSON.stringify({ items: [item] }) };
      }),
    );
    emit("before_agent_start", { prompt: "[要検証] reply with done" });
    emit("message_end", { message: { role: "assistant", model: "claude-example", stopReason: "error", content } });
    answer("done");
    await emit("agent_end");
    expect(await emit("session_stop")).toBeUndefined();
    expect(roles).toEqual([expected]);
    expect(audit).toMatchObject([{ verdict: "PASS" }]);
  });
}

test("an unavailable Gemini blocks a mixed-author answer without switching judges", async () => {
  const roles: string[] = [];
  const { emit, answer, audit } = session((packet, authors) =>
    review(packet, authors, async (role) => {
      roles.push(role);
      throw Error("unavailable");
    }),
  );
  emit("before_agent_start", { prompt: "[要検証] reply with done" });
  emit("message_end", { message: { role: "assistant", model: "claude-example", content: [{ type: "toolCall" }] } });
  answer("done");
  await emit("agent_end");
  expect(await emit("session_stop")).toMatchObject({ decision: "block" });
  expect(roles).toEqual(["gemini"]);
  expect(audit).toMatchObject([{ verdict: "INCONCLUSIVE", stage: "judge", reason: "unavailable" }]);
});

test.each(["print", "json"])("%s replaces an unverified final answer without another turn", async (mode) => {
  const { emit, answer, messages } = session(
    async () => {
      throw Error("offline");
    },
    cwd,
    mode,
  );
  emit("before_agent_start", { prompt: "[要検証] verify output" });
  answer("done");
  expect(await emit("session_stop")).toMatchObject({ decision: "block" });
  emit("message_end", { message: { role: "assistant", model: "gpt-example", stopReason: "toolUse", content: [] } });
  const content = [{ type: "thinking" }, { type: "text", text: "all" }, { type: "text", text: " done" }];
  const result = await emit("assistant_message", {
    message: { role: "assistant", model: "gpt-example", stopReason: "stop", content },
  });
  const text = `${incomplete}\n判定不能（INCONCLUSIVE: judge/unavailable）検証モデルを呼び出せませんでした。`;
  expect(result).toEqual({ content: [content[0], { type: "text", text }, { type: "text", text: "" }] });
  answer(text);
  expect(await emit("session_stop")).toBeUndefined();
  expect(messages).toEqual([]);
});

test("failed recheck reports incomplete once without requesting another turn", async () => {
  let calls = 0;
  const { emit, answer, messages, audit } = session(async () => {
    if (++calls === 1) throw Error("outage");
    return {
      ...pass,
      verdict: "INCONCLUSIVE",
      items: [
        { request: 1, requirement: "比較", verdict: "PASS", evidence: "internal proof" },
        {
          request: 1,
          requirement: "互換性",
          verdict: "INCONCLUSIVE",
          evidence: "\x1b[31m旧版の結果なし\x1b[0m\n\u202e要確認",
        },
      ],
    };
  });
  emit("before_agent_start", { prompt: "[要検証] compare two designs" });
  answer("done");
  expect(await emit("session_stop")).toMatchObject({
    decision: "block",
    reason: expect.not.stringContaining(incomplete),
  });
  expect(await emit("session_stop")).toBeUndefined();
  for (const reply of ["all good", `${incomplete} 完了`, incomplete, incomplete]) {
    answer(reply);
    await emit("agent_end");
    expect(await emit("session_stop")).toBeUndefined();
  }
  expect(calls).toBe(2);
  expect(audit).toMatchObject([
    { verdict: "INCONCLUSIVE", attempt: 1, stage: "judge", reason: "unavailable" },
    { verdict: "INCONCLUSIVE", attempt: 2 },
  ]);
  const content = `${incomplete}\n判定不能（INCONCLUSIVE、1/2 項目合格）検証モデル: claude-example\n依頼1 INCONCLUSIVE（互換性）: 旧版の結果なし 要確認`;
  expect(messages).toEqual([{ customType: "quality-gate", content, display: true, excludeFromContext: true }]);
  expect(JSON.stringify(audit)).not.toContain("旧版の結果なし");

  emit("before_agent_start", { prompt: "[要検証] another task" });
  answer("done");
  expect(await emit("session_stop")).toMatchObject({ decision: "block" });
  expect(calls).toBe(3);
});

test("a long notice counts omitted requirements rather than cutting through a reason", async () => {
  const { emit, answer, messages } = session(async () => ({
    ...pass,
    verdict: "FAIL",
    items: Array.from({ length: 6 }, () => ({
      request: 1,
      requirement: "compatibility",
      verdict: "FAIL" as const,
      evidence: "a".repeat(240),
    })),
  }));
  emit("before_agent_start", { prompt: "[要検証] check" });
  for (const text of ["first", "second"]) {
    answer(text);
    await emit("session_stop");
  }
  expect(messages[0].content).toEndWith("ほか3項目を省略");
  expect(messages[0].content.length).toBeLessThanOrEqual(1000 + incomplete.length + 1);
});

test("a failed requirement is identified without exposing restricted judge text", async () => {
  const { emit, answer, messages, audit } = session(async () => ({
    ...pass,
    verdict: "FAIL",
    items: [
      { request: 1, requirement: "認証", verdict: "FAIL", evidence: "password=never-display" },
      { request: 1, requirement: "接続", verdict: "FAIL", evidence: "原因:\n\x1b[31mtoken=short\x1b[0m" },
    ],
  }));
  emit("before_agent_start", { prompt: "[要検証] check" });
  answer("first");
  const retry = await emit("session_stop");
  answer("second");
  await emit("session_stop");
  expect(messages[0].content).toContain("不合格（FAIL、0/2 項目合格）");
  expect(messages[0].content).toContain("認証）: 機密情報");
  expect(messages[0].content).toContain("接続）: 機密情報");
  expect(JSON.stringify({ messages, retry, audit })).not.toMatch(/never-display|short/);
});

test.each(["PASS", "FAIL"] as const)("only the fresh %s with late checks counts", async (verdict: "PASS" | "FAIL") => {
  const packets: Packet[] = [];
  const { emit, answer, audit } = session(async (packet) => {
    packets.push(packet);
    if (packets.length === 1) return { ...pass, verdict: verdict === "PASS" ? "FAIL" : "PASS", items: [] };
    return { ...pass, verdict, items: [] };
  });
  emit("before_agent_start", { prompt: "[要検証] verify" });
  answer("done");
  await emit("agent_end");
  emit("tool_result", {
    toolName: "bash",
    input: { command: "done-contract verify" },
    content: [{ type: "text", text: "met" }],
  });
  const command = verdict === "FAIL" ? "npm run test:unit" : "ts-js-check --changed";
  emit("tool_result", { toolName: "bash", input: { command }, isError: verdict === "FAIL" });
  await emit("agent_end");
  const result = await emit("session_stop");
  expect(packets.map((packet) => packet.kinds)).toEqual([[], ["check", "check"]]);
  expect(packets[1].evidence[0]).toContain("met");
  expect(JSON.parse(packets[1].evidence[1]).error).toBe(verdict === "FAIL");
  if (verdict === "FAIL") expect(result).toMatchObject({ decision: "block" });
  else expect(result).toBeUndefined();
  expect(audit).toMatchObject([
    { stage: "binding", reason: "checks_added", attempt: 1 },
    { verdict, attempt: 1 },
  ]);
});

test.each(["second check", "read", "request", "author"])(
  "late checks cannot excuse a changed %s",
  async (change: string) => {
    let calls = 0;
    const check = { toolName: "bash", input: { command: "php-check --changed" } };
    const { emit, answer, audit } = session(async () => {
      if (++calls === 2) emit("tool_result", check);
      return { ...pass, items: [] };
    });
    emit("before_agent_start", { prompt: "[要検証] verify" });
    answer("done");
    await emit("agent_end");
    emit("tool_result", check);
    if (change === "read") emit("tool_result", { toolName: "read" });
    if (change === "request") emit("before_agent_start", { prompt: "more work" });
    if (change === "author")
      emit("message_end", {
        message: { role: "assistant", model: "other", content: [{ type: "text", text: "done" }] },
      });
    expect(await emit("session_stop")).toMatchObject({ decision: "block" });
    expect(audit.at(-1)).toMatchObject({ stage: "binding", reason: "inputs_changed" });
    expect(calls).toBe(change === "second check" ? 2 : 1);
  },
);

test.each(["PASS", "FAIL"] as const)(
  "only the replacement answer's %s is binding",
  async (verdict: "PASS" | "FAIL") => {
    const answers: string[] = [];
    const { emit, answer, audit } = session(async (packet) => {
      answers.push(packet.answer);
      if (packet.answer === "draft") return { ...pass, verdict: verdict === "PASS" ? "FAIL" : "PASS", items: [] };
      return { ...pass, verdict, items: [] };
    });
    emit("before_agent_start", { prompt: "[要検証] check answer" });
    answer("draft");
    const preparing = emit("agent_end");
    answer("final");
    await preparing;
    await emit("agent_end");
    const result = await emit("session_stop");
    expect(answers).toEqual(["draft", "final"]);
    if (verdict === "FAIL") expect(result).toMatchObject({ decision: "block" });
    else expect(result).toBeUndefined();
    expect(audit).toMatchObject([
      { stage: "binding", reason: "answer_changed", attempt: 1 },
      { verdict, attempt: 1 },
    ]);
  },
);

test.each(["tui", "print", "json"])(
  "slow replacement and correction use both wait windows in %s",
  async (mode: string) => {
    const answers: string[] = [];
    const replacement = Promise.withResolvers<Judgment>();
    const correction = Promise.withResolvers<Judgment>();
    const { emit, answer, audit } = session(
      async (packet) => {
        answers.push(packet.answer);
        if (packet.answer === "draft") return { ...pass, items: [] };
        return packet.answer === "final" ? replacement.promise : correction.promise;
      },
      cwd,
      mode,
    );
    emit("before_agent_start", { prompt: "[要検証] check answer" });
    answer("draft");
    await emit("agent_end");
    answer("final");
    vi.useFakeTimers();
    try {
      const first = emit("session_stop");
      await vi.advanceTimersByTimeAsync(28471);
      replacement.resolve({ ...pass, verdict: "FAIL", items: [] });
      expect(await first).toMatchObject({ decision: "block" });
      if (mode === "tui") answer("fixed");
      const second =
        mode === "tui"
          ? emit("session_stop")
          : emit("assistant_message", {
              message: {
                role: "assistant",
                model: "gpt-example",
                stopReason: "stop",
                content: [{ type: "text", text: "fixed" }],
              },
            });
      await vi.advanceTimersByTimeAsync(31444);
      correction.resolve({ ...pass, items: [] });
      expect(await second).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
    expect(answers).toEqual(["draft", "final", "fixed"]);
    expect(audit).toMatchObject([
      { stage: "binding", reason: "answer_changed" },
      { verdict: "FAIL", attempt: 1 },
      { verdict: "PASS", attempt: 2 },
    ]);
  },
);

for (const elapsed of [1000, 24000]) {
  test.each(["old first", "new first"])(
    `aborting after ${elapsed}ms leaves the retry and verdict to the resubmitted answer (%s)`,
    async (order: string) => {
      const old = Promise.withResolvers<Judgment>();
      const next = Promise.withResolvers<Judgment>();
      const { emit, answer, audit, messages } = session(async (packet) => (packet.answer === "A" ? old : next).promise);
      const request = { prompt: "[要検証] check answer" };
      const controller = new AbortController();
      vi.useFakeTimers();
      try {
        emit("before_agent_start", request);
        answer("A");
        await emit("agent_end");
        const abandoned = emit("session_stop", { signal: controller.signal });
        await vi.advanceTimersByTimeAsync(elapsed);
        controller.abort();
        await emit("agent_end");
        emit("before_agent_start", request);
        answer("B");
        const resumed = emit("session_stop");
        if (order === "old first") {
          old.resolve({ ...pass, items: [] });
          await abandoned;
        }
        next.resolve({ ...pass, verdict: "FAIL", items: [] });
        expect(await resumed).toMatchObject({ decision: "block" });
        if (order === "new first") {
          old.resolve({ ...pass, items: [] });
          await abandoned;
        }
        expect(audit).toEqual([{ model: pass.model, verdict: "FAIL", items: [], attempt: 1 }]);
        expect(messages).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    },
  );
}

test("a late PASS after both wait windows cannot approve a timed-out replacement", async () => {
  const pending = Promise.withResolvers<Judgment>();
  const { emit, answer, audit } = session(async (packet) =>
    packet.answer === "draft" ? { ...pass, items: [] } : pending.promise,
  );
  emit("before_agent_start", { prompt: "[要検証] check answer" });
  answer("draft");
  await emit("agent_end");
  answer("final");
  vi.useFakeTimers();
  try {
    const stop = emit("session_stop");
    await vi.advanceTimersByTimeAsync(46000);
    pending.resolve({ ...pass, items: [] });
    expect(await stop).toMatchObject({ decision: "block" });
  } finally {
    vi.useRealTimers();
  }
  expect(audit.at(-1)).toMatchObject({ verdict: "INCONCLUSIVE", stage: "judge", reason: "timeout" });
});

test("another answer change during the fresh judgment blocks without looping", async () => {
  const answers: string[] = [];
  const { emit, answer, audit } = session(async (packet) => {
    answers.push(packet.answer);
    if (packet.answer === "second") answer("third");
    return { ...pass, items: [] };
  });
  emit("before_agent_start", { prompt: "[要検証] check answer" });
  answer("first");
  await emit("agent_end");
  answer("second");
  expect(await emit("session_stop")).toMatchObject({ decision: "block" });
  expect(answers).toEqual(["first", "second"]);
  expect(audit.at(-1)).toMatchObject({ verdict: "INCONCLUSIVE", stage: "binding", reason: "answer_changed" });
});

test("two large local edits fit the gate without sending unrelated lines or local metadata", async () => {
  const padding = `unrelated material\n${"context line\n".repeat(7500)}`;
  const paths = ["first.txt", "second.txt"];
  for (const path of paths) writeFileSync(join(cwd, path), `${padding}old\n`);
  let sent = "";
  const { emit, answer, audit } = session((packet, authors) =>
    review(packet, authors, async (_, __, data) => {
      sent = data;
      const item = { request: 1, requirement: "update", verdict: "PASS", evidence: "+updated" };
      return { model: "claude-example", text: JSON.stringify({ items: [item] }) };
    }),
  );
  emit("before_agent_start", { prompt: "update both" });
  for (const path of paths) {
    const event = { toolName: "write", input: { path } };
    emit("tool_call", event);
    writeFileSync(join(cwd, path), `${padding}updated\n`);
    emit("tool_result", event);
  }
  answer("updated both");
  await emit("agent_end");
  expect(await emit("session_stop")).toBeUndefined();
  const input = JSON.parse(sent);
  expect(input.kinds).toBeUndefined();
  expect(input.evidence).toHaveLength(2);
  for (const [i, path] of paths.entries()) {
    expect(input.evidence[i]).toStartWith(`${path}:\n@@`);
    expect(input.evidence[i]).toContain(" context line\n-old\n+updated");
    expect(input.evidence[i]).not.toContain("unrelated material");
  }
  expect(audit).toMatchObject([{ verdict: "PASS" }]);
});

test("oversize reports only byte counts and evidence positions after masking", async () => {
  let sent = false;
  const { emit, edit, answer, audit } = session((packet, authors) =>
    review(packet, authors, async () => {
      sent = true;
      throw Error("must not send");
    }),
  );
  const request = '依頼 "private request"';
  const reply = "非公開の回答".repeat(11000);
  const command = "bun test";
  const tail = '非公開の出力\n"sample"';
  writeFileSync(join(cwd, "note.txt"), "before\n");
  emit("before_agent_start", { prompt: request });
  edit("password=masked-value\nprivate material");
  const event = { toolName: "write", input: { path: "note.txt" } };
  emit("tool_call", event);
  writeFileSync(join(cwd, "note.txt"), "after\n");
  emit("tool_result", event);
  emit("tool_result", { toolName: "bash", input: { command }, content: [{ type: "text", text: tail }] });
  answer(reply);
  await emit("agent_end");
  expect(await emit("session_stop")).toMatchObject({
    decision: "block",
    reason: expect.stringContaining("input/oversized"),
  });
  expect(sent).toBe(false);
  const full = "value.txt:\n[credential line withheld]\nprivate material";
  const patch = "note.txt:\n@@ -1 +1 @@\n-before\n+after\n";
  const tool = JSON.stringify({ command, error: false, tail });
  const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  const total = size({ requests: [request], answer: reply, evidence: [full, patch, tool] });
  expect(audit).toEqual([
    {
      attempt: 1,
      verdict: "INCONCLUSIVE",
      stage: "input",
      reason: "oversized",
      bytes: {
        total,
        requests: size([request]),
        answer: size(reply),
        files: size(full) + size(patch),
        tools: size(tool),
        other: 0,
        overhead: total - size([request]) - size(reply) - size(full) - size(patch) - size(tool),
        largest: [
          { index: 3, kind: "check", bytes: size(tool) },
          { index: 1, kind: "full", bytes: size(full) },
          { index: 2, kind: "patch", bytes: size(patch) },
        ],
      },
    },
  ]);
});

test("a malformed judgment can be repaired without asking the agent to run the check again", async () => {
  const command = "ts-js-check --changed";
  const execution = { request: 1, requirement: "実行", verdict: "PASS", evidence: command };
  const report = { ...execution, requirement: "成否", evidence: "成功しました", check: { command, error: false } };
  let calls = 0;
  const { emit, answer, audit } = session((packet, authors) =>
    review(packet, authors, async () => ({
      model: "claude-example",
      text: ++calls === 1 ? "invalid" : JSON.stringify({ items: [execution, report] }),
    })),
  );
  emit("before_agent_start", { prompt: `[要検証] ${command} を実行して成否を答えて` });
  emit("tool_result", { toolName: "bash", input: { command }, isError: false });
  answer("検査に成功しました。");
  await emit("agent_end");
  expect(await emit("session_stop")).toBeUndefined();
  expect(audit).toMatchObject([{ attempt: 1, verdict: "PASS", items: [{ verdict: "PASS" }, { verdict: "PASS" }] }]);
});

test("invalid assessments are distinguishable from model failures without recording model output", async () => {
  const { emit, answer, audit } = session((packet, authors) =>
    review(packet, authors, async () => ({ model: "claude-example", text: "private response" })),
  );
  emit("before_agent_start", { prompt: "[要検証] check answer" });
  answer("done");
  await emit("agent_end");
  const result = await emit("session_stop");
  expect(result).toMatchObject({ decision: "block" });
  expect(JSON.stringify(result)).not.toContain("private response");
  expect(audit).toEqual([{ verdict: "INCONCLUSIVE", attempt: 1, stage: "judge", reason: "invalid_assessment" }]);
});

test("the stop hook reuses the agent_end review but blocks if the artifact changed after it", async () => {
  let calls = 0;
  const { emit, edit, answer } = session(async () => {
    calls++;
    return { ...pass, items: [] };
  });
  emit("before_agent_start", { prompt: "write the value" });
  edit("original");
  answer("saved");
  await emit("agent_end");
  expect(calls).toBe(1);
  edit("different");
  emit("tool_result", { toolName: "bash", input: { command: "bun test" } });
  answer("different answer too");
  expect(await emit("session_stop")).toMatchObject({ decision: "block" });
  expect(calls).toBe(1);
  answer("saved different");
  await emit("agent_end");
  expect(await emit("session_stop")).toBeUndefined();
  expect(calls).toBe(2);
});

test.each([
  ["read", "looked up"],
  ["edit", "value.txt:\\nsecond"],
  ["request", "more work"],
])("work resumed after an interim answer is judged afresh (%s)", async (change: string, expected: string) => {
  const packets: Packet[] = [];
  const { emit, edit, answer, audit } = session(async (packet) => {
    packets.push(packet);
    return { ...pass, verdict: packet.answer === "interim" ? "FAIL" : "PASS", items: [] };
  });
  emit("before_agent_start", { prompt: "[要検証] set value" });
  edit("first");
  answer("interim");
  await emit("agent_end");
  if (change === "read") emit("tool_result", { toolName: "read", content: [{ type: "text", text: "looked up" }] });
  if (change === "edit") edit("second");
  if (change === "request") emit("before_agent_start", { prompt: "more work" });
  answer("final");
  await emit("agent_end");
  expect(await emit("session_stop")).toBeUndefined();
  expect(packets.map((packet) => packet.answer)).toEqual(["interim", "final"]);
  expect(JSON.stringify(packets[1])).toContain(expected);
  expect(audit).toMatchObject([{ verdict: "PASS", attempt: 1 }]);
});

test("changes during judgment invalidate approval", async () => {
  const { emit, edit, answer } = session(async () => {
    writeFileSync(join(cwd, "value.txt"), "unexpected");
    return { ...pass, items: [] };
  });
  emit("before_agent_start", { prompt: "set value" });
  edit("original");
  answer("done");
  expect(await emit("session_stop")).toMatchObject({ decision: "block" });
});

test("unchanged binary dirt leaves chat alone, but changing it cannot be approved", async () => {
  execFileSync("/usr/bin/git", ["init", "-q"], { cwd });
  const file = join(cwd, "binary");
  writeFileSync(file, Buffer.from([0]));
  let calls = 0;
  const { emit, answer } = session(async () => {
    calls++;
    return { ...pass, items: [] };
  });
  emit("before_agent_start", { prompt: "What is 1+1?" });
  answer("2");
  expect(await emit("session_stop")).toBeUndefined();
  emit("before_agent_start", { prompt: "Change binary" });
  writeFileSync(file, Buffer.from([0, 1]));
  answer("Updated binary");
  expect(await emit("session_stop")).toMatchObject({ decision: "block" });
  expect(calls).toBe(0);
});

test.each(["first", "refresh", "amended"])("late contract verification: %s", async (state: string) => {
  const { work, git } = gitFixture();
  git("commit", "--allow-empty", "-qm", "base");
  const contract = (...args: string[]) =>
    execFileSync(join(import.meta.dir, "../../scripts/done-contract"), args, { cwd: work, encoding: "utf8" });
  contract("new", "--goal", "supply value", "--check", "cat .git/proof");
  const packets: Packet[] = [];
  const { emit, answer, audit } = session(async (packet) => {
    packets.push(packet);
    return { ...pass, items: [] };
  }, work);
  function verify(value: string) {
    writeFileSync(join(work, ".git/proof"), value);
    const command = state === "refresh" ? "/opt/bin/done-contract verify 2>&1" : "done-contract verify";
    const event = { toolName: "bash", input: { command } };
    emit("tool_call", event);
    emit("tool_result", { ...event, content: [{ type: "text", text: contract("verify") }] });
  }
  emit("before_agent_start", { prompt: "[要検証] verify value" });
  if (state !== "first") verify("old result");
  answer("done");
  await emit("agent_end");
  if (state === "amended") contract("add", "--check", "test -s .git/proof", "--why", "require content");
  verify("new result");
  const result = await emit("session_stop");
  if (state === "amended") {
    expect(result).toMatchObject({ decision: "block" });
    expect(audit).toMatchObject([{ reason: "inputs_changed" }]);
    return;
  }
  expect(result).toBeUndefined();
  expect(packets[1].kinds?.at(-1)).toBe("contract");
  expect(packets[1].evidence.at(-1)).toContain("new result");
  expect(packets[1].evidence.at(-1)).not.toContain("old result");
  expect(audit.at(-1)).toMatchObject({ attempt: 1, verdict: "PASS" });
});

test("park pauses for a question, close retains the verified evidence only for this task", async () => {
  execFileSync("/usr/bin/git", ["init", "-q"], { cwd });
  execFileSync(
    "/usr/bin/git",
    [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "--allow-empty",
      "-qm",
      "base",
    ],
    { cwd },
  );
  const packets: Packet[] = [];
  const { emit, answer, edit } = session(async (packet) => {
    packets.push(packet);
    return { ...pass, items: [] };
  });
  function contract(...args: string[]) {
    const input = { command: `done-contract ${args.join(" ")}` };
    emit("tool_call", { toolName: "bash", input });
    const text = execFileSync(join(import.meta.dir, "../../scripts/done-contract"), args, { cwd, encoding: "utf8" });
    emit("tool_result", { toolName: "bash", input, content: [{ type: "text", text }] });
  }
  emit("before_agent_start", { prompt: "write value" });
  contract("new", "--goal", "supply value", "--check", "test -s value.txt");
  contract("park", "--why", "which value?");
  answer("which value?");
  expect(await emit("session_stop")).toBeUndefined();
  expect(packets).toHaveLength(0);
  emit("before_agent_start", { prompt: "use 42" });
  edit("42");
  contract("verify");
  contract("close");
  answer("42 saved");
  expect(await emit("session_stop")).toBeUndefined();
  expect(packets[0].requests).toEqual(["write value", "use 42"]);
  expect(packets[0].evidence).toContainEqual(expect.stringContaining("supply value"));
  emit("before_agent_start", { prompt: "what is 1+1?" });
  answer("2");
  expect(await emit("session_stop")).toBeUndefined();
  expect(packets).toHaveLength(1);
});

test("an owned but missing contract blocks; reset, ordinary questions and subagents do not trigger calls", async () => {
  let calls = 0;
  const { emit, answer } = session(async () => {
    calls++;
    return { ...pass, items: [] };
  });
  emit("before_agent_start", { prompt: "verify" });
  emit("tool_call", { toolName: "bash", input: { command: "done-contract verify" } });
  answer("done");
  expect(await emit("session_stop")).toMatchObject({ decision: "block" });
  emit("session_switch");
  emit("before_agent_start", { prompt: "[要検証] test" }, "sub");
  expect(await emit("session_stop")).toBeUndefined();
  emit("before_agent_start", { prompt: "What is 1 + 1?" });
  answer("2");
  expect(await emit("session_stop")).toBeUndefined();
  expect(calls).toBe(0);
});
