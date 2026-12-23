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
import { alertMessage, baseline, day, format, growth, type Snapshot, weeklyDue } from "./mac-storage";
import { diskUsage, dockerCache, projectUsage } from "./mac-storage-scan";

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
  "~/projects": "projects",
  "macOS caches": "Library/Caches",
  "macOS logs": "Library/Logs",
  mediaanalysisd: "Library/Containers/com.apple.mediaanalysisd/Data/Library/Caches/com.apple.mediaanalysisd",
  "iOS backups": "Library/Application Support/MobileSync/Backup",
  "Xcode DerivedData": "Library/Developer/Xcode/DerivedData",
  "Android SDK": "Library/Android/sdk",
  "Go modules": "go/pkg/mod",
  "Go build": "Library/Caches/go-build",
  "Claude cache": ".claude/cache",
  "Codex cache": ".codex/cache",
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
const usage = `mac-clean                 容量診断と増減を記録（削除なし）
mac-clean --history       記録済みの空き容量と増加ランキングを表示
mac-clean --monitor       日次の空き容量と週次の使用量を記録し、異常時のみ通知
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

function measured(label: string, read: () => number | null) {
  try {
    return read();
  } catch {
    // du diagnostics may contain private filenames. Never log partial totals as observations.
    console.error(`計測失敗: ${label}`);
    return null;
  }
}

function measure(relative: string) {
  return measured(relative, () => (directory(relative) ? diskUsage([join(home, relative)]) : 0));
}

function space() {
  const { bsize, blocks, bavail } = statfsSync(home);
  return { free: bavail * bsize, total: blocks * bsize };
}

function delta(now: number, before?: number | null) {
  return before == null ? "—" : format(now - before, true);
}

const state = ".local/state/mac-clean";
const manual = join(home, state, "history.json");
const scheduled = join(home, state, "monitor.json");
function history(file: string): Snapshot[] {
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

function validSizes(sizes: Snapshot["sizes"]) {
  if (!sizes || typeof sizes !== "object" || Array.isArray(sizes)) return false;
  return Object.entries(sizes).every(
    ([name, value]) =>
      /^[a-zA-Z0-9~./ _-]{1,64}$/.test(name) && (value === null || (Number.isSafeInteger(value) && value >= 0)),
  );
}

function validSnapshot(row: Snapshot) {
  return (
    typeof row?.time === "string" &&
    new Date(row.time).toJSON() === row.time &&
    Number.isSafeInteger(row.free) &&
    row.free >= 0 &&
    validSizes(row.sizes)
  );
}

function save(file: string, rows: Snapshot[]) {
  directory(state, true);
  const temp = `${file}.${process.pid}`;
  writeFileSync(temp, JSON.stringify(rows), { flag: "wx", mode: 0o600 });
  renameSync(temp, file);
}

function record(rows: Snapshot[], sizes: Snapshot["sizes"], before = rows.at(-1)?.free) {
  const disk = space();
  rows.push({ time: new Date().toISOString(), free: disk.free, sizes: { ...sizes } });
  save(manual, rows.slice(-30));
  console.log(`空き容量 ${format(disk.free)} / ${format(disk.total)}（前回比 ${delta(disk.free, before)}）`);
}

function scan() {
  const sizes: Snapshot["sizes"] = {};
  for (const [name, path] of Object.entries(locations)) {
    if (process.stderr.isTTY) process.stderr.write(`\r計測中: ${name.padEnd(20)}`);
    sizes[name] = measure(path);
  }
  const projects = sizes["~/projects"];
  if (projects !== null) Object.assign(sizes, projectUsage(projects ? join(home, "projects") : undefined));
  sizes["Docker build cache"] = measured("Docker", () => dockerCache(home));
  if (
    lstatSync(join(home, ".nix-profile"), { throwIfNoEntry: false }) ||
    lstatSync(join(home, ".local/state/nix/profiles/dotfiles"), { throwIfNoEntry: false }) ||
    lstatSync(join(home, ".local/share/devbox"), { throwIfNoEntry: false })
  ) {
    sizes["Nix store"] = measured("Nix", () => diskUsage(["/nix/store"]));
  }
  if (process.stderr.isTTY) process.stderr.write("\r\x1b[K");
  return sizes;
}

function showSizes(sizes: Snapshot["sizes"], previous?: Snapshot["sizes"]) {
  console.log("     使用量         前回比   対象（* は整理可能）");
  for (const [name, value] of Object.entries(sizes).sort((a, b) => (b[1] ?? -1) - (a[1] ?? -1))) {
    const before = previous?.[name];
    if (value === 0 && !before) continue;
    const size = value === null ? "    計測不可" : format(value).padStart(12);
    const diff = value === null ? "—" : delta(value, before);
    console.log(`${size}  ${diff.padStart(12)}   ${name in caches ? "*" : " "} ${name}`);
  }
  console.log("親項目と内訳には重複があります。合算せずに確認してください。");
}

function showTrends(rows: Snapshot[]) {
  const now = rows.at(-1);
  if (!now) return;
  for (const days of [7, 30] as const) {
    const before = baseline(rows, now.time, days);
    if (!before) {
      console.log(`${days}日比較：比較できる記録がありません。`);
      continue;
    }
    const elapsed = day(now.time) - day(before.time);
    console.log(`${days}日比較（実測 ${elapsed}日間）：空き容量 ${delta(now.free, before.free)}`);
    const top = growth(now, before).slice(0, 5);
    if (!top.length) console.log("比較可能な項目の増加なし");
    for (const [name, bytes] of top) console.log(`  ${format(bytes, true).padStart(12)}  ${name}`);
  }
}

function report(rows: Snapshot[], previous: Snapshot[]) {
  console.log("計測中… キャッシュの全容量が回収できるわけではありません。\n");
  const sizes = scan();
  showSizes(sizes, previous.at(-1)?.sizes);
  record(rows, sizes, previous.at(-1)?.free);
  showTrends([...previous, ...rows.slice(-1)]);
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

function showHistory(rows: Snapshot[], scans: Snapshot[]) {
  if (!rows.length) return console.log("履歴なし。mac-clean で計測してください。");
  for (const [i, row] of rows.entries()) {
    const date = new Date(row.time).toLocaleString("ja-JP");
    console.log(`${date}  空き ${format(row.free)}  ${delta(row.free, rows[i - 1]?.free)}`);
  }
  const latest = scans.at(-1);
  if (!latest) return;
  console.log(`最新の詳細計測：${new Date(latest.time).toLocaleString("ja-JP")}`);
  showSizes(latest.sizes, scans.at(-2)?.sizes);
  showTrends(scans);
}

function monitor() {
  const rows = history(scheduled);
  const time = new Date().toISOString();
  const last = rows.at(-1);
  if (last && day(last.time) === day(time)) return;
  const sizes = weeklyDue(rows, time) ? scan() : {};
  const now = { time, free: space().free, sizes };
  const message = alertMessage(rows, now);
  save(scheduled, [...rows.slice(-44), now]);
  if (!message) return;
  const result = spawnSync(
    "terminal-notifier",
    ["-title", "Mac ストレージ", "-message", message, "-group", "mac-clean"],
    { timeout: 10_000 },
  );
  if (result.status !== 0) throw new Error(`通知失敗: ${result.error?.message ?? result.signal ?? result.status}`);
}

function manualScan(mode: string | undefined) {
  if (mode === "--interactive" && (!process.stdin.isTTY || !process.stdout.isTTY)) {
    throw new Error("整理には対話端末が必要です。");
  }
  const rows = history(manual);
  const scheduledRows = history(scheduled);
  const lastScan = scheduledRows.findLast((r) => Object.keys(r.sizes).length > 0);
  const unavailable = Object.entries(lastScan?.sizes ?? {}).filter(([, size]) => size === null);
  if (unavailable.length) {
    console.log(`定期計測の対象外（計測不可）：${unavailable.map(([name]) => name).join("、")}`);
    console.log("これらの増加は通知できません。アクセスできる端末で mac-clean を実行してください。");
  }
  const combined = rows.concat(scheduledRows).sort((a, b) => a.time.localeCompare(b.time));
  const scans = combined.filter((r) => Object.keys(r.sizes).length > 0);
  if (mode === "--history") return showHistory(combined, scans);
  const sizes = report(rows, scans);
  if (mode === "--interactive") interactive(rows, sizes);
  else console.log("整理するには mac-clean --interactive");
}

function main(args: string[]) {
  const mode = args[0];
  if (args.length > 1 || ![undefined, "--help", "--history", "--monitor", "--interactive"].includes(mode)) {
    throw new Error(usage);
  }
  if (mode === "--help") return console.log(usage);
  if (process.platform !== "darwin" || process.getuid?.() === 0)
    throw new Error("macOS で sudo なしで実行してください。");
  if (mode === "--monitor") return monitor();
  manualScan(mode);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
