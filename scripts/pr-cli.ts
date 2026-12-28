import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { isMatching, P } from "ts-pattern";

const [command, number, ...args] = process.argv.slice(2);
const usage = `Usage: ${command} NUMBER [-R OWNER/REPO]${command === "pr-wait" ? " [--ci] [--interval SECONDS]" : ""}`;
if (number === "--help") {
  console.log(usage);
  process.exit(0);
}
const repo = args[0] === "-R" ? (args.splice(0, 2)[1] ?? "") : "{owner}/{repo}";
const ciOnly = command === "pr-wait" && args[0] === "--ci";
const watchChanges = command === "pr-wait" && !ciOnly;
if (ciOnly) args.shift();
const interval = command === "pr-wait" && args[0] === "--interval" ? args.splice(0, 2)[1] : "300";
if (
  !/^[1-9]\d*$/.test(number) ||
  (repo !== "{owner}/{repo}" && !/^[\w-]+\/[\w.-]+$/.test(repo)) ||
  !interval ||
  !/^[1-9]\d*$/.test(interval) ||
  Number(interval) > 2147483 ||
  args.length
) {
  console.error(usage);
  process.exit(2);
}

class TemporaryFailure extends Error {}

const ghEnv = { ...process.env, GH_PROMPT_DISABLED: "1", GH_PAGER: "cat" };

function gh(...argv: string[]) {
  const result = spawnSync("gh", argv, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60000,
    maxBuffer: 64 * 1024 * 1024,
    env: ghEnv,
  });
  if (result.stderr) process.stderr.write(result.stderr);
  if (
    isMatching({ code: "ETIMEDOUT" }, result.error) ||
    (result.status &&
      /HTTP (?:429|5\d\d)|rate limit exceeded|RATE_LIMITED|timed? ?out|error connecting|connection (?:reset|refused)|no such host|temporary failure|unexpected EOF/i.test(
        result.stderr,
      ))
  ) {
    throw new TemporaryFailure("GitHub temporarily unavailable");
  }
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`gh ${argv[0]} failed (${result.status ?? result.signal})`);
  return result.stdout;
}

function query(document: string, ...variables: string[]) {
  const output = gh("api", "graphql", "-f", `query=${document}`, ...variables);
  let result: unknown;
  try {
    result = JSON.parse(output);
  } catch {
    throw new Error("Invalid JSON from GitHub");
  }
  if (!isMatching({ data: P.nonNullable, errors: P.optional([]) }, result)) {
    throw new Error("GitHub returned incomplete GraphQL data");
  }
  return result.data;
}

function pullRequest(fields: string) {
  const [owner, name] = repo.split("/");
  // Only -F expands gh placeholders; explicit numeric repository names must remain strings.
  const flag = repo === "{owner}/{repo}" ? "-F" : "-f";
  const data = query(
    `query($owner:String!, $name:String!, $number:Int!) {
    repository(owner:$owner, name:$name) { nameWithOwner pullRequest(number:$number) {
      id state headRefOid ${fields}
    } }
  }`,
    flag,
    `owner=${owner}`,
    flag,
    `name=${name}`,
    "-F",
    `number=${number}`,
  );
  const identity = { id: P.string, state: P.string, headRefOid: P.string };
  if (!isMatching({ repository: { nameWithOwner: P.string, pullRequest: identity } }, data)) {
    throw new Error("Cannot read PR or head SHA");
  }
  return data.repository;
}

const pageInfo = "pageInfo { hasNextPage endCursor }";
const pageShape = {
  pageInfo: { hasNextPage: P.boolean, endCursor: P.union(P.string, null) },
  nodes: P.array(P.unknown),
};
type Page = P.infer<typeof pageShape>;

// Each connection has its own cursor, including replies nested inside review threads.
function* pages(first: Page, id: string, type: string, selection: string) {
  let page = first;
  for (;;) {
    yield* page.nodes;
    const { hasNextPage, endCursor } = page.pageInfo;
    if (!hasNextPage) return;
    if (!endCursor) throw new Error("Missing page cursor");
    const data = query(
      `query($id:ID!, $after:String!) {
      node(id:$id) { ... on ${type} { more:${selection} } }
    }`,
      "-f",
      `id=${id}`,
      "-f",
      `after=${endCursor}`,
    );
    if (!isMatching({ node: { more: pageShape } }, data)) throw new Error(`Missing ${type} page`);
    page = data.node.more;
    if (page.pageInfo.endCursor === endCursor) throw new Error("Repeated page cursor");
  }
}

const count = { totalCount: P.number };
const checkFields = `... on CheckRun { name conclusion detailsUrl }
  ... on StatusContext { context state targetUrl }`;
const contexts = (after = "") => `contexts(first:100${after}) { ${pageInfo} nodes { ${checkFields} } }`;
const ciFields = `commits(last:1) { nodes { commit { statusCheckRollup { id state ${contexts()} } } } }`;
const ciShape = {
  commits: {
    nodes: [{ commit: { statusCheckRollup: P.union(null, { id: P.string, state: P.string, contexts: pageShape }) } }],
  },
} as const;
const nullable = P.union(P.string, null);

function failedCheck(check: unknown) {
  if (isMatching({ context: P.string, state: P.string, targetUrl: nullable }, check)) {
    if (["ERROR", "FAILURE"].includes(check.state))
      return { name: check.context, state: check.state, url: check.targetUrl, job: false };
    return;
  }
  if (!isMatching({ name: P.string, conclusion: nullable, detailsUrl: nullable }, check))
    throw new Error("Invalid check");
  if (check.conclusion && ["FAILURE", "STARTUP_FAILURE", "TIMED_OUT", "ACTION_REQUIRED"].includes(check.conclusion)) {
    return { name: check.name, state: check.conclusion, url: check.detailsUrl, job: true };
  }
}

function checks(pr: unknown) {
  if (!isMatching(ciShape, pr)) throw new Error("Missing head commit");
  const rollup = pr.commits.nodes[0].commit.statusCheckRollup;
  const failures = [];
  if (rollup) {
    for (const item of pages(rollup.contexts, rollup.id, "StatusCheckRollup", contexts(",after:$after"))) {
      const failure = failedCheck(item);
      if (failure) failures.push(failure);
    }
  }
  return { ci: rollup?.state ?? null, failures };
}

const threads = (fields: string, after = "") => `reviewThreads(first:100${after}) {
  ${pageInfo} nodes { id isResolved ${fields} }
}`;
function* unresolved(pr: { id: string; reviewThreads: Page }, fields: string) {
  for (const thread of pages(pr.reviewThreads, pr.id, "PullRequest", threads(fields, ",after:$after"))) {
    if (!isMatching({ id: P.string, isResolved: P.boolean }, thread)) throw new Error("Invalid review thread");
    if (!thread.isResolved) yield thread;
  }
}

const tally = "comments { totalCount }";
function snapshot() {
  const { pullRequest: pr, nameWithOwner } =
    pullRequest(`url baseRefOid isDraft mergeable mergeStateStatus reviewDecision
    reviews { totalCount } reviewRequests { totalCount } ${tally} ${threads(tally)} ${ciFields}`);
  const summary = {
    url: P.string,
    baseRefOid: P.string,
    isDraft: P.boolean,
    mergeable: P.string,
    mergeStateStatus: P.string,
    reviewDecision: nullable,
    reviews: count,
    reviewRequests: count,
    comments: count,
    reviewThreads: pageShape,
  };
  if (!isMatching(summary, pr)) throw new Error("Incomplete PR status");
  const { ci, failures } = checks(pr);
  const open = [];
  for (const thread of unresolved(pr, tally)) {
    if (!isMatching({ comments: count }, thread)) throw new Error("Missing reply count");
    open.push([thread.id, thread.comments.totalCount]);
  }
  const status = {
    repo: nameWithOwner,
    number: Number(number),
    state: pr.state,
    head: pr.headRefOid,
    base: pr.baseRefOid,
    draft: pr.isDraft,
    mergeable: pr.mergeable,
    mergeStateStatus: pr.mergeStateStatus,
    ci,
    failedChecks: failures.map((f) => f.name),
    review: pr.reviewDecision,
    reviewRequests: pr.reviewRequests.totalCount,
    reviews: pr.reviews.totalCount,
    comments: pr.comments.totalCount,
    unresolvedThreads: open.length,
  };
  // Registration and pending checks after a push are not separate wake-ups.
  const terminal = ci === "SUCCESS" || ci === "FAILURE" || ci === "ERROR" ? ci : null;
  const done = status.state !== "OPEN" || (ciOnly && terminal !== null);
  const key = watchChanges
    ? JSON.stringify([
        status.state,
        status.draft,
        status.head,
        terminal,
        status.reviews,
        status.reviewRequests,
        status.comments,
        open,
      ])
    : null;
  return { status, key, url: pr.url, done };
}

const textFields = "author { login } body createdAt url";
const discussion = (after = "") => `comments(first:100${after}) { ${pageInfo} nodes { id ${textFields} } }`;
const replies = (after = "") =>
  `comments(first:10${after}) { ${pageInfo} nodes { databaseId: fullDatabaseId ${textFields} } }`;
const threadFields = `path line originalLine isOutdated ${replies()}`;
const commentShape = { author: P.union(null, { login: P.string }), body: P.string, createdAt: P.string, url: P.string };

function comments() {
  const { pullRequest: pr, nameWithOwner } = pullRequest(`${threads(threadFields)} ${discussion()}`);
  if (!isMatching({ reviewThreads: pageShape, comments: pageShape }, pr)) throw new Error("Missing discussion");
  const open = [];
  const line = P.union(P.number, null);
  for (const thread of unresolved(pr, threadFields)) {
    if (!isMatching({ path: P.string, line, originalLine: line, isOutdated: P.boolean, comments: pageShape }, thread)) {
      throw new Error("Missing thread location");
    }
    const items = [...pages(thread.comments, thread.id, "PullRequestReviewThread", replies(",after:$after"))];
    if (
      !items.length ||
      !items.every(isMatching({ ...commentShape, databaseId: P.union(P.string.regex(/^\d+$/), null) }))
    ) {
      throw new Error("Invalid thread comments");
    }
    open.push({ ...thread, comments: items });
  }
  const conversation = [...pages(pr.comments, pr.id, "PullRequest", discussion(",after:$after"))];
  if (!conversation.every(isMatching({ ...commentShape, id: P.string }))) throw new Error("Invalid PR comments");
  return {
    repo: nameWithOwner,
    number: Number(number),
    state: pr.state,
    head: pr.headRefOid,
    threads: open,
    comments: conversation,
  };
}

function excerpt(log: string) {
  if (log.length <= 6000) return { log: log || null };
  const error = log.search(/##\[error\]|\berror[: ]|\bfailed:|panic:|AssertionError/i);
  // Keep the first diagnostic and the final output without overlapping or splitting surrogate pairs.
  const start = Math.min(Math.max(0, error - 1000), log.length - 6000);
  const context = log.slice(start, start + 4000).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "");
  const tail = log.slice(-2000).replace(/^[\uDC00-\uDFFF]/, "");
  return {
    log: context,
    tail,
    omittedBytes: Buffer.byteLength(log) - Buffer.byteLength(context) - Buffer.byteLength(tail),
  };
}

function failureReport() {
  const { pullRequest: pr, nameWithOwner } = pullRequest(ciFields);
  const { ci, failures } = checks(pr);
  const jobs = failures.map(({ job, url, ...check }) => {
    // External check URLs are data, never destinations. Pass only a same-repo Actions job number to gh.
    const match =
      job && url
        ? /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/actions\/runs\/\d+\/job\/(\d+)(?:[?#].*)?$/.exec(url)
        : null;
    if (!match || match[1].toLowerCase() !== nameWithOwner.toLowerCase()) return { ...check, url, log: null };
    const jobId = match[2];
    try {
      const log = gh("run", "view", "-R", nameWithOwner, "--job", jobId, "--log-failed");
      return { ...check, url, jobId, ...excerpt(log) };
    } catch (error) {
      console.error(`job ${jobId}: ${error instanceof Error ? error.message : "log unavailable"}`);
      process.exitCode = 1;
      return { ...check, url, jobId, log: null, logError: true };
    }
  });
  return { repo: nameWithOwner, number: Number(number), head: pr.headRefOid, ci, jobs };
}

const events = [
  "review.submitted",
  "comment.created",
  "state.changed",
  "head.changed",
  "merge_conflict",
  "check_suite.status.changed",
]
  .map((type) => `com.github.pull_request.${type}.v1`)
  .join(",");

function listen(url: string, repository: string) {
  if (!/^[\w-]+\/[\w.-]+$/.test(repository) || url !== `https://github.com/${repository}/pull/${number}`) return;
  const child = spawn("gh", ["event", "listen", "--resource", url, "--event", events, "--follow"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: ghEnv,
  });
  child.on("error", (error: Error) => console.error(`pr-wait: ${error.message}`));
  child.once("close", () => {
    if (!child.killed) console.error("pr-wait: gh event listen unavailable; using periodic checks");
  });
  // Cancelling the background wait must also stop the stream.
  process.once("exit", () => child.kill());
  process.once("SIGINT", () => process.exit(130));
  process.once("SIGTERM", () => process.exit(143));
  process.once("SIGHUP", () => process.exit(129));
  return child;
}

function waitForSignal(child: ChildProcess | undefined) {
  const { promise, resolve } = Promise.withResolvers<void>();
  const poll = setTimeout(done, Number(interval) * 1000);
  let burst: typeof poll | undefined;
  function done() {
    clearTimeout(poll);
    clearTimeout(burst);
    child?.stdout?.off("data", notify);
    child?.stderr?.off("data", notify);
    resolve();
  }
  function notify() {
    // Coalesce nearby suite completions. Only a fresh snapshot can finish the wait.
    burst ??= setTimeout(done, 250);
  }
  child?.stdout?.on("data", notify);
  // gh announces each attachment on stderr. Events missed before (re)connecting are not replayed.
  child?.stderr?.on("data", notify);
  return promise;
}

function refresh() {
  try {
    return snapshot();
  } catch (error) {
    if (!(error instanceof TemporaryFailure)) throw error;
  }
}

async function waitForChange() {
  const initial = snapshot();
  if (initial.done) return initial.status;
  const child = listen(initial.url, initial.status.repo);
  try {
    for (;;) {
      await waitForSignal(child);
      const current = refresh();
      if (!current) continue;
      if (current.done) return current.status;
      if (ciOnly) continue;
      if (current.key !== initial.key) return current.status;
      // UNKNOWN is common while GitHub recalculates mergeability.
      if (current.status.mergeable === "CONFLICTING" && initial.status.mergeable !== "CONFLICTING")
        return current.status;
    }
  } finally {
    child?.kill();
  }
}

try {
  switch (command) {
    case "pr-status":
      console.log(JSON.stringify(snapshot().status));
      break;
    case "pr-comments":
      console.log(JSON.stringify(comments()));
      break;
    case "pr-failures":
      console.log(JSON.stringify(failureReport()));
      break;
    case "pr-wait":
      console.log(JSON.stringify(await waitForChange()));
      break;
    default:
      throw new Error(usage);
  }
} catch (error) {
  console.error(`${command}: ${error instanceof Error ? error.message : "GitHub request failed"}`);
  process.exitCode = 1;
}
