import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installQuality } from "../extensions/quality-gate.ts";
import { type Packet, review } from "../lib/quality.ts";

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "omp-quality-test-"));
});
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});
const pass = { model: "claude-example", verdict: "PASS", items: [] } as const;
const incomplete = "未完了：独立検証を通過していません。";

function session(judge: typeof review, work = cwd, mode = "tui") {
  type Api = Parameters<typeof installQuality>[0];
  type Handler = Parameters<Api["on"]>[1];
  const handlers = new Map<string, Handler>();
  const audit: unknown[] = [];
  const messages: Parameters<Api["sendMessage"]>[0][] = [];
  installQuality(
    {
      on: (name, fn) => handlers.set(name, fn),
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
  });
  expect(audit).toMatchObject([
    { verdict: "FAIL", attempt: 1 },
    { verdict: "PASS", attempt: 2 },
  ]);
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
  expect(result).toEqual({ content: [content[0], { type: "text", text: incomplete }, { type: "text", text: "" }] });
  answer(incomplete);
  expect(await emit("session_stop")).toBeUndefined();
  expect(messages).toEqual([]);
});

test("failed recheck reports incomplete once without requesting another turn", async () => {
  let calls = 0;
  const { emit, answer, messages, audit } = session(async () => {
    if (++calls === 1) throw Error("outage");
    return { ...pass, items: [], verdict: "INCONCLUSIVE" };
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
  expect(messages).toEqual([
    { customType: "quality-gate", content: incomplete, display: true, excludeFromContext: true },
  ]);

  emit("before_agent_start", { prompt: "[要検証] another task" });
  answer("done");
  expect(await emit("session_stop")).toMatchObject({ decision: "block" });
  expect(calls).toBe(3);
});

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
  answer("different answer too");
  expect(await emit("session_stop")).toMatchObject({ decision: "block" });
  expect(calls).toBe(1);
  answer("saved different");
  await emit("agent_end");
  expect(await emit("session_stop")).toBeUndefined();
  expect(calls).toBe(2);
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
