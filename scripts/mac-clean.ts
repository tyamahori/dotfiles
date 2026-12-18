import { spawnSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = realpathSync(process.env.HOME ?? "");
const caches = {
  uv: ".cache/uv",
  pnpm: "Library/pnpm/store",
  bun: ".bun/install/cache",
  npm: ".npm/_cacache",
};
const locations = {
  ...caches,
  npx: ".npm/_npx",
  Homebrew: "Library/Caches/Homebrew",
  JetBrains: "Library/Caches/JetBrains",
  "JetBrains support": "Library/Application Support/JetBrains",
  Chrome: "Library/Caches/Google/Chrome",
  Playwright: "Library/Caches/ms-playwright",
  Puppeteer: ".cache/puppeteer",
  Ollama: ".ollama/models",
  OrbStack: "Library/Group Containers/HUAQ24HBR6.dev.orbstack",
  Projects: "project",
  Worktrees: ".herdr/worktrees",
  "Herdr traces": ".local/state/herdr/gpui/traces",
  "OMP sessions": ".omp/agent/sessions",
  "OMP cache": ".omp/agent/cache",
  "Claude Desktop": "Library/Application Support/Claude",
  "Claude Code": ".claude/projects",
  Codex: ".codex/sessions",
  Downloads: "Downloads",
};
type Manager = keyof typeof caches;
type Snapshot = { time: string; free: number; sizes: Record<string, number | null> };
const usage = `mac-clean                 容量診断と前回比を記録（削除なし）
mac-clean --history       過去30回の空き容量と増減を表示
mac-clean --interactive   診断後、キャッシュごとに確認して整理`;

// Check each component, including dangling symlinks, before measuring or writing.
function directory(relative: string, create = false): boolean {
  let path = home;
  for (const part of relative.split("/")) {
    path = join(path, part);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error(`ディレクトリ以外またはリンク: ${path}`);
    if (!stat) {
      if (!create) return false;
      mkdirSync(path, { mode: 0o700 });
    }
  }
  return true;
}

function measure(relative: string): number | null {
  try {
    if (!directory(relative)) return 0;
    const result = spawnSync("/usr/bin/du", ["-skx", join(home, relative)], { encoding: "utf8", timeout: 120_000 });
    const bytes = Number.parseInt(result.stdout, 10) * 1024;
    if (result.status === 0 && Number.isSafeInteger(bytes)) return bytes;
    console.error(`計測失敗: ~/${relative} (${result.error?.message ?? result.stderr.trim().split("\n")[0]})`);
  } catch (error) {
    console.error(String(error));
  }
  return null;
}

function space() {
  const { bsize, blocks, bavail } = statfsSync(home);
  return { free: bavail * bsize, total: blocks * bsize };
}

function format(bytes: number, signed = false) {
  const prefix = signed && bytes > 0 ? "+" : "";
  const abs = Math.abs(bytes);
  if (abs >= 1e9) return `${prefix}${(bytes / 1e9).toFixed(2)} GB`;
  if (abs >= 1e6) return `${prefix}${(bytes / 1e6).toFixed(2)} MB`;
  return `${prefix}${Math.round(bytes / 1024)} KiB`;
}

function delta(now: number, before?: number | null) {
  return before == null ? "—" : format(now - before, true);
}

const state = ".local/state/mac-clean";
const file = join(home, state, "history.json");
function history(): Snapshot[] {
  if (!directory(state)) return [];
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return [];
  if (!stat.isFile() || stat.size > 1_000_000) throw new Error(`履歴を確認してください: ${file}`);
  const data = readFileSync(file, "utf8");
  try {
    const rows: unknown = JSON.parse(data);
    if (Array.isArray(rows) && rows.every(validSnapshot)) return rows;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  throw new Error(`履歴の形式が不正です: ${file}`);
}

function validSnapshot(row: Snapshot) {
  return (
    typeof row?.time === "string" &&
    new Date(row.time).toJSON() === row.time &&
    Number.isSafeInteger(row.free) &&
    row.sizes != null &&
    typeof row.sizes === "object" &&
    Object.values(row.sizes).every((size) => size === null || Number.isSafeInteger(size))
  );
}

function record(rows: Snapshot[], sizes: Snapshot["sizes"]) {
  const disk = space();
  rows.push({ time: new Date().toISOString(), free: disk.free, sizes: { ...sizes } });
  directory(state, true);
  const temp = `${file}.${process.pid}`;
  writeFileSync(temp, JSON.stringify(rows.slice(-30)), { flag: "wx", mode: 0o600 });
  renameSync(temp, file);
  console.log(`空き容量 ${format(disk.free)} / ${format(disk.total)}（前回比 ${delta(disk.free, rows.at(-2)?.free)}）`);
}

function scan() {
  const sizes: Snapshot["sizes"] = {};
  for (const [name, path] of Object.entries(locations)) {
    if (process.stderr.isTTY) process.stderr.write(`\r計測中: ${name.padEnd(20)}`);
    sizes[name] = measure(path);
  }
  if (process.stderr.isTTY) process.stderr.write("\r\x1b[K");
  return sizes;
}

function report(rows: Snapshot[]) {
  const previous = rows.at(-1)?.sizes;
  console.log("計測中… キャッシュの全容量が回収できるわけではありません。\n");
  const sizes = scan();
  console.log("     使用量         前回比   対象（* は整理可能）");
  for (const [name, value] of Object.entries(sizes).sort((a, b) => (b[1] ?? -1) - (a[1] ?? -1))) {
    const before = previous?.[name];
    if (value === 0 && !before) continue;
    const size = value === null ? "    計測不可" : format(value).padStart(12);
    const diff = value === null ? "—" : delta(value, before);
    console.log(`${size}  ${diff.padStart(12)}   ${name in caches ? "*" : " "} ${name}`);
  }
  record(rows, sizes);
  return sizes;
}

function operation(manager: Manager, path: string) {
  switch (manager) {
    case "uv":
      return ["cache", "prune", "--cache-dir", path, "--offline", "--no-config"];
    case "pnpm":
      return ["--store-dir", path, "--ignore-workspace", "store", "prune"];
    case "bun":
      return ["pm", "cache", "prune"];
    case "npm":
      return ["cache", "verify", "--offline", "--ignore-scripts", `--cache=${join(home, ".npm")}`, "--logs-max=0"];
  }
}

function prune(manager: Manager, args: string[], path: string) {
  // Isolate user configs and auxiliary caches from the one approved store.
  const sandbox = mkdtempSync(join(tmpdir(), "mac-clean-"));
  try {
    const result = spawnSync(manager, args, {
      cwd: sandbox,
      env: { HOME: sandbox, PATH: process.env.PATH, BUN_INSTALL_CACHE_DIR: path },
      stdio: ["ignore", "inherit", "inherit"],
    });
    if (result.status !== 0) {
      console.error(`${manager} の整理失敗: ${result.error?.message ?? result.signal ?? result.status}`);
      process.exitCode = 1;
    }
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

function interactive(rows: Snapshot[], sizes: Snapshot["sizes"]) {
  console.log("\nインストールや更新が終わってから実行してください。次回は再ダウンロードが必要な場合があります。");
  for (const manager of Object.keys(caches) as Manager[]) {
    const before = sizes[manager];
    if (!before) continue;
    const relative = caches[manager];
    const path = join(home, relative);
    const args = operation(manager, path);
    console.log(`\n${manager}: ~/${relative} (${format(before)})\n  ${manager} ${args.join(" ")}`);
    if (prompt("未使用・古いキャッシュを整理しますか？ [y/N]")?.trim().toLowerCase() !== "y") continue;
    if (!directory(relative)) throw new Error(`対象がなくなりました: ${path}`);
    prune(manager, args, path);
    const after = measure(relative);
    sizes[manager] = after;
    console.log(`${manager} の使用量変化: ${after === null ? "計測不可" : delta(after, before)}`);
    record(rows, sizes);
  }
}

function showHistory(rows: Snapshot[]) {
  if (!rows.length) console.log("履歴なし。mac-clean で計測してください。");
  for (const [i, row] of rows.entries()) {
    const date = new Date(row.time).toLocaleString("ja-JP");
    console.log(`${date}  空き ${format(row.free)}  ${delta(row.free, rows[i - 1]?.free)}`);
  }
}

function requireTerminal() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("整理には対話端末が必要です。");
}

function main(args: string[]) {
  const mode = args[0];
  if (args.length > 1 || ![undefined, "--help", "--history", "--interactive"].includes(mode)) {
    throw new Error(usage);
  }
  if (mode === "--help") return console.log(usage);
  if (process.platform !== "darwin" || process.getuid?.() === 0)
    throw new Error("macOS で sudo なしで実行してください。");
  if (mode === "--interactive") requireTerminal();
  const rows = history();
  if (mode === "--history") return showHistory(rows);
  const sizes = report(rows);
  if (mode === "--interactive") interactive(rows, sizes);
  else console.log("整理するには mac-clean --interactive");
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
