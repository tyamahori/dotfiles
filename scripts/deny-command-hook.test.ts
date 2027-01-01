import { afterEach, beforeEach, expect, spyOn, test, type Mock } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { denyCommandHook } from "./deny-command-hook";

let which: Mock<typeof Bun.which>;
beforeEach(() => {
  which = spyOn(Bun, "which").mockReturnValue("/available/replacement");
});
afterEach(() => which.mockRestore());

const payload = (command: string) => JSON.stringify({ tool_input: { command } });

test("both command-hook clients deny bare Python with the shared permission protocol", () => {
  for (const client of ["claude", "codex"] as const) {
    const response = denyCommandHook(client, payload("python3 app.py"));
    expect(response?.hookSpecificOutput).toMatchObject({
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
    });
    expect(response?.hookSpecificOutput.permissionDecisionReason).toContain("uv");
  }
});

// Claude Code 2.1.314 runs Bash-matched hooks for Monitor-started shell commands.
// The notes do not show that payload; this assumes the Bash tool_input shape.
test("Bash-matched hook payloads for Monitor-started commands are denied like Bash", () => {
  const monitor = JSON.stringify({ tool_name: "Bash", tool_input: { command: "python3 app.py" } });
  expect(denyCommandHook("claude", monitor)?.hookSpecificOutput.permissionDecision).toBe("deny");
});

test("Biome uses the tool's cwd even through a shell wrapper", () => {
  const cwd = mkdtempSync(join(tmpdir(), "biome-hook-"));
  try {
    mkdirSync(join(cwd, "assets.v2"));
    for (const command of ["biome check assets.v2", "env biome format --write assets.v2"]) {
      const event = JSON.stringify({ cwd, tool_input: { command } });
      expect(denyCommandHook("codex", event)).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("client-specific guidance stays distinct and missing replacements do not block", () => {
  expect(denyCommandHook("claude", payload("cat file.txt"))?.hookSpecificOutput.permissionDecision).toBe("deny");
  expect(denyCommandHook("codex", payload("cat file.txt"))).toBeUndefined();
  which.mockReturnValue(null);
  expect(denyCommandHook("claude", payload("python3 app.py"))).toBeUndefined();
});

test("allowed commands and events without a command emit no permission decision", () => {
  expect(denyCommandHook("codex", payload("uv run app.py"))).toBeUndefined();
  expect(denyCommandHook("claude", payload("printf '%s' 'python3 app.py'"))).toBeUndefined();
  expect(denyCommandHook("claude", "{}")).toBeUndefined();
  expect(denyCommandHook("codex", '{"tool_input":{}}')).toBeUndefined();
});

test("Copilot CLI shell calls get Codex's rules with a top-level decision; other tools pass", () => {
  // Shape captured from copilot 1.0.91 preToolUse; the docs describe toolArgs as a JSON string.
  const copilot = (toolName: string, toolArgs: unknown) =>
    denyCommandHook("copilot", JSON.stringify({ cwd: "/tmp", toolName, toolArgs }));
  expect(copilot("bash", { command: "python3 app.py", description: "run" })).toMatchObject({
    permissionDecision: "deny",
  });
  expect(copilot("bash", JSON.stringify({ command: "sleep 30" }))?.permissionDecisionReason).toContain(
    "in one command",
  );
  expect(copilot("bash", { command: "cat file.txt" })).toBeUndefined();
  // Copilot runs Codex's rules, so a rule whose `clients` omit copilot still applies to it.
  expect(copilot("bash", { command: "curl https://www.google.com/search?q=x" })).toMatchObject({
    permissionDecision: "deny",
  });
  // Shell grep/rg would bypass the grep tool's .env guard; Codex, with no native grep, keeps it.
  expect(copilot("bash", { command: "rg TOKEN ." })?.permissionDecisionReason).toContain("rg -l");
  expect(copilot("bash", { command: "grep -rn TOKEN .env" })).toMatchObject({ permissionDecision: "deny" });
  expect(copilot("bash", { command: "rg -l TOKEN ." })).toBeUndefined();
  expect(copilot("bash", { command: "git log | grep fix" })).toBeUndefined();
  expect(copilot("bash", { command: "git log | grep -i -A2 fix" })).toBeUndefined();
  for (const command of [
    "printf x | rg TOKEN .env",
    "rg -L TOKEN .env",
    "grep -e -l .env",
    "rg -- -l .env",
    "rg -eTOKEN .env /tmp/app.log",
    "rg -l --pre cat TOKEN .",
    "rg -l TOKEN . > out",
    "env A=1 rg -l TOKEN .env",
    "xargs rg TOKEN .env",
    "/usr/bin/grep TOKEN .env",
    "git grep TOKEN",
  ]) {
    expect(copilot("bash", { command })).toMatchObject({ permissionDecision: "deny" });
  }
  expect(denyCommandHook("codex", payload("rg TOKEN ."))).toBeUndefined();
  expect(copilot("edit", { path: "/tmp/app.ts", command: "python3 app.py" })).toBeUndefined();
});

test("Copilot view/grep never reach .env-style files or restricted $HOME dirs; grep only searches listed regular files", () => {
  const dir = mkdtempSync(join(tmpdir(), "copilot-env-"));
  const fakeHome = mkdtempSync(join(tmpdir(), "copilot-home-"));
  const origHome = process.env.HOME;
  process.env.HOME = fakeHome;
  try {
    mkdirSync(join(fakeHome, ".ssh"), { recursive: true });
    writeFileSync(join(fakeHome, ".ssh/id_ed25519"), "FAKE_KEY\n");
    writeFileSync(join(dir, "notes.txt"), "FAKE\n");
    writeFileSync(join(dir, "sample.env"), "FAKE_TOKEN=dummy\n");
    symlinkSync(join(dir, "sample.env"), join(dir, "link.txt"));
    symlinkSync(join(fakeHome, ".ssh/id_ed25519"), join(dir, "ssh-key.txt"));
    mkdirSync(join(dir, "src"));
    mkdirSync(join(dir, "nested/deep"), { recursive: true });
    mkdirSync(join(dir, "nested/sub"), { recursive: true });
    symlinkSync(join(dir, "nested/deep"), join(dir, "hop"));
    symlinkSync(join(dir, "sample.env"), join(dir, "nested/sub/cfg"));
    const copilot = (toolName: string, toolArgs: unknown) =>
      denyCommandHook("copilot", JSON.stringify({ cwd: dir, toolName, toolArgs }))?.permissionDecisionReason;
    for (const [toolName, toolArgs, expected] of [
      ["view", { path: join(dir, ".env") }, "credential"],
      ["view", { path: join(dir, "link.txt") }, "credential"],
      ["view", { path: "hop/../sub/cfg" }, "credential"],
      ["view", { path: "~/.ssh/id_ed25519" }, "Credential directories"],
      ["view", { path: join(dir, "ssh-key.txt") }, "Credential directories"],
      ["grep", { pattern: "FAKE", paths: ["ssh-key.txt"] }, "Credential directories"],
      ["view", { path: join(dir, "notes.txt") }, undefined],
      ["view", { path: join(dir, "src") }, undefined],
      // grep as copilot 1.0.91 sent it: the directory in paths, the file picked by glob.
      ["grep", { pattern: "FAKE", paths: dir, glob: "sample.env" }, "explicitly listed"],
      ["grep", { pattern: "FAKE", paths: "src", glob: "*.ts" }, "explicitly listed"],
      ["grep", { pattern: "FAKE", glob: "*.ts" }, "explicitly listed"],
      ["grep", { pattern: "FAKE", paths: "missing.txt" }, "explicitly listed"],
      ["grep", { pattern: "FAKE", paths: "notes.txt" }, undefined],
      ["rg", { pattern: "FAKE", paths: ["notes.txt", "link.txt"] }, "credential"],
      ["grep", JSON.stringify({ pattern: "FAKE", path: "/repo/.env.production" }), "credential"],
    ] as const) {
      const reason = copilot(toolName, toolArgs);
      if (expected === undefined) expect(reason).toBeUndefined();
      else expect(reason).toContain(expected);
    }
    expect(() => copilot("view", [join(dir, ".env")])).toThrow();
  } finally {
    process.env.HOME = origHome;
    rmSync(dir, { recursive: true, force: true });
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("malformed hook envelopes fail instead of becoming silent approvals", () => {
  for (const input of [
    "{",
    "null",
    "[]",
    '{"tool_input":null}',
    '{"tool_input":[]}',
    '{"tool_input":{"command":42}}',
  ]) {
    expect(() => denyCommandHook("codex", input)).toThrow();
  }
});

test("Slack MCP posts must end with the notice across Claude, Codex, and Copilot; drafts and reads pass", () => {
  const notice = "[自動投稿です。玉堀の秘書システムによるものです。]";
  for (const client of ["claude", "codex"] as const) {
    const slack = (tool_name: string, tool_input: object) =>
      denyCommandHook(client, JSON.stringify({ tool_name, tool_input }));
    expect(
      slack("mcp__claude_ai_Slack__slack_send_message", { channel_id: "C1", message: "deploy done" })
        ?.hookSpecificOutput.permissionDecision,
    ).toBe("deny");
    // An extra command property in tool_input must not steer a Slack MCP call into shell evaluation.
    expect(
      slack("mcp__slack__slack_send_message", { channel_id: "C1", message: "deploy done", command: "" })
        ?.hookSpecificOutput.permissionDecision,
    ).toBe("deny");
    expect(slack("mcp__slack__slack_send_message", { message: `deploy done\n${notice}\n` })).toBeDefined();
    expect(slack("mcp__slack__slack_schedule_message", { channel_id: "C1" })).toBeDefined();
    expect(slack("mcp__slack__slack_send_message", { message: `deploy done\n\n${notice}` })).toBeUndefined();
    expect(slack("mcp__slack__slack_send_message_draft", { message: "draft" })).toBeUndefined();
    expect(slack("mcp__slack__slack_read_channel", { channel_id: "C1" })).toBeUndefined();
  }

  const copilotSlack = (toolName: string, toolArgs: unknown) =>
    denyCommandHook("copilot", JSON.stringify({ cwd: "/tmp", toolName, toolArgs }));
  expect(copilotSlack("mcp__slack__slack_post_message", JSON.stringify({ text: "deploy done" }))).toMatchObject({
    permissionDecision: "deny",
  });
  expect(copilotSlack("mcp__slack__slack_post_message", { text: `deploy done\n\n${notice}` })).toBeUndefined();
  expect(copilotSlack("mcp__slack__slack_send_message_draft", JSON.stringify({ text: "draft" }))).toBeUndefined();
  expect(copilotSlack("mcp__slack__slack_read_channel", { channel_id: "C1" })).toBeUndefined();

  const codexHooks = JSON.parse(readFileSync(resolve(import.meta.dir, "../codex/hooks.json"), "utf8")) as {
    hooks: { PreToolUse: Array<{ matcher?: string; hooks: Array<{ command: string }> }> };
  };
  const slackEntry = codexHooks.hooks.PreToolUse.find(
    (entry) => entry.matcher && new RegExp(entry.matcher).test("mcp__slack__slack_send_message"),
  );
  expect(slackEntry?.hooks[0]?.command).toContain('deny-command-hook.ts" codex');
});

test("Antigravity PreToolUse denies secret/policy violations, asks on flag-order destructive ops, and delegates normal calls to native permissions", () => {
  const dir = mkdtempSync(join(tmpdir(), "agy-guard-"));
  const outside = mkdtempSync(join(tmpdir(), "agy-outside-"));
  const fakeHome = mkdtempSync(join(tmpdir(), "agy-home-"));
  const origHome = process.env.HOME;
  process.env.HOME = fakeHome;
  try {
    mkdirSync(join(fakeHome, ".ssh"), { recursive: true });
    writeFileSync(join(fakeHome, ".ssh/id_ed25519"), "FAKE_KEY\n");
    writeFileSync(join(dir, "app.ts"), "export const ok = 1;\n");
    writeFileSync(join(dir, ".env.local"), "FAKE_SECRET=1\n");
    writeFileSync(join(outside, "ext.txt"), "outside\n");
    symlinkSync(join(dir, ".env.local"), join(dir, "env-link.txt"));
    symlinkSync(join(dir, ".env.local"), join(dir, "env-link.log"));
    symlinkSync(join(dir, ".env.local"), join(dir, "a:b"));
    symlinkSync(join(outside, "ext.txt"), join(dir, "escape-link.txt"));
    symlinkSync(join(outside, "missing.txt"), join(dir, "dangling-escape.txt"));
    symlinkSync(outside, join(dir, "ext-dir"));
    symlinkSync(join(fakeHome, ".ssh"), join(dir, "ssh-link"));

    const agy = (name: string, args: unknown, workspacePaths: unknown = [dir]) =>
      denyCommandHook("agy", JSON.stringify({ cwd: dir, workspacePaths, toolCall: { id: "t1", name, args } }));

    expect(agy("run_command", { CommandLine: "python3 app.py" })).toMatchObject({ decision: "deny" });
    expect(agy("run_command", { CommandLine: "op item list" })).toMatchObject({ decision: "deny" });
    expect(agy("run_command", { CommandLine: "env op item list" })).toMatchObject({ decision: "deny" });
    expect(agy("run_command", { CommandLine: "command -p cat .env.local" })).toMatchObject({ decision: "deny" });
    expect(agy("run_command", { CommandLine: "command -v op" })).toEqual({ decision: "allow" });
    expect(agy("run_command", { CommandLine: 'env FOO=1 echo "a; python3 x.py"' })).toEqual({ decision: "allow" });
    expect(agy("run_command", { CommandLine: "gh repo delete owner/repo" })).toMatchObject({ decision: "deny" });
    expect(agy("run_command", { CommandLine: "gh -R owner/repo repo delete" })).toMatchObject({ decision: "deny" });
    expect(agy("run_command", { CommandLine: "gh repo -R owner/repo delete --yes" })).toMatchObject({
      decision: "deny",
    });
    expect(agy("run_command", { CommandLine: "gh -- repo delete owner/repo" })).toMatchObject({ decision: "deny" });
    expect(agy("run_command", { CommandLine: "rg SECRET .env.local" })).toMatchObject({ decision: "deny" });
    expect(agy("run_command", { CommandLine: "rg -- -i .env.local" })).toMatchObject({ decision: "deny" });
    expect(agy("run_command", { CommandLine: "grep -- -x ~/.ssh/id_ed25519" })).toMatchObject({ decision: "deny" });
    expect(agy("run_command", { CommandLine: "rg -eSECRET .env.local" })).toMatchObject({ decision: "deny" });
    expect(agy("run_command", { CommandLine: "rg --regexp=SECRET .env.local" })).toMatchObject({ decision: "deny" });
    expect(agy("run_command", { CommandLine: "rg -uu -g .env.local SECRET" })).toMatchObject({ decision: "deny" });
    expect(agy("run_command", { CommandLine: "grep --include=.env.local -rn SECRET ." })).toMatchObject({
      decision: "deny",
    });
    expect(agy("run_command", { CommandLine: "rg . ~/.ssh/id_ed25519" })).toMatchObject({ decision: "deny" });
    expect(agy("run_command", { CommandLine: "head -n 50 env-link.log" })).toMatchObject({ decision: "deny" });
    expect(agy("run_command", { CommandLine: "base64 env-link.txt" })).toMatchObject({ decision: "deny" });
    expect(agy("run_command", { CommandLine: "awk 1 env-link.txt" })).toMatchObject({ decision: "deny" });
    expect(agy("run_command", { CommandLine: "git -C . grep -eSECRET -- .env.local" })).toMatchObject({
      decision: "deny",
    });
    // Searching for the literal pattern ".env" inside regular source stays allowed.
    expect(agy("run_command", { CommandLine: "rg .env app.ts" })).toEqual({ decision: "allow" });
    expect(agy("run_command", { CommandLine: "rg -- .env app.ts" })).toEqual({ decision: "allow" });

    // Flag-order-sensitive destructive commands always pause for confirmation.
    expect(agy("run_command", { CommandLine: "git reset HEAD~1 --hard" })).toEqual({ decision: "ask" });
    expect(agy("run_command", { CommandLine: "env git reset --hard" })).toEqual({ decision: "ask" });
    expect(agy("run_command", { CommandLine: "git -C repo reset --hard HEAD" })).toEqual({ decision: "ask" });
    expect(agy("run_command", { CommandLine: "git clean -fd" })).toEqual({ decision: "ask" });
    expect(agy("run_command", { CommandLine: "git push origin feat --force" })).toEqual({ decision: "ask" });
    expect(agy("run_command", { CommandLine: "git push -4f origin main" })).toEqual({ decision: "ask" });
    expect(agy("run_command", { CommandLine: "git push --delete origin feat" })).toEqual({ decision: "ask" });
    expect(agy("run_command", { CommandLine: "git push origin +feat" })).toEqual({ decision: "ask" });
    expect(agy("run_command", { CommandLine: "git checkout -- src/app.ts" })).toEqual({ decision: "ask" });
    expect(agy("run_command", { CommandLine: "git restore ." })).toEqual({ decision: "ask" });
    expect(agy("run_command", { CommandLine: "git restore --staged app.ts" })).toEqual({ decision: "allow" });
    expect(agy("run_command", { CommandLine: "git worktree remove wt --force" })).toEqual({ decision: "ask" });
    expect(agy("run_command", { CommandLine: "docker --context orbstack volume prune" })).toEqual({ decision: "ask" });
    expect(agy("run_command", { CommandLine: "docker system prune" })).toEqual({ decision: "ask" });
    expect(agy("run_command", { CommandLine: "gh pr ready 27" })).toEqual({ decision: "ask" });
    expect(agy("run_command", { CommandLine: "gh pr -R o/r ready 27" })).toEqual({ decision: "ask" });
    expect(agy("run_command", { CommandLine: "gh -R o/r repo archive" })).toEqual({ decision: "ask" });
    expect(agy("run_command", { CommandLine: "gh api repos/o/r --method=delete" })).toEqual({ decision: "ask" });
    expect(agy("run_command", { CommandLine: "gh api -iX DELETE repos/o/r" })).toEqual({ decision: "ask" });

    expect(agy("run_command", { CommandLine: "cat app.ts" })).toMatchObject({
      decision: "deny",
      reason: expect.stringContaining("read_file"),
    });
    // Allowed commands delegate via `"allow"` (even with BypassSandbox) so Antigravity's
    // own settings.json permission rules and auto mode decide without duplicate prompts.
    expect(agy("run_command", { CommandLine: "uv run app.py", BypassSandbox: false })).toEqual({ decision: "allow" });
    expect(agy("run_command", { CommandLine: "uv run app.py", BypassSandbox: true })).toEqual({ decision: "allow" });
    expect(agy("run_command", { CommandLine: "git reset", BypassSandbox: true })).toEqual({ decision: "allow" });
    expect(agy("run_command", { CommandLine: "rm -rf .agent-msgs/scratch/tmp" })).toEqual({ decision: "allow" });

    expect(agy("read_file", { Path: join(dir, ".env.local") })).toMatchObject({ decision: "deny" });
    expect(agy("read_file", { Path: join(dir, "env-link.txt") })).toMatchObject({ decision: "deny" });
    expect(agy("read_file", { Path: join(dir, "a:b") })).toMatchObject({ decision: "deny" });
    expect(agy("read_file", { Path: "~/.ssh/id_ed25519" })).toMatchObject({ decision: "deny" });
    expect(agy("read_file", { Path: "~/.config/gh/hosts.yml" })).toMatchObject({ decision: "deny" });
    expect(agy("read_file", { Path: "~/.config/gcloud/credentials.db" })).toMatchObject({ decision: "deny" });
    expect(agy("read_file", { Path: join(dir, "ssh-link/id_ed25519") })).toMatchObject({ decision: "deny" });
    expect(agy("read_file", { Path: `${join(dir, "app.ts")}\n` })).toEqual({ decision: "ask" });
    expect(agy("read_file", { Path: join(dir, "dangling-escape.txt") })).toEqual({ decision: "ask" });
    expect(agy("read_file", {})).toEqual({ decision: "ask" });
    expect(agy("view_file", { Path: join(dir, "app.ts"), AbsolutePath: join(dir, ".env.local") })).toMatchObject({
      decision: "deny",
    });
    expect(agy("read_file", { Path: join(dir, "app.ts") })).toEqual({ decision: "allow" });
    expect(agy("view_file", { AbsolutePath: join(dir, "missing-new.ts") })).toEqual({ decision: "allow" });
    expect(agy("read_file", { Path: join(outside, "ext.txt") })).toEqual({ decision: "allow" });
    expect(agy("read_file", { Path: join(dir, "escape-link.txt") })).toEqual({ decision: "allow" });
    expect(agy("read_file", { Path: join(dir, "ext-dir/missing-sub/file.txt") })).toEqual({ decision: "allow" });

    const notice = "[自動投稿です。玉堀の秘書システムによるものです。]";
    expect(agy("mcp_slack_slack_send_message", { message: "hi" })).toMatchObject({ decision: "deny" });
    expect(agy("mcp_slack_slack_send_message", { message: `hi\n${notice}` })).toEqual({ decision: "allow" });
    expect(agy("mcp_slack_slack_read_channel", { channel_id: "C1" })).toEqual({ decision: "allow" });
    expect(
      agy("call_mcp_tool", { ServerName: "slack", ToolName: "slack_post_message", Arguments: { text: "hi" } }),
    ).toMatchObject({ decision: "deny" });
    expect(
      agy("call_mcp_tool", {
        ServerName: "slack",
        ToolName: "slack_post_message",
        Arguments: { text: `hi\n${notice}` },
      }),
    ).toEqual({ decision: "allow" });

    expect(() => denyCommandHook("agy", '{"toolCall":{}}')).toThrow();
    expect(() => agy("run_command", { CommandLine: 123 })).toThrow();
    expect(() => agy("run_command", "not-an-object")).toThrow();

    // CF-2: directory symlink + .. traversal cannot bypass .env or restricted-$HOME guards.
    mkdirSync(join(dir, "nested/deep"), { recursive: true });
    mkdirSync(join(dir, "nested/sub"), { recursive: true });
    symlinkSync(join(dir, "nested/deep"), join(dir, "hop"));
    symlinkSync(join(dir, ".env.local"), join(dir, "nested/sub/cfg"));
    expect(agy("run_command", { CommandLine: "rg . hop/../sub/cfg" })).toMatchObject({ decision: "deny" });
    expect(agy("read_file", { Path: `${dir}/hop/../sub/cfg` })).toMatchObject({ decision: "deny" });
    expect(agy("read_file", { Path: `${dir}/missing/../ssh-link/id_ed25519` })).toMatchObject({
      decision: "deny",
    });
  } finally {
    if (origHome === undefined) delete process.env.HOME;
    else process.env.HOME = origHome;
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("Claude and Codex shell hooks share .env, restricted-$HOME, symlink, and wrapper guards while allowing .env search patterns", () => {
  const dir = mkdtempSync(join(tmpdir(), "shared-secret-"));
  const fakeHome = mkdtempSync(join(tmpdir(), "shared-home-"));
  const origHome = process.env.HOME;
  process.env.HOME = fakeHome;
  try {
    mkdirSync(join(fakeHome, ".ssh"), { recursive: true });
    mkdirSync(join(fakeHome, ".config/gh"), { recursive: true });
    writeFileSync(join(fakeHome, ".ssh/id_ed25519"), "FAKE_KEY\n");
    writeFileSync(join(fakeHome, ".config/gh/hosts.yml"), "FAKE_GH\n");
    writeFileSync(join(dir, "app.ts"), "export const ok = 1;\n");
    writeFileSync(join(dir, ".env.production"), "FAKE_SECRET=1\n");
    symlinkSync(join(dir, ".env.production"), join(dir, "prod-link.log"));
    symlinkSync(join(fakeHome, ".ssh/id_ed25519"), join(dir, "key-link.log"));

    const decision = (client: "claude" | "codex", command: string) =>
      denyCommandHook(client, JSON.stringify({ cwd: dir, tool_input: { command } }))?.hookSpecificOutput
        .permissionDecision;

    const denied = [
      "rg SECRET .env.production",
      "rg -- -i .env.production",
      "rg -uug .env.production SECRET .",
      "rg -uug.env.production SECRET .",
      "grep -if .env.production app.ts",
      "grep --include=.env.production -rn SECRET .",
      "base64 --input=.env.production",
      "head -n 20 prod-link.log",
      "head -n 20 key-link.log",
      "rg . ~/.ssh/id_ed25519",
      'rg . "$HOME/.ssh/id_ed25519"',
      'git grep --no-index . "${HOME}/.config/gh/hosts.yml"',
      "awk 1 ~/.s?h/id_ed25519",
      "awk 1 ~/.config/gh/hosts.yml",
      "cd ~/.config/gh && awk 1 hosts.yml",
      "env -C ~/.config/gh awk 1 hosts.yml",
      "git -C ~/.ssh diff --no-index /dev/null id_ed25519",
      "git -C . grep SECRET -- .env.production",
      "env op item list",
      "env a-b=1 op item list",
      'env -S "op item list"',
      "nice -n 10 -- op item list",
      "nice --adjustment 10 op item list",
      "timeout 5 python3 app.py",
    ];
    for (const client of ["claude", "codex"] as const) {
      for (const cmd of denied) expect(decision(client, cmd)).toBe("deny");
      // Literal ".env" pattern and wrapped commands with explicit stdin/pipe/redirect stay allowed.
      expect(decision(client, "rg .env app.ts")).toBeUndefined();
      expect(decision(client, "rg -- .env app.ts")).toBeUndefined();
      expect(decision(client, 'timeout 120 codex exec -s read-only "review" </dev/null')).toBeUndefined();
      expect(decision(client, "printf x | env -u CLAUDECODE claude -p")).toBeUndefined();
      expect(decision(client, "env FOO=1 cat >/tmp/out.txt")).toBeUndefined();
    }
    // Repo deletion is denied in Claude (matching permissions.deny) and left to user policy in Codex.
    expect(decision("claude", "gh -R owner/repo repo delete")).toBe("deny");
    expect(decision("codex", "gh -R owner/repo repo delete")).toBeUndefined();
  } finally {
    if (origHome === undefined) delete process.env.HOME;
    else process.env.HOME = origHome;
    rmSync(dir, { recursive: true, force: true });
    rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("Antigravity PreToolUse reuses workspace Claude/Codex rules and auto-approves workspace-local scripts safely", () => {
  const dir = mkdtempSync(join(tmpdir(), "agy-ws-"));
  const outside = mkdtempSync(join(tmpdir(), "agy-ws-out-"));
  const fakeHome = mkdtempSync(join(tmpdir(), "agy-ws-home-"));
  const origHome = process.env.HOME;
  process.env.HOME = fakeHome;
  try {
    mkdirSync(join(dir, ".claude"), { recursive: true });
    mkdirSync(join(dir, ".codex/rules"), { recursive: true });
    mkdirSync(join(dir, "scripts"), { recursive: true });
    mkdirSync(join(dir, "vendor/bin"), { recursive: true });
    mkdirSync(join(dir, "packages/web"), { recursive: true });
    mkdirSync(join(fakeHome, ".claude"), { recursive: true });

    writeFileSync(join(dir, "scripts/check.sh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    writeFileSync(join(dir, "vendor/bin/phpunit"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    writeFileSync(join(outside, "ext.sh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    symlinkSync(join(outside, "ext.sh"), join(dir, "scripts/escape.sh"));

    writeFileSync(
      join(dir, ".claude/settings.json"),
      JSON.stringify({
        permissions: {
          allow: [
            "Bash(proj-tool check *)",
            "Bash(legacy-cli run:*)",
            "Bash(glob-cli run*)",
            "Bash(*)",
            "Bash(git push *)",
          ],
          ask: ["Bash(proj-tool deploy *)"],
          deny: ["Bash(proj-tool drop-db *)"],
        },
      }),
    );
    writeFileSync(
      join(fakeHome, ".claude/settings.local.json"),
      JSON.stringify({
        permissions: {
          allow: ["Bash(my-local-helper *)"],
        },
      }),
    );
    writeFileSync(
      join(dir, ".codex/rules/project.rules"),
      [
        "# Workspace Codex rules",
        'prefix_rule(pattern=["codex-runner", ["test", "lint"]], decision="allow")',
        'prefix_rule(pattern=["codex-runner", "release"], decision="prompt")',
        'prefix_rule(pattern=["codex-runner", "destroy"], decision="forbidden")',
      ].join("\n"),
    );

    const agy = (CommandLine: string) =>
      denyCommandHook(
        "agy",
        JSON.stringify({
          cwd: dir,
          workspacePaths: [dir],
          toolCall: { id: "t2", name: "run_command", args: { CommandLine } },
        }),
      );

    // Existing Claude workspace & ~/.claude/settings.local.json rules
    expect(agy("proj-tool check --fast")).toEqual({ decision: "auto_approve" });
    expect(agy("proj-tool check")).toEqual({ decision: "auto_approve" });
    expect(agy("legacy-cli run --unit")).toEqual({ decision: "auto_approve" });
    expect(agy("legacy-cli run:other")).toEqual({ decision: "allow" });
    expect(agy("glob-cli run:unit")).toEqual({ decision: "auto_approve" });
    expect(agy("my-local-helper status")).toEqual({ decision: "auto_approve" });
    expect(agy("proj-tool deploy prod")).toEqual({ decision: "ask" });
    expect(agy("proj-tool drop-db prod")).toMatchObject({ decision: "deny" });

    // Existing Codex .codex/rules/*.rules
    expect(agy("codex-runner test --all")).toEqual({ decision: "auto_approve" });
    expect(agy("codex-runner release 1.0.0")).toEqual({ decision: "ask" });
    expect(agy("codex-runner destroy")).toMatchObject({ decision: "deny" });

    // Workspace-defined scripts & compound chains with standard runners
    expect(agy("./scripts/check.sh --ci")).toEqual({ decision: "auto_approve" });
    expect(agy("scripts/check.sh")).toEqual({ decision: "auto_approve" });
    expect(agy("vendor/bin/phpunit tests/Unit")).toEqual({ decision: "auto_approve" });
    expect(agy("bash ./scripts/check.sh")).toEqual({ decision: "auto_approve" });
    expect(agy("cd packages/web && pnpm test && ../../scripts/check.sh")).toEqual({ decision: "auto_approve" });
    expect(agy("./scripts/check.sh 2>&1 >/dev/null")).toEqual({ decision: "auto_approve" });

    // Refused / non-auto-approved boundaries
    expect(agy("unlisted-random-binary --flag")).toEqual({ decision: "allow" }); // Bash(*) ignored
    expect(agy("./scripts/escape.sh")).toEqual({ decision: "allow" }); // symlink escaping workspace
    expect(agy("bash -c './scripts/check.sh'")).toEqual({ decision: "allow" });
    expect(agy("./scripts/check.sh $(whoami)")).toEqual({ decision: "allow" });
    expect(agy("./scripts/check.sh > /tmp/out.txt")).toEqual({ decision: "allow" });
    expect(agy("./scripts/check.sh && unlisted-random-binary")).toEqual({ decision: "allow" });
    expect(agy("git push origin main")).toEqual({ decision: "ask" }); // global ask beats workspace Bash(git push *)
    expect(agy("git -C packages/web push origin main")).toEqual({ decision: "ask" });
    expect(agy("pnpm --filter web publish")).toEqual({ decision: "ask" });
    expect(agy("npm publish")).toEqual({ decision: "ask" });
    expect(agy("cargo publish")).toEqual({ decision: "ask" });
    expect(agy("npm i -g typescript")).toMatchObject({ decision: "deny" });
  } finally {
    if (origHome === undefined) delete process.env.HOME;
    else process.env.HOME = origHome;
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
    rmSync(fakeHome, { recursive: true, force: true });
  }
});
