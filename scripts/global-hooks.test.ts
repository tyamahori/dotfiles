import { afterEach, expect, test } from "bun:test";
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
import { dirname, join, resolve } from "node:path";

const checks = resolve(import.meta.dir, "../git/global-hooks/checks");
let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

// A sandbox HOME keeps the machine's global hooks and identity out of the fixtures.
function sh(cwd: string, command: string, env: Record<string, string> = {}) {
  const r = Bun.spawnSync(["/bin/bash", "-c", command], {
    cwd,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir!, GIT_CONFIG_NOSYSTEM: "1", ...env },
    stdin: "ignore",
  });
  return { status: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
}

test("commit-msg-why reads a body on a last line without a trailing newline", () => {
  dir = mkdtempSync(join(tmpdir(), "global-hooks-"));
  sh(dir, "git init -q && seq 20 > big && git add big");
  writeFileSync(join(dir, "msg"), "subject\n\nbody why");
  expect(sh(dir, `${checks}/commit-msg-why msg`).status).toBe(0);
  writeFileSync(join(dir, "msg"), "subject");
  expect(sh(dir, `${checks}/commit-msg-why msg`).status).toBe(1);
});

test("pre-commit-json needs jq only when JSON is staged", () => {
  dir = mkdtempSync(join(tmpdir(), "global-hooks-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  for (const tool of ["git", "mktemp", "rm"]) symlinkSync(Bun.which(tool)!, join(bin, tool));
  sh(dir, "git init -q && echo hi > plain.txt && git add plain.txt");
  expect(sh(dir, `${checks}/pre-commit-json`, { PATH: bin }).status).toBe(0);
  sh(dir, "echo '{}' > a.json && git add a.json");
  const blocked = sh(dir, `${checks}/pre-commit-json`, { PATH: bin });
  expect(blocked.out).toContain("jq is required");
  expect(blocked.status).toBe(1);
});

test("pre-commit-json skips JSONC config files that allow comments", () => {
  dir = mkdtempSync(join(tmpdir(), "global-hooks-"));
  sh(dir, "git init -q");
  for (const name of [".devcontainer.json", "biome.json", "app/turbo.json", ".eslintrc.json"]) {
    mkdirSync(join(dir, "app"), { recursive: true });
    writeFileSync(join(dir, name), '// comment\n{"a": 1}\n');
  }
  sh(dir, "git add -A");
  expect(sh(dir, `${checks}/pre-commit-json`).status).toBe(0);
});

test("pre-commit-json names the file whose JSON is invalid", () => {
  dir = mkdtempSync(join(tmpdir(), "global-hooks-"));
  sh(dir, "git init -q && echo '{}' > good.json && echo '{,}' > bad.json && git add -A");
  const r = sh(dir, `${checks}/pre-commit-json`);
  expect(r.status).toBe(1);
  expect(r.out).toContain("bad.json: jq: ");
  expect(r.out).not.toContain("good.json");
});

test("pre-commit-agents-local blocks a force-added AGENTS.local.md at any depth and nothing else", () => {
  dir = mkdtempSync(join(tmpdir(), "global-hooks-"));
  sh(dir, "git init -q && mkdir sub && echo x > AGENTS.md && echo x > notAGENTS.local.md && git add -A");
  expect(sh(dir, `${checks}/pre-commit-agents-local`).status).toBe(0);
  sh(dir, "echo mine > sub/AGENTS.local.md && git add -f sub/AGENTS.local.md");
  const r = sh(dir, `${checks}/pre-commit-agents-local`);
  expect(r.status).toBe(1);
  expect(r.out).toContain("sub/AGENTS.local.md is personal");
  expect(r.out).not.toContain("notAGENTS");
});

test("pre-commit-json checks a [bracketed].json even when a sibling it glob-matches is a symlink", () => {
  dir = mkdtempSync(join(tmpdir(), "global-hooks-"));
  sh(dir, "git init -q && ln -s target x1.json && echo '{,}' > 'x[1].json' && git add x1.json 'x[1].json'");
  const r = sh(dir, `${checks}/pre-commit-json`);
  expect(r.status).toBe(1);
  expect(r.out).toContain("x[1].json: jq: ");
});

test("pre-commit-json requires jq --sort-keys order only for files .gitattributes marks filter=jq-sort-keys", () => {
  dir = mkdtempSync(join(tmpdir(), "global-hooks-"));
  const unsorted = '{\n  "b": 1,\n  "a": 2\n}\n';
  writeFileSync(join(dir, ".gitattributes"), "config.json filter=jq-sort-keys\n");
  writeFileSync(join(dir, "config.json"), unsorted);
  writeFileSync(join(dir, "package.json"), unsorted);
  // No filter is configured in the sandbox, so staging keeps the unsorted bytes.
  sh(dir, "git init -q && git add .gitattributes package.json");
  expect(sh(dir, `${checks}/pre-commit-json`).status).toBe(0);
  sh(dir, "git add config.json");
  const r = sh(dir, `${checks}/pre-commit-json`);
  expect(r.status).toBe(1);
  expect(r.out).toContain("config.json must match jq --sort-keys output");
});

test("with dotfiles' .gitconfig, a key-order-only rewrite of an agent config shows no change and an edit is staged sorted", () => {
  dir = mkdtempSync(join(tmpdir(), "global-hooks-"));
  const repo = resolve(import.meta.dir, "..");
  const env = { GIT_CONFIG_GLOBAL: join(repo, "dotfiles/.gitconfig") };
  mkdirSync(join(dir, "omp"));
  writeFileSync(join(dir, ".gitattributes"), readFileSync(join(repo, ".gitattributes")));
  writeFileSync(join(dir, "omp/mcp.json"), '{\n  "a": 1,\n  "b": 2\n}\n');
  sh(
    dir,
    "git init -q && git add .gitattributes omp/mcp.json && git -c user.name=t -c user.email=t@example.com commit -qm init --no-verify",
    env,
  );
  writeFileSync(join(dir, "omp/mcp.json"), '{\n  "b": 2,\n  "a": 1\n}\n');
  expect(sh(dir, "git status --porcelain", env).out).toBe("");
  writeFileSync(join(dir, "omp/mcp.json"), '{\n  "b": 3,\n  "a": 1\n}\n');
  sh(dir, "git add omp/mcp.json", env);
  expect(sh(dir, "git show :omp/mcp.json", env).out).toBe('{\n  "a": 1,\n  "b": 3\n}\n');
  expect(sh(dir, `${checks}/pre-commit-json`, env).status).toBe(0);
});

test("pre-push-base-freshness blocks a stale fork in a single-branch clone", () => {
  dir = mkdtempSync(join(tmpdir(), "global-hooks-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  // The open PR declares feature-a as the base.
  writeFileSync(join(bin, "gh"), "#!/bin/sh\necho feature-a\n");
  chmodSync(join(bin, "gh"), 0o755);
  const git = "git -c user.name=t -c user.email=t@example.com";
  sh(
    dir,
    `git init -q --bare -b main remote.git && git clone -q remote.git seed 2>/dev/null && cd seed &&
    ${git} commit -q --allow-empty -m root && git push -q origin main &&
    git switch -q -c feature-a && ${git} commit -q --allow-empty -m a1 && git push -q origin feature-a`,
  );
  sh(
    dir,
    "git clone -q --single-branch --branch main remote.git work && cd work && git fetch -q origin feature-a && git switch -q -c stacked FETCH_HEAD",
  );
  sh(join(dir, "seed"), `${git} commit -q --allow-empty -m a2 && git push -q origin feature-a`);

  // A leftover gh-merge-base must not override the open PR's declared base.
  sh(join(dir, "work"), "git config branch.stacked.gh-merge-base main");
  const sha = sh(join(dir, "work"), "git rev-parse HEAD").out.trim();
  const push = sh(
    join(dir, "work"),
    `printf 'refs/heads/stacked %s refs/heads/stacked %s\\n' ${sha} ${"0".repeat(40)} | ${checks}/pre-push-base-freshness origin`,
    { PATH: `${bin}:${process.env.PATH}` },
  );
  expect(push.out).toContain("forked from 'feature-a' before its current tip");
  expect(push.status).toBe(1);
});

test("pre-push-base-freshness accepts a fresh stack declared by gh-merge-base before any PR exists", () => {
  dir = mkdtempSync(join(tmpdir(), "global-hooks-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  // No open PR yet: gh returns an empty base.
  writeFileSync(join(bin, "gh"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(bin, "gh"), 0o755);
  const git = "git -c user.name=t -c user.email=t@example.com";
  sh(
    dir,
    `git init -q --bare -b main remote.git && git clone -q remote.git seed 2>/dev/null && cd seed &&
    ${git} commit -q --allow-empty -m root && git push -q origin main &&
    git switch -q -c feature-a && ${git} commit -q --allow-empty -m a1 && git push -q origin feature-a &&
    git switch -q main && ${git} commit -q --allow-empty -m m2 && git push -q origin main`,
  );
  sh(dir, "git clone -q remote.git work && cd work && git switch -q -c stacked origin/feature-a");

  const work = join(dir, "work");
  const sha = sh(work, "git rev-parse HEAD").out.trim();
  const prePush = `printf 'refs/heads/stacked %s refs/heads/stacked %s\\n' ${sha} ${"0".repeat(40)} | ${checks}/pre-push-base-freshness origin`;
  const env = { PATH: `${bin}:${process.env.PATH}` };
  // Undeclared, the base falls back to main, which advanced after feature-a forked.
  const undeclared = sh(work, prePush, env);
  expect(undeclared.out).toContain("forked from 'main' before its current tip");
  expect(undeclared.status).toBe(1);

  sh(work, "git config branch.stacked.gh-merge-base feature-a");
  expect(sh(work, prePush, env).status).toBe(0);
});

// git/hooks/pre-commit is this repo's own hook; run a copy whose global hand-off is stubbed.
function dotfilesHookRepo() {
  dir = mkdtempSync(join(tmpdir(), "global-hooks-"));
  mkdirSync(join(dir, "git/hooks"), { recursive: true });
  mkdirSync(join(dir, "git/global-hooks"));
  writeFileSync(join(dir, "git/hooks/pre-commit"), readFileSync(resolve(checks, "../../hooks/pre-commit")));
  writeFileSync(join(dir, "git/global-hooks/pre-commit"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(dir, "git/hooks/pre-commit"), 0o755);
  chmodSync(join(dir, "git/global-hooks/pre-commit"), 0o755);
  sh(dir, "git init -q");
  return dir;
}

test.each([
  ["the last pattern of a patterns file without a trailing newline", "secretproject\nother", "mentions other thing\n"],
  ["an added line that starts with ++", "secretproject\n", "++ secretproject\n"],
])("dotfiles pre-commit blocks %s", (_case, patterns, added) => {
  const repo = dotfilesHookRepo();
  writeFileSync(join(repo, "git/sensitive-patterns.local"), patterns);
  writeFileSync(join(repo, "notes.md"), added);
  sh(repo, "git add notes.md");

  const r = sh(repo, "git/hooks/pre-commit");
  expect(r.out).toContain("machine-local pattern");
  expect(r.status).toBe(1);
});

// The staged TS/JS is judged by this repo's biome.json (space indent).
test.each<[string, string, number]>([
  ["passes formatted TS/JS", "export const a = 1;\n", 0],
  ["blocks unformatted TS/JS", "export const a=1\n", 1],
])("dotfiles pre-commit %s", (_case, source, status) => {
  const repo = dotfilesHookRepo();
  writeFileSync(join(repo, "biome.json"), readFileSync(resolve(checks, "../../../biome.json")));
  mkdirSync(join(repo, "src dir"));
  writeFileSync(join(repo, "src dir/a.ts"), source);
  sh(repo, "git add 'src dir/a.ts'");

  const r = sh(repo, "git/hooks/pre-commit");
  expect(r.status).toBe(status);
  if (status) expect(r.out).toContain("biome format --write src\\ dir/a.ts");
});

// lib/baseline.bash with a stub tool reporting each line of file `f` that holds
// a tab as a finding: key and description are its tab-separated fields, and
// the position columns are filled in as real tools' output has them.
const baselineLib = resolve(import.meta.dir, "../git/global-hooks/lib/baseline.bash");
const stubTool = `rows() { out=$(awk -F'\\t' 'NF > 1 { print FILENAME "\\t" FNR "\\t" FNR "\\t" $1 "\\t" $2 }' "$@"); [[ -z $out ]] && return 0; printf '%s\\n' "$out"; return 1; }`;

// Repo whose HEAD holds `committed` (nothing committed when null), then `staged` is staged.
function baselineRun(committed: string | null, staged: string, tool = stubTool, prelude = ":") {
  dir = mkdtempSync(join(tmpdir(), "global-hooks-"));
  sh(dir, "git init -q && git config user.email t@t && git config user.name t");
  if (committed !== null) {
    writeFileSync(join(dir, "f"), committed);
    sh(dir, "git add f && git commit -q -m seed -m 'fixture for baseline_check, not a real change'");
  }
  writeFileSync(join(dir, "f"), staged);
  sh(dir, "git add f");
  return sh(dir, `source ${baselineLib}; ${tool}; ${prelude}; baseline_check rows f`);
}

test("a commit that only shifts an existing finding passes", () => {
  expect(baselineRun("old\tOLD\n", "\nold\tOLD\n").status).toBe(0);
});

test("a commit that adds a finding is blocked and only that finding is reported", () => {
  const r = baselineRun("old\tOLD\n", "old\tOLD\nnew\tNEW\n");
  expect(r.status).toBe(1);
  expect(r.out).toContain("NEW");
  expect(r.out).not.toContain("OLD");
});

test("a commit that adds a second copy of an existing finding is blocked", () => {
  expect(baselineRun("old\tOLD\n", "old\tOLD\nold\tOLD\n").status).toBe(1);
});

test("every finding in a file with no committed version is blocked", () => {
  expect(baselineRun(null, "old\tOLD\n").status).toBe(1);
});

test("a commit that moves a finding to another line is blocked", () => {
  expect(baselineRun("flag\tF\nplain\nplain2\n", "plain\nplain2\nflag\tF\n").status).toBe(1);
});

test("a commit is blocked when no temporary directory can be created for the baseline", () => {
  const r = baselineRun("old\tOLD\n", "\nold\tOLD\n", stubTool, "mktemp() { return 1; }");
  expect(r.status).toBe(1);
  expect(r.out).toContain("temporary directory");
});

test("a tool that fails with output that is not a finding is blocked even when HEAD fails the same way", () => {
  const r = baselineRun("old\tOLD\n", "old\tOLD\n", `rows() { echo 'node: bad option'; return 1; }`);
  expect(r.status).toBe(1);
  expect(r.out).toContain("bad option");
});

test("a tool failure is blocked and its output shown", () => {
  const r = baselineRun("old\tOLD\n", "old\tOLD\n", `rows() { echo boom; return 2; }`);
  expect(r.status).toBe(1);
  expect(r.out).toContain("boom");
});

// checks/pre-commit-semgrep with a stub semgrep; true when the hook started it for the staged path.
function semgrepStarts(staged: string, ownRules = false) {
  dir = mkdtempSync(join(tmpdir(), "global-hooks-"));
  const bin = join(dir, "bin");
  const repo = join(dir, "repo");
  mkdirSync(bin);
  mkdirSync(dirname(join(repo, staged)), { recursive: true });
  writeFileSync(join(bin, "semgrep"), `#!/bin/bash\n: >"${dir}/semgrep-started"\n`, { mode: 0o755 });
  writeFileSync(join(repo, staged), "x\n");
  if (ownRules) writeFileSync(join(repo, ".semgrep.yaml"), "rules: []\n");
  sh(repo, `git init -q && git add -- '${staged}'`);
  const r = sh(repo, join(checks, "pre-commit-semgrep"), {
    PATH: `${bin}:${process.env.PATH}`,
    DOTFILES_ROOT: resolve(checks, "../../.."),
  });
  expect(r).toEqual({ status: 0, out: "" });
  return existsSync(join(dir, "semgrep-started"));
}

type SemgrepRule = { id: string; paths?: { include?: string[] } };
const machineRules = ["default.yaml", "security-compose.yaml"].flatMap(
  (file) =>
    (Bun.YAML.parse(readFileSync(resolve(checks, "../../../semgrep", file), "utf8")) as { rules: SemgrepRule[] }).rules,
);
// One file name per glob the machine-global rules include, e.g. `*.sh` becomes `x.sh`.
const includedNames = [...new Set(machineRules.flatMap((rule) => rule.paths?.include ?? []))].map((glob) =>
  glob.replaceAll("*", "x"),
);

test("every machine-global semgrep rule is limited to path globs", () => {
  expect(machineRules.filter((rule) => !rule.paths?.include?.length).map((rule) => rule.id)).toEqual([]);
});

test.each(["src/app.ts", "docs/notes.md", "shell.sh.txt"])(
  "with only the machine-global rules, staging %s does not start semgrep",
  (staged) => {
    expect(semgrepStarts(staged)).toBe(false);
  },
);

test.each(includedNames.flatMap((name) => [`deploy/${name}`, `${name}/notes.md`]))(
  "with only the machine-global rules, staging %s still reaches semgrep",
  (staged) => {
    expect(semgrepStarts(staged)).toBe(true);
  },
);

test("a repository with its own semgrep rules sends every staged file to semgrep", () => {
  expect(semgrepStarts("docs/notes.md", true)).toBe(true);
});

// checks/pre-commit-oxlint in a repo whose HEAD holds `committed`, then `staged` is staged.
function oxlintRun(committed: Record<string, string>, staged: Record<string, string>) {
  dir = mkdtempSync(join(tmpdir(), "global-hooks-"));
  sh(dir, "git init -q && git config user.email t@t && git config user.name t");
  for (const [name, content] of Object.entries(committed)) writeFileSync(join(dir, name), content);
  sh(dir, `git add -- ${Object.keys(committed).join(" ")} && git commit -q -m seed -m 'oxlint fixture'`);
  for (const [name, content] of Object.entries(staged)) writeFileSync(join(dir, name), content);
  sh(dir, `git add -- ${Object.keys(staged).join(" ")}`);
  return sh(dir, join(checks, "pre-commit-oxlint"));
}

// More than 4 parameters breaks the dotfiles readability rules and no oxlint default.
const fiveParams = (name: string) => `export function ${name}(a, b, c, d, e) {\n  return a + b + c + d + e;\n}\n`;

test("pre-commit-oxlint passes a commit that leaves a committed finding as it was", () => {
  const r = oxlintRun({ "a.ts": fiveParams("old") }, { "a.ts": fiveParams("old") + "export const ok = 1;\n" });
  expect(r.status).toBe(0);
});

test("pre-commit-oxlint blocks a commit that adds a finding", () => {
  const r = oxlintRun({ "a.ts": fiveParams("old") }, { "a.ts": fiveParams("old") + fiveParams("added") });
  expect(r.status).toBe(1);
  expect(r.out).toContain("a.ts:4 ");
});

test("pre-commit-oxlint leaves the dotfiles rules out of a repo with its own ESLint config", () => {
  const r = oxlintRun(
    { "eslint.config.js": "export default [];\n", "a.ts": "export const ok = 1;\n" },
    { "a.ts": fiveParams("added") },
  );
  expect(r.status).toBe(0);
});

// complexity is 1 + one per branch; the finding sits on the function header.
const branchy = (branches: number) =>
  `export function f(x) {\n${Array.from({ length: branches }, (_, i) => `  if (x === ${i}) return ${i};\n`).join("")}  return -1;\n}\n`;

test("pre-commit-oxlint treats a finding whose number changed as the committed one", () => {
  const r = oxlintRun({ "a.ts": branchy(12) }, { "a.ts": branchy(11) });
  expect(r.status).toBe(0);
});
