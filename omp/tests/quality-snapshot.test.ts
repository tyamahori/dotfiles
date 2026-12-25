import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changes, rememberEdits, snapshot } from "../lib/quality-snapshot";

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
  expect(records).toHaveLength(2);
  expect(records).toContainEqual({ kind: "full", text: "new.txt:\nnew content\n" });
  expect(records).toContainEqual({ kind: "patch", text: expect.stringContaining("-first dirty\n+second dirty") });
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
  expect(changes(dir, before, snapshot(dir), [])).toEqual([
    { kind: "full", text: "new.txt:\ncommitted during prompt\n" },
  ]);
});

test("captures an initial commit in an unborn repository", () => {
  git("init", "-q");
  const before = snapshot(dir);
  writeFileSync(join(dir, "new.txt"), "first commit\n");
  git("add", "new.txt");
  git("commit", "-qm", "initial");
  expect(changes(dir, before, snapshot(dir), [])).toEqual([{ kind: "full", text: "new.txt:\nfirst commit\n" }]);
});

test("returns deleted names and no records for unchanged files", () => {
  repo();
  const before = snapshot(dir);
  expect(changes(dir, before, snapshot(dir), [])).toEqual([]);
  rmSync(join(dir, "tracked.txt"));
  expect(changes(dir, before, snapshot(dir), [])).toEqual([{ kind: "deleted", text: "tracked.txt: [deleted]" }]);
});

test("limits Git discovery to cwd and accepts ignored edited files inside it", () => {
  repo();
  mkdirSync(join(dir, "sub"));
  writeFileSync(join(dir, ".gitignore"), "*.ignored\n");
  const cwd = join(dir, "sub");
  const before = snapshot(cwd);
  writeFileSync(join(dir, "outside.txt"), "outside\n");
  writeFileSync(join(cwd, "file.ignored"), "inside\n");
  expect(changes(cwd, before, snapshot(cwd), ["file.ignored"])).toEqual([
    { kind: "full", text: "sub/file.ignored:\ninside\n" },
  ]);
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
  expect(record.text).toContain("-old\n+new");
  expect(record.text).not.toContain("unrelated material");
});

test.each([200, 2200])("reports an oversized %i KiB Git baseline after shrinking the file", (kib: number) => {
  repo();
  const file = join(dir, "tracked.txt");
  writeFileSync(file, "x".repeat(kib * 1024));
  git("commit", "-qam", "large baseline");
  const before = snapshot(dir);
  writeFileSync(file, "y".repeat(1024));
  expect(() => changes(dir, before, snapshot(dir), [])).toThrow("evidence/file_oversized");
});

test.each(["dirty", "untracked", "ignored", "nonrepo"])("keeps the first %s image across edits", (state: string) => {
  if (state !== "nonrepo") repo();
  if (state === "ignored") writeFileSync(join(dir, ".gitignore"), "journal.txt\n");
  const name = state === "dirty" ? "tracked.txt" : "journal.txt";
  const file = join(dir, name);
  const middle = "context\n".repeat(10000);
  const original = `old\n${middle}end`;
  const final = `new\n${middle}end\n`;
  writeFileSync(file, original);
  const before = snapshot(dir);
  // Git-discovered files may first be changed by a shell command.
  if (state === "ignored" || state === "nonrepo") rememberEdits(dir, before, [name]);
  writeFileSync(file, `intermediate\n${middle}end`);
  rememberEdits(dir, before, [file]);
  writeFileSync(file, final);
  const [record] = changes(dir, before, snapshot(dir), [name]);
  expect(record.kind).toBe("patch");
  expect(record.text.length).toBeLessThan(500);
  expect(Bun.diff.applyPatch(original, record.text.slice(name.length + 2))).toBe(final);
});

test("an exhausted baseline budget falls back to full evidence, not a later edit", () => {
  const before = snapshot(dir);
  const block = "界".repeat(43000);
  for (let i = 0; i < 9; i++) {
    const name = `file${i}.txt`;
    writeFileSync(join(dir, name), block);
    rememberEdits(dir, before, [name]);
  }
  const file = "file8.txt";
  writeFileSync(join(dir, file), "intermediate\n");
  rememberEdits(dir, before, [file]);
  writeFileSync(join(dir, file), "final\n");
  expect(changes(dir, before, snapshot(dir), [file])).toEqual([{ kind: "full", text: `${file}:\nfinal\n` }]);
});

test("rejects a private key even when the header is outside the patch", () => {
  const name = "sample.txt";
  const prefix = ["-----BEGIN", "PRIVATE KEY-----"].join(" ") + "\ncontext\n".repeat(5);
  writeFileSync(join(dir, name), `${prefix}old\n`);
  const before = snapshot(dir);
  rememberEdits(dir, before, [name]);
  writeFileSync(join(dir, name), `${prefix}new\n`);
  expect(() => changes(dir, before, snapshot(dir), [name])).toThrow("restricted evidence");
});

test.each(["before", "after"])("checks the full %s side of a Git patch for private keys", (side: string) => {
  repo();
  const file = join(dir, "tracked.txt");
  const header = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
  const context = "\ncontext\n".repeat(5);
  writeFileSync(file, `${side === "before" ? header : "label"}${context}old\n`);
  git("commit", "-qam", "fixture");
  const before = snapshot(dir);
  writeFileSync(file, `${side === "after" ? header : "label"}${context}new\n`);
  expect(() => changes(dir, before, snapshot(dir), [])).toThrow("restricted evidence");
});

test("explicit edits under the status exclusion use the first local image", () => {
  repo();
  mkdirSync(join(dir, ".agent-msgs"));
  const name = ".agent-msgs/note.txt";
  const file = join(dir, name);
  writeFileSync(file, "old\n");
  const before = snapshot(dir);
  rememberEdits(dir, before, [name]);
  writeFileSync(file, "new\n");
  expect(changes(dir, before, snapshot(dir), [name])).toEqual([
    { kind: "patch", text: `${name}:\n@@ -1 +1 @@\n-old\n+new\n` },
  ]);
});

test.each(["staged", "committed", "deletion staged"])("rejects scratch files left in Git: %s", (state: string) => {
  repo();
  const name = ".agent-msgs/probe.txt";
  writeFileSync(join(dir, ".gitignore"), ".agent-msgs/\n");
  const before = snapshot(dir);
  rememberEdits(dir, before, [name]);
  mkdirSync(join(dir, ".agent-msgs"));
  writeFileSync(join(dir, name), "retained by Git");
  git("add", "-f", name);
  if (state !== "staged") git("commit", "-qm", "track probe");
  rmSync(join(dir, name));
  if (state === "deletion staged") git("add", "-u", name);
  expect(() => changes(dir, before, snapshot(dir), [name])).toThrow("evidence/file_missing");
});

test.each(["original", "unreadable\0"])("refuses missing pre-existing scratch files: %j", (value: string) => {
  repo();
  const name = ".agent-msgs/probe.txt";
  mkdirSync(join(dir, ".agent-msgs"));
  writeFileSync(join(dir, name), value);
  const before = snapshot(dir);
  rememberEdits(dir, before, [name]);
  rmSync(join(dir, name));
  rememberEdits(dir, before, [name]);
  expect(() => changes(dir, before, snapshot(dir), [name])).toThrow("evidence/file_missing");
});

test("a file created and then edited in one task still needs the whole file", () => {
  const before = snapshot(dir);
  const file = join(dir, "created.txt");
  rememberEdits(dir, before, [file]);
  writeFileSync(file, "first\n");
  rememberEdits(dir, before, [file]);
  writeFileSync(file, "first\nsecond\n");
  expect(changes(dir, before, snapshot(dir), [file])).toEqual([
    { kind: "full", text: "created.txt:\nfirst\nsecond\n" },
  ]);
});

test("an explicit edit outside cwd must start with a clean, verified Git file", () => {
  repo();
  const cwd = join(dir, "sub");
  mkdirSync(cwd);
  const file = join(realpathSync(dir), "tracked.txt");
  const before = snapshot(cwd);
  rememberEdits(cwd, before, [file]);
  writeFileSync(file, "changed\n");
  expect(changes(cwd, before, snapshot(cwd), [file])[0].text).toContain("-original\n+changed");
  const dirty = snapshot(cwd);
  rememberEdits(cwd, dirty, [file]);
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
    import { changes, rememberEdits, snapshot } from ${JSON.stringify(join(import.meta.dir, "../lib/quality-snapshot.ts"))};
    import { writeFileSync, symlinkSync, unlinkSync } from "node:fs";
    const { cwd, file, text, link } = await Bun.stdin.json();
    const before = snapshot(cwd);
    rememberEdits(cwd, before, [file]);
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
  expect(inspect(privateText, first)).toEqual([
    { kind: "setting", text: `~/.codex/config.toml: ${key} = 62 (was unset)` },
  ]);
  expect(inspect(first, next)).toEqual([{ kind: "setting", text: `~/.codex/config.toml: ${key} = 50 (was 62)` }]);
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
  expect(changes(dir, before, snapshot(dir), [join(dir, "file.txt")])).toEqual([
    { kind: "full", text: "file.txt:\ntext\n" },
  ]);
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

test("large Composer evidence preserves JSON strings, repeated keys, exact numbers and the original binding", () => {
  repo();
  const before = snapshot(dir);
  const file = join(dir, "composer.lock");
  const item = String.raw`{"name":"vendor/example","version":"v1","note":"@0 \"a b\"","id":9007199254740993,"id":1}`;
  const json = `{"packages":[${Array(3).fill(item).join(",")}],"packages-dev":[]}`;
  writeFileSync(file, json.padEnd(1024 * 1024));
  const [record] = changes(dir, before, snapshot(dir), []);
  const [, header, dictionary, body] = record.text.split("\n");
  expect(header).toContain("SHA256");
  const strings: string[] = JSON.parse(dictionary.slice("strings=".length));
  expect(strings).toContain("vendor/example");
  const decoded = body.replace(/"(?:[^"\\]|\\.)*"|@(\d+)/g, (token, index) =>
    index === undefined ? token : JSON.stringify(strings[Number(index)]),
  );
  expect(decoded).toBe(json);
  const padded = json.padEnd(140000);
  writeFileSync(file, padded);
  const [withoutBom] = changes(dir, before, snapshot(dir), []);
  writeFileSync(file, `\uFEFF${padded}`);
  const [withBom] = changes(dir, before, snapshot(dir), []);
  expect(withBom.text).not.toBe(withoutBom.text);
  writeFileSync(file, json.padEnd(1024 * 1024 - 1));
  expect(changes(dir, before, snapshot(dir), [])[0].text).not.toBe(record.text);
  writeFileSync(file, json.padEnd(1024 * 1024 + 1));
  expect(() => changes(dir, before, snapshot(dir), [])).toThrow();
});

test("large lock edits send just the hunk for both tracked and already dirty baselines", () => {
  repo();
  const file = join(dir, "composer.lock");
  const original = `{"packages":[\n${'{"name":"unrelated"},\n'.repeat(7000)}{"name":"old"}]}`;
  writeFileSync(file, original);
  writeFileSync(join(dir, ".gitattributes"), "composer.lock -diff\n");
  git("add", "composer.lock", ".gitattributes");
  git("commit", "-qm", "lock");
  for (const name of ["first", "second"]) {
    const before = snapshot(dir);
    writeFileSync(file, original.replace("old", name));
    const [record] = changes(dir, before, snapshot(dir), []);
    expect(record.kind).toBe("patch");
    expect(record.text).toContain(`+{"name":"${name}"}`);
    expect(record.text.length).toBeLessThan(500);
  }
});

test("the 128 KiB evidence limit counts compressed bytes and never substitutes a full lock for a big patch", () => {
  const file = join(dir, "composer.lock");
  const before = snapshot(dir);
  const write = (size: number) => {
    writeFileSync(file, JSON.stringify({ packages: [], data: "x".repeat(size) }).padEnd(150000));
  };
  write(1);
  const [initial] = changes(dir, before, snapshot(dir), [file]);
  const overhead = Buffer.byteLength(initial.text) - "composer.lock:\n".length - 1;
  write(128 * 1024 - overhead);
  const [exact] = changes(dir, before, snapshot(dir), [file]);
  expect(Buffer.byteLength(exact.text.split("\n").slice(1).join("\n"))).toBe(128 * 1024);
  write(128 * 1024 - overhead + 1);
  expect(() => changes(dir, before, snapshot(dir), [file])).toThrow("evidence too large");
  rememberEdits(dir, before, [file]);
  write(2);
  expect(() => changes(dir, before, snapshot(dir), [file])).toThrow("patch too large");
});

test("large Composer locks refuse invalid input, uncompressible evidence and restricted values", () => {
  const file = join(dir, "composer.lock");
  const before = snapshot(dir);
  for (const text of ["{", "{}", JSON.stringify({ packages: [], data: "界".repeat(44000) })]) {
    writeFileSync(file, text.padEnd(140000));
    expect(() => changes(dir, before, snapshot(dir), [file])).toThrow();
  }
  const key = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
  for (const field of [`"note":"${key}"`, '"pass\\u0077ord":"fixture"', '"token":"fixture"']) {
    writeFileSync(file, `{"packages":[],${field}}`.padEnd(140000));
    expect(() => changes(dir, before, snapshot(dir), [file])).toThrow("restricted evidence");
  }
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
