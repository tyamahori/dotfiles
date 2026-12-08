import { expect, test } from "bun:test";
import { constants, accessSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");

type DevboxLock = {
  packages: Record<string, { version?: string }>;
};

type CiWorkflow = {
  jobs: {
    test: {
      steps: Array<{ name?: string; run?: string }>;
    };
  };
};

function lockVersion(lock: DevboxLock, prefix: string): string {
  const entry = Object.entries(lock.packages).find(([key]) => key === prefix || key.startsWith(`${prefix}@`));
  if (!entry?.[1].version) throw new Error(`missing ${prefix} version in devbox/devbox.lock`);
  return entry[1].version;
}

function stepRun(workflow: CiWorkflow, name: string): string {
  const step = workflow.jobs.test.steps.find((candidate) => candidate.name === name);
  if (!step?.run) throw new Error(`missing step ${name} in .github/workflows/ci.yml`);
  return step.run;
}

test("CI release-downloaded linters and biome.json schema match devbox/devbox.lock", () => {
  const lock = JSON.parse(readFileSync(resolve(root, "devbox/devbox.lock"), "utf8")) as DevboxLock;
  const workflow = Bun.YAML.parse(readFileSync(resolve(root, ".github/workflows/ci.yml"), "utf8")) as CiWorkflow;
  const install = stepRun(workflow, "Install linters");

  const expectedUrls: [string, string][] = [
    ["hadolint", `hadolint/hadolint/releases/download/v${lockVersion(lock, "hadolint")}/`],
    ["sqruff", `quarylabs/sqruff/releases/download/v${lockVersion(lock, "sqruff")}/`],
    ["biome", `biomejs/biome/releases/download/%40biomejs%2Fbiome%40${lockVersion(lock, "biome")}/`],
    ["oxlint", `oxc-project/oxc/releases/download/oxlint_v${lockVersion(lock, "oxlint")}/`],
    ["gitleaks", `gitleaks/gitleaks/releases/download/v${lockVersion(lock, "gitleaks")}/`],
    ["zizmor", `zizmorcore/zizmor/releases/download/v${lockVersion(lock, "zizmor")}/`],
  ];
  for (const [tool, urlFragment] of expectedUrls) {
    expect({ tool, matched: install.includes(urlFragment) }).toEqual({ tool, matched: true });
  }

  const biome = JSON.parse(readFileSync(resolve(root, "biome.json"), "utf8")) as { $schema?: string };
  expect(biome.$schema).toBe(`https://biomejs.dev/schemas/${lockVersion(lock, "biome")}/schema.json`);
});

test("CI shellcheck selector includes sourced # shellcheck shell= libraries alongside shebang scripts", () => {
  const workflow = Bun.YAML.parse(readFileSync(resolve(root, ".github/workflows/ci.yml"), "utf8")) as CiWorkflow;
  const selector = stepRun(workflow, "shellcheck").replace(/\|\s*xargs -0 shellcheck\s*$/, "");
  const result = Bun.spawnSync(["/bin/bash", "-c", selector], { cwd: root });
  expect(result.exitCode).toBe(0);
  const selected = result.stdout.toString().split("\0").filter(Boolean);
  expect(selected).toContain("git/global-hooks/lib/baseline.bash");
  expect(selected).toContain("git/global-hooks/lib/oxlint.bash");
  expect(selected).toContain("codex/hooks/patch-paths.sh");
  expect(selected).toContain("scripts/link");
  expect(selected).not.toContain("README.md");
});

test("every Python skill test suite is executable and covered by the CI python skill tests step", () => {
  const workflow = Bun.YAML.parse(readFileSync(resolve(root, ".github/workflows/ci.yml"), "utf8")) as CiWorkflow;
  const run = stepRun(workflow, "python skill tests");
  expect(run).toContain("agents/skills/*/tests/test_*.py");

  const suites = [...new Bun.Glob("agents/skills/*/tests/test_*.py").scanSync({ cwd: root })].sort();
  expect(suites.length).toBeGreaterThanOrEqual(2);
  for (const suite of suites) {
    accessSync(resolve(root, suite), constants.X_OK);
  }
});
