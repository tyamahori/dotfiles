import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { namedPaths } from "./measured-notes.ts";

const root = resolve(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

type HookFile = { hooks: Record<string, Array<{ hooks: Array<{ command: string; onFailure?: string }> }>> };

test("README names every machine-global git check", () => {
  const readme = read("README.md");
  const unnamed = readdirSync(join(root, "git/global-hooks/checks")).filter(
    (name) => !readme.includes(`checks/${name}`),
  );
  expect(unnamed).toEqual([]);
});

test("guides name only repository paths that exist", () => {
  // Paths a guide names on purpose although the checkout lacks them: machine-local
  // or generated files, and placeholders.
  const absent = new Set([
    ".agent-msgs",
    ".claude",
    "git/sensitive-patterns.local",
    "docs/adr/NNNN-title.md",
    "docs/diagrams",
    "docs/tasks",
    "scripts/snapshot.mjs",
  ]);
  const guides = [
    "README.md",
    ...readdirSync(join(root, "docs"))
      .filter((name) => name.endsWith(".md"))
      .map((name) => `docs/${name}`),
  ];
  const missing: string[] = [];
  for (const guide of guides) {
    // Bare dotfile names (`.zshrc`, jq's `.id`) are not repository paths here.
    for (const path of namedPaths(read(guide), root).filter((named) => named.includes("/"))) {
      const known = [...absent].some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
      if (!known && !existsSync(join(root, path))) missing.push(`${guide}: ${path}`);
    }
  }
  expect(missing).toEqual([]);
});

test("the command guard blocks when its hook fails, in Claude Code and Codex", () => {
  for (const file of ["claude/settings.json", "codex/hooks.json"]) {
    const guards = (JSON.parse(read(file)) as HookFile).hooks.PreToolUse.flatMap((entry) => entry.hooks).filter(
      (hook) => hook.command.includes("deny-command-hook.ts"),
    );
    expect(guards.length).toBeGreaterThan(0);
    expect(guards.filter((hook) => hook.onFailure !== "block")).toEqual([]);
  }
});

test("Codex config sets no sandbox_mode and keeps the Playwright MCP arguments of omp/mcp.json", () => {
  for (const name of readdirSync(join(root, "codex")).filter((file) => file.endsWith(".toml"))) {
    const config = Bun.TOML.parse(read(`codex/${name}`)) as Record<string, unknown>;
    expect(Object.keys(config)).not.toContain("sandbox_mode");
    expect(Object.keys(config)).not.toContain("sandbox_workspace_write");
  }
  const codex = Bun.TOML.parse(read("codex/config.toml")) as {
    mcp_servers: { playwright: { command: string; args: string[] } };
  };
  const omp = JSON.parse(read("omp/mcp.json")) as { mcpServers: { playwright: { command: string; args: string[] } } };
  expect(codex.mcp_servers.playwright).toEqual(omp.mcpServers.playwright);
});
