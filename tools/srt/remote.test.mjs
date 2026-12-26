import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { json } from "node:stream/consumers";
import test from "node:test";
import { origin, remoteGateway } from "./remote.mjs";
import { hostCommands } from "./remote-host.mjs";
import { refuse } from "./remote-common.mjs";
import { sandbox } from "./sandbox.mjs";
import { validateSource } from "./vm-source.mjs";

const repo = "sample/project";
const url = `https://github.com/${repo}.git`;
const mac = { skip: process.platform !== "darwin" };

test("only a single literal GitHub origin enables the gateway", () => {
  for (const value of [url, "git@github.com:sample/project.git", "ssh://git@github.com/sample/project"]) {
    assert.equal(origin(`${value}\0`), repo);
  }
  for (const value of [
    "",
    "https://github.com.example/a/b",
    "https://user@github.com/a/b",
    "https://github.com/a/..",
    `${url}\0${url}`,
    `${url}?x=y`,
  ]) {
    assert.equal(origin(`${value}\0`), undefined);
  }
});

async function snapshotGateway(t) {
  const root = mkdtempSync(join(process.platform === "darwin" ? "/private/tmp" : tmpdir(), "srt-size-"));
  mkdirSync(join(root, "bin"));
  const close = await remoteGateway(root, undefined, undefined, () => ({
    vm: ({ files }) => ({ output: validateSource(files) }),
  }));
  t.after(async () => {
    await close();
    rmSync(root, { recursive: true, force: true });
  });
  const socketPath = join(root, "bin/remote.sock");
  return async (path, body) => {
    const response = await new Promise((resolve, reject) => {
      const req = request({ socketPath, path, method: "POST" }, resolve);
      req.on("error", reject);
      req.end(JSON.stringify(body));
    });
    return json(response);
  };
}

test("only Compose up can use the larger snapshot request limit", async (t) => {
  const post = await snapshotGateway(t);
  const refused = { error: "unsupported request" };
  assert.deepEqual(await post("/snapshot", { tool: "git" }), refused);
  assert.deepEqual(await post("/snapshot", { tool: "docker", args: ["ps"] }), refused);
  assert.deepEqual(await post("/", { tool: "docker", args: ["up", "-d"], files: [] }), refused);
});

test("gateway accepts a 64 MiB snapshot even when escaped paths push JSON past 90 MiB", async (t) => {
  const post = await snapshotGateway(t);
  const chunk = Buffer.alloc(1024 * 1024).toString("base64");
  const files = Array.from({ length: 64 }, (_, i) => ({ path: `f${i}`, data: chunk, executable: false }));
  const prefix = `${'"'.repeat(240)}/`.repeat(4);
  for (let i = 0; i < 3000; i++) files.push({ path: `${prefix}${i}`, data: "", executable: false });
  const reply = await post("/snapshot", { tool: "docker", args: ["up", "-d"], files });
  assert.deepEqual(reply, { output: 64 * 1024 * 1024 });
});

function localGit(root) {
  const env = {
    HOME: root,
    PATH: `${root}:${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "file",
    GIT_AUTHOR_NAME: "Tester",
    GIT_COMMITTER_NAME: "Tester",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
  };
  return (cwd, args, input, binary = false) =>
    execFileSync("git", args, {
      cwd,
      env,
      input,
      encoding: binary ? null : "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    });
}

async function fixture(t, ownBranch) {
  const cwd = process.cwd();
  const root = mkdtempSync("/private/tmp/srt-sync-");
  const local = join(root, "checkout");
  const remote = join(root, "origin.git");
  const git = localGit(root);
  t.after(() => {
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  });
  git(root, ["init", "-b", "main", local]);
  git(local, ["commit", "--allow-empty", "-m", "base"]);
  git(local, ["branch", "existing"]);
  git(local, ["branch", "foreign"]);
  git(root, ["clone", "--bare", local, remote]);
  git(local, ["remote", "add", "origin", url]);
  git(local, ["init", "-q", "nested"]);
  writeFileSync(join(root, "gh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  process.chdir(local);
  const box = sandbox(root, 12345);
  const approvals = [];
  const writes = [];
  const api = {
    async approve(text) {
      approvals.push(text);
    },
    async gh(args) {
      if (args[0] === "api") return JSON.stringify({ id: 20, full_name: repo, default_branch: "main" });
      if (args[0] === "issue") return "issue 9\n";
      return "";
    },
    async mutate(method, path, payload) {
      writes.push({ method, path, payload: { ...payload } });
      return "written\n";
    },
  };
  function commands(dir) {
    return Object.assign(api, {
      async git(args, input, binary) {
        return git(dir, ["-c", `url.${remote}.insteadOf=${url}`, ...args], input, binary);
      },
    });
  }
  const close = await remoteGateway(root, repo, ownBranch, commands);
  const run = async (script) => {
    try {
      return (await box.run(["/bin/bash", "-eu", "-c", script])).stdout.trim();
    } catch (err) {
      throw new Error(err.stderr, { cause: err });
    }
  };
  return { api, approvals, writes, run, close, remote: (...args) => git(remote, args).trim() };
}

test("sandbox fetch, ff-only pull, approved branch creation and force-with-lease use isolated Git", mac, async (t) => {
  const f = await fixture(t);
  try {
    const base = f.remote("rev-parse", "main");
    const next = f.remote("commit-tree", "main^{tree}", "-p", base, "-m", "next");
    f.remote("update-ref", "refs/heads/main", next);
    assert.equal(await f.run("git fetch origin; git rev-parse origin/main"), next);
    assert.equal(await f.run("git pull --ff-only >/dev/null; git rev-parse HEAD"), next);
    const initial = await f.run("git switch -c feature/demo; git commit -qm first --allow-empty; git rev-parse HEAD");
    await f.run("git push -u origin feature/demo");
    assert.equal(f.remote("rev-parse", "feature/demo"), initial);
    assert.match(f.approvals[0], new RegExp(initial));
    const rewrite = await f.run("git commit -q --amend -m rewritten --allow-empty; git rev-parse HEAD");
    await assert.rejects(f.run("git push"), /non-fast-forward/);
    await f.run("git push --force-with-lease");
    assert.equal(f.remote("rev-parse", "feature/demo"), rewrite);
    assert.match(f.approvals[1], /FORCE PUSH/);
    assert.match(f.approvals[1], new RegExp(initial));
    assert.match(f.approvals[1], new RegExp(rewrite));
  } finally {
    await f.close();
  }
});

test(
  "only host-declared existing branches can be rewritten and a race during approval never overwrites a peer",
  mac,
  async (t) => {
    const f = await fixture(t, "existing");
    try {
      await f.run("git fetch; git switch foreign; git commit -qm local --allow-empty");
      await assert.rejects(f.run("SRT_OWN_BRANCH=foreign git push -f"), /own branch/);
      await f.run("git switch main");
      await assert.rejects(f.run("git push --force"), /protected branch/);
      await assert.rejects(f.run("git push"), /protected branch/);
      await assert.rejects(f.run("git push origin :foreign"), /current branch/);
      await assert.rejects(f.run("git push elsewhere HEAD"), /only origin/);
      assert.deepEqual(f.approvals, []);
      const first = await f.run("git switch existing; git commit -qm mine --allow-empty; git rev-parse HEAD");
      await f.run("git push --force origin HEAD");
      assert.equal(f.remote("rev-parse", "existing"), first);
      const peer = f.remote("commit-tree", "main^{tree}", "-p", first, "-m", "peer");
      f.api.approve = async () => {
        f.remote("update-ref", "refs/heads/existing", peer);
      };
      await assert.rejects(f.run("git commit -q --amend --allow-empty -m mine2; git push -f"), /push failed/);
      assert.equal(f.remote("rev-parse", "existing"), peer);
      await assert.rejects(f.run("git push -f"), /remote tip changed/);
      await assert.rejects(f.run("git fetch; git push -f"), /unchanged remote tip/);
    } finally {
      await f.close();
    }
  },
);

test("full fetch can prune a deleted branch for recreation without touching a nested checkout", mac, async (t) => {
  const f = await fixture(t);
  try {
    await f.run("git fetch; git switch existing; git commit -qm work --allow-empty");
    const tip = await f.run("git rev-parse HEAD");
    f.remote("update-ref", "-d", "refs/heads/existing");
    await assert.rejects(f.run("git push"), /remote tip changed/);
    await f.run("git fetch --prune origin; git push");
    assert.equal(f.remote("rev-parse", "existing"), tip);
    await assert.rejects(f.run("cd nested; git fetch"), /original checkout/);
  } finally {
    await f.close();
  }
});

test("sandbox gh cannot choose another repo, see host secrets or authorize a write", mac, async (t) => {
  const f = await fixture(t);
  try {
    assert.equal(await f.run("gh issue list"), "issue 9");
    await assert.rejects(f.run("gh auth token"), /unsupported/);
    await assert.rejects(f.run("gh api user"), /unsupported/);
    await assert.rejects(f.run("gh issue list -R other/repo"), /unsupported/);
    await f.run('git fetch; test -z "${GH_TOKEN:-}${SSH_AUTH_SOCK:-}"; ! cat ../remote.git/config 2>/dev/null');
    assert.equal(await f.run("gh issue comment 9 --body hello"), "written");
    assert.deepEqual(f.writes, [
      { method: "POST", path: `repos/${repo}/issues/9/comments`, payload: { body: "hello" } },
    ]);
    f.api.approve = async () => refuse("declined");
    await assert.rejects(f.run("gh issue comment 9 --body no"), /declined/);
    assert.equal(f.writes.length, 1);
    await assert.rejects(f.run("git switch -c denied; git push"), /declined/);
    assert.equal(f.remote("branch", "--list", "denied"), "");
    f.api.gh = async () => {
      throw new Error("private host diagnostic");
    };
    await assert.rejects(
      f.run("gh issue list"),
      (err) => /check host gh login/.test(err.message) && !err.message.includes("private host diagnostic"),
    );
    f.api.gh = async () => JSON.stringify({ id: 21, full_name: repo, default_branch: "main" });
    await assert.rejects(f.run("gh issue list"), /repository changed/);
  } finally {
    await f.close();
  }
});

test("host Git ignores inherited protocol and command settings", mac, async (t) => {
  const root = mkdtempSync("/private/tmp/srt-host-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { git } = hostCommands(root, repo, new AbortController().signal);
  await git(["init", "--bare", "--template="]);
  await assert.rejects(git(["ls-remote", "file:///nonexistent"]), /transport 'file' not allowed/);
  assert.equal((await git(["rev-parse", "--is-bare-repository"])).trim(), "true");
});
