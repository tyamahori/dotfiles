import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const hook = resolve(import.meta.dir, "lint-on-edit");
let home: string | undefined;

afterEach(() => {
  if (home) rmSync(home, { recursive: true, force: true });
  home = undefined;
});

// Edit time must agree with git/global-hooks/checks/pre-commit-json.
test("lint-on-edit judges JSON the way the pre-commit check does", () => {
  home = mkdtempSync(join(tmpdir(), "lint-on-edit-"));
  const jsonc = '// comment\n{"a": 1}\n';
  const unsorted = '{\n  "b": 1,\n  "a": 2\n}\n';
  const cases: [string, string, boolean][] = [
    ["proj/biome.json", jsonc, false],
    ["proj/app/turbo.json", jsonc, false],
    ["proj/.eslintrc.json", jsonc, false],
    ["proj/.devcontainer.json", jsonc, false],
    ["proj/data.json", jsonc, true],
    // Key order is left to the jq-sort-keys clean filter at staging time.
    [".claude/settings.json", unsorted, false],
  ];
  for (const [rel, content, blocked] of cases) {
    const file = join(home, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
    const r = Bun.spawnSync([hook], {
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home },
      stdin: Buffer.from(JSON.stringify({ tool_input: { file_path: file } })),
    });
    expect({ rel, status: r.exitCode, blocked: r.stdout.toString().includes('"block"') }).toEqual({
      rel,
      status: 0,
      blocked,
    });
  }
});

function lintOnEdit(file: string) {
  const r = Bun.spawnSync([hook], {
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home!, GIT_CONFIG_NOSYSTEM: "1" },
    stdin: Buffer.from(JSON.stringify({ tool_input: { file_path: file } })),
  });
  const out = r.stdout.toString();
  return { status: r.exitCode, reason: out ? (JSON.parse(out).reason as string) : "" };
}

// A repo without a team lint config gets the dotfiles readability rules
// (more than 4 parameters is one); `legacy` is in HEAD with one such finding.
const legacy = "export function old(a, b, c, d, e) {\n  return a + b + c + d + e;\n}\n";
function repoWithLegacy() {
  home = mkdtempSync(join(tmpdir(), "lint-on-edit-"));
  const repo = join(home, "proj");
  mkdirSync(repo);
  writeFileSync(join(repo, "a.ts"), legacy);
  Bun.spawnSync(
    ["/bin/bash", "-c", "git init -q && git add a.ts && git -c user.email=t@t -c user.name=t commit -q -m seed"],
    {
      cwd: repo,
      env: { HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1" },
    },
  );
  return join(repo, "a.ts");
}

test("editing a file whose only oxlint finding is already committed does not block", () => {
  const file = repoWithLegacy();
  writeFileSync(file, legacy + "export const ok = 1;\n");
  expect(lintOnEdit(file)).toEqual({ status: 0, reason: "" });
});

test("an edit that adds an oxlint finding is blocked with only the new finding", () => {
  const file = repoWithLegacy();
  writeFileSync(file, legacy + "export function added(a, b, c, d, e) {\n  return a;\n}\n");
  const r = lintOnEdit(file);
  expect(r.reason).toContain("a.ts:4 ");
  expect(r.reason).not.toContain("a.ts:1 ");
});

test.skipIf(!Bun.which("shellcheck"))(
  "a file without an extension is linted only when its first line is a shell shebang",
  () => {
    home = mkdtempSync(join(tmpdir(), "lint-on-edit-"));
    const unquoted = "echo $1\n";
    writeFileSync(join(home, "tool"), `#!/bin/bash\n${unquoted}`);
    writeFileSync(join(home, "notes"), unquoted);
    expect(lintOnEdit(join(home, "tool")).reason).toContain("SC2086");
    expect(lintOnEdit(join(home, "notes"))).toEqual({ status: 0, reason: "" });
  },
);

test("a TS file outside any git repository gets every oxlint finding", () => {
  home = mkdtempSync(join(tmpdir(), "lint-on-edit-"));
  const file = join(home, "loose.ts");
  writeFileSync(file, "debugger;\n");
  expect(lintOnEdit(file).reason).toContain("no-debugger");
});

test("relative file_path entries honor JSONC exclusions and workflow checks with or without cwd", () => {
  home = mkdtempSync(join(tmpdir(), "lint-on-edit-"));
  const repo = join(home, "proj");
  const bin = join(home, "bin");
  mkdirSync(join(repo, ".vscode"), { recursive: true });
  mkdirSync(join(repo, ".github/workflows"), { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(bin, "actionlint"), '#!/bin/sh\necho "workflow finding"\nexit 1\n', { mode: 0o755 });

  const jsonc = '// comment\n{"a": 1}\n';
  writeFileSync(join(repo, "biome.json"), jsonc);
  writeFileSync(join(repo, ".eslintrc.json"), jsonc);
  writeFileSync(join(repo, ".vscode/settings.json"), jsonc);
  writeFileSync(join(repo, "data.json"), jsonc);
  writeFileSync(join(repo, ".github/workflows/ci.yml"), "name: ci\n");

  const runRelative = (payload: object, cwd: string) =>
    Bun.spawnSync([hook], {
      cwd,
      env: { PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: home! },
      stdin: Buffer.from(JSON.stringify(payload)),
    }).stdout.toString();

  // With .cwd in payload and a different process working directory:
  expect(runRelative({ cwd: repo, tool_input: { file_path: "biome.json" } }, home)).toBe("");
  expect(runRelative({ cwd: repo, tool_input: { file_path: "data.json" } }, home)).toContain('"block"');
  expect(runRelative({ cwd: repo, tool_input: { file_path: ".github/workflows/ci.yml" } }, home)).toContain(
    "workflow finding",
  );

  // Without .cwd in payload, running inside the repository directory:
  expect(runRelative({ tool_input: { file_path: "biome.json" } }, repo)).toBe("");
  expect(runRelative({ tool_input: { file_path: ".eslintrc.json" } }, repo)).toBe("");
  expect(runRelative({ tool_input: { file_path: ".vscode/settings.json" } }, repo)).toBe("");
  expect(runRelative({ tool_input: { file_path: "data.json" } }, repo)).toContain('"block"');
  expect(runRelative({ tool_input: { file_path: ".vscode/../data.json" } }, repo)).toContain('"block"');
  expect(runRelative({ tool_input: { file_path: ".github/workflows/ci.yml" } }, repo)).toContain("workflow finding");
  expect(runRelative({ tool_input: { file_path: ".github/./workflows/ci.yml" } }, repo)).toContain("workflow finding");
});

test("workflow findings from zizmor alone are attributed to zizmor rather than actionlint", () => {
  home = mkdtempSync(join(tmpdir(), "lint-on-edit-"));
  const repo = join(home, "proj");
  const bin = join(home, "bin");
  mkdirSync(join(repo, ".github/workflows"), { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(bin, "actionlint"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(bin, "zizmor"), '#!/bin/sh\necho "zizmor security issue"\nexit 1\n', { mode: 0o755 });
  const workflow = join(repo, ".github/workflows/ci.yml");
  writeFileSync(workflow, "name: ci\n");
  const r = Bun.spawnSync([hook], {
    cwd: repo,
    env: { PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: home },
    stdin: Buffer.from(JSON.stringify({ tool_input: { file_path: workflow } })),
  });
  expect(r.exitCode).toBe(0);
  const parsed = JSON.parse(r.stdout.toString()) as { decision: string; reason: string };
  expect(parsed.decision).toBe("block");
  expect(parsed.reason).toStartWith("zizmor found issues");
  expect(parsed.reason).toContain("zizmor security issue");
});

test("a zizmor failure that prints nothing is not named beside actionlint's findings", () => {
  home = mkdtempSync(join(tmpdir(), "lint-on-edit-"));
  const repo = join(home, "proj");
  const bin = join(home, "bin");
  mkdirSync(join(repo, ".github/workflows"), { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(bin, "actionlint"), '#!/bin/sh\necho "actionlint finding"\nexit 1\n', { mode: 0o755 });
  writeFileSync(join(bin, "zizmor"), "#!/bin/sh\nexit 2\n", { mode: 0o755 });
  const workflow = join(repo, ".github/workflows/ci.yml");
  writeFileSync(workflow, "name: ci\n");
  const edit = () =>
    Bun.spawnSync([hook], {
      cwd: repo,
      env: { PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: home ?? "" },
      stdin: Buffer.from(JSON.stringify({ tool_input: { file_path: workflow } })),
    }).stdout.toString();
  expect((JSON.parse(edit()) as { reason: string }).reason).toStartWith("actionlint found issues");
  // Nothing from either linter is nothing to report.
  writeFileSync(join(bin, "actionlint"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  expect(edit()).toBe("");
});

// Compose files have two checks with different needs: dclint needs node, the canonical
// check needs yq. Either one missing must not silence the other or leak a launcher error.
test("a Compose edit reports the canonical check alone when dclint cannot run, and nothing when neither can", () => {
  home = mkdtempSync(join(tmpdir(), "lint-on-edit-"));
  const tools = join(home, "tools");
  const withYq = join(home, "with-yq");
  mkdirSync(tools);
  mkdirSync(withYq);
  // The hook's own needs, but neither node nor yq.
  for (const tool of ["bash", "cat", "jq", "dirname", "basename", "head", "sed", "env"]) {
    const path = Bun.which(tool);
    if (path === null) throw new Error(`${tool} is not on PATH`);
    symlinkSync(path, join(tools, tool));
  }
  writeFileSync(join(withYq, "yq"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const dclint = join(home, "dotfiles/tools/dclint/node_modules/.bin/dclint");
  const canonical = join(home, "dotfiles/scripts/compose-canonical-check");
  mkdirSync(dirname(dclint), { recursive: true });
  mkdirSync(dirname(canonical), { recursive: true });
  writeFileSync(canonical, "#!/bin/sh\necho 'short syntax'\nexit 1\n", { mode: 0o755 });
  const compose = join(home, "proj/compose.yaml");
  mkdirSync(dirname(compose));
  writeFileSync(compose, "services: {}\n");
  const edit = (path: string) => {
    const r = Bun.spawnSync([hook], {
      env: { PATH: path, HOME: home ?? "" },
      stdin: Buffer.from(JSON.stringify({ tool_input: { file_path: compose } })),
    });
    const out = r.stdout.toString();
    return { status: r.exitCode, reason: out === "" ? "" : (JSON.parse(out) as { reason: string }).reason };
  };
  const canonicalOnly = { status: 0, reason: expect.stringMatching(/found issues[^\n]*\nshort syntax$/) };

  // dclint is not installed at all.
  expect(edit(`${withYq}:${tools}`)).toEqual(canonicalOnly);
  // dclint is installed, node is not: its launcher error is not a finding.
  writeFileSync(dclint, "#!/usr/bin/env node\n", { mode: 0o755 });
  expect(edit(`${withYq}:${tools}`)).toEqual(canonicalOnly);
  expect(edit(tools)).toEqual({ status: 0, reason: "" });
});
