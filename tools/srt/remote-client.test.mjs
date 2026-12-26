import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const client = fileURLToPath(new URL("./remote-client.mjs", import.meta.url));
const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
const isolated = {
  PATH: process.env.PATH,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_ALLOW_PROTOCOL: "file",
};

function git(cwd, args, options = {}) {
  return execFileSync(realGit, args, {
    cwd,
    env: isolated,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    ...options,
  }).trim();
}

function commit(cwd, content) {
  writeFileSync(join(cwd, "file"), content);
  git(cwd, ["add", "file"]);
  git(cwd, ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", content]);
  return git(cwd, ["rev-parse", "HEAD"]);
}

async function fixture(t) {
  const root = mkdtempSync(join(process.platform === "darwin" ? "/private/tmp" : tmpdir(), "srt-client-"));
  const remote = join(root, "remote");
  const local = join(root, "local");
  const socket = join(root, "s.sock");
  git(root, ["init", "-b", "main", remote]);
  commit(remote, "initial");
  git(root, ["clone", remote, local]);
  const requests = [];
  let handle = makeRemote(remote);
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    requests.push(body);
    try {
      const result = handle(body);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(result));
    } catch (error) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: error.message }));
    }
  });
  server.listen(socket);
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true });
  });
  const env = {
    ...isolated,
    HOME: root,
    GIT_CONFIG_GLOBAL: join(root, "global-config"),
    SRT_REAL_GIT: realGit,
    SRT_REMOTE_SOCKET: socket,
  };
  async function run(...args) {
    const child = spawn(process.execPath, [client, ...args], { cwd: local, env });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    const [status] = await once(child, "close");
    return { status, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
  }
  return {
    root,
    remote,
    local,
    requests,
    run,
    env,
    setHandle: (fn) => {
      handle = fn;
    },
  };
}

function makeRemote(remote) {
  return (body) => {
    if (body.tool === "gh") return { output: "created\n" };
    if (body.op === "fetch") {
      const branch = body.branch || "main";
      const oid = git(remote, ["rev-parse", `refs/heads/${branch}`]);
      const revisions = `${oid}\n${body.have.map((value) => `^${value}\n`).join("")}`;
      const pack = execFileSync(realGit, ["pack-objects", "--stdout", "--revs"], {
        cwd: remote,
        env: isolated,
        input: revisions,
      });
      return { refs: { [branch]: oid }, pack: pack.toString("base64") };
    }
    execFileSync(realGit, ["index-pack", "--stdin"], {
      cwd: remote,
      env: isolated,
      input: Buffer.from(body.pack, "base64"),
    });
    git(remote, ["update-ref", `refs/heads/${body.branch}`, body.oid]);
    return { output: "pushed\n" };
  };
}

test("fetch imports the pack and updates tracking and FETCH_HEAD; pull fast-forwards", async (t) => {
  const f = await fixture(t);
  const oid = commit(f.remote, "remote change");
  const fetched = await f.run("git", "fetch", "origin", "main");
  assert.equal(fetched.status, 0, fetched.stderr);
  assert.equal(git(f.local, ["rev-parse", "refs/remotes/origin/main"]), oid);
  assert.match(readFileSync(join(f.local, ".git", "FETCH_HEAD"), "utf8"), new RegExp(`^${oid}\\t`));
  assert.notEqual(git(f.local, ["rev-parse", "HEAD"]), oid);
  const pulled = await f.run("git", "pull", "--ff-only", "origin", "main");
  assert.equal(pulled.status, 0, pulled.stderr);
  assert.equal(git(f.local, ["rev-parse", "HEAD"]), oid);
  assert.equal(readFileSync(join(f.local, "file"), "utf8"), "remote change");
});

test("fetch accepts an omitted pack when the referenced objects already exist", async (t) => {
  const f = await fixture(t);
  const oid = git(f.local, ["rev-parse", "HEAD"]);
  f.setHandle(() => ({ refs: { main: oid } }));
  const result = await f.run("git", "fetch");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(f.local, ["rev-parse", "refs/remotes/origin/main"]), oid);
});

test("pull refuses divergent history without changing the checked-out commit", async (t) => {
  const f = await fixture(t);
  const local = commit(f.local, "local change");
  commit(f.remote, "remote change");
  const result = await f.run("git", "pull", "origin", "main");
  assert.notEqual(result.status, 0);
  assert.equal(git(f.local, ["rev-parse", "HEAD"]), local);
  assert.equal(readFileSync(join(f.local, "file"), "utf8"), "local change");
});

test("pull without a branch follows the configured upstream branch", async (t) => {
  const f = await fixture(t);
  const oid = commit(f.remote, "upstream change");
  const result = await f.run("git", "pull");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(f.local, ["rev-parse", "HEAD"]), oid);
  assert.equal(f.requests[0].branch, "main");
});

test("push runs the local hook, sends a usable pack, and records upstream in the session config", async (t) => {
  const f = await fixture(t);
  git(f.local, ["switch", "-c", "feature"]);
  const oid = commit(f.local, "feature change");
  git(f.local, ["config", "branch.feature.gh-merge-base", "main"]);
  const marker = join(f.root, "hook-input");
  const hook = join(f.local, ".git", "hooks", "pre-push");
  writeFileSync(hook, `#!/bin/sh\ncat > '${marker}'\n`);
  chmodSync(hook, 0o755);
  const result = await f.run("git", "push", "-u", "origin", "HEAD");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "pushed\n");
  assert.equal(git(f.remote, ["rev-parse", "refs/heads/feature"]), oid);
  assert.equal(git(f.local, ["rev-parse", "refs/remotes/origin/feature"]), oid);
  assert.match(readFileSync(marker, "utf8"), new RegExp(`^refs/heads/feature ${oid} refs/heads/feature 0+`));
  assert.equal(git(f.local, ["config", "--global", "branch.feature.merge"], { env: f.env }), "refs/heads/feature");
  assert.equal(f.requests[0].base, "main");
  assert.equal(f.requests[0].expected, "");
});

test("a rejected pre-push hook makes no remote request", async (t) => {
  const f = await fixture(t);
  commit(f.local, "new commit");
  const hook = join(f.local, ".git", "hooks", "pre-push");
  writeFileSync(hook, "#!/bin/sh\nexit 1\n");
  chmodSync(hook, 0o755);
  const result = await f.run("git", "push", "origin", "main");
  assert.notEqual(result.status, 0);
  assert.equal(f.requests.length, 0);
});

test("force push sends the previously tracked object as its lease", async (t) => {
  const f = await fixture(t);
  const expected = git(f.local, ["rev-parse", "refs/remotes/origin/main"]);
  commit(f.local, "force change");
  const result = await f.run("git", "push", "--force-with-lease", "origin", "main");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(f.requests[0].force, true);
  assert.equal(f.requests[0].expected, expected);
});

test("gh pr create uses the current branch unless a head was supplied", async (t) => {
  const f = await fixture(t);
  const first = await f.run("gh", "pr", "create", "--title", "title");
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout, "created\n");
  assert.deepEqual(f.requests[0].args, ["pr", "create", "--title", "title", "--head", "main"]);
  const second = await f.run("gh", "pr", "create", "--head=other");
  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual(f.requests[1].args, ["pr", "create", "--head=other"]);
});

test("gateway refusal leaves tracking unchanged", async (t) => {
  const f = await fixture(t);
  const before = git(f.local, ["rev-parse", "refs/remotes/origin/main"]);
  commit(f.local, "not pushed");
  f.setHandle(() => {
    throw new Error("request denied");
  });
  const result = await f.run("git", "push", "origin", "main");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /request denied/);
  assert.equal(git(f.local, ["rev-parse", "refs/remotes/origin/main"]), before);
});

test("malformed fetch refs do not change tracking", async (t) => {
  const f = await fixture(t);
  const before = git(f.local, ["rev-parse", "refs/remotes/origin/main"]);
  const other = commit(f.local, "different commit");
  f.setHandle(() => ({ refs: { main: other, bad: "not-an-object-id" } }));
  const result = await f.run("git", "fetch");
  assert.notEqual(result.status, 0);
  assert.equal(git(f.local, ["rev-parse", "refs/remotes/origin/main"]), before);
});
