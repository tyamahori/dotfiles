import { expect, test } from "bun:test";
import skillTriggerHint, { triggeredSkills } from "../extensions/skill-trigger-hint";

test.each([
  ["bash", { command: "uv run script.py" }, ["efficient-python"]],
  ["bash", { command: "cd x && python3 -c 'print(1)'" }, ["efficient-python"]],
  ["bash", { command: "bun --no-install run ./a.ts" }, ["efficient-ts-js"]],
  ["bash", { command: "bun test omp/tests" }, []],
  ["bash", { command: "git log --grep python" }, []],
  ["eval", { language: "py", code: "1" }, ["efficient-python"]],
  ["eval", { language: "js", code: "const tab = await browser.open('x')" }, ["efficient-ts-js", "browser-verify"]],
  ["read", { path: "src/ui.tsx:8-25:raw" }, ["software-design"]],
  ["read", { path: "lib/app.mjs" }, ["software-design"]],
  ["read", { path: "src/app.spec.ts:12,20" }, ["test-design"]],
  ["read", { path: "pkg/test_util.py:raw" }, ["test-design"]],
  ["read", { path: "skill://test-design/tests/a.ts" }, []],
  ["read", { path: "local://example.ts" }, []],
  ["read", { path: "https://example.org/script.js" }, []],
  ["read", { path: "node_modules/pkg/main.ts" }, []],
  ["read", { path: "tests/README.md" }, []],
  ["write", { path: "omp/tests/a.test.ts" }, ["test-design", "efficient-ts-js"]],
  ["write", { path: "pkg/test_util.py" }, ["test-design"]],
  ["write", { path: "omp/extensions/a.ts" }, ["efficient-ts-js"]],
  ["edit", { input: "[scripts/lib/b.mjs#ABCD]\nPUT 1.=1:\n+x" }, ["efficient-ts-js"]],
  ["write", { path: "pkg/util.py" }, []],
  ["write", { path: "docs/notes.md" }, []],
  ["edit", { input: "[scripts/link.test.ts#ABCD]\nPUT 1.=1:\n+x" }, ["test-design", "efficient-ts-js"]],
])("%s %o triggers %o", (toolName, input, want) => {
  expect(triggeredSkills({ toolName, input })).toEqual(want);
});

function harness() {
  const handlers: Record<string, (event: { toolName?: string; input?: unknown; isError?: boolean }) => void> = {};
  const sent: string[] = [];
  skillTriggerHint({
    on: (event, h) => {
      handlers[event] = h;
    },
    sendUserMessage: (content) => sent.push(content),
  });
  return {
    call: (toolName: string, input: unknown, isError = false) => {
      handlers.tool_call({ toolName, input });
      handlers.tool_result({ toolName, input, isError });
    },
    switchSession: () => handlers.session_switch({}),
    sent,
  };
}

test("offers design before editing without repeating it or suppressing the JS edit hint", () => {
  const h = harness();
  h.call("read", { path: "src/a.ts:1-20" });
  expect(h.sent[0]).toContain("skill://software-design");
  h.call("read", { path: "src/b.ts" });
  h.call("read", { path: "skill://test-design" });
  h.call("read", { path: "tests/a.ts" });
  h.call("write", { path: "tests/a.ts" });
  expect(h.sent).toHaveLength(2);
  expect(h.sent[1]).toContain("skill://efficient-ts-js");
  expect(h.sent[1]).not.toContain("skill://test-design");
  h.switchSession();
  h.call("read", { path: "tests/a.ts" });
  expect(h.sent[2]).toContain("skill://test-design");
});

test("a preview or unsuccessful skill read does not silence the edit reminder", () => {
  const h = harness();
  h.call("read", { path: "tests/a.test.ts" });
  h.call("read", { path: "tests/b.test.ts" });
  expect(h.sent).toHaveLength(1);
  expect(h.sent[0]).toContain("skill://test-design");
  h.call("read", { path: "skill://test-design" }, true);
  h.call("write", { path: "tests/b.test.ts" });
  h.call("write", { path: "tests/c.test.ts" });
  expect(h.sent).toHaveLength(2);
  expect(h.sent[1]).toContain("skill://test-design");
});

test("only a full skill read silences the test edit reminder", () => {
  const h = harness();
  h.call("read", { path: "skill://test-design:1-120" });
  h.call("write", { path: "tests/test_app.py" });
  expect(h.sent[0]).toContain("skill://test-design");
  h.switchSession();
  h.call("read", { path: "skill://test-design:raw" });
  h.call("write", { path: "tests/test_app.py" });
  expect(h.sent).toHaveLength(1);
});

test("hints each skill once per session", () => {
  const h = harness();
  h.call("bash", { command: "uv run a.py" });
  h.call("eval", { language: "py", code: "1" });
  expect(h.sent).toHaveLength(1);
  expect(h.sent[0]).toContain("skill://efficient-python");
});

test("stays silent for a skill already read in the session", () => {
  const h = harness();
  h.call("read", { path: "skill://efficient-python" });
  h.call("bash", { command: "uv run a.py" });
  expect(h.sent).toEqual([]);
});

test("hints again after switching to a session that has not read the skill", () => {
  const h = harness();
  h.call("read", { path: "skill://efficient-python" });
  h.switchSession();
  h.call("bash", { command: "uv run a.py" });
  expect(h.sent).toHaveLength(1);
});
