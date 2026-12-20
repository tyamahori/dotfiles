import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changes, rememberExternal, snapshot } from "../lib/quality-snapshot";

let dir: string;

function git(...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", ...args], {
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
    },
    encoding: "utf8",
  });
}

function repo(): void {
  git("init", "-q");
  writeFileSync(join(dir, "tracked.txt"), "original\n");
  git("add", "tracked.txt");
  git("commit", "-qm", "initial");
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "quality-snapshot-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("captures new and already-dirty files without exposing unchanged dirt", () => {
  repo();
  writeFileSync(join(dir, "tracked.txt"), "first dirty\n");
  writeFileSync(join(dir, "unrelated.txt"), "unrelated private text\n");
  const before = snapshot(dir);
  writeFileSync(join(dir, "tracked.txt"), "second dirty\n");
  writeFileSync(join(dir, "new.txt"), "new content\n");
  const records = changes(dir, before, snapshot(dir), []);
  expect(records.sort()).toEqual(["new.txt:\nnew content\n", "tracked.txt:\nsecond dirty\n"]);
});

test("captures committed changes and suppresses unchanged preexisting dirt", () => {
  repo();
  writeFileSync(join(dir, "tracked.txt"), "dirty before\n");
  const before = snapshot(dir);
  git("add", "tracked.txt");
  git("commit", "-qm", "commit existing dirt");
  writeFileSync(join(dir, "new.txt"), "committed during prompt\n");
  git("add", "new.txt");
  git("commit", "-qm", "new file");
  expect(changes(dir, before, snapshot(dir), [])).toEqual(["new.txt:\ncommitted during prompt\n"]);
});

test("captures an initial commit in an unborn repository", () => {
  git("init", "-q");
  const before = snapshot(dir);
  writeFileSync(join(dir, "new.txt"), "first commit\n");
  git("add", "new.txt");
  git("commit", "-qm", "initial");
  expect(changes(dir, before, snapshot(dir), [])).toEqual(["new.txt:\nfirst commit\n"]);
});

test("returns deleted names and no records for unchanged files", () => {
  repo();
  const before = snapshot(dir);
  expect(changes(dir, before, snapshot(dir), [])).toEqual([]);
  rmSync(join(dir, "tracked.txt"));
  expect(changes(dir, before, snapshot(dir), [])).toEqual(["tracked.txt: [deleted]"]);
});

test("limits Git discovery to cwd and accepts ignored edited files inside it", () => {
  repo();
  mkdirSync(join(dir, "sub"));
  writeFileSync(join(dir, ".gitignore"), "*.ignored\n");
  const cwd = join(dir, "sub");
  const before = snapshot(cwd);
  writeFileSync(join(dir, "outside.txt"), "outside\n");
  writeFileSync(join(cwd, "file.ignored"), "inside\n");
  expect(changes(cwd, before, snapshot(cwd), ["file.ignored"])).toEqual(["sub/file.ignored:\ninside\n"]);
  expect(() => changes(cwd, before, snapshot(cwd), [join(dir, "outside.txt")])).toThrow("outside cwd");
});

test("a small change in a large tracked document sends only the hunk", () => {
  repo();
  const path = join(dir, "tracked.txt");
  const prefix = `unrelated material\n${"unchanged\n".repeat(8000)}`;
  writeFileSync(path, `${prefix}old\n`);
  git("commit", "-qam", "large document");
  const before = snapshot(dir);
  writeFileSync(path, `${prefix}new\n`);
  const [record] = changes(dir, before, snapshot(dir), ["tracked.txt"]);
  expect(record).toContain("-old\n+new");
  expect(record).not.toContain("unrelated material");
});

test("an explicit edit outside cwd must start with a clean, verified Git file", () => {
  repo();
  const cwd = join(dir, "sub");
  mkdirSync(cwd);
  const file = join(realpathSync(dir), "tracked.txt");
  const before = snapshot(cwd);
  rememberExternal(cwd, before, [file]);
  writeFileSync(file, "changed\n");
  expect(changes(cwd, before, snapshot(cwd), [file])[0]).toContain("-original\n+changed");
  const dirty = snapshot(cwd);
  rememberExternal(cwd, dirty, [file]);
  expect(() => changes(cwd, dirty, snapshot(cwd), [file])).toThrow("outside cwd");
});

test("only a standalone Codex compaction percentage leaves a non-Git home", () => {
  const home = realpathSync(dir);
  const cwd = join(home, "work");
  mkdirSync(cwd);
  const parent = join(home, ".codex");
  mkdirSync(parent);
  const file = join(parent, "config.toml");
  const key = "model_post_turn_compact_threshold_percent";
  const privateText = 'model = "private"\n[projects."private path"]\ntrust_level = "trusted"\n';
  // Bun caches homedir at startup. Keep the real home out of both reads and writes.
  const driver = `
    import { changes, rememberExternal, snapshot } from ${JSON.stringify(join(import.meta.dir, "../lib/quality-snapshot.ts"))};
    import { writeFileSync, symlinkSync, unlinkSync } from "node:fs";
    const { cwd, file, text, link } = await Bun.stdin.json();
    const before = snapshot(cwd);
    rememberExternal(cwd, before, [file]);
    if (link) {
      unlinkSync(file);
      symlinkSync(link, file);
    } else writeFileSync(file, text);
    let records;
    try { records = changes(cwd, before, snapshot(cwd), [file]); }
    catch { records = null; }
    console.log(JSON.stringify({ baseline: [...before.values()], records }));
  `;
  function inspect(original: string, text: string, link?: string) {
    writeFileSync(file, original);
    const output = execFileSync(process.execPath, ["-e", driver], {
      env: { HOME: home, PATH: process.env.PATH },
      input: JSON.stringify({ cwd, file, text, link }),
      encoding: "utf8",
    });
    expect(output).not.toContain("private");
    return JSON.parse(output).records;
  }
  const first = `${key} = 62\n${privateText}`;
  const next = `${key} = 50\n${privateText}`;
  expect(inspect(privateText, first)).toEqual([`~/.codex/config.toml: ${key} = 62 (was unset)`]);
  expect(inspect(first, next)).toEqual([`~/.codex/config.toml: ${key} = 50 (was 62)`]);
  for (const text of [
    first,
    next.replace("trusted", "untrusted"),
    `${privateText}${key} = 50\n`,
    `${key} = "private"\n${privateText}`,
    `${key} = 101\n${privateText}`,
    `${key} = 50\n${key} = 51\n${privateText}`,
    privateText,
  ]) {
    expect(inspect(first, text)).toBeNull();
  }
  const other = join(home, "other");
  writeFileSync(other, next);
  expect(inspect(first, next, other)).toBeNull();
});

test("uses edited paths in non-repositories and rejects missing evidence", () => {
  const before = snapshot(dir);
  writeFileSync(join(dir, "file.txt"), "text\n");
  expect(changes(dir, before, snapshot(dir), [join(dir, "file.txt")])).toEqual(["file.txt:\ntext\n"]);
  expect(() => changes(dir, before, snapshot(dir), ["missing.txt"])).toThrow();
});

test("refuses sensitive, binary, oversized and symlink changes", () => {
  repo();
  const before = snapshot(dir);
  for (const [name, data] of [
    [".env.local", "secret"],
    ["credentials.json", "secret"],
    ["image.bin", Buffer.from([0, 1])],
    ["large.txt", "x".repeat(128 * 1024 + 1)],
  ] as const) {
    writeFileSync(join(dir, name), data);
    expect(() => changes(dir, before, snapshot(dir), [])).toThrow();
    rmSync(join(dir, name));
  }
  symlinkSync("tracked.txt", join(dir, "link.txt"));
  expect(() => changes(dir, before, snapshot(dir), [])).toThrow();
});

test("does not follow a symlinked directory from an explicit edit", () => {
  repo();
  const before = snapshot(dir);
  symlinkSync(tmpdir(), join(dir, "link"));
  expect(() => changes(dir, before, snapshot(dir), ["link/anything.txt"])).toThrow();
});

test("fails closed when revision comparison cannot run", () => {
  repo();
  const before = snapshot(dir);
  const after = new Map(before);
  after.set("\0head", "invalid-revision");
  expect(() => changes(dir, before, after, [])).toThrow();
});
