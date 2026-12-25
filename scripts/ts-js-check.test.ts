import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const cli = join(import.meta.dir, "ts-js-check");
const sharedViolation = "export type Unsafe = any;\n";
const clean = "export const value = 1;\n";
const forbidConsole = JSON.stringify({ rules: { "no-console": "error", "typescript/no-explicit-any": "off" } });
let cwd: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "ts js project-"));
});

afterEach(() => rmSync(cwd, { recursive: true, force: true }));

function put(name: string, text: string, mode = 0o644) {
  mkdirSync(dirname(join(cwd, name)), { recursive: true });
  writeFileSync(join(cwd, name), text, { mode });
}

function run(...cmd: string[]) {
  const env = { HOME: cwd, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", NO_COLOR: "1" };
  const r = Bun.spawnSync(cmd, { cwd, env });
  return { status: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
}

function git(...args: string[]) {
  const r = run("git", ...args);
  expect(r.status, r.out).toBe(0);
  return r.out;
}

test("shared rules catch explicit any without a project config and leave files untouched", () => {
  const name = "--fix ; note.ts";
  put(name, sharedViolation);
  const result = run(cli);
  expect(result.status, result.out).toBe(1);
  expect(result.out).toContain("no-explicit-any");
  expect(readFileSync(join(cwd, name), "utf8")).toBe(sharedViolation);
});

test("shared rules expose hidden writes, ambiguous names and branches while allowing explicit control flow", () => {
  put(
    "state.js",
    `export function update(state, item) {
      if ((state.ready = item.ready)) return (state.id = item.id);
      const ids = item.children.map(item => item.id);
      switch (item.kind) {
        case "reset": state.id = null;
        case "copy": state.ids = ids;
      }
      return state.ready ? 1 : ids.length ? 2 : 3;
    }`,
  );
  const r = run(cli);
  expect(r.status, r.out).toBe(1);
  for (const rule of ["no-cond-assign", "no-return-assign", "no-shadow", "no-fallthrough", "no-nested-ternary"]) {
    expect(r.out).toContain(rule);
  }
  put(
    "state.js",
    `export function update(state, item) {
      state.ready = item.ready;
      if (state.ready) {
        state.id = item.id;
        return state.id;
      }
      const ids = item.children.map(child => child.id);
      switch (item.kind) {
        case "reset": state.id = null; break;
        case "copy": state.ids = ids; break;
      }
      return ids.length ? 2 : 3;
    }`,
  );
  const readable = run(cli);
  expect(readable.status, readable.out).toBe(0);
});

test("a nested project cannot waive shared rules; both violations are reported even when the first fails", () => {
  put("app/.oxlintrc.json", forbidConsole);
  put("app/a.ts", sharedViolation);
  const shared = run(cli);
  expect(shared.status, shared.out).toBe(1);
  expect(shared.out).toContain("no-explicit-any");
  put("app/b.js", "console.log(1);\n");
  const both = run(cli);
  expect(both.status, both.out).toBe(1);
  expect(both.out).toContain("no-console");
  expect(both.out).toContain("no-explicit-any");
  put("app/a.ts", clean);
  const project = run(cli);
  expect(project.status, project.out).toBe(1);
  expect(project.out).toContain("no-console");
});

test.each(["biome.json", ".biome.jsonc"])("%s applies rules without running the fix script", (config: string) => {
  put(config, JSON.stringify({ linter: { rules: { suspicious: { noConsole: "error" } } } }));
  put("package.json", JSON.stringify({ scripts: { lint: "biome check --write" } }));
  put("a.mjs", "console.log( 1 );\n");
  const r = run(cli);
  expect(r.status, r.out).toBe(1);
  expect(r.out).toContain("noConsole");
  expect(readFileSync(join(cwd, "a.mjs"), "utf8")).toBe("console.log( 1 );\n");
});

test("generated files alone pass, but a source directory named build still gets checked", () => {
  git("init", "-q");
  put("build/out.js", "debugger;\n");
  put("vendor.min.js", "debugger;\n");
  git("add", ".");
  expect(run(cli, "--staged").status).toBe(0);
  expect(run(cli, "--changed").status).toBe(0);
  put("src/build/index.ts", sharedViolation);
  git("add", ".");
  const r = run(cli, "--staged");
  expect(r.status, r.out).toBe(1);
  expect(r.out).toContain("no-explicit-any");
});

test("changed uses current versions, including untracked files, but not unchanged or ignored files", () => {
  git("init", "-q");
  put("unchanged.ts", sharedViolation);
  put("tracked.cts", clean);
  put(".gitignore", "ignored.ts\n");
  git("add", ".");
  git("-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "-qm", "base");
  put("ignored.ts", sharedViolation);
  put("build/output.js", "debugger;\n");
  symlinkSync("unchanged.ts", join(cwd, "link.ts"));
  expect(run(cli, "--changed").status).toBe(0);
  put("tracked.cts", sharedViolation);
  put("new.tsx", sharedViolation);
  put("added.mts", sharedViolation);
  git("add", "added.mts");
  const r = run(cli, "--changed");
  expect(r.status, r.out).toBe(1);
  for (const name of ["tracked.cts", "new.tsx", "added.mts"]) expect(r.out).toContain(name);
  expect(r.out).not.toContain("unchanged.ts");
  expect(r.out).not.toContain("ignored.ts");
});

test("staged checks the index source and configuration without touching partial edits or staging", () => {
  git("init", "-q");
  put(".oxlintrc.json", forbidConsole);
  put("a.cjs", "console.log(1);\n");
  git("add", ".");
  put(".oxlintrc.json", "{}");
  const commonJS = "module.exports = 1;\n";
  put("a.cjs", commonJS);
  const before = git("ls-files", "--stage");
  const r = run(cli, "--staged");
  expect(r.status, r.out).toBe(1);
  expect(r.out).toContain("no-console");
  const working = run(cli, "--changed");
  expect(working.status, working.out).toBe(0);
  expect(git("ls-files", "--stage")).toEqual(before);
  expect(readFileSync(join(cwd, "a.cjs"), "utf8")).toBe(commonJS);
  git("add", ".");
  put("a.cjs", "debugger;\n");
  expect(run(cli, "--staged").status).toBe(0);
});

test("staged ESLint uses installed local dependencies and only paths from the selected project", () => {
  git("init", "-q");
  put("eslint.config.js", "export default [];\n");
  put("src/a b.jsx", clean);
  git("add", ".");
  put("other.js", clean);
  put("node_modules/.bin/eslint", '#!/bin/sh\nfor f do test ! -f "$f" || echo "local:$f"; done\nexit 1\n', 0o755);
  const r = run(cli, "--staged");
  expect(r.status, r.out).toBe(1);
  expect(r.out).toContain("local:./src/a b.jsx");
  expect(r.out).not.toContain("other.js");
});

test("a staged subproject uses its own config and installed binaries without linting siblings", () => {
  git("init", "-q");
  put("outside.ts", sharedViolation);
  put("app/a.js", clean);
  put("app/.oxlintrc.json", "{}");
  git("add", ".");
  put("app/node_modules/.bin/oxlint", "#!/bin/sh\necho local-oxlint\nexit 1\n", 0o755);
  const repo = cwd;
  cwd = join(repo, "app");
  const r = run(cli, "--staged");
  cwd = repo;
  expect(r.status, r.out).toBe(1);
  expect(r.out).toContain("local-oxlint");
  expect(r.out).not.toContain("outside.ts");
});

test("package scopes inherit root lint rules and hoisted tools without checking siblings", () => {
  git("init", "-q");
  put(".oxlintrc.json", forbidConsole);
  put("packages/other/bad.ts", sharedViolation);
  put("packages/app/main.js", "console.log(1);\n");
  git("add", ".oxlintrc.json", "packages/other/bad.ts", "packages/app/main.js");
  put("node_modules/.bin/oxlint", '#!/bin/sh\necho shared-binary\nexec "$TS_JS_OXLINT" "$@"\n', 0o755);
  const repo = cwd;
  cwd = join(repo, "packages/app");
  const results = [run(cli), run(cli, "--changed"), run(cli, "--staged")];
  cwd = repo;
  for (const r of results) {
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain("shared-binary");
    expect(r.out).toContain("no-console");
    expect(r.out).not.toContain("bad.ts");
  }
});

test("an invalid manifest fails closed without masking global diagnostics; unsafe flags are refused", () => {
  put("package.json", "{");
  put("a.ts", sharedViolation);
  const r = run(cli);
  expect(r.status, r.out).toBe(2);
  expect(r.out).toContain("no-explicit-any");
  expect(run(cli, "--fix").status).toBe(2);
  expect(run(cli, "--staged", "--changed").status).toBe(2);
});
