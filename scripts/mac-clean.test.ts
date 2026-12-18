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
    const orphan = join(home, ".cache/uv/archive-v0/unused");
    mkdirSync(orphan, { recursive: true });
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
