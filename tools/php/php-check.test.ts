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

test("below PHP 8.0 shared Mago warns without blocking the next CLI check, edits or commits", () => {
  project(JSON.stringify({ config: { platform: { php: "7.4.33" } }, require: { php: "^8.2" } }));
  git("init", "-q");
  const file = join(cwd, "debug.php");
  writeFileSync(file, "<?php\nvar_dump(1);\n");
  writeFileSync(join(cwd, "pint.json"), "{}");
  writeFileSync(join(cwd, "vendor/bin/pint"), '#!/bin/sh\necho "checked $1"\nexit 1\n', { mode: 0o755 });
  git("add", "debug.php", "composer.json");
  const result = check("mago", "ecs");
  const warning = "warning: skipping Mago for PHP 7.4";
  expect(result.stderr.toString()).toContain(warning);
  expect(result.stderr.toString()).not.toContain("--php-version");
  expect(result.stdout.toString()).toContain("checked --test");
  expect(result.exitCode).toBe(1);
  const edited = run([join(scripts, "lint-on-edit")], JSON.stringify({ cwd, tool_input: { file_path: file } }));
  expect(edited.stderr.toString()).toContain(warning);
  expect(edited.stdout.toString()).toBe("");
  const commit = run([hook]);
  expect(commit.stderr.toString()).toContain(warning);
  expect(commit.exitCode).toBe(0);
  rmSync(join(cwd, "pint.json"));
  rmSync(join(cwd, "vendor/bin/pint"));
  const style = run([hook]);
  expect(style.exitCode).toBe(1);
  expect(style.stderr.toString()).toContain("ECS");
  expect(style.stderr.toString()).not.toContain("Mago no-debug-symbols");
});

test("PHP 8.0 still runs shared Mago on CLI, edit and staged files", () => {
  project(JSON.stringify({ require: { php: "^8.0" } }));
  git("init", "-q");
  const file = join(cwd, "debug.php");
  writeFileSync(file, "<?php\nvar_dump(1);\n");
  writeFileSync(join(cwd, "pint.json"), "{}");
  git("add", "debug.php", "composer.json");
  const result = check("--staged", "mago");
  const log = result.stderr.toString() + result.stdout.toString();
  expect(log).toContain("--php-version 8.0 lint");
  expect(log).toContain("no-debug-symbols");
  expect(result.exitCode).toBe(1);
  expect(JSON.parse(edit(file)).reason).toContain("Mago no-debug-symbols");
  const commit = run([hook]);
  expect(commit.exitCode).toBe(1);
  expect(commit.stderr.toString()).toContain("Mago no-debug-symbols");
});

test("a project-owned Mago still runs on a PHP 7 target", () => {
  project(JSON.stringify({ require: { php: "^7.4" } }));
  writeFileSync(join(cwd, "mago.toml"), "");
  writeFileSync(join(cwd, "vendor/bin/mago"), '#!/bin/sh\necho "$*"\n', { mode: 0o755 });
  const result = check("mago");
  expect(result.exitCode).toBe(0);
  expect(result.stderr.toString()).not.toContain("skipping Mago");
  expect(result.stdout.toString()).toContain("--config mago.toml lint");
});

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

test("--changed checks staged, unstaged and untracked PHP files, never the rest of the project", () => {
  const { file, legacy } = legacyRepo();
  const issue = "<?php\nvar_dump(1);\n";
  writeFileSync(join(cwd, "unchanged.php"), issue);
  writeFileSync(join(cwd, "removed.php"), issue);
  writeFileSync(join(cwd, ".gitignore"), "ignored.php\n");
  git("add", ".");
  git("-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "-qm", "fixtures");
  git("rm", "-q", "removed.php");
  writeFileSync(join(cwd, "staged.php"), issue);
  git("add", "staged.php");
  writeFileSync(file, legacy + "// edit\n");
  for (const path of ["-new ; file.php", "ignored.php", "vendor/dep.php", "template.blade.php"]) {
    writeFileSync(join(cwd, path), issue);
  }
  symlinkSync("unchanged.php", join(cwd, "link.php"));
  const result = check("--changed", "mago");
  const log = result.stdout.toString() + result.stderr.toString();
  expect(result.exitCode, log).toBe(1);
  for (const path of ["staged.php", "old file.php", "-new ; file.php"]) expect(log).toContain(`${path}:2`);
  expect(log).not.toMatch(/(?:unchanged|removed|ignored|dep|template\.blade|link)\.php/);
});

test("--staged checks the index even when the working file is clean or missing", () => {
  const { file, legacy } = legacyRepo();
  writeFileSync(file, legacy + "var_dump(2);\n");
  git("add", "old file.php");
  const clean = "<?php\n\ndeclare(strict_types=1);\n\nreturn 42;\n";
  writeFileSync(file, clean);
  const staged = check("--staged", "mago");
  expect(staged.exitCode).toBe(1);
  expect(staged.stdout.toString() + staged.stderr.toString()).toContain("old file.php:5");
  expect(readFileSync(file, "utf8")).toBe(clean);
  expect(check("--changed", "mago").exitCode).toBe(0);
  rmSync(file);
  expect(check("--staged", "mago").exitCode).toBe(1);
  expect(check("--changed", "mago").exitCode).toBe(0);
});

test("empty scopes never launch a full check; invalid scopes and non-repositories fail", () => {
  project();
  expect(check("--changed").exitCode).toBe(2);
  git("init", "-q");
  writeFileSync(join(cwd, "composer.json"), "{");
  for (const flag of ["--changed", "--staged"]) {
    expect(check(flag).exitCode).toBe(0);
    expect(check(flag, "unknown").exitCode).toBe(2);
  }
  expect(check("--changed", "--staged").exitCode).toBe(2);
});

test("scoped checks pass just the selected paths to Composer and configured tools", () => {
  project(JSON.stringify({ scripts: { lint: "./vendor/bin/phpstan analyze -c phpstan.neon" } }));
  git("init", "-q");
  writeFileSync(join(cwd, ".gitignore"), "vendor/\n");
  writeFileSync(join(cwd, "ecs.php"), "<?php");
  writeFileSync(join(cwd, "phpstan.neon"), "parameters:\n  level: 5\n");
  for (const tool of ["phpstan", "ecs"]) {
    writeFileSync(join(cwd, "vendor/bin", tool), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
  }
  git("add", ".");
  git("-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "-qm", "config");
  writeFileSync(join(cwd, "new ; file.php"), "<?php");
  git("add", ".");
  for (const flag of ["--changed", "--staged"]) {
    const result = check(flag, "phpstan", "ecs");
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(result.stdout.toString()).toBe(
      "analyze\n-c\nphpstan.neon\n./new ; file.php\ncheck\n-c\necs.php\n./new ; file.php\n",
    );
  }
});

test("without tool names both scopes run all checks on a new file, not unchanged violations", () => {
  legacyRepo();
  writeFileSync(join(cwd, "fresh.php"), "<?php\n\ndeclare(strict_types=1);\n\nreturn 42;\n");
  git("add", "fresh.php");
  for (const flag of ["--changed", "--staged"]) {
    const result = check(flag);
    const log = result.stderr.toString() + result.stdout.toString();
    expect(result.exitCode, log).toBe(0);
    for (const tool of ["phpstan", "ecs", "rector", "mago"]) {
      expect(log).toMatch(new RegExp(`php-check: ${tool} .*fresh\\.php`));
    }
  }
}, 15000);

test("scoped checks reject Composer scripts with fixed targets instead of checking unrelated files", () => {
  project(JSON.stringify({ scripts: { lint: "phpstan analyse --level=5 src", cs: "phpcs --file-list=files.txt" } }));
  git("init", "-q");
  writeFileSync(join(cwd, "new.php"), "<?php");
  for (const [tool, script] of [
    ["phpstan", "lint"],
    ["ecs", "cs"],
  ] as const) {
    const result = check("--changed", tool);
    expect(result.exitCode).toBe(2);
    expect(result.stderr.toString()).toContain(`Cannot limit Composer script '${script}'`);
  }
});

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
