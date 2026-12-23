import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const scripts = resolve(import.meta.dir, "../../scripts");
const cli = join(scripts, "php-check");
const hook = resolve(import.meta.dir, "../../git/global-hooks/checks/pre-commit-php");
let cwd: string;
afterEach(() => {
  if (cwd) rmSync(cwd, { recursive: true, force: true });
});

function project(composer = "{}") {
  cwd = mkdtempSync(join(tmpdir(), "php project-"));
  mkdirSync(join(cwd, "vendor/bin"), { recursive: true });
  writeFileSync(join(cwd, "composer.json"), composer);
}

function check(...args: string[]) {
  return Bun.spawnSync([cli, ...args], { cwd, env: { HOME: cwd, PATH: process.env.PATH } });
}

test("a configured analyser keeps its own targets and level even when a different check fails", () => {
  project();
  writeFileSync(join(cwd, "phpstan.neon.dist"), "parameters:\n  level: 5\n");
  writeFileSync(join(cwd, "phpstan.neon"), "includes: [phpstan.neon.dist]\n");
  writeFileSync(join(cwd, ".php-cs-fixer.dist.php"), "<?php");
  writeFileSync(join(cwd, "vendor/bin/phpstan"), '#!/bin/sh\necho "$*"\n', { mode: 0o755 });
  writeFileSync(join(cwd, "vendor/bin/php-cs-fixer"), '#!/bin/sh\necho "$*"\nexit 3\n', { mode: 0o755 });
  const result = check("ecs", "phpstan");
  expect(result.exitCode).toBe(1);
  expect(result.stdout.toString()).toBe("fix --dry-run --config=.php-cs-fixer.dist.php\nanalyse -c phpstan.neon\n");
});

test("a custom check script wins, but an auto-fix script does not run", () => {
  project(
    JSON.stringify({ scripts: { fix: "ecs check --fix", stanCheck: ["./vendor/bin/phpstan analyse -c custom.neon"] } }),
  );
  mkdirSync(join(cwd, "libConfig"));
  writeFileSync(join(cwd, "libConfig/ecs.php"), "<?php");
  writeFileSync(join(cwd, "vendor/bin/ecs"), '#!/bin/sh\necho "$*"\n', { mode: 0o755 });
  writeFileSync(join(cwd, "vendor/bin/phpstan"), '#!/bin/sh\necho "$*"\n', { mode: 0o755 });
  const result = check("phpstan", "ecs");
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(result.stdout.toString()).toContain("analyse -c custom.neon\ncheck -c libConfig/ecs.php");
});

test("hidden and distribution configs still belong to the project", () => {
  project();
  writeFileSync(join(cwd, ".phpstan.neon"), "parameters:\n  level: 2\n");
  writeFileSync(join(cwd, "mago.dist.yaml"), "");
  for (const tool of ["phpstan", "mago"]) {
    writeFileSync(join(cwd, "vendor/bin", tool), '#!/bin/sh\necho "$*"\n', { mode: 0o755 });
  }
  const result = check("phpstan", "mago");
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(result.stdout.toString()).toBe("analyse -c .phpstan.neon\n--workspace . --config mago.dist.yaml lint\n");
});

test("PHP interpreter flags keep the project's PHPStan level and paths", () => {
  project(JSON.stringify({ scripts: { stan: "@php -d memory_limit=-1 vendor/bin/phpstan analyse --level=5 app" } }));
  writeFileSync(join(cwd, "vendor/bin/phpstan"), "<?php echo implode(' ', array_slice($argv, 1));");
  const result = check("phpstan");
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(result.stdout.toString()).toBe("analyse --level=5 app");
});

test("a project can set the Mago target from the running PHP version", () => {
  const lint = `./vendor/bin/mago --workspace . --config ./libConfig/mago.toml --php-version="$(php -r 'echo PHP_VERSION;')" lint`;
  project(JSON.stringify({ scripts: { magoCheck: [lint] } }));
  mkdirSync(join(cwd, "libConfig"));
  writeFileSync(join(cwd, "libConfig/mago.toml"), "");
  writeFileSync(join(cwd, "vendor/bin/mago"), '#!/bin/sh\necho "$*"\n', { mode: 0o755 });
  const result = check("mago");
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(result.stdout.toString()).toMatch(/--php-version=\d+\.\d+\.\d+\S* lint/);
});

test("an invalid manifest or a declared but missing formatter never triggers global formatting", () => {
  project("{");
  expect(check("ecs").exitCode).toBe(2);
  writeFileSync(join(cwd, "composer.json"), '{"require-dev":{"laravel/pint":"^1"}}');
  const result = check("ecs");
  expect(result.exitCode).toBe(2);
  expect(result.stderr.toString()).toContain("vendor/bin/pint");
});

test("strict fallback catches an untyped parameter without rewriting source", () => {
  project();
  const file = join(cwd, "space ; name.php");
  const source = "<?php\nfunction greet($name): string { return $name; }\n";
  writeFileSync(file, source);
  const result = check("phpstan");
  expect(result.exitCode).toBe(1);
  expect(result.stdout.toString()).toContain("missingType.parameter");
  expect(readFileSync(file, "utf8")).toBe(source);
});

function run(args: string[], stdin = "") {
  return Bun.spawnSync(args, {
    cwd,
    env: { HOME: cwd, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1" },
    stdin: Buffer.from(stdin),
  });
}

function git(...args: string[]) {
  const result = run(["git", "-c", "core.hooksPath=/dev/null", ...args]);
  expect(result.exitCode, result.stderr.toString()).toBe(0);
}

function edit(file: string) {
  return run(
    [join(scripts, "lint-on-edit")],
    JSON.stringify({ cwd, tool_input: { file_path: file } }),
  ).stdout.toString();
}

test("edits check syntax even when the project owns Mago, without executing project code", () => {
  project();
  writeFileSync(join(cwd, "vendor/autoload.php"), '<?php throw new Exception("project loaded");');
  const file = join(cwd, "demo.php");
  writeFileSync(file, "<?php\nvar_dump(1);\n");
  expect(JSON.parse(edit(file)).reason).toContain("Mago");
  writeFileSync(join(cwd, "mago.toml"), "");
  expect(edit(file)).toBe("");
  writeFileSync(file, "<?php\nif (\n");
  expect(JSON.parse(edit(file)).reason).toContain("demo.php");
});

function legacyRepo() {
  project();
  git("init", "-q");
  const file = join(cwd, "old file.php");
  const legacy = "<?php\nvar_dump(1);\n// first\n// second\n";
  writeFileSync(file, legacy);
  git("add", ".");
  git("-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "-qm", "seed");
  return { file, legacy };
}

test("edit and commit reject new Mago findings but allow untouched ones, even with unstaged edits", () => {
  const { file, legacy } = legacyRepo();
  writeFileSync(join(cwd, "pint.json"), "{}");
  const unchanged = legacy + "// unrelated\n";
  writeFileSync(file, unchanged);
  git("add", ".");
  expect(edit(file)).toBe("");
  const old = run([hook]);
  expect(old.exitCode, old.stderr.toString()).toBe(0);
  writeFileSync(file, legacy + "var_dump(2);\n");
  git("add", ".");
  writeFileSync(file, unchanged);
  const added = run([hook]);
  expect(added.exitCode).toBe(1);
  expect(added.stderr.toString()).toContain("old file.php:5 Mago");
});

test("a real commit ignores PHP symlinks but blocks moving a flagged line", () => {
  const { file } = legacyRepo();
  writeFileSync(join(cwd, "pint.json"), "{}");
  symlinkSync(hook, join(cwd, ".git/hooks/pre-commit"));
  symlinkSync("old file.php", join(cwd, "link.php"));
  git("add", "link.php");
  const commit = ["git", "-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "-qm", "change"];
  const link = run(commit);
  expect(link.exitCode, link.stderr.toString()).toBe(0);
  writeFileSync(file, "<?php\n// first\n// second\nvar_dump(1);\n");
  git("add", "old file.php");
  const moved = run(commit);
  expect(moved.exitCode).toBe(1);
  expect(moved.stderr.toString()).toContain("old file.php:4 Mago");
});

test("commit checks ECS against HEAD unless the project owns formatting", () => {
  const { file, legacy } = legacyRepo();
  writeFileSync(join(cwd, "mago.toml"), "");
  writeFileSync(file, legacy + "// unrelated\n");
  git("add", ".");
  const old = run([hook]);
  expect(old.exitCode, old.stderr.toString()).toBe(0);
  writeFileSync(file, legacy + "$x = 1 == 2;\n");
  git("add", ".");
  const style = run([hook]);
  expect(style.exitCode).toBe(1);
  expect(style.stderr.toString()).toContain("ECS");
  writeFileSync(join(cwd, ".php-cs-fixer.php"), '<?php throw new Exception("project loaded");');
  expect(run([hook]).exitCode).toBe(0);
});
