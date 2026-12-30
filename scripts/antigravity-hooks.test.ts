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
  statSync,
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

  const preShadow = runHook(
    "japanese-prose-edit.sh",
    {
      hookEventName: "PreToolUse",
      conversationId: "conv-edit-1",
      cwd: work,
      workspacePaths: [work],
      toolCall: {
        name: "replace_file_content",
        args: { Path: join(work, "doc.md"), TargetFile: join(outside, "note.md") },
      },
    },
    env,
  );
  expect(preShadow).toEqual({ decision: "ask" });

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

  // CF-1: relative ./ inside workspace is allowed, while any /./ or /../ segment asks.
  expect(
    runHook(
      "japanese-prose-edit.sh",
      {
        hookEventName: "PreToolUse",
        conversationId: "conv-edit-1",
        cwd: work,
        workspacePaths: [work],
        toolCall: { name: "write_file", args: { Path: "./doc.md" } },
      },
      env,
    ),
  ).toEqual({ decision: "allow" });

  for (const dotTrick of [
    `${work}/.env/.`,
    `${work}/missing/../.env`,
    `${work}/missing/../escape.md`,
    `${work}/missing/../../outside/note.md`,
    "../outside/note.md",
  ]) {
    expect(
      runHook(
        "japanese-prose-edit.sh",
        {
          hookEventName: "PreToolUse",
          conversationId: "conv-edit-1",
          cwd: work,
          workspacePaths: [work],
          toolCall: { name: "write_file", args: { Path: dotTrick } },
        },
        env,
      ),
    ).toEqual({ decision: "ask" });
  }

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
  // The link fixture runs in the real checkout; never update its catalog.
  writeFileSync(join(bin, "bun"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });

  const r = Bun.spawnSync(["/bin/bash", join(repoRoot, "scripts/link")], {
    env: { HOME: home, PATH: `${bin}:${process.env.PATH ?? "/opt/homebrew/bin:/usr/bin:/bin"}` },
  });
  expect(r.exitCode).toBe(0);

  expect(readlinkSync(join(home, ".gemini/config/plugins/dotfiles"))).toBe(
    join(repoRoot, "antigravity/plugins/dotfiles"),
  );
  expect(readlinkSync(join(home, ".gemini/config/skills.json"))).toBe(join(repoRoot, "antigravity/skills.json"));
  expect(existsSync(join(home, ".grok/AGENTS.md"))).toBe(false);

  const settingsPath = join(home, ".gemini/antigravity-cli/settings.json");
  expect(statSync(settingsPath).mode & 0o777).toBe(0o600);
  const settingsRaw = readFileSync(settingsPath, "utf8");
  expect(settingsRaw).not.toContain("@HOME@");
  expect(settingsRaw).not.toContain("@REPO_ROOT@");
  const settings = JSON.parse(settingsRaw) as {
    $schema: string;
    agentMode: string;
    enableTerminalSandbox: boolean;
    notifications: boolean;
    permissions: { allow: string[]; ask: string[]; deny: string[] };
    toolPermission: string;
    usageIndicators: string[];
  };
  expect(settings.$schema).toBe("https://antigravity.google/schemas/v1/settings.json");
  expect(settings.agentMode).toBe("auto");
  expect(settings.enableTerminalSandbox).toBe(true);
  expect(settings.notifications).toBe(true);
  expect(settings.toolPermission).toBe("proceed-in-sandbox");
  expect(settings.usageIndicators).toEqual(["context", "quota", "reset"]);
  const rulePattern = /^(command|read_file|write_file|read_url|execute_url|mcp|unsandboxed)\(.*\)$/;
  for (const rule of [...settings.permissions.allow, ...settings.permissions.ask, ...settings.permissions.deny]) {
    expect(rule).toMatch(rulePattern);
  }
  expect(settings.permissions.allow).not.toContain("write_file(*)");
  expect(settings.permissions.allow).toContain("command(git commit)");
  expect(settings.permissions.allow).toContain("command(gh pr)");
  expect(settings.permissions.allow).toContain("command(uv run)");
  expect(settings.permissions.allow).toContain("command(uv sync)");
  expect(settings.permissions.allow).toContain("command(pnpm)");
  expect(settings.permissions.allow).toContain("command(npm)");
  expect(settings.permissions.allow).toContain("command(composer)");
  expect(settings.permissions.allow).toContain("command(cargo)");
  expect(settings.permissions.allow).toContain("command(pytest)");
  expect(settings.permissions.allow).toContain("command(oxlint)");
  expect(settings.permissions.allow).toContain("read_file(/nix)");
  expect(settings.permissions.allow).toContain(`read_file(${home}/.local/state/nix/profiles/dotfiles)`);
  expect(settings.permissions.allow).not.toContain("command(git push)");
  expect(settings.permissions.ask).toContain("command(git push)");
  expect(settings.permissions.ask).toContain("command(npm publish)");
  expect(settings.permissions.ask).toContain("command(pnpm publish)");
  expect(settings.permissions.ask).toContain("command(cargo publish)");
  expect(settings.permissions.ask).toContain("command(gh pr ready)");
  expect(settings.permissions.ask).toContain("command(git reset --hard)");
  expect(settings.permissions.deny).toContain("command(gh repo delete)");
  expect(settings.permissions.deny).toContain(`read_file(${home}/.ssh)`);
  expect(settings.permissions.deny).toContain(`read_file(${home}/.config/gh)`);

  const codexConfigPath = join(home, ".codex/config.toml");
  expect(statSync(codexConfigPath).mode & 0o777).toBe(0o600);
  const codexUser = readFileSync(codexConfigPath, "utf8");
  for (const disabled of [
    "terminal-browser",
    "freee-api-skill",
    "claude-api",
    "mcp-builder",
    "ads",
    "owasp-top-10-testing",
    "omp-reflect",
  ]) {
    expect(codexUser).toContain(`~/.agents/skills/${disabled}/SKILL.md`);
  }
  // Interleaved Codex-written tables survive a rerun without range-deletion loss.
  writeFileSync(codexConfigPath, `${codexUser}\n[projects."/tmp/work"]\ntrust_level = "trusted"\n`);
  const r2 = Bun.spawnSync(["/bin/bash", join(repoRoot, "scripts/link")], {
    env: { HOME: home, PATH: `${bin}:${process.env.PATH ?? "/opt/homebrew/bin:/usr/bin:/bin"}` },
  });
  expect(r2.exitCode).toBe(0);
  expect(readFileSync(codexConfigPath, "utf8")).toContain('[projects."/tmp/work"]\ntrust_level = "trusted"');
  // Host-restricted authored skills stay in ~/.agents/skills for OMP/Codex but out of unrelated host dirs.
  expect(existsSync(join(home, ".agents/skills/omp-reflect/SKILL.md"))).toBe(true);
  expect(existsSync(join(home, ".claude/skills/omp-reflect"))).toBe(false);
  expect(existsSync(join(home, ".codex/skills/omp-reflect"))).toBe(false);
  expect(existsSync(join(home, ".copilot/skills/omp-reflect"))).toBe(false);
  expect(existsSync(join(home, ".codex/skills/codex-insights/SKILL.md"))).toBe(true);
  expect(existsSync(join(home, ".claude/skills/codex-insights"))).toBe(false);
  expect(existsSync(join(home, ".copilot/skills/codex-insights"))).toBe(false);

  const profiles = readdirSync(join(home, ".config/agent-launcher/agents"));
  expect(profiles).toContain("github-pr-review");
  expect(profiles).toContain("test-design");
  expect(profiles).toContain("custom-user");
  expect(profiles).not.toContain("omp-reflect");
  expect(profiles.length).toBeLessThanOrEqual(32);
}, 15_000);

test("sync-antigravity-settings preserves user settings, converges removed or moved rules, and leaves malformed JSON untouched", () => {
  const { root } = sandboxHome();
  const home = join(root, "sync-home");
  const settingsDir = join(home, ".gemini/antigravity-cli");
  const settingsPath = join(settingsDir, "settings.json");
  const templatePath = join(root, "permissions.json");
  mkdirSync(settingsDir, { recursive: true });

  writeFileSync(
    settingsPath,
    JSON.stringify({
      colorScheme: "tokyo night",
      model: "Gemini 4",
      trustedWorkspaces: ["/tmp/my-project"],
      permissions: {
        allow: ["command(my-custom-tool)"],
        ask: ["command(my-custom-ask)"],
        deny: ["read_file(/tmp/secret)"],
      },
    }),
    { mode: 0o644 },
  );
  writeFileSync(
    templatePath,
    JSON.stringify({
      permissions: {
        allow: ["command(git status)", "command(temp-rule)", "read_file(@HOME@/.bun)"],
        ask: ["command(gh pr ready)"],
        deny: ["read_file(@HOME@/.ssh)"],
      },
    }),
  );

  const runSync = () =>
    Bun.spawnSync(["/bin/bash", join(repoRoot, "scripts/sync-antigravity-settings"), templatePath, settingsPath], {
      env: { HOME: home, PATH: process.env.PATH ?? "/opt/homebrew/bin:/usr/bin:/bin" },
    });

  expect(runSync().exitCode).toBe(0);
  expect(statSync(settingsPath).mode & 0o777).toBe(0o600);
  const first = JSON.parse(readFileSync(settingsPath, "utf8")) as {
    colorScheme: string;
    model: string;
    trustedWorkspaces: string[];
    permissions: { allow: string[]; ask: string[]; deny: string[] };
  };
  expect(first.colorScheme).toBe("tokyo night");
  expect(first.model).toBe("Gemini 4");
  expect(first.trustedWorkspaces).toEqual(["/tmp/my-project"]);
  expect(first.permissions.allow).toEqual([
    "command(git status)",
    "command(my-custom-tool)",
    "command(temp-rule)",
    `read_file(${home}/.bun)`,
  ]);
  expect(first.permissions.ask).toEqual(["command(gh pr ready)", "command(my-custom-ask)"]);
  expect(first.permissions.deny).toEqual([`read_file(${home}/.ssh)`, "read_file(/tmp/secret)"].sort());

  // Move temp-rule from allow to ask and drop git status: rerun converges without losing user rules.
  writeFileSync(
    templatePath,
    JSON.stringify({
      permissions: {
        allow: ["read_file(@HOME@/.bun)"],
        ask: ["command(gh pr ready)", "command(temp-rule)"],
        deny: ["read_file(@HOME@/.ssh)"],
      },
    }),
  );
  expect(runSync().exitCode).toBe(0);
  const second = JSON.parse(readFileSync(settingsPath, "utf8")) as typeof first;
  expect(second.permissions.allow).toEqual(["command(my-custom-tool)", `read_file(${home}/.bun)`]);
  expect(second.permissions.ask).toEqual(["command(gh pr ready)", "command(my-custom-ask)", "command(temp-rule)"]);

  // Malformed settings.json is refused and left byte-identical.
  writeFileSync(settingsPath, "{not-valid-json\n");
  const failed = runSync();
  expect(failed.exitCode).toBe(1);
  expect(readFileSync(settingsPath, "utf8")).toBe("{not-valid-json\n");
});

test("sync-antigravity-settings syncs and converges top-level agentMode, rejects invalid modes, and refuses symlinks", () => {
  const { root } = sandboxHome();
  const home = join(root, "mode-home");
  const settingsDir = join(home, ".gemini/antigravity-cli");
  const settingsPath = join(settingsDir, "settings.json");
  const statePath = join(settingsDir, ".dotfiles-managed-permissions.json");
  const templatePath = join(root, "permissions.json");
  mkdirSync(settingsDir, { recursive: true });

  // Existing default mode ("") that prompts on every edit, plus legacy state file without settings.
  writeFileSync(
    settingsPath,
    JSON.stringify({
      agentMode: "",
      colorScheme: "tokyo night",
      permissions: { allow: ["command(my-custom-tool)"], ask: [], deny: [] },
    }),
  );
  writeFileSync(statePath, JSON.stringify({ allow: [], ask: [], deny: [] }));
  writeFileSync(
    templatePath,
    JSON.stringify({
      agentMode: "auto",
      showTips: false,
      permissions: { allow: ["command(git status)"], ask: [], deny: [] },
    }),
  );

  const runSync = () =>
    Bun.spawnSync(["/bin/bash", join(repoRoot, "scripts/sync-antigravity-settings"), templatePath, settingsPath], {
      env: { HOME: home, PATH: process.env.PATH ?? "/opt/homebrew/bin:/usr/bin:/bin" },
    });

  expect(runSync().exitCode).toBe(0);
  const first = JSON.parse(readFileSync(settingsPath, "utf8")) as {
    agentMode?: string;
    colorScheme?: string;
    showTips?: boolean;
    permissions: { allow: string[] };
  };
  expect(first.agentMode).toBe("auto");
  expect(first.showTips).toBe(false);
  expect(first.colorScheme).toBe("tokyo night");
  expect(first.permissions.allow).toEqual(["command(git status)", "command(my-custom-tool)"]);

  // User later toggles showTips to true while template drops both agentMode and showTips:
  // unchanged managed agentMode is removed, user-changed showTips stays.
  writeFileSync(settingsPath, JSON.stringify({ ...first, showTips: true }));
  writeFileSync(
    templatePath,
    JSON.stringify({
      permissions: { allow: ["command(git status)"], ask: [], deny: [] },
    }),
  );
  expect(runSync().exitCode).toBe(0);
  const converged = JSON.parse(readFileSync(settingsPath, "utf8")) as typeof first;
  expect("agentMode" in converged).toBe(false);
  expect(converged.showTips).toBe(true);
  expect(converged.colorScheme).toBe("tokyo night");

  // Invalid agentMode in template is rejected before touching settings.json.
  const beforeInvalid = readFileSync(settingsPath, "utf8");
  writeFileSync(
    templatePath,
    JSON.stringify({
      agentMode: "turbo",
      permissions: { allow: [], ask: [], deny: [] },
    }),
  );
  expect(runSync().exitCode).toBe(1);
  expect(readFileSync(settingsPath, "utf8")).toBe(beforeInvalid);

  // Symlinked settings.json is refused without touching its target.
  writeFileSync(
    templatePath,
    JSON.stringify({
      agentMode: "auto",
      permissions: { allow: [], ask: [], deny: [] },
    }),
  );
  const targetFile = join(root, "victim.json");
  writeFileSync(targetFile, '{"untouched":true}\n');
  rmSync(settingsPath);
  symlinkSync(targetFile, settingsPath);
  expect(runSync().exitCode).toBe(1);
  expect(readFileSync(targetFile, "utf8")).toBe('{"untouched":true}\n');
});

test("sync-antigravity-settings imports clean ~/.claude/settings.local.json rules and converges removals", () => {
  const { root } = sandboxHome();
  const home = join(root, "claude-local-home");
  const settingsDir = join(home, ".gemini/antigravity-cli");
  const claudeDir = join(home, ".claude");
  const settingsPath = join(settingsDir, "settings.json");
  const claudeLocalPath = join(claudeDir, "settings.local.json");
  const templatePath = join(root, "permissions.json");
  mkdirSync(settingsDir, { recursive: true });
  mkdirSync(claudeDir, { recursive: true });

  writeFileSync(
    templatePath,
    JSON.stringify({
      agentMode: "auto",
      permissions: {
        allow: ["command(git status)"],
        ask: ["command(git push)"],
        deny: ["command(sudo)"],
      },
    }),
  );
  writeFileSync(
    claudeLocalPath,
    JSON.stringify({
      permissions: {
        allow: [
          "Bash(my-proj-cli test *)",
          "Bash(artisan migrate:status:*)",
          "Bash(*)",
          "Bash(sudo *)",
          "Bash(git push *)",
          "Bash(foo *--bar*)",
          "WebFetch(domain:docs.example.com)",
        ],
        ask: ["Bash(my-proj-cli deploy *)"],
        deny: ["Bash(my-proj-cli nuke *)"],
      },
    }),
  );

  const runSync = () =>
    Bun.spawnSync(["/bin/bash", join(repoRoot, "scripts/sync-antigravity-settings"), templatePath, settingsPath], {
      env: { HOME: home, PATH: process.env.PATH ?? "/opt/homebrew/bin:/usr/bin:/bin" },
    });

  expect(runSync().exitCode).toBe(0);
  const synced = JSON.parse(readFileSync(settingsPath, "utf8")) as {
    permissions: { allow: string[]; ask: string[]; deny: string[] };
  };
  expect(synced.permissions.allow).toContain("command(my-proj-cli test)");
  expect(synced.permissions.allow).toContain("command(artisan migrate:status)");
  expect(synced.permissions.allow).toContain("read_url(docs.example.com)");
  expect(synced.permissions.allow).not.toContain("command(*)");
  expect(synced.permissions.allow).not.toContain("command(sudo)");
  expect(synced.permissions.allow).not.toContain("command(git push)");
  expect(synced.permissions.ask).toContain("command(my-proj-cli deploy)");
  expect(synced.permissions.deny).toContain("command(my-proj-cli nuke)");

  // Removing a rule from ~/.claude/settings.local.json converges on rerun.
  writeFileSync(claudeLocalPath, JSON.stringify({ permissions: { allow: [] } }));
  expect(runSync().exitCode).toBe(0);
  const after = JSON.parse(readFileSync(settingsPath, "utf8")) as typeof synced;
  expect(after.permissions.allow).toEqual(["command(git status)"]);
  expect(after.permissions.ask).toEqual(["command(git push)"]);
  expect(after.permissions.deny).toEqual(["command(sudo)"]);
});

test("Antigravity hook path bootstrap finds user toolchains from bare GUI PATH without overriding prepended or hermetic PATHs", () => {
  const { root, home, cache } = sandboxHome();
  const work = join(root, "gui-work");
  const nixBin = join(home, ".local/state/nix/profiles/dotfiles/bin");
  const prefixGuard = join(root, "usr/binx");
  const pnpmBin = join(home, process.platform === "darwin" ? "Library" : ".local/share", "pnpm/bin");
  mkdirSync(pnpmBin, { recursive: true });
  mkdirSync(work, { recursive: true });
  mkdirSync(nixBin, { recursive: true });
  mkdirSync(prefixGuard, { recursive: true });

  writeFileSync(
    join(nixBin, "shellcheck"),
    '#!/bin/sh\nprintf "%s:1:1: warning: synthetic finding [SC9999]\\n" "$4"\nexit 1\n',
    { mode: 0o755 },
  );
  const scriptFile = join(work, "check.sh");
  writeFileSync(scriptFile, "#!/bin/sh\necho ok\n");

  const r = Bun.spawnSync(["/bin/bash", join(hooksDir, "lint-edit.sh")], {
    env: { HOME: home, PATH: `${prefixGuard}:/usr/bin:/bin`, XDG_CACHE_HOME: cache },
    stdin: Buffer.from(
      JSON.stringify({
        hookEventName: "PostToolUse",
        cwd: work,
        toolCall: { name: "write_file", args: { Path: scriptFile } },
      }),
    ),
  });
  expect(r.exitCode).toBe(0);
  const parsed = JSON.parse(r.stdout.toString()) as { overwriteResult?: string };
  expect(String(parsed.overwriteResult)).toContain("SC9999");

  const checkPath = (initialPath: string) =>
    Bun.spawnSync(["/bin/bash", "-c", `. "${join(hooksDir, "path.sh")}"; printf '%s' "$PATH"`], {
      env: { HOME: home, PATH: initialPath },
    }).stdout.toString();

  const augmented = checkPath(`${prefixGuard}:/usr/bin:/bin`).split(":");
  expect(augmented[0]).toBe(prefixGuard);
  expect(augmented.indexOf(nixBin)).toBeGreaterThan(0);
  expect(augmented.indexOf("/usr/bin")).toBeGreaterThan(augmented.indexOf(nixBin));
  expect(checkPath(prefixGuard)).toBe(prefixGuard);

  // japanese-prose-edit.sh must bootstrap PATH before its initial jq calls (F6).
  const realJq = Bun.which("jq") ?? "/usr/bin/jq";
  const jqMarker = join(root, "nix-jq-used");
  writeFileSync(join(nixBin, "jq"), `#!/bin/sh\n: > "${jqMarker}"\nexec "${realJq}" "$@"\n`, { mode: 0o755 });
  const tsTarget = join(work, "index.ts");
  const editRes = Bun.spawnSync(["/bin/bash", join(hooksDir, "japanese-prose-edit.sh")], {
    env: { HOME: home, PATH: "/usr/bin:/bin", XDG_CACHE_HOME: cache },
    stdin: Buffer.from(
      JSON.stringify({
        hookEventName: "PreToolUse",
        conversationId: "conv-jq-path",
        cwd: work,
        workspacePaths: [work],
        toolCall: { name: "write_file", args: { Path: tsTarget } },
      }),
    ),
  });
  expect(editRes.exitCode).toBe(0);
  expect(JSON.parse(editRes.stdout.toString())).toEqual({ decision: "allow" });
  expect(existsSync(jqMarker)).toBe(true);

  // gui-path-launchd.sh preserves pre-existing launchctl PATH segments and stays idempotent (F3).
  const fakeBin = join(root, "launchctl-bin");
  const launchdState = join(root, "launchd-path.txt");
  mkdirSync(fakeBin, { recursive: true });
  writeFileSync(
    join(fakeBin, "launchctl"),
    `#!/bin/sh
if [ "$1" = "getenv" ] && [ "$2" = "PATH" ]; then
  [ -f "${launchdState}" ] && cat "${launchdState}"
  exit 0
fi
if [ "$1" = "setenv" ] && [ "$2" = "PATH" ]; then
  printf '%s' "$3" > "${launchdState}"
  exit 0
fi
exit 1
`,
    { mode: 0o755 },
  );
  const runGuiPath = () =>
    Bun.spawnSync(["/bin/bash", join(hooksDir, "gui-path-launchd.sh")], {
      env: { HOME: home, PATH: `${fakeBin}:/usr/bin:/bin` },
    });

  expect(runGuiPath().exitCode).toBe(0);
  const seeded = readFileSync(launchdState, "utf8").split(":");
  expect(seeded).toContain(pnpmBin);
  expect(seeded.indexOf(nixBin)).toBeGreaterThan(seeded.indexOf(pnpmBin));
  expect(seeded.indexOf("/usr/bin")).toBeGreaterThan(seeded.indexOf(nixBin));

  const customFront = join(root, "custom-front");
  const customBack = join(root, "custom-back");
  writeFileSync(launchdState, `${customFront}:/usr/bin:/bin:/usr/sbin:/sbin:${customBack}`);
  expect(runGuiPath().exitCode).toBe(0);
  const preserved = readFileSync(launchdState, "utf8");
  const preservedParts = preserved.split(":");
  expect(preservedParts[0]).toBe(customFront);
  expect(preservedParts.indexOf(nixBin)).toBeGreaterThan(0);
  expect(preservedParts.indexOf("/usr/bin")).toBeGreaterThan(preservedParts.indexOf(nixBin));
  expect(preservedParts.at(-1)).toBe(customBack);

  // Rerunning with the already-augmented PATH is a no-op with no duplicates.
  expect(runGuiPath().exitCode).toBe(0);
  expect(readFileSync(launchdState, "utf8")).toBe(preserved);
});

test("Antigravity command guard preserves decisions and denies malformed calls", () => {
  const { home } = sandboxHome();
  mkdirSync(join(home, ".bun/bin"), { recursive: true });
  symlinkSync(process.execPath, join(home, ".bun/bin/bun"));
  const guard = (name: string, args: unknown) =>
    runHook("deny-command.sh", { cwd: home, toolCall: { name, args } }, { HOME: home }).decision;
  expect(guard("read_file", { Path: join(home, "notes.md") })).toBe("allow");
  expect(guard("read_file", { Path: join(home, ".env") })).toBe("deny");
  expect(guard("mcp_slack_slack_send_message", { message: "hi" })).toBe("deny");
  expect(guard("run_command", { CommandLine: "git push origin main" })).toBe("ask");
  expect(guard("run_command", { CommandLine: 123 })).toBe("deny");
});

test("Antigravity denies missing Bun, broken output, and failed processes even after an allow", () => {
  const { home } = sandboxHome();
  const guard = () => runHook("deny-command.sh", {}, { HOME: home });
  expect(guard().decision).toBe("deny");
  mkdirSync(join(home, ".bun/bin"), { recursive: true });
  for (const body of [
    "exit 0",
    "echo broken",
    `echo '{"decision":"allow"}'; exit 1`,
    `echo '{"decision":"allow"}{}'`,
  ]) {
    writeFileSync(join(home, ".bun/bin/bun"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    expect(guard().decision).toBe("deny");
  }
});

test("Antigravity PreToolUse command guard resolves replacement binaries from user toolchains under bare GUI PATH", () => {
  const { root, home } = sandboxHome();
  const work = join(root, "deny-gui-work");
  const nixBin = join(home, ".local/state/nix/profiles/dotfiles/bin");
  const hermeticBin = join(root, "hermetic-bin");
  for (const d of [work, nixBin, hermeticBin]) mkdirSync(d, { recursive: true });
  for (const tool of ["uv", "gh"]) {
    writeFileSync(join(nixBin, tool), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  }

  const runDenyHook = (CommandLine: string, pathEnv: string) => {
    const res = Bun.spawnSync([process.execPath, join(repoRoot, "scripts/deny-command-hook.ts"), "agy"], {
      env: { HOME: home, PATH: pathEnv },
      stdin: Buffer.from(
        JSON.stringify({
          cwd: work,
          workspacePaths: [work],
          toolCall: { id: "t-gui", name: "run_command", args: { CommandLine } },
        }),
      ),
    });
    expect(res.exitCode).toBe(0);
    return JSON.parse(res.stdout.toString()) as { decision: string; reason?: string };
  };

  expect(runDenyHook("python3 script.py", "/usr/bin:/bin").decision).toBe("deny");
  expect(runDenyHook("gh pr create --title t --body b", "/usr/bin:/bin").decision).toBe("deny");
  expect(runDenyHook("python3 script.py", hermeticBin).decision).toBe("allow");
});

test("scripts/link retires duplicate Antigravity skill links while keeping user-only skills and local skills.json", () => {
  const { root } = sandboxHome();
  const home = join(root, "dedup-home");
  const bin = join(root, "dedup-bin");
  const sharedVendor = join(home, ".agents/skills/claude-api");
  const sharedBrowser = join(root, "terminal-browser-skill");
  const customTarget = join(root, "custom-agy-skill");
  const agyConfigSkills = join(home, ".gemini/config/skills");
  const agyCliSkills = join(home, ".gemini/skills");
  for (const d of [bin, sharedVendor, sharedBrowser, customTarget, agyConfigSkills, agyCliSkills]) {
    mkdirSync(d, { recursive: true });
  }
  writeFileSync(join(sharedVendor, "SKILL.md"), "---\ndescription: vendor\n---\n");
  writeFileSync(join(sharedBrowser, "SKILL.md"), "---\ndescription: browser\n---\n");
  writeFileSync(join(customTarget, "SKILL.md"), "---\ndescription: custom\n---\n");
  symlinkSync(sharedBrowser, join(home, ".agents/skills/terminal-browser"));
  symlinkSync("../../../.agents/skills/claude-api", join(agyConfigSkills, "claude-api"));
  symlinkSync(sharedBrowser, join(agyCliSkills, "terminal-browser"));
  symlinkSync(customTarget, join(agyConfigSkills, "custom-link"));
  mkdirSync(join(agyConfigSkills, "local-dir"), { recursive: true });
  writeFileSync(join(agyConfigSkills, "local-dir/SKILL.md"), "---\ndescription: local\n---\n");
  writeFileSync(join(home, ".gemini/config/skills.json"), '{"exclude":["hand-written"]}\n');

  writeFileSync(join(bin, "uname"), "#!/bin/sh\necho Linux\n", { mode: 0o755 });
  writeFileSync(join(bin, "git"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(bin, "bun"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });

  const r = Bun.spawnSync(["/bin/bash", join(repoRoot, "scripts/link")], {
    env: { HOME: home, PATH: `${bin}:${process.env.PATH ?? "/opt/homebrew/bin:/usr/bin:/bin"}` },
  });
  expect(r.exitCode).toBe(0);
  expect(existsSync(join(agyConfigSkills, "claude-api"))).toBe(false);
  expect(existsSync(join(agyCliSkills, "terminal-browser"))).toBe(false);
  expect(readlinkSync(join(agyConfigSkills, "custom-link"))).toBe(customTarget);
  expect(existsSync(join(agyConfigSkills, "local-dir/SKILL.md"))).toBe(true);
  expect(readFileSync(join(home, ".gemini/config/skills.json"), "utf8")).toBe('{"exclude":["hand-written"]}\n');

  // If ~/.gemini/skills is itself a directory symlink to ~/.agents/skills, rerunning scripts/link
  // must not traverse it and delete the shared symlink inside ~/.agents/skills (F1).
  rmSync(agyCliSkills, { recursive: true, force: true });
  symlinkSync(join(home, ".agents/skills"), agyCliSkills);
  const r2 = Bun.spawnSync(["/bin/bash", join(repoRoot, "scripts/link")], {
    env: { HOME: home, PATH: `${bin}:${process.env.PATH ?? "/opt/homebrew/bin:/usr/bin:/bin"}` },
  });
  expect(r2.exitCode).toBe(0);
  expect(readlinkSync(join(home, ".agents/skills/terminal-browser"))).toBe(sharedBrowser);
}, 15_000);

test("sync-antigravity-settings rejects invalid sandbox, toolPermission, notifications, and usageIndicators values", () => {
  const { root } = sandboxHome();
  const home = join(root, "invalid-settings-home");
  const settingsDir = join(home, ".gemini/antigravity-cli");
  const settingsPath = join(settingsDir, "settings.json");
  const templatePath = join(root, "bad-permissions.json");
  mkdirSync(settingsDir, { recursive: true });
  writeFileSync(settingsPath, '{"colorScheme":"tokyo night"}\n');

  const invalidTemplates = [
    { enableTerminalSandbox: "yes", permissions: { allow: [], ask: [], deny: [] } },
    { toolPermission: "yolo", permissions: { allow: [], ask: [], deny: [] } },
    { notifications: 1, permissions: { allow: [], ask: [], deny: [] } },
    { usageIndicators: ["context", "unknown"], permissions: { allow: [], ask: [], deny: [] } },
  ];
  for (const tpl of invalidTemplates) {
    writeFileSync(templatePath, JSON.stringify(tpl));
    const res = Bun.spawnSync(
      ["/bin/bash", join(repoRoot, "scripts/sync-antigravity-settings"), templatePath, settingsPath],
      { env: { HOME: home, PATH: process.env.PATH ?? "/opt/homebrew/bin:/usr/bin:/bin" } },
    );
    expect(res.exitCode).toBe(1);
    expect(readFileSync(settingsPath, "utf8")).toBe('{"colorScheme":"tokyo night"}\n');
  }
});

test("scripts/agent-tools installs ponytail for agy once, refuses executable plugin files, and skips malformed agy output", () => {
  const { root } = sandboxHome();
  const home = join(root, "tools-home");
  const repo = join(root, "tools-repo");
  const bin = join(root, "tools-bin");
  const log = join(root, "calls.log");
  const agyState = join(root, "agy-plugins.json");
  const gitMode = join(root, "git-mode.txt");
  for (const d of [
    join(home, ".agents/skills/plannotator-review"),
    join(home, ".agents/skills/product-marketing"),
    join(repo, "scripts"),
    bin,
  ]) {
    mkdirSync(d, { recursive: true });
  }
  writeFileSync(join(home, ".agents/skills/plannotator-review/SKILL.md"), "ok\n");
  writeFileSync(join(home, ".agents/skills/product-marketing/SKILL.md"), "ok\n");
  writeFileSync(join(repo, "scripts/agent-tools"), readFileSync(join(repoRoot, "scripts/agent-tools"), "utf8"), {
    mode: 0o755,
  });
  writeFileSync(join(repo, "scripts/playwright-setup"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(repo, "scripts/skill-catalog"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(bin, "uname"), "#!/bin/sh\necho Linux\n", { mode: 0o755 });
  writeFileSync(join(bin, "plannotator"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(bin, "openhack"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(bin, "npx"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(bin, "codex"), "#!/bin/sh\necho 'ponytail@ponytail installed'\n", { mode: 0o755 });
  writeFileSync(join(bin, "herdr"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh
printf 'git %s\\n' "$*" >>"${log}"
mkdir -p "$6"
printf '{"name":"ponytail"}\\n' >"$6/plugin.json"
if [ "$(cat "${gitMode}" 2>/dev/null)" = "with-hooks" ]; then
  printf '{}' >"$6/hooks.json"
fi
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(bin, "agy"),
    `#!/bin/sh
if [ "$1" = plugin ] && [ "$2" = list ]; then
  [ -f "${agyState}" ] || exit 1
  cat "${agyState}"
  exit 0
fi
if [ "$1" = plugin ] && [ "$2" = validate ]; then
  printf '{"components":{"hooks":0,"mcpServers":0,"sidecars":0,"skills":7}}\\n'
  exit 0
fi
printf 'agy %s\\n' "$*" >>"${log}"
[ -f "$3/plugin.json" ]
`,
    { mode: 0o755 },
  );
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin:${process.env.PATH ?? ""}` };

  // Missing ponytail -> validates skills-only plugin, installs, and removes temp dir.
  writeFileSync(agyState, '[{"name":"dotfiles"}]\n');
  const first = Bun.spawnSync(["/bin/bash", join(repo, "scripts/agent-tools")], { env });
  expect(first.exitCode, first.stderr.toString()).toBe(0);
  const firstLog = readFileSync(log, "utf8");
  expect(firstLog).toContain("https://github.com/DietrichGebert/ponytail.git");
  const installTarget = /^agy plugin install (.+)$/m.exec(firstLog)?.[1];
  expect(installTarget).toBeTruthy();
  expect(existsSync(installTarget ?? "")).toBe(false);

  // Upstream adding unexpected hooks.json -> refuses install and cleans temp dir.
  writeFileSync(log, "");
  writeFileSync(gitMode, "with-hooks");
  const refused = Bun.spawnSync(["/bin/bash", join(repo, "scripts/agent-tools")], { env });
  expect(refused.exitCode).toBe(1);
  expect(refused.stderr.toString()).toContain("refusing ponytail install with unexpected root hooks.json");
  expect(readFileSync(log, "utf8")).not.toContain("agy plugin install");
  rmSync(gitMode);

  // Already installed -> idempotent no-op.
  writeFileSync(log, "");
  writeFileSync(agyState, '[{"name":"dotfiles"},{"name":"ponytail"}]\n');
  const second = Bun.spawnSync(["/bin/bash", join(repo, "scripts/agent-tools")], { env });
  expect(second.exitCode, second.stderr.toString()).toBe(0);
  expect(readFileSync(log, "utf8")).toBe("");

  // Malformed JSON or failed agy plugin list -> warns and skips install.
  for (const state of ["{not-json\n", null]) {
    writeFileSync(log, "");
    if (state === null) rmSync(agyState);
    else writeFileSync(agyState, state);
    const failedList = Bun.spawnSync(["/bin/bash", join(repo, "scripts/agent-tools")], { env });
    expect(failedList.exitCode, failedList.stderr.toString()).toBe(0);
    expect(failedList.stderr.toString()).toContain("agy plugin list failed; skipped ponytail install");
    expect(readFileSync(log, "utf8")).toBe("");
  }
}, 15_000);
