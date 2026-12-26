import { branch, refuse } from "./remote-common.mjs";

// Rebuild argv rather than passing through global options, aliases or filenames.
const reads = {
  "pr list": "json state limit head base author label draft",
  "pr view": "json comments",
  "pr diff": "color patch",
  "pr checks": "json required",
  "issue list": "json state limit author assignee label",
  "issue view": "json comments",
  "run list": "json limit branch status event user",
  "run view": "json verbose",
};
const writes = {
  "pr create": "title body head base",
  "pr edit": "title body base",
  "pr comment": "body",
  "pr merge": "subject body merge squash rebase",
  "issue create": "title body",
  "issue comment": "body",
};
const flags = new Set(["draft", "comments", "patch", "required", "verbose", "merge", "squash", "rebase"]);

function parse(rest, spec) {
  const allowed = new Set(spec.split(" "));
  const options = Object.create(null);
  while (rest.length) {
    const match = /^--([a-z]+)(?:=([\s\S]*))?$/.exec(rest.shift());
    if (!match || !allowed.delete(match[1])) refuse("unsupported or duplicate option");
    const [, key, inline] = match;
    if (flags.has(key)) {
      if (inline !== undefined) refuse("flag does not take a value");
      options[key] = true;
    } else {
      const value = inline ?? rest.shift();
      if (!value && !(value === "" && key === "body")) refuse("missing option value");
      options[key] = value;
    }
  }
  return options;
}

function readArgs(options) {
  return Object.entries(options).map(([key, value]) => {
    if (value === true) return `--${key}`;
    if (key === "json") {
      if (!/^[A-Za-z][A-Za-z0-9]*(,[A-Za-z][A-Za-z0-9]*)*$/.test(value)) refuse("invalid JSON fields");
    } else if (key === "limit") {
      if (!/^(?:[1-9][0-9]?|100)$/.test(value)) refuse("invalid limit");
    } else if (["head", "base", "branch"].includes(key)) branch(value);
    else if (!/^[\w.@/-]+$/.test(value)) refuse("invalid filter");
    return `--${key}=${value}`;
  });
}

async function mergeDetails(gh, repo, id) {
  const pr = JSON.parse(await gh(["api", `repos/${repo}/pulls/${id}`]));
  if (
    !/^[0-9a-f]{40}$/.test(pr?.head?.sha) ||
    typeof pr.title !== "string" ||
    pr.base?.repo?.full_name?.toLowerCase() !== repo.toLowerCase()
  )
    refuse("invalid pull request response");
  return { title: pr.title, head: branch(pr.head.ref), base: branch(pr.base.ref), sha: pr.head.sha };
}

function mergePayload(options) {
  const methods = ["merge", "squash", "rebase"].filter((name) => options[name]);
  if (methods.length > 1) refuse("choose one merge method");
  const payload = { merge_method: methods[0] ?? "merge" };
  if (options.subject !== undefined) payload.commit_title = options.subject;
  if (options.body !== undefined) payload.commit_message = options.body;
  return payload;
}

function mutation(key, id, options, defaultBranch) {
  if (key.endsWith(" comment")) {
    if (!options.body) refuse("comment body required");
    return ["POST", `issues/${id}/comments`];
  }
  if (key === "pr edit") {
    if (!Object.keys(options).length) refuse("no changes requested");
    if (options.base) branch(options.base);
    return ["PATCH", `pulls/${id}`];
  }
  if (key === "pr merge") return ["PUT", `pulls/${id}/merge`];
  if (!options.title) refuse("title required");
  if (key === "issue create") return ["POST", "issues"];
  branch(options.head);
  options.base = branch(options.base ?? defaultBranch);
  return ["POST", "pulls"];
}

async function write(key, id, options, { repo, gh, approve, defaultBranch, mutate }) {
  const [method, path] = mutation(key, id, options, defaultBranch);
  let pullRequest;
  let payload = options;
  if (key === "pr merge") {
    payload = mergePayload(options);
    pullRequest = await mergeDetails(gh, repo, id);
    payload.sha = pullRequest.sha;
  }
  await approve(JSON.stringify({ action: key, repo, id, pullRequest, payload }, null, 2));
  if (pullRequest && JSON.stringify(await mergeDetails(gh, repo, id)) !== JSON.stringify(pullRequest)) {
    refuse("pull request changed after approval");
  }
  return mutate(method, `repos/${repo}/${path}`, payload);
}

function command(args) {
  if (!Array.isArray(args) || args.length > 64 || args.some((arg) => typeof arg !== "string" || arg.includes("\0"))) {
    refuse("invalid GitHub command");
  }
  const [group, action, ...rest] = args;
  const key = `${group} ${action}`;
  if (!Object.hasOwn(reads, key) && !Object.hasOwn(writes, key)) refuse("unsupported GitHub command");
  let id;
  if (!["list", "create"].includes(action)) {
    id = rest.shift();
    if (!/^[1-9][0-9]{0,15}$/.test(id)) refuse("a numeric item ID is required");
  }
  return { key, id, options: parse(rest, reads[key] ?? writes[key]) };
}

export async function github(args, context) {
  const { key, id, options } = command(args);
  if (Object.hasOwn(writes, key)) return write(key, id, options, context);
  return context.gh([...key.split(" "), ...(id ? [id] : []), "--repo", context.repo, ...readArgs(options)]);
}
