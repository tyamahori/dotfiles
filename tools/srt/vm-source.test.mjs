import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { capture, validateSource } from "./vm-source.mjs";

const git = "/usr/bin/git";
const modulePath = fileURLToPath(new URL("./vm-source.mjs", import.meta.url));
const descriptor = (path, data = "", executable = false) => ({ path, data, executable });

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "srt-source-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const checkout = join(root, "checkout");
  mkdirSync(checkout);
  const runGit = (...args) =>
    execFileSync(git, args, {
      cwd: checkout,
      env: { ...process.env, HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
      stdio: "pipe",
    });
  runGit("init", "-q");
  return { root, checkout, runGit };
}

function guest(root, files) {
  return spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { unpack } from ${JSON.stringify(modulePath)}; import { readFileSync } from "node:fs"; unpack(JSON.parse(readFileSync(0, "utf8")));`,
    ],
    { cwd: root, input: JSON.stringify(files), encoding: "utf8" },
  );
}

test("captures tracked and untracked source but excludes ignored and forbidden entries", (t) => {
  const { root, checkout, runGit } = fixture(t);
  writeFileSync(join(checkout, ".gitignore"), "ignored*\n");
  writeFileSync(join(checkout, "tracked"), "current\n");
  writeFileSync(join(checkout, "ignored-tracked"), "secret");
  writeFileSync(join(checkout, "deleted"), "old");
  mkdirSync(join(checkout, "replaced"));
  writeFileSync(join(checkout, "replaced", "file"), "old");
  runGit("add", ".gitignore", "tracked", "deleted", "replaced/file");
  runGit("update-index", "--add", "--cacheinfo", "160000,0000000000000000000000000000000000000001,module");
  mkdirSync(join(checkout, "module"));
  rmSync(join(checkout, "replaced"), { recursive: true });
  symlinkSync(root, join(checkout, "replaced"));
  runGit("add", "-f", "ignored-tracked");
  rmSync(join(checkout, "deleted"));
  writeFileSync(join(checkout, "ignored-new"), "secret");
  writeFileSync(join(checkout, ".env.local"), "secret");
  mkdirSync(join(checkout, ".agent-msgs"));
  writeFileSync(join(checkout, ".agent-msgs", "secret"), "secret");
  mkdirSync(join(checkout, "src"));
  writeFileSync(join(checkout, "src", "実行"), "#!/bin/sh\n");
  chmodSync(join(checkout, "src", "実行"), 0o755);
  writeFileSync(join(root, "outside"), "secret");
  writeFileSync(join(root, "file"), "secret");
  symlinkSync(join(root, "outside"), join(checkout, "link"));
  symlinkSync(root, join(checkout, "linked-dir"));
  const files = capture(git, checkout);
  assert.deepEqual(
    files.sort((a, b) => a.path.localeCompare(b.path)),
    [
      descriptor(".gitignore", Buffer.from("ignored*\n").toString("base64")),
      descriptor("src/実行", Buffer.from("#!/bin/sh\n").toString("base64"), true),
      descriptor("tracked", Buffer.from("current\n").toString("base64")),
    ].sort((a, b) => a.path.localeCompare(b.path)),
  );
});

test("rejects malformed descriptors, unsafe paths and noncanonical data", () => {
  const good = descriptor("src/file", "YQ==");
  for (const files of [
    null,
    {},
    [null],
    [{ ...good, extra: true }],
    [{ ...good, executable: 1 }],
    [descriptor("../escape")],
    [descriptor("/absolute")],
    [descriptor("a//b")],
    [descriptor("a/./b")],
    [descriptor("a\\b")],
    [descriptor(".git/config")],
    [descriptor("a/.ENV.local")],
    [descriptor(".agent-msgs/private")],
    [descriptor("a".repeat(256))],
    [descriptor("bad\u0000name")],
    [descriptor("x", "YQ")],
    [descriptor("x", "YR==")],
    [descriptor("x", "====")],
    [good, good],
    [descriptor("src"), good],
  ])
    assert.throws(() => validateSource(files));
  assert.equal(validateSource([good]), 1);
});

test("limits file count and decoded bytes", () => {
  assert.throws(() => validateSource(Array.from({ length: 20_001 }, (_, i) => descriptor(`f${i}`))));
  const chunk = Buffer.alloc(1024 * 1024).toString("base64");
  const files = Array.from({ length: 64 }, (_, i) => descriptor(`f${i}`, chunk));
  assert.equal(validateSource(files), 64 * 1024 * 1024);
  assert.throws(() => validateSource([...files, descriptor("extra", "YQ==")]), /67108865 bytes; limit is 67108864/);
});

test("capture reports the entire eligible size even after a single oversized file", (t) => {
  const { checkout } = fixture(t);
  const large = join(checkout, "a");
  writeFileSync(large, "");
  truncateSync(large, 64 * 1024 * 1024 + 1);
  writeFileSync(join(checkout, "b"), "xy");
  writeFileSync(join(checkout, ".env"), "excluded");
  assert.throws(() => capture(git, checkout), /67108867 bytes; limit is 67108864 bytes \(64 MiB\)/);
});

test("unpacks only validated files into an empty staging directory", (t) => {
  const { root } = fixture(t);
  const staging = join(root, "staging");
  mkdirSync(staging);
  let result = guest(staging, [descriptor("dir/file", "aGVsbG8=", true)]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(staging, "dir/file"), "utf8"), "hello");
  assert.notEqual(statSync(join(staging, "dir/file")).mode & 0o111, 0);
  result = guest(staging, [descriptor("other")]);
  assert.notEqual(result.status, 0);
  const empty = join(root, "empty");
  mkdirSync(empty);
  result = guest(empty, [descriptor("good", "YQ=="), descriptor("../escape", "YQ==")]);
  assert.notEqual(result.status, 0);
  assert.throws(() => readFileSync(join(empty, "good")));
  assert.throws(() => readFileSync(join(root, "escape")));
});
