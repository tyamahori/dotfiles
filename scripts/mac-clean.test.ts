import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { alertMessage, baseline, growth, type Snapshot, weeklyDue } from "./mac-storage";

const month = { time: "2026-01-01T12:00:00.000Z", free: 140e9, sizes: { npm: 1e9, uv: 4e9 } };
const week = { time: "2026-01-24T12:00:00.000Z", free: 120e9, sizes: { npm: 5e9, uv: null } };
const today = { time: "2026-01-31T12:00:00.000Z", free: 100e9, sizes: { npm: 15e9, uv: 25e9, bun: 30e9 } };

test("ranks measured increases without treating new or unavailable targets as zero", () => {
  expect(growth(today, month)).toEqual([
    ["uv", 21e9],
    ["npm", 14e9],
  ]);
  expect(growth(today, week)).toEqual([["npm", 10e9]]);
  expect(growth(month, today)).toEqual([]);
  expect(alertMessage([week], today)).toContain("npm +10.00 GB");
  expect(alertMessage([week], { ...today, sizes: { npm: 15e9 - 1 } })).toBeUndefined();
});

test("free-space alerts cross 100 and 50 GB only on entry, and re-arm after recovery", () => {
  const caution = { ...today, free: 50e9 };
  const warning = { ...today, free: 50e9 - 1 };
  expect(alertMessage([], today)).toBeUndefined();
  expect(alertMessage([], { ...today, free: 100e9 - 1 })).toContain("注意");
  expect(alertMessage([today], caution)).toContain("注意");
  expect(alertMessage([caution], warning)).toContain("警告");
  expect(alertMessage([warning], warning)).toBeUndefined();
  expect(alertMessage([warning], caution)).toBeUndefined();
  expect(alertMessage([warning, today], warning)).toContain("警告");
});

test("weekly scheduling ignores daily free-space samples; stale readings are not weekly comparisons", () => {
  const rows = [month, week, { time: "2026-01-30T12:00:00Z", free: 120e9, sizes: {} }];
  expect(weeklyDue([], today.time)).toBe(true);
  expect(weeklyDue(rows, rows[2].time)).toBe(false);
  expect(weeklyDue(rows, today.time)).toBe(true);
  expect(baseline(rows, today.time, 7)).toBe(week);
  expect(baseline(rows, today.time, 30)).toBe(month);
  expect(baseline([month], today.time, 7)).toBeUndefined();
  expect(baseline([month], "2026-01-29T12:00:00Z", 30)).toBe(month);
  expect(alertMessage([month], today)).toBeUndefined();
  const late = { ...today, time: "2026-02-02T12:00:00.000Z" };
  expect(alertMessage(rows, late)).toMatch(/9日間.*npm \+10\.00 GB/);
});

const root = realpathSync(mkdtempSync(join(tmpdir(), "mac-clean-tests-")));
const cli = join(import.meta.dir, "mac-clean");
const history = ".local/state/mac-clean/history.json";
afterAll(() => rmSync(root, { recursive: true, force: true }));

function fixture() {
  const home = mkdtempSync(join(root, "home-"));
  mkdirSync(join(home, ".bun/bin"), { recursive: true });
  symlinkSync(process.execPath, join(home, ".bun/bin/bun"));
  return home;
}

function run(home: string, ...args: string[]) {
  const result = Bun.spawnSync([cli, ...args], { cwd: home, env: { HOME: home }, stdin: Buffer.from("y\n") });
  return { status: result.exitCode, text: result.stdout.toString() + result.stderr.toString() };
}

describe.skipIf(process.platform !== "darwin")("mac-clean", () => {
  test("reports growth without deleting data, and reading history does not record a scan", () => {
    const home = fixture();
    mkdirSync(join(home, ".cache/uv"), { recursive: true });
    expect(run(home).status).toBe(0);
    const data = join(home, ".cache/uv/preserve");
    writeFileSync(data, Buffer.alloc(1024 * 1024, 42));
    const report = run(home);
    expect(report.text).toMatch(/\+[\d.]+ MB\s+\* uv/);
    expect(statSync(data).size).toBe(1024 * 1024);
    expect(run(home, "--history").text.match(/空き /g)).toHaveLength(2);
    const path = join(home, history);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(path, "utf8"))).toHaveLength(2);
  });

  test("reports weekly and monthly growth from saved readings without rescan or rewriting history", () => {
    const home = fixture();
    const path = join(home, history);
    mkdirSync(join(home, ".local/state/mac-clean"), { recursive: true });
    const saved = JSON.stringify([month, week, today]);
    writeFileSync(path, saved);
    const result = run(home, "--history");
    expect(result.status).toBe(0);
    expect(result.text).toMatch(/7日比較.*\n\s*\+10\.00 GB\s+npm/);
    expect(result.text).toMatch(/30日比較.*\n\s*\+21\.00 GB\s+uv\n\s*\+14\.00 GB\s+npm/);
    expect(readFileSync(path, "utf8")).toBe(saved);
  });

  test("scheduled scans preserve project files, skip nested artifacts and links, and run at most once per day", () => {
    const home = fixture();
    const project = join(home, "projects", "a\nb");
    const data = join(project, "node_modules", "nested", "target");
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, "keep"), Buffer.alloc(1024 * 1024, 42));
    symlinkSync(data, join(project, ".venv"));
    const media = join(
      home,
      "Library/Containers/com.apple.mediaanalysisd/Data/Library/Caches/com.apple.mediaanalysisd/test",
    );
    mkdirSync(media, { recursive: true });
    writeFileSync(join(media, "keep"), Buffer.alloc(65536, 42));
    writeFileSync(join(home, ".bun/bin/terminal-notifier"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    const file = join(home, ".local/state/mac-clean/monitor.json");
    expect(run(home, "--monitor").status).toBe(0);
    const saved = readFileSync(file, "utf8");
    const [row]: Snapshot[] = JSON.parse(saved);
    expect(row.sizes["~/projects"]).toBeGreaterThan(0);
    expect(row.sizes.node_modules).toBeGreaterThan(0);
    expect(row.sizes.mediaanalysisd).toBeGreaterThan(0);
    expect(row.sizes.target).toBe(0);
    expect(row.sizes[".venv"]).toBe(0);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(run(home, "--monitor").status).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(saved);
    expect(run(home, "--history").text).toContain("node_modules");
    expect(existsSync(join(home, history))).toBe(false);
    expect(statSync(join(data, "keep")).size).toBe(1024 * 1024);
  });

  test("a daily reading keeps the weekly breakdown and never follows redirected monitor state", () => {
    const home = fixture();
    const dir = join(home, ".local/state/mac-clean");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "monitor.json");
    const last = new Date();
    last.setDate(last.getDate() - 1);
    writeFileSync(file, JSON.stringify([{ ...week, free: 0, time: last.toISOString() }]));
    expect(run(home, "--monitor").status).toBe(0);
    const rows = JSON.parse(readFileSync(file, "utf8"));
    expect(rows[1].sizes).toEqual({});
    expect(run(home, "--history").text).toContain("5.00 GB");
    writeFileSync(join(home, history), JSON.stringify([{ ...today, time: new Date().toISOString() }]));
    const report = run(home, "--history");
    expect(report.text).toContain("25.00 GB");
    expect(report.text).toMatch(/定期計測.*計測不可.*uv/);
    const other = fixture();
    mkdirSync(join(other, ".local/state/mac-clean"), { recursive: true });
    symlinkSync(file, join(other, ".local/state/mac-clean/monitor.json"));
    expect(run(other, "--monitor").status).not.toBe(0);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(rows);
  });

  test("rejects piped approval and unknown options before touching storage", () => {
    const home = fixture();
    expect(run(home, "--interactive").text).toContain("対話端末");
    expect(run(home, "--force").status).not.toBe(0);
    expect(existsSync(join(home, history))).toBe(false);
  });

  test("does not follow redirected cache or history directories", () => {
    const home = fixture();
    symlinkSync(root, join(home, ".cache"));
    expect(run(home).text).toContain("計測不可");
    const other = fixture();
    symlinkSync(root, join(other, ".local"));
    expect(run(other).status).not.toBe(0);
    expect(existsSync(join(root, "state"))).toBe(false);
  });

  test("preserves damaged history and identifies the file to repair", () => {
    const home = fixture();
    const path = join(home, history);
    mkdirSync(join(home, ".local/state/mac-clean"), { recursive: true });
    for (const invalid of ["{", '[{"time":"x","free":123,"sizes":{}}]']) {
      writeFileSync(path, invalid);
      const result = run(home);
      expect(result.status).not.toBe(0);
      expect(result.text).toContain(path);
      expect(readFileSync(path, "utf8")).toBe(invalid);
    }
  });

  test.skipIf(!Bun.which("uv"))("prunes a real uv orphan only after consent", () => {
    const home = fixture();
    symlinkSync(Bun.which("uv")!, join(home, ".bun/bin/uv"));
    const cache = join(home, ".cache/uv");
    const orphan = join(cache, "archive-v0/unused");
    mkdirSync(orphan, { recursive: true });
    writeFileSync(join(cache, "CACHEDIR.TAG"), "Signature: 8a477f597d28d172789f06886806bc55\n");
    writeFileSync(join(orphan, "unused.whl"), Buffer.alloc(1024 * 1024, 42));
    expect(approveFirst(home)).toMatch(/uv の使用量変化: -/);
    expect(existsSync(orphan)).toBe(false);
  });

  test("Bun prunes an old package and retains the recent one", () => {
    const home = fixture();
    const old = join(home, ".bun/install/cache/fixture@1.0.0");
    const recent = join(home, ".bun/install/cache/fixture@2.0.0");
    for (const dir of [old, recent]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "index.js"), "export default 1");
    }
    utimesSync(join(old, "index.js"), 1, 1);
    utimesSync(old, 1, 1);
    expect(approveFirst(home)).toMatch(/bun の使用量変化: -/);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(join(recent, "index.js"))).toBe(true);
  });

  function approveFirst(home: string) {
    const keep = join(home, ".npm/_cacache");
    mkdirSync(keep, { recursive: true });
    writeFileSync(join(keep, "keep"), "keep");
    const script = `set timeout 3
      spawn $env(CLI) --interactive
      expect -exact {[y/N]}
      send "y\\r"
      expect -exact {[y/N]}
      send "\\r"
      expect eof
      exit [lindex [wait] 3]`;
    const result = Bun.spawnSync(["/usr/bin/expect", "-c", script], {
      env: { HOME: home, CLI: cli },
      cwd: home,
      timeout: 4500,
    });
    const output = result.stdout.toString() + result.stderr.toString();
    expect(result.exitCode).toBe(0);
    expect(readFileSync(join(keep, "keep"), "utf8")).toBe("keep");
    expect(JSON.parse(readFileSync(join(home, history), "utf8"))).toHaveLength(2);
    return output;
  }
});
