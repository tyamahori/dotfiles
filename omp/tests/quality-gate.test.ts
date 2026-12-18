import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installQuality } from "../extensions/quality-gate.ts";
import type { Packet, review } from "../lib/quality.ts";

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "omp-quality-test-"));
});
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});
const pass = { model: "claude-example", verdict: "PASS", items: [] } as const;
const incomplete = "未完了：独立検証を通過していません。";

function session(judge: typeof review, work = cwd) {
  type Api = Parameters<typeof installQuality>[0];
  type Handler = Parameters<Api["on"]>[1];
  const handlers = new Map<string, Handler>();
  const audit: unknown[] = [];
  installQuality({ on: (name, fn) => handlers.set(name, fn), appendEntry: (_, data) => audit.push(data) }, judge);
  const emit = (name: string, event: Parameters<Handler>[0] = {}, kind = "main") =>
    handlers.get(name)?.(event, { cwd: work, agent: { kind } });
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
  return { emit, answer, edit, audit };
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
    const { emit, answer } = session(async (packet) => {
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
  expect(await emit("session_stop")).toMatchObject({ decision: "block" });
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

test("inconclusive and unavailable judges cannot settle by claiming success; bounded calls and explicit incomplete exit", async () => {
  let calls = 0;
  const { emit, answer } = session(async () => {
    if (++calls === 1) throw Error("outage");
    return { ...pass, items: [], verdict: "INCONCLUSIVE" };
  });
  emit("before_agent_start", { prompt: "[要検証] compare two designs" });
  for (const reply of ["done", "all good", `${incomplete} 完了`]) {
    answer(reply);
    expect(await emit("session_stop")).toMatchObject({ decision: "block" });
  }
  expect(calls).toBe(2);
  answer(incomplete);
  expect(await emit("session_stop")).toBeUndefined();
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
  expect(await emit("session_stop")).toMatchObject({ decision: "block" });
  expect(calls).toBe(1);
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
