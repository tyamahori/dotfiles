import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import handoffSwitch from "../extensions/handoff-switch";

type ToolResult = {
  content: { type: string; text: string }[];
  details?: { path: string };
  isError?: boolean;
};
type Tool = {
  execute: (...args: unknown[]) => Promise<ToolResult>;
};
type Command = {
  handler: (args: string, ctx: unknown) => Promise<void>;
};
type AgentEnd = (event: unknown, ctx: unknown) => void;
type StringSchema = {
  min(length: number): StringSchema;
  describe(description: string): StringSchema;
};

const noteDir = mkdtempSync(join(tmpdir(), "omp-handoff-switch-"));
const note = join(noteDir, "handoff.md");
writeFileSync(note, "# handoff\n");

afterAll(() => rmSync(noteDir, { force: true, recursive: true }));

function handoffHarness(onMessage?: () => unknown) {
  let tool: Tool | undefined;
  let command: Command | undefined;
  let agentEnd: AgentEnd | undefined;
  const messages: string[] = [];
  const models: unknown[] = [];
  const zod = {
    object(shape: unknown) {
      return shape;
    },
    string(): StringSchema {
      const schema: StringSchema = {
        min() {
          return schema;
        },
        describe() {
          return schema;
        },
      };
      return schema;
    },
  };
  handoffSwitch({
    on(event: string, handler: AgentEnd) {
      if (event === "agent_end") agentEnd = handler;
    },
    registerCommand(_name: string, definition: Command) {
      command = definition;
    },
    registerTool(definition: Tool) {
      tool = definition;
    },
    sendUserMessage(message: string) {
      messages.push(message);
      return onMessage?.();
    },
    async setModel(model: unknown) {
      models.push(model);
      return true;
    },
    zod,
  } as never);
  return {
    command: () => command!,
    messages,
    models,
    agentEnd: () => agentEnd!,
    tool: () => tool!,
  };
}

const opus = { provider: "anthropic", id: "claude-opus-5-5" };

// The live session's branch until newSession() replaces it with an empty one.
function switchContext(lastModelRole: string | undefined, notify: (message: string, level: string) => void = () => {}) {
  let branch: unknown[] =
    lastModelRole === undefined
      ? []
      : [{ type: "model_change", model: "openai-codex/gpt-6.1-sol", role: lastModelRole }];
  return {
    cwd: noteDir,
    models: { resolve: (spec: string) => (spec === "@default" ? opus : undefined) },
    newSession: async () => {
      branch = [];
      return { cancelled: false };
    },
    sessionManager: { getBranch: () => branch },
    ui: { notify },
    waitForIdle: async () => {},
  };
}

test("rejects handoff tools without a TUI or a saved note", async () => {
  const noUi = handoffHarness();
  const noUiResult = await noUi
    .tool()
    .execute("tool", { path: "handoff.md" }, new AbortController().signal, () => {}, { cwd: noteDir, hasUI: false });
  const missingNote = handoffHarness();
  const missingResult = await missingNote
    .tool()
    .execute("tool", { path: "missing.md" }, new AbortController().signal, () => {}, { cwd: noteDir, hasUI: true });
  const commandNotifications: { level: string; message: string }[] = [];
  await missingNote.command().handler("missing.md", {
    cwd: noteDir,
    newSession: async () => {
      throw new Error("missing note must not switch sessions");
    },
    ui: { notify: (message: string, level: string) => commandNotifications.push({ level, message }) },
    waitForIdle: async () => {
      throw new Error("missing note must not wait");
    },
  });

  expect(noUiResult.isError).toBe(true);
  expect(missingResult.isError).toBe(true);
  expect(missingResult.content[0].text).toContain(join(noteDir, "missing.md"));
  expect(commandNotifications).toMatchObject([{ level: "error" }]);
  expect(commandNotifications[0].message).toContain(join(noteDir, "missing.md"));
});

test("accepts a memo path written with ~/, as the read and write tools do", async () => {
  const tilde = `~/${relative(homedir(), note)}`;
  const result = await handoffHarness()
    .tool()
    .execute("tool", { path: tilde }, new AbortController().signal, () => {}, { cwd: noteDir, hasUI: true });
  expect(result.isError).toBeUndefined();
  expect(result.details?.path).toBe(note);
});

test("submits the switch command only after the agent becomes idle", async () => {
  const handoff = handoffHarness();
  const result = await handoff
    .tool()
    .execute("tool", { path: "handoff.md" }, new AbortController().signal, () => {}, { cwd: noteDir, hasUI: true });
  let poll: (() => unknown) | undefined;
  let cleared = false;
  let idle = false;
  const editor: string[] = [];
  const notifications: string[] = [];
  // The TUI reads keystrokes from process.stdin "data" events; record what the extension feeds it.
  const keys: string[] = [];
  const emit = process.stdin.emit;
  process.stdin.emit = ((event: string, chunk: Buffer) => {
    if (event === "data") keys.push(`${editor.at(-1)}${chunk.toString()}`);
    return true;
  }) as typeof process.stdin.emit;
  try {
    handoff.agentEnd()(
      {},
      {
        clearTimer() {
          cleared = true;
        },
        cwd: noteDir,
        hasUI: true,
        isIdle: () => idle,
        setInterval(callback: () => unknown) {
          poll = callback;
          return "timer";
        },
        ui: {
          notify: (message: string) => notifications.push(message),
          setEditorText: (text: string) => editor.push(text),
        },
      },
    );

    await poll?.();
    expect(result.isError).toBeUndefined();
    expect(cleared).toBe(false);
    expect(editor).toEqual([]);
    expect(keys).toEqual([]);
    idle = true;
    await poll?.();
  } finally {
    process.stdin.emit = emit;
  }

  expect(cleared).toBe(true);
  expect(keys).toEqual([`/handoff-switch ${note}\r`]);
  expect(notifications).toHaveLength(1);
});

test("does not prompt a new session when the switch is cancelled", async () => {
  const handoff = handoffHarness();
  const notifications: { level: string; message: string }[] = [];
  let waited = 0;
  let switched = 0;

  await handoff.command().handler("handoff.md", {
    ...switchContext("fallback"),
    newSession: async () => {
      switched++;
      return { cancelled: true };
    },
    ui: { notify: (message: string, level: string) => notifications.push({ level, message }) },
    waitForIdle: async () => {
      waited++;
    },
  });

  expect(waited).toBe(1);
  expect(switched).toBe(1);
  expect(handoff.messages).toEqual([]);
  expect(handoff.models).toEqual([]);
  expect(notifications).toMatchObject([{ level: "warning" }]);
});

test("prompts the successful new session to read the saved handoff note", async () => {
  const steps: string[] = [];
  const handoff = handoffHarness(() => steps.push("sendUserMessage"));

  await handoff.command().handler("handoff.md", {
    ...switchContext(undefined),
    newSession: async () => {
      steps.push("newSession");
      return { cancelled: false };
    },
    waitForIdle: async () => {
      steps.push("waitForIdle");
    },
  });

  expect(steps).toEqual(["waitForIdle", "newSession", "sendUserMessage"]);
  expect(handoff.messages).toHaveLength(1);
  expect(handoff.messages[0]).toContain(note);
});

test("notifies when the handoff prompt is dropped before a turn begins", async () => {
  const handoff = handoffHarness(() => Promise.reject(new Error("cost cap reached")));
  const notifications: { level: string; message: string }[] = [];

  await handoff.command().handler(
    "handoff.md",
    switchContext(undefined, (message, level) => notifications.push({ level, message })),
  );

  expect(notifications).toMatchObject([{ level: "error" }]);
  expect(notifications[0].message).toContain(note);
  expect(notifications[0].message).toContain("cost cap reached");
});

test("returns the next session to the default model when the handed-off session ended on a retry fallback", async () => {
  const handoff = handoffHarness();

  await handoff.command().handler("handoff.md", switchContext("fallback"));

  expect(handoff.models).toEqual([opus]);
  expect(handoff.messages).toHaveLength(1);
});

test("keeps a model the user chose when handing off", async () => {
  const handoff = handoffHarness();

  await handoff.command().handler("handoff.md", switchContext("default"));

  expect(handoff.models).toEqual([]);
  expect(handoff.messages).toHaveLength(1);
});
