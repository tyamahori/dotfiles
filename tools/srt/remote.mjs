import { once } from "node:events";
import { mkdirSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { github } from "./github.mjs";
import { branch, RemoteError, refuse } from "./remote-common.mjs";
import { transfers } from "./remote-git.mjs";
import { hostCommands } from "./remote-host.mjs";
import { maxSnapshotRequestBytes } from "./vm-source.mjs";
import { webReader } from "./web.mjs";

// Read only literal startup config in srt. Never run a host command from the checkout.
export function origin(urls) {
  const [url, ...other] = urls.split("\0");
  if (other.length !== 1 || other[0] !== "") return;
  const match =
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z0-9-]{1,39})\/([a-z0-9_.-]{1,100})\/?$/i.exec(
      url,
    );
  if (!match) return;
  const name = match[2].replace(/\.git$/i, "");
  if (!name || name === "." || name === "..") return;
  return `${match[1]}/${name}`;
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) refuse(`request too large: received at least ${size} bytes; limit is ${limit} bytes`);
    chunks.push(chunk);
  }
  return { data: JSON.parse(Buffer.concat(chunks, size).toString()), size };
}

function supportedRequest(data, size, snapshot) {
  if (data?.tool === "docker") return snapshot === (data.args?.[0] === "up");
  if (snapshot) return false;
  return data?.tool === "git" || (["gh", "web", "browser"].includes(data?.tool) && size <= 65536);
}

async function readRequest(req) {
  if (req.method !== "POST" || !["/", "/snapshot"].includes(req.url)) refuse("invalid request");
  const snapshot = req.url === "/snapshot";
  const { data, size } = await readBody(req, snapshot ? maxSnapshotRequestBytes : 90 * 1024 * 1024);
  if (supportedRequest(data, size, snapshot)) return data;
  refuse("unsupported request");
}

function handler(repo, ownBranch, commands) {
  const read = webReader(commands.approveWeb);
  const repository = repositoryHandler(repo, ownBranch, commands);
  return (request, signal) => {
    if (request.tool === "web") return read(request.url, signal);
    if (request.tool === "docker" || request.tool === "browser") return commands.vm(request, signal);
    return repository(request, signal);
  };
}

function repositoryHandler(repo, ownBranch, commands) {
  const git = transfers(ownBranch);
  let repoId;
  return async (request, signal) => {
    if (!repo) refuse("GitHub operations require a single GitHub origin without a pushurl");
    const { gh, approve } = commands;
    const lookup = async () => JSON.parse(await gh(["api", `repos/${repo}`]));
    const metadata = await lookup();
    if (metadata.full_name?.toLowerCase() !== repo.toLowerCase() || !Number.isSafeInteger(metadata.id))
      refuse("repository mismatch");
    repoId ??= metadata.id;
    if (metadata.id !== repoId) refuse("repository changed");
    const context = {
      ...commands,
      repo,
      defaultBranch: branch(metadata.default_branch),
      async approve(text) {
        signal.throwIfAborted();
        await approve(text);
        signal.throwIfAborted();
        const current = await lookup();
        if (
          current.id !== repoId ||
          current.full_name !== metadata.full_name ||
          current.default_branch !== metadata.default_branch
        ) {
          refuse("repository or default branch changed during approval");
        }
        signal.throwIfAborted();
      },
    };
    if (request.tool === "git") return git(request, context);
    const result = await github(request.args, context);
    return typeof result === "string" ? { output: result } : result;
  };
}

export async function remoteGateway(root, repo, ownBranch, makeCommands = hostCommands) {
  const dir = join(root, "remote.git");
  mkdirSync(dir, { mode: 0o700 });
  const session = new AbortController();
  const dispatch = handler(repo, ownBranch, makeCommands(dir, repo, session.signal));
  let active;
  const server = createServer({ requestTimeout: 30000 }, async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (active) return res.writeHead(409).end(JSON.stringify({ error: "remote gateway busy" }));
    const call = new AbortController();
    res.on("close", () => call.abort());
    const signal = AbortSignal.any([call.signal, session.signal]);
    try {
      active = readRequest(req).then((request) => dispatch(request, signal));
      res.end(JSON.stringify(await active));
    } catch (err) {
      const error =
        err instanceof RemoteError
          ? err.message
          : "remote operation failed; check host gh login, origin and transfer size";
      res.writeHead(400).end(JSON.stringify({ error }));
    } finally {
      active = undefined;
    }
  });
  const socket = join(root, "bin/remote.sock");
  server.listen(socket);
  await once(server, "listening");
  return async () => {
    session.abort();
    server.close();
    server.closeAllConnections();
    await active?.catch(() => {});
  };
}

export async function sessionRemote(root, urls, makeCommands) {
  const repo = origin(urls);
  const checkout = `${realpathSync(".")}/`;
  if (import.meta.dirname.startsWith(checkout)) {
    refuse(
      "this checkout contains the host srt launcher and push hooks; run srt in a separate clean clone (not a linked worktree)",
    );
  }
  return remoteGateway(root, repo, process.env.SRT_OWN_BRANCH, makeCommands);
}
