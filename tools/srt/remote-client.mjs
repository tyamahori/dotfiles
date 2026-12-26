import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, constants, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { isAbsolute, resolve } from "node:path";
import { capture } from "./vm-source.mjs";

const gitPath = process.env.SRT_REAL_GIT;
const socketPath = process.env.SRT_REMOTE_SOCKET;
const limit = 64 * 1024 * 1024;

function git(args, options = {}) {
  if (!gitPath || !isAbsolute(gitPath)) throw new Error("SRT_REAL_GIT must be an absolute path");
  const result = spawnSync(gitPath, args, { maxBuffer: limit + 1, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr?.toString().trim() || `git ${args[0]} failed`);
  return result.stdout;
}

function text(args, options) {
  return git(args, options).toString().trim();
}

function setting(key) {
  const result = spawnSync(gitPath, ["config", "--get", key], { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status === 1) return "";
  if (result.status !== 0) throw new Error("cannot read Git configuration");
  return result.stdout.trim();
}

function currentBranch() {
  return text(["symbolic-ref", "--quiet", "--short", "HEAD"]);
}

function tracking() {
  const lines = text(["for-each-ref", "--format=%(refname) %(objectname)", "refs/remotes/origin/"]);
  return new Map(lines ? lines.split("\n").map((line) => line.split(" ")) : []);
}

function send(body) {
  if (!socketPath || !isAbsolute(socketPath)) throw new Error("SRT_REMOTE_SOCKET must be an absolute path");
  return new Promise((resolveRequest, reject) => {
    const req = request(
      {
        socketPath,
        path: body.files ? "/snapshot" : "/",
        method: "POST",
        headers: { "content-type": "application/json" },
      },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on("data", (chunk) => {
          size += chunk.length;
          if (size > limit * 2) res.destroy(new Error("remote response too large"));
          else chunks.push(chunk);
        });
        res.on("error", reject);
        res.on("end", () => {
          try {
            const data = JSON.parse(Buffer.concat(chunks).toString());
            if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("invalid remote response");
            if (res.statusCode !== 200)
              throw new Error(typeof data.error === "string" ? data.error : "remote request failed");
            if (data.output !== undefined && typeof data.output !== "string") throw new Error("invalid remote output");
            resolveRequest(data);
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    req.on("error", (err) => reject(err.code === "ENOENT" ? new Error("remote gateway unavailable") : err));
    req.end(JSON.stringify(body));
  });
}

function originArgs(args) {
  if (args.length > 2 || (args.length && args[0] !== "origin") || (args.length === 2 && !args[1]))
    throw new Error("only origin and an optional branch are supported");
  return args[1];
}

function pruneRefs(commands, refs, old) {
  for (const [ref, oid] of old) {
    const name = ref.slice("refs/remotes/origin/".length);
    if (name !== "HEAD" && !Object.hasOwn(refs, name)) commands.push(`delete ${ref} ${oid}`);
  }
}

function updateRefs(refs, old, prune = false) {
  const commands = ["start"];
  for (const [branch, oid] of Object.entries(refs)) {
    if (branch === "HEAD" || /\s/.test(branch) || typeof oid !== "string" || !/^[0-9a-f]{40}$/.test(oid)) {
      throw new Error("invalid remote ref");
    }
    const ref = `refs/remotes/origin/${branch}`;
    commands.push(`update ${ref} ${oid} ${old.get(ref) || "0".repeat(oid.length)}`);
  }
  if (prune) pruneRefs(commands, refs, old);
  commands.push("prepare", "commit", "");
  git(["update-ref", "--stdin"], { input: commands.join("\n") });
}

function writeFetchHead(refs, selected) {
  const path = text(["rev-parse", "--git-path", "FETCH_HEAD"]);
  const lines = Object.entries(refs).map(
    ([name, oid]) => `${oid}\t${selected && name !== selected ? "not-for-merge" : ""}\tbranch '${name}' of origin\n`,
  );
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, lines.join(""), { flag: "wx" });
  renameSync(temp, path);
}

function importPack(encoded) {
  if (typeof encoded !== "string" || encoded.length > Math.ceil(limit / 3) * 4) throw new Error("invalid remote pack");
  const pack = Buffer.from(encoded, "base64");
  if (pack.length > limit) throw new Error("remote pack too large");
  git(["index-pack", "--stdin"], { input: pack });
}

async function fetchBranch(branch, merge, prune) {
  const old = tracking();
  const result = await send({
    tool: "git",
    op: "fetch",
    ...(branch ? { branch } : {}),
    have: [...new Set(old.values())],
  });
  if (!result.refs || typeof result.refs !== "object" || Array.isArray(result.refs))
    throw new Error("invalid remote refs");
  if (branch && !Object.hasOwn(result.refs, branch)) throw new Error("remote branch not found");
  if (result.pack !== undefined) importPack(result.pack);
  updateRefs(result.refs, old, prune);
  writeFetchHead(result.refs, branch);
  if (merge) git(["merge", "--ff-only", `refs/remotes/origin/${branch}`], { stdio: "inherit" });
  if (result.output) process.stdout.write(result.output);
}

function hook(branch, oid, expected) {
  const root = text(["rev-parse", "--show-toplevel"]);
  const path = resolve(text(["rev-parse", "--git-path", "hooks/pre-push"]));
  try {
    accessSync(path, constants.X_OK);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "EACCES") return;
    throw error;
  }
  const result = spawnSync(path, ["origin", setting("remote.origin.url") || "origin"], {
    cwd: root,
    input: `refs/heads/${branch} ${oid} refs/heads/${branch} ${expected || "0".repeat(oid.length)}\n`,
    stdio: ["pipe", "inherit", "inherit"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("pre-push hook rejected push");
}

function pushOptions(args) {
  let upstream = false;
  let force = false;
  while (args[0]?.startsWith("-")) {
    const flag = args.shift();
    if (flag === "-u") upstream = true;
    else if (flag === "--force" || flag === "-f" || flag === "--force-with-lease") force = true;
    else throw new Error("unsupported push option");
  }
  return { upstream, force, requested: originArgs(args) };
}

function checkUpstream(branch) {
  const remote = setting(`branch.${branch}.remote`);
  const merge = setting(`branch.${branch}.merge`);
  if ((remote && remote !== "origin") || (merge && merge !== `refs/heads/${branch}`)) {
    throw new Error("existing upstream differs; change it outside srt before using -u");
  }
}

async function push(args) {
  const { upstream, force, requested } = pushOptions(args);
  const branch = currentBranch();
  if (upstream) checkUpstream(branch);
  if (requested && requested !== branch && requested !== "HEAD")
    throw new Error("only the current branch can be pushed");
  const oid = text(["rev-parse", "--verify", "HEAD^{commit}"]);
  const old = tracking();
  const expected = old.get(`refs/remotes/origin/${branch}`) || "";
  hook(branch, oid, expected);
  const revisions = `${oid}\n${[...new Set(old.values())].map((value) => `^${value}\n`).join("")}`;
  const pack = git(["pack-objects", "--stdout", "--revs"], { input: revisions });
  if (pack.length > limit) throw new Error("push pack too large");
  const base = setting(`branch.${branch}.gh-merge-base`);
  const result = await send({
    tool: "git",
    op: "push",
    branch,
    oid,
    expected,
    force,
    pack: pack.toString("base64"),
    ...(base ? { base } : {}),
  });
  updateRefs({ [branch]: oid }, old);
  if (upstream) {
    git(["config", "--global", `branch.${branch}.remote`, "origin"]);
    git(["config", "--global", `branch.${branch}.merge`, `refs/heads/${branch}`]);
  }
  if (result.output) process.stdout.write(result.output);
}

async function prArgs(args) {
  if (args[1] === "create" && !args.some((arg) => arg === "--head" || arg.startsWith("--head="))) {
    args.push("--head", currentBranch());
  }
  if (["view", "checks", "diff"].includes(args[1]) && (!args[2] || args[2].startsWith("-"))) {
    const list = await send({
      tool: "gh",
      args: ["pr", "list", "--head", currentBranch(), "--state", "open", "--json", "number"],
    });
    const matches = JSON.parse(list.output);
    if (matches.length !== 1) throw new Error("specify a PR number");
    args.splice(2, 0, String(matches[0].number));
  }
}

async function runGh(args) {
  if (args[0] === "pr") await prArgs(args);
  const result = await send({ tool: "gh", args });
  if (result.output) process.stdout.write(result.output);
  if (result.status) process.exitCode = result.status;
}

function upstreamBranch() {
  const current = currentBranch();
  const ref = setting(`branch.${current}.merge`);
  return ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : current;
}

function sync(command, args) {
  if (!["fetch", "pull"].includes(command)) throw new Error("unsupported git command");
  const merge = command === "pull";
  const prune = !merge && args[0] === "--prune";
  if (prune || (merge && args[0] === "--ff-only")) args.shift();
  let branch = originArgs(args);
  if (prune && branch) throw new Error("use --prune only for a full fetch");
  if (merge && !branch) branch = upstreamBranch();
  return fetchBranch(branch, merge, prune);
}

async function project(tool, command, args) {
  if (tool === "docker" && command !== "compose") throw new Error("only docker compose is supported in SRT");
  const files = tool === "docker" && args[0] === "up" ? capture(gitPath, process.env.SRT_CHECKOUT) : undefined;
  const result = await send({ tool, args: tool === "docker" ? args : [command, ...args], files });
  if (result.png) {
    const dir = resolve(process.env.SRT_CHECKOUT, ".agent-msgs/screenshots");
    mkdirSync(dir, { recursive: true });
    const file = resolve(dir, `srt-${randomUUID()}.png`);
    writeFileSync(file, Buffer.from(result.png, "base64"), { flag: "wx", mode: 0o600 });
    process.stdout.write(`${file}\n`);
  } else {
    process.stdout.write(`${result.output.trimEnd()}\n`);
  }
}

async function readWeb(url, args) {
  if (!url || args.length) throw new Error("usage: srt-read 'https://host/path'");
  process.stdout.write((await send({ tool: "web", url })).output);
}

async function main() {
  const [tool, command, ...args] = process.argv.slice(2);
  if (tool === "web") return readWeb(command, args);
  if (process.env.SRT_CHECKOUT && text(["rev-parse", "--show-toplevel"]) !== process.env.SRT_CHECKOUT) {
    throw new Error("remote operations require the original checkout");
  }
  if (tool === "docker" || tool === "browser") return project(tool, command, args);
  if (tool === "gh") return runGh(process.argv.slice(3));
  if (tool !== "git") throw new Error("expected git or gh");
  if (command === "push") return push(args);
  return sync(command, args);
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
