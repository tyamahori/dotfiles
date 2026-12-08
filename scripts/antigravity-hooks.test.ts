import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repoRoot = resolve(import.meta.dir, "..");
const hooksDir = join(repoRoot, "antigravity/hooks");
let scratch: string | undefined;

afterEach(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  scratch = undefined;
});

function sandboxHome() {
  scratch = mkdtempSync(join(tmpdir(), "agy-hooks-"));
  const home = join(scratch, "home");
  const cache = join(scratch, "cache");
  mkdirSync(home, { recursive: true });
  mkdirSync(cache, { recursive: true });
  symlinkSync(repoRoot, join(home, "dotfiles"));
  return { root: scratch, home, cache };
}

function runHook(script: string, payload: unknown, env: Record<string, string>) {
  const r = Bun.spawnSync(["/bin/bash", join(hooksDir, script)], {
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...env },
    stdin: Buffer.from(JSON.stringify(payload)),
  });
  expect(r.exitCode).toBe(0);
  return JSON.parse(r.stdout.toString()) as Record<string, unknown>;
}

test("Antigravity SessionStart injects AGENTS.local.md and stays empty when nothing applies", () => {
  const { root, home, cache } = sandboxHome();
  const cleanHome = join(root, "clean-home");
  const cleanRepo = join(cleanHome, "dotfiles");
  mkdirSync(join(cleanRepo, "scripts"), { recursive: true });
  symlinkSync(join(repoRoot, "scripts/jbcontext-clobber-check"), join(cleanRepo, "scripts/jbcontext-clobber-check"));
  symlinkSync(join(repoRoot, "scripts/agents-local-context"), join(cleanRepo, "scripts/agents-local-context"));

  const project = join(root, "project");
  mkdirSync(project);
  Bun.spawnSync(["git", "-C", project, "init", "-q"]);
  const env = { HOME: cleanHome, XDG_CACHE_HOME: cache };

  expect(runHook("session-start.sh", { cwd: project, workspacePaths: [project] }, env)).toEqual({});

  writeFileSync(join(project, "AGENTS.local.md"), "Prefer local test runner.\n");
  const injected = runHook("session-start.sh", { cwd: project, workspacePaths: [project] }, { ...env, HOME: home });
  const steps = injected.injectSteps as { systemMessage: { systemMessage: string } }[];
  expect(steps[0].systemMessage.systemMessage).toContain("Prefer local test runner.");
});

test("Antigravity edit and lint hooks keep workspace bounds and report lint issues immediately", () => {
  const { root, home, cache } = sandboxHome();
  const work = join(root, "work");
  const outside = join(root, "outside");
  mkdirSync(work);
  mkdirSync(outside);
  writeFileSync(join(outside, "note.md"), "outside\n");
  symlinkSync(join(outside, "note.md"), join(work, "escape.md"));
  const env = { HOME: home, XDG_CACHE_HOME: cache };

  const preIn = runHook(
    "japanese-prose-edit.sh",
    {
      hookEventName: "PreToolUse",
      conversationId: "conv-edit-1",
      cwd: work,
      workspacePaths: [work],
      toolCall: { name: "write_file", args: { Path: join(work, "doc.md") } },
    },
    env,
  );
  expect(preIn).toEqual({ decision: "allow" });

  const preOut = runHook(
    "japanese-prose-edit.sh",
    {
      hookEventName: "PreToolUse",
      conversationId: "conv-edit-1",
      cwd: work,
      workspacePaths: [work],
      toolCall: { name: "edit_file", args: { Path: join(outside, "note.md") } },
    },
    env,
  );
  expect(preOut).toEqual({ decision: "ask" });

  const preEscape = runHook(
    "japanese-prose-edit.sh",
    {
      hookEventName: "PreToolUse",
      conversationId: "conv-edit-1",
      cwd: work,
      workspacePaths: [work],
      toolCall: { name: "edit_file", args: { Path: join(work, "escape.md") } },
    },
    env,
  );
  expect(preEscape).toEqual({ decision: "ask" });

  const preNewline = runHook(
    "japanese-prose-edit.sh",
    {
      hookEventName: "PreToolUse",
      conversationId: "conv-edit-1",
      cwd: work,
      workspacePaths: [work],
      toolCall: { name: "write_file", args: { Path: `${join(work, "doc.md")}\n` } },
    },
    env,
  );
  expect(preNewline).toEqual({ decision: "ask" });

  const preEnv = runHook(
    "japanese-prose-edit.sh",
    {
      hookEventName: "PreToolUse",
      conversationId: "conv-edit-1",
      cwd: work,
      workspacePaths: [work],
      toolCall: { name: "write_file", args: { Path: join(work, ".env") } },
    },
    env,
  );
  expect(preEnv).toEqual({ decision: "ask" });

  const badJson = join(work, "broken.json");
  writeFileSync(badJson, "{bad\n");
  const linted = runHook(
    "lint-edit.sh",
    {
      hookEventName: "PostToolUse",
      cwd: work,
      toolCall: { name: "write_file", args: { Path: badJson } },
    },
    env,
  );
  expect(String(linted.overwriteResult)).toContain("jq found issues");

  const failedEdit = runHook(
    "lint-edit.sh",
    {
      hookEventName: "PostToolUse",
      cwd: work,
      error: "target not found",
      toolCall: { name: "edit_file", args: { Path: badJson } },
    },
    env,
  );
  expect(failedEdit).toEqual({});
});

test("Antigravity prose Stop hook translates findings into continue on NO_TOOL_CALL only", () => {
  const { root, home, cache } = sandboxHome();
  const fakeHome = join(root, "fake-home");
  const fakeRepo = join(fakeHome, "dotfiles/scripts");
  mkdirSync(fakeRepo, { recursive: true });
  writeFileSync(
    join(fakeRepo, "japanese-prose-hook-stop"),
    '#!/bin/bash\nprintf \'{"decision":"block","reason":"prose finding"}\\n\'\n',
  );
  chmodSync(join(fakeRepo, "japanese-prose-hook-stop"), 0o755);
  const env = { HOME: fakeHome, XDG_CACHE_HOME: cache };

  expect(
    runHook(
      "japanese-prose-stop.sh",
      { conversationId: "conv-stop-1", cwd: home, terminationReason: "USER_CANCELED" },
      env,
    ),
  ).toEqual({ decision: "stop" });

  expect(
    runHook(
      "japanese-prose-stop.sh",
      { conversationId: "conv-stop-1", cwd: home, terminationReason: "NO_TOOL_CALL", fullyIdle: false },
      env,
    ),
  ).toEqual({ decision: "stop" });

  expect(
    runHook(
      "japanese-prose-stop.sh",
      { conversationId: "conv-stop-".repeat(8000), cwd: home, terminationReason: "NO_TOOL_CALL" },
      env,
    ),
  ).toEqual({ decision: "continue", reason: "prose finding" });
});

test("scripts/link wires the Antigravity plugin, Codex skill disables, Grok dedup, and curated Sheprd profiles", () => {
  const { root } = sandboxHome();
  const home = join(root, "link-home");
  const bin = join(root, "bin");
  mkdirSync(join(home, ".grok"), { recursive: true });
  mkdirSync(join(home, ".config/agent-launcher/agents/omp-reflect"), { recursive: true });
  mkdirSync(join(home, ".config/agent-launcher/agents/custom-user"), { recursive: true });
  mkdirSync(bin, { recursive: true });

  // Simulate an older generated non-dispatch profile and a user-authored one.
  writeFileSync(
    join(home, ".config/agent-launcher/agents/omp-reflect/prompt.md"),
    "review: replace\n<!-- generated by dotfiles/scripts/link from agents/skills -->\nold\n",
  );
  writeFileSync(join(home, ".config/agent-launcher/agents/custom-user/prompt.md"), "handwritten\n");
  symlinkSync(join(repoRoot, "agents/global-instructions.md"), join(home, ".grok/AGENTS.md"));

  // Run under Linux uname so macOS launchctl is never touched in the test.
  writeFileSync(join(bin, "uname"), "#!/bin/sh\necho Linux\n", { mode: 0o755 });
  writeFileSync(join(bin, "git"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });

  const r = Bun.spawnSync(["/bin/bash", join(repoRoot, "scripts/link")], {
    env: { HOME: home, PATH: `${bin}:/opt/homebrew/bin:/usr/bin:/bin` },
  });
  expect(r.exitCode).toBe(0);

  expect(readlinkSync(join(home, ".gemini/config/plugins/dotfiles"))).toBe(
    join(repoRoot, "antigravity/plugins/dotfiles"),
  );
  expect(existsSync(join(home, ".grok/AGENTS.md"))).toBe(false);

  const codexUser = readFileSync(join(home, ".codex/config.toml"), "utf8");
  for (const disabled of ["terminal-browser", "freee-api-skill", "mcp-builder"]) {
    expect(codexUser).toContain(`~/.agents/skills/${disabled}/SKILL.md`);
  }

  const profiles = readdirSync(join(home, ".config/agent-launcher/agents"));
  expect(profiles).toContain("github-pr-review");
  expect(profiles).toContain("test-design");
  expect(profiles).toContain("custom-user");
  expect(profiles).not.toContain("omp-reflect");
  expect(profiles.length).toBeLessThanOrEqual(32);
});
