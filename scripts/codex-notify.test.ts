import { afterAll, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const script = resolve(import.meta.dir, "codex-notify");
const dir = mkdtempSync(join(tmpdir(), "codex-notify-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// The script prefers terminal-notifier at a fixed Homebrew path over anything on PATH, so on a Mac
// that has it these tests would raise real banners and the stub below would see nothing.
const realBackend = existsSync("/opt/homebrew/bin/terminal-notifier");

// PATH holds only what the script needs, so a notify-send installed on the machine is never reached.
const tools = join(dir, "tools");
mkdirSync(tools);
for (const tool of ["jq", "cat"]) symlinkSync(Bun.which(tool) ?? `/usr/bin/${tool}`, join(tools, tool));

// Stands in for notify-send: records its arguments, one per NUL, and exits with $NOTIFY_EXIT.
const stub = join(dir, "stub");
mkdirSync(stub);
writeFileSync(
  join(stub, "notify-send"),
  '#!/bin/sh\nprintf \'%s\\0\' "$@" >>"$NOTIFY_LOG"\nexit "${NOTIFY_EXIT:-0}"\n',
);
chmodSync(join(stub, "notify-send"), 0o755);

// One workspace as the script reads Herdr's session file: tab 3 and pane 7 are named, tab 5 and pane 9 are not.
const session = {
  workspaces: [
    {
      id: "w1",
      custom_name: "Space One",
      public_tab_numbers: [3, 5],
      tabs: [{ custom_name: "Build", panes: { pa: { custom_name: "Editor" } } }, { panes: { pb: {} } }],
      public_pane_numbers: { pa: 7, pb: 9 },
    },
  ],
};

const turnDone = { type: "agent-turn-complete", "last-assistant-message": "tests pass", "thread-id": "th1" };
const approval = { hook_event_name: "PermissionRequest", tool_name: "Bash", session_id: "s1" };

type Options = {
  env?: Record<string, string>;
  sessionFile?: unknown;
  backend?: "works" | "fails" | "missing";
};

let runs = 0;
// Runs the script the way Codex does: the turn-complete payload as the argument, an approval on stdin.
function notify(
  kind: "turn" | "approval",
  payload: unknown,
  { env = {}, sessionFile, backend = "works" }: Options = {},
) {
  runs += 1;
  const home = join(dir, `home-${runs}`);
  mkdirSync(join(home, ".config", "herdr"), { recursive: true });
  if (sessionFile !== undefined) {
    const text = typeof sessionFile === "string" ? sessionFile : JSON.stringify(sessionFile);
    writeFileSync(join(home, ".config", "herdr", "session.json"), text);
  }
  const log = join(home, "notify.log");
  const text = typeof payload === "string" ? payload : JSON.stringify(payload);
  const r = Bun.spawnSync(kind === "turn" ? [script, text] : [script, "permission-request"], {
    env: {
      PATH: backend === "missing" ? tools : `${stub}:${tools}`,
      HOME: home,
      NOTIFY_LOG: log,
      NOTIFY_EXIT: backend === "fails" ? "1" : "0",
      ...env,
    },
    stdin: kind === "turn" ? "ignore" : Buffer.from(text),
  });
  const args = existsSync(log) ? readFileSync(log, "utf8").split("\0").slice(0, -1) : [];
  // notify-send takes the title and then the body; the body is the location line and the message.
  const [where, ...message] = (args.at(-1) ?? "").split("\n");
  return { code: r.exitCode, sent: args.length > 0, title: args.at(-2), where, message: message.join("\n") };
}

const pane = (workspace: string, tab: number, paneNumber: number) => ({
  HERDR_WORKSPACE_ID: workspace,
  HERDR_TAB_ID: `${workspace}:t${tab}`,
  HERDR_PANE_ID: `${workspace}:p${paneNumber}`,
});

test.skipIf(realBackend)(
  "a finished turn in a named Herdr pane is announced with the pane's names and the last message",
  () => {
    const r = notify("turn", turnDone, { env: pane("w1", 3, 7), sessionFile: session });
    expect(r).toMatchObject({ code: 0, where: "Ghostty / Space One / Build / Editor / Codex", message: "tests pass" });
  },
);

test.skipIf(realBackend)("a tab and pane without a custom name are shown by their numbers", () => {
  const r = notify("turn", turnDone, { env: pane("w1", 5, 9), sessionFile: session });
  expect(r.where).toBe("Ghostty / Space One / Tab 5 / Pane 9 / Codex");
});

test.skipIf(realBackend).each([
  ["has no session file", undefined],
  ["has a session file that does not list the workspace", session],
  ["has a session file that is not JSON", "{"],
])("a pane whose names cannot be looked up is shown by its ids when Herdr %s", (_name, sessionFile) => {
  const r = notify("turn", turnDone, { env: pane("w9", 1, 2), sessionFile });
  expect(r.where).toBe("Ghostty / w9 / w9:t1 / w9:p2 / Codex");
});

test.skipIf(realBackend)("outside Herdr the terminal is named and the pane is unknown", () => {
  const r = notify("turn", turnDone, { env: { TERM_PROGRAM: "WarpTerminal" } });
  expect(r.where).toBe("Warp / Unknown / Unknown / Unknown / Codex");
});

test.skipIf(realBackend)("an approval request is announced under its own title and names the tool", () => {
  const done = notify("turn", turnDone);
  const r = notify("approval", approval, { env: pane("w1", 3, 7), sessionFile: session });
  expect(r).toMatchObject({ code: 0, sent: true, where: "Ghostty / Space One / Build / Editor / Codex" });
  expect(r.message).toContain("Bash");
  expect(r.title).not.toBe(done.title);
});

test.skipIf(realBackend).each([
  ["turn", { type: "something-else" }],
  ["turn", "not json"],
  ["approval", { hook_event_name: "PreToolUse", tool_name: "Bash" }],
  ["approval", "not json"],
] as const)("nothing is sent for a %s payload that is not the event it announces (%j)", (kind, payload) => {
  expect(notify(kind, payload)).toMatchObject({ code: 0, sent: false });
});

test.skipIf(realBackend).each([["missing"], ["fails"]] as const)(
  "the hook still exits 0 when the notifier %s",
  (backend) => {
    // A failing notifier was still reached; a missing one leaves nothing behind.
    const reached = backend === "fails";
    expect(notify("turn", turnDone, { backend })).toMatchObject({ code: 0, sent: reached });
    expect(notify("approval", approval, { backend })).toMatchObject({ code: 0, sent: reached });
  },
);
