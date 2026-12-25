import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

const globalConfig = resolve(import.meta.dir, "../.oxlintrc.json");
const repo = Bun.spawnSync(["git", "rev-parse", "--show-toplevel"]);
const root = repo.exitCode === 0 ? repo.stdout.toString().replace(/\n$/, "") : process.cwd();
const excluded = /(^|\/)(node_modules|vendor|\.git)\/|^(dist|build|coverage|\.next|\.nuxt|\.turbo)\//;
const source = /\.(?:[cm]?[jt]s|[jt]sx)$/;

function git(...args: string[]) {
  const result = Bun.spawnSync(["git", ...args], { stderr: "inherit" });
  if (result.exitCode !== 0) throw new Error(`git ${args[0]} failed`);
  return result.stdout.toString();
}

function* walk(dir = ""): Generator<string> {
  for (const entry of readdirSync(dir || ".", { withFileTypes: true })) {
    const name = join(dir, entry.name);
    if (entry.isFile()) yield name;
    if (entry.isDirectory() && !excluded.test(`${name}/`)) yield* walk(name);
  }
}

function candidates(scope?: string) {
  const others = ["--others", "--exclude-standard", "-z"];
  if (!scope) {
    if (repo.exitCode !== 0) return walk();
    return git("ls-files", "--cached", ...others).split("\0");
  }
  const diff = ["diff", "--relative", "--no-renames", "--name-only", "--diff-filter=AMT", "-z"];
  let paths = git(...diff, "--cached");
  if (scope === "--changed") paths += git(...diff) + git("ls-files", ...others);
  return paths.split("\0");
}

function linkDependencies(dir: string, cwd: string) {
  if (dir === root) return;
  const installed = join(root, relative(dir, cwd), "node_modules");
  const deps = join(cwd, "node_modules");
  if (existsSync(installed) && !lstatSync(deps, { throwIfNoEntry: false })) symlinkSync(installed, deps);
}

type Tool = "eslint" | "biome" | "oxlint";

function configured(dir: string) {
  const files: string[] = readdirSync(dir);
  const tools: Tool[] = [];
  if (files.some((f) => /^eslint\.config\.[cm]?[jt]s$|^\.eslintrc(?:\.|$)/.test(f))) tools.push("eslint");
  if (files.some((f) => /^\.?biome\.jsonc?$/.test(f))) tools.push("biome");
  if (files.some((f) => /^\.oxlintrc\.jsonc?$|^oxlint\.config\.[cm]?[jt]s$/.test(f))) tools.push("oxlint");
  if (files.includes("package.json")) {
    const pkg: unknown = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) throw new Error(`Invalid ${dir}/package.json`);
    if ("eslintConfig" in pkg && !tools.includes("eslint")) tools.push("eslint");
  }
  return tools;
}

type Checks = Map<Tool, string[]>;

function checksFor(groups: Map<string, Checks>, cwd: string) {
  const cached = groups.get(cwd);
  if (cached) return cached;
  const checks: Checks = new Map();
  for (const tool of configured(cwd)) checks.set(tool, []);
  groups.set(cwd, checks);
  return checks;
}

function projectChecks(dir: string, files: string[]) {
  const groups = new Map<string, Checks>();
  for (const file of files) {
    const seen = new Set<Tool>();
    for (let folder = dirname(file); ; folder = dirname(folder)) {
      const checks = checksFor(groups, join(dir, folder));
      addTargets(checks, seen, folder, file);
      if (folder === ".") break;
    }
  }
  for (const cwd of groups.keys()) linkDependencies(dir, cwd);
  return groups;
}

function addTargets(checks: Checks, seen: Set<Tool>, folder: string, file: string) {
  for (const [tool, targets] of checks) {
    if (!seen.has(tool)) targets.push(`./${relative(folder, file)}`);
    seen.add(tool);
  }
}

function projectBinary(tool: Tool, cwd: string, dir: string) {
  for (let path = cwd; ; path = dirname(path)) {
    const bin = join(path, "node_modules/.bin", tool);
    if (lstatSync(bin, { throwIfNoEntry: false })) return bin;
    if (path === dir) return tool;
  }
}

function run(label: string, cwd: string, cmd: string[], files: string[]) {
  console.error(`ts-js-check: ${label} (${files.length} files)`);
  let status = 0;
  // Bound argv even on large checkouts. Never invoke a linter with no targets.
  for (let i = 0; i < files.length; i += 500) {
    const result = Bun.spawnSync([...cmd, ...files.slice(i, i + 500)], { cwd, stdout: "inherit", stderr: "inherit" });
    if (result.exitCode !== 0) status = 1;
  }
  return status;
}

function projectLint(dir: string, cwd: string, tool: Tool, files: string[]) {
  try {
    const bin = projectBinary(tool, cwd, dir);
    const args = tool === "biome" ? ["lint", "--no-errors-on-unmatched"] : ["--no-error-on-unmatched-pattern", "--"];
    return run(`${tool} (project)`, cwd, [bin, ...args], files);
  } catch (error) {
    console.error(`ts-js-check: ${tool} (project):`, error instanceof Error ? error.message : error);
    return 2;
  }
}

function lint(dir: string, files: string[]) {
  let status = 0;
  let groups: Map<string, Checks>;
  try {
    groups = projectChecks(dir, files);
  } catch (error) {
    console.error("ts-js-check: project:", error instanceof Error ? error.message : error);
    groups = new Map();
    status = 2;
  }
  for (const [cwd, checks] of groups) {
    for (const [tool, targets] of checks) {
      if (targets.length) status = Math.max(status, projectLint(dir, cwd, tool, targets));
    }
  }
  const oxlint = process.env.TS_JS_OXLINT;
  if (!oxlint) throw new Error("Missing global oxlint");
  // Oxlint resolves ignorePatterns relative to the config, including in this repo's index snapshot.
  const config = root === dirname(globalConfig) ? join(dir, ".oxlintrc.json") : globalConfig;
  const cmd = [
    oxlint,
    "-c",
    config,
    "--disable-nested-config",
    "--no-ignore",
    "--no-error-on-unmatched-pattern",
    "--deny-warnings",
    "--",
  ];
  return Math.max(status, run("oxlint (dotfiles)", dir, cmd, files));
}

function sources(scope?: string) {
  // Select from cwd, then resolve configs and installed tools up to the Git root.
  const prefix = root === process.cwd() ? "" : git("rev-parse", "--show-prefix").replace(/\n$/, "");
  const names = new Set<string>();
  for (const name of candidates(scope)) {
    if (source.test(name) && !excluded.test(name)) names.add(`./${prefix}${name}`);
  }
  return names;
}

function regularSource(dir: string, name: string) {
  // Git's spelling can differ from the filesystem's case or Unicode normalization.
  for (let parent = dirname(name); parent !== "."; parent = dirname(parent)) {
    if (!lstatSync(join(dir, parent), { throwIfNoEntry: false })?.isDirectory()) return false;
  }
  return lstatSync(join(dir, name), { throwIfNoEntry: false })?.isFile();
}

function parseScope(args: string[]) {
  const [scope] = args;
  if (!args.length) return;
  if (args.length === 1 && (scope === "--staged" || scope === "--changed")) return scope;
  throw new Error("Usage: ts-js-check [--changed|--staged]");
}

function main(args: string[]) {
  const scope = parseScope(args);
  const names = sources(scope);
  if (!names.size) return 0;
  const tmp = scope === "--staged" ? realpathSync(mkdtempSync(join(tmpdir(), "ts-js-check-"))) : undefined;
  try {
    if (tmp) git("-C", root, "checkout-index", "--all", `--prefix=${tmp}/`);
    const dir = tmp ?? root;
    const files = [...names].filter((name) => regularSource(dir, name));
    return files.length ? lint(dir, files) : 0;
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error("ts-js-check:", error instanceof Error ? error.message : error);
  process.exitCode = 2;
}
