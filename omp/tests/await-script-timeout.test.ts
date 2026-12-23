import { expect, test } from "bun:test";
import awaitScriptTimeout from "../extensions/await-script-timeout";

type Handler = (event: unknown) => { input: Record<string, unknown> } | undefined;

function call(input: Record<string, unknown>) {
  let handler: Handler | undefined;
  awaitScriptTimeout({ on: (_event, h) => (handler = h as Handler) });
  return handler?.({ toolName: "bash", input });
}

test("await-*.sh runs with the timeout disabled and without the removed async flag", () => {
  const input = { command: "bash .claude/skills/funadev-watch/await-event.sh", i: "x" };
  expect(call(input)?.input).toEqual({ ...input, timeout: 0 });
  expect(call({ ...input, async: true, timeout: 0 })?.input).toEqual({ ...input, timeout: 0 });
  expect(call({ ...input, timeout: 0 })).toBeUndefined();
});

test("quoted await-*.sh paths are rewritten too", () => {
  for (const command of [
    `bash "$HOME/.agents/skills/herdr/scripts/await-agent.sh" --pane 1`,
    `bash '/opt/my skills/await-agent.sh'`,
  ]) {
    expect(call({ command })?.input).toEqual({ command, timeout: 0 });
  }
});

test("short sync checks and named services are left alone", () => {
  expect(call({ command: "bash .claude/skills/funadev-watch/wait-ready.sh" })).toBeUndefined();
  expect(call({ command: "await-event.sh", name: "svc" })).toBeUndefined();
  expect(call({ command: "echo ok; sleep 300" })).toBeUndefined();
});

test("commands that only name an await script stay synchronous", () => {
  for (const command of [
    "shellcheck scripts/await-event.sh",
    "git add scripts/await-event.sh",
    "chmod +x ./await-event.sh",
    'git commit -m "fix await-event.sh typo"',
    "echo pr-wait",
    "pr-status 1",
    "pr-wait-other 1",
  ]) {
    expect(call({ command })).toBeUndefined();
  }
  // ...while running it after another command still counts.
  for (const command of ["cd ~/repo && ./scripts/await-event.sh", "pr-wait 1 -R o/r &", "~/.local/bin/pr-wait 2"]) {
    expect(call({ command })?.input).toEqual({ command, timeout: 0 });
  }
});

test("named finite jobs drop name and ready instead of being rejected", () => {
  const cases: [Record<string, unknown>, Record<string, unknown>][] = [
    [
      { command: "gh pr checks 1 --watch", name: "checks", async: true, ready: {} },
      { command: "gh pr checks 1 --watch", async: true },
    ],
    [
      { command: "make test", name: "t", timeout: 600 },
      { command: "make test", timeout: 600 },
    ],
    // name を外した後に await-*.sh の規則が当たる
    [
      { command: "bash await-event.sh", name: "w", async: true },
      { command: "bash await-event.sh", timeout: 0 },
    ],
  ];
  for (const [input, want] of cases) expect(call(input)?.input).toEqual(want);
});

test("named services the tool accepts are left alone", () => {
  expect(call({ command: "bun dev", name: "dev", async: false, ready: { port: 3000 } })).toBeUndefined();
  expect(call({ command: "bun dev", name: "dev", pty: true })).toBeUndefined();
});
