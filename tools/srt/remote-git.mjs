import { resolve } from "node:path";
import { branch, refuse } from "./remote-common.mjs";

const hooks = resolve(import.meta.dirname, "../../git/global-hooks");
const oidPattern = /^[0-9a-f]{40}$/;

function commit(value) {
  if (typeof value !== "string" || !oidPattern.test(value)) refuse("invalid commit");
  return value;
}

async function initialize(git, repo) {
  await git(["init", "--bare", "--template=", "--quiet"]);
  await git(["config", "credential.helper", "!gh auth git-credential"]);
  await git(["config", "http.followRedirects", "false"]);
  await git(["config", "fetch.fsckObjects", "true"]);
  await git(["remote", "add", "origin", `https://github.com/${repo}.git`]);
}

async function refresh(git) {
  await git(["fetch", "--no-tags", "--prune", "--quiet", "origin"]);
  const lines = await git(["for-each-ref", "--format=%(objectname) %(refname:strip=3)", "refs/remotes/origin/"]);
  const refs = Object.create(null);
  for (const line of lines.trim().split("\n")) {
    if (!line) continue;
    const [oid, name] = line.split(" ");
    if (name !== "HEAD") refs[name] = commit(oid);
  }
  return refs;
}

async function download(git, refs, { branch: name, have }) {
  if (name !== undefined) {
    if (!refs[branch(name)]) refuse("unknown remote branch");
    refs = { [name]: refs[name] };
  }
  if (!Array.isArray(have) || have.length > 10000) refuse("invalid tracking refs");
  const revisions = Object.values(refs);
  if (!revisions.length) return { refs };
  if (have.length) {
    const input = `${have.map(commit).join("\n")}\n`;
    const known = await git(["cat-file", "--batch-check=%(objectname) %(objecttype)"], input);
    for (const line of known.trim().split("\n")) {
      if (line.endsWith(" commit")) revisions.push(`^${line.slice(0, 40)}`);
    }
  }
  const pack = await git(["pack-objects", "--stdout", "--revs"], `${revisions.join("\n")}\n`, true);
  return { refs, pack: pack.toString("base64") };
}

function checkPush(request, refs, defaultBranch, owned) {
  const name = branch(request.branch);
  if (["main", "master", defaultBranch.toLowerCase()].includes(name.toLowerCase())) refuse("protected branch");
  if (typeof request.force !== "boolean") refuse("invalid push");
  const old = refs[name] ?? "";
  if (old !== request.expected) refuse("remote tip changed; git fetch --prune and review before pushing");
  if (request.force && (!old || owned.get(name) !== old)) {
    refuse("force requires your own branch and an unchanged remote tip");
  }
  return { name, old, oid: commit(request.oid) };
}

async function importCommit(git, { pack, force }, { old, oid }) {
  if (typeof pack !== "string") refuse("invalid pack");
  if (pack) {
    const bytes = Buffer.from(pack, "base64");
    if (bytes.length > 64 * 1024 * 1024) refuse("pack too large");
    await git(["index-pack", "--stdin", "--strict", "--max-input-size=67108864"], bytes);
  }
  if ((await git(["cat-file", "-t", oid])).trim() !== "commit") refuse("not a commit");
  if (old && !force) {
    await git(["merge-base", "--is-ancestor", old, oid]).catch(() => refuse("non-fast-forward push refused"));
  }
}

async function prepareBranch({ git, gh, repo, defaultBranch }, refs, { name, oid }, declared) {
  const target = `refs/heads/${name}`;
  const open = await gh([
    "pr",
    "list",
    "-R",
    repo,
    "--head",
    name,
    "--state",
    "open",
    "--json",
    "baseRefName",
    "-q",
    ".[0].baseRefName // empty",
  ]);
  const base = branch(open.trim() || declared || defaultBranch);
  if (!refs[base] || base === name) refuse("invalid push base");
  await git(["merge-base", "--is-ancestor", refs[base], oid]).catch(() =>
    refuse(`rebase onto origin/${base} before pushing`),
  );
  // The trusted pre-push dispatcher checks the current local branch and origin/HEAD.
  await git(["update-ref", target, oid]);
  await git(["symbolic-ref", "HEAD", target]);
  await git(["symbolic-ref", "refs/remotes/origin/HEAD", `refs/remotes/origin/${defaultBranch}`]);
  await git(["config", `branch.${name}.gh-merge-base`, base]);
  return { target, base };
}

async function upload(ctx, refs, request, owned) {
  const { git, repo, approve, defaultBranch } = ctx;
  const tip = checkPush(request, refs, defaultBranch, owned);
  const { name, old, oid } = tip;
  await importCommit(git, request, tip);
  const { target, base } = await prepareBranch(ctx, refs, tip, request.base);
  const action = request.force ? "FORCE PUSH (rewrite your branch)" : "Push";
  const summary = await git(["diff", "--shortstat", old || refs[base], oid]);
  await approve(`${action} ${repo}:${name}\nBase: ${base}\nFrom: ${old || "new branch"}\nTo: ${oid}\n${summary}`);
  // Compare and swap even on creation. Only the private mirror can modify target.
  const result = await git([
    "-c",
    `core.hooksPath=${hooks}`,
    "push",
    "--porcelain",
    `--force-with-lease=${target}:${old}`,
    "origin",
    `${target}:${target}`,
  ]).catch(() => refuse("push failed or result unknown; check remote and pre-push policy before retrying"));
  // A concurrent creation at the same commit can report success but "up to date".
  if (result.includes(`*\t${target}:${target}\t`) || owned.get(name) === old) owned.set(name, oid);
  return { output: `Pushed ${oid} to origin/${name}\n` };
}

export function transfers(ownBranch) {
  const owned = new Map();
  if (ownBranch) branch(ownBranch);
  let initialized = false;
  return async (request, context) => {
    if (!["fetch", "push"].includes(request.op)) refuse("unsupported Git operation");
    if (!initialized) {
      await initialize(context.git, context.repo);
      initialized = true;
    }
    const refs = await refresh(context.git);
    if (ownBranch && !owned.has(ownBranch)) owned.set(ownBranch, refs[ownBranch] ?? null);
    if (request.op === "fetch") return download(context.git, refs, request);
    return upload(context, refs, request, owned);
  };
}
