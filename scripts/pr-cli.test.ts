import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const repo = "acme/2048";
const target = ["7", "-R", repo];
const url = `https://github.com/${repo}/pull/7`;
const page = (nodes: unknown[], endCursor: string | null = null) => ({
  nodes,
  pageInfo: { hasNextPage: !!endCursor, endCursor },
});
const next = (nodes: unknown[]) => ({ data: { node: { more: page(nodes) } } });
const ci = (state: string, contexts = page([])) => ({ id: "rollup", state, contexts });
const commits = (statusCheckRollup: unknown) => ({ nodes: [{ commit: { statusCheckRollup } }] });
const empty = { totalCount: 0 };
const pr = (changes: Record<string, unknown> = {}) => ({
  data: {
    repository: {
      nameWithOwner: repo,
      pullRequest: {
        id: "pr",
        url,
        state: "OPEN",
        headRefOid: "abc",
        baseRefOid: "def",
        isDraft: false,
        mergeable: "MERGEABLE",
        mergeStateStatus: "CLEAN",
        reviewDecision: null,
        reviews: empty,
        reviewRequests: empty,
        comments: empty,
        reviewThreads: page([]),
        commits: commits(null),
        ...changes,
      },
    },
  },
});

// Exercise the installed launcher in an unrelated checkout. Only the external gh process is replaced.
function run(command: string, responses: unknown[], args = target, stream = "unsupported") {
  const dir = mkdtempSync(join(tmpdir(), "pr-cli-"));
  try {
    symlinkSync(join(import.meta.dir, "pr-cli"), join(dir, command));
    writeFileSync(join(dir, "calls"), "");
    responses.forEach((value, i) =>
      writeFileSync(join(dir, `${i}`), typeof value === "string" ? value : JSON.stringify(value)),
    );
    writeFileSync(
      join(dir, "gh"),
      `#!/bin/sh
set -eu
printf '%s\\0' "$@" >>calls
if [ "$1" = event ]; then
  case "$STREAM" in
    unsupported) echo 'unknown command "event"' >&2; exit 1;;
    attached) echo 'Listening' >&2;;
    changes)
      mkfifo ready
      echo 'Listening' >&2
      read -r signal <ready
      printf '%s\\n' '{"data":{"conclusion":"failure"}}' '{"data":{"conclusion":"failure"}}'
      ;;
    silent) ;;
  esac
  mkfifo hold
  read -r signal <hold
  exit 0
fi
n=$(cat counter 2>/dev/null || echo 0)
echo $((n+1)) >counter
if [ "$n" = 1 ] && [ -p ready ]; then echo go >ready; fi
case $(cat "$n") in
  denied) echo 'HTTP 403' >&2; exit 1;;
  temporary) echo 'HTTP 503' >&2; exit 1;;
  network) echo 'dial tcp: lookup api.github.com: no such host' >&2; exit 1;;
  limited) echo 'API rate limit exceeded (HTTP 403)' >&2; exit 1;;
  killed) echo '{"data":' ; kill -9 $$;;
esac
cat "$n"
`,
      { mode: 0o755 },
    );
    const result = Bun.spawnSync([join(dir, command), ...args], {
      cwd: dir,
      timeout: 5500,
      env: { PATH: `${dir}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir, STREAM: stream },
    });
    const calls: string[] = readFileSync(join(dir, "calls"), "utf8").split("\0").filter(Boolean);
    return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString(), calls };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const failure = {
  name: "lint",
  conclusion: "FAILURE",
  detailsUrl: "https://github.com/acme/2048/actions/runs/11/job/22",
};
const resolved = { id: "old", isResolved: true };
const thread = { id: "open", isResolved: false, comments: { totalCount: 2 } };

test("status counts unresolved threads and failed checks beyond the first pages", () => {
  const result = run("pr-status", [
    pr({
      commits: commits(ci("FAILURE", page([{ ...failure, conclusion: "SUCCESS" }], "checks"))),
      reviewThreads: page([resolved], "threads"),
    }),
    next([failure]),
    next([thread]),
  ]);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out)).toMatchObject({
    head: "abc",
    base: "def",
    ci: "FAILURE",
    failedChecks: ["lint"],
    review: null,
    draft: false,
    unresolvedThreads: 1,
    mergeable: "MERGEABLE",
  });
  expect(result.calls).toContain("after=checks");
  expect(result.calls).toContain("after=threads");
});

test("wait returns merged PRs immediately and keeps a numeric repository name a GraphQL string", () => {
  const result = run("pr-wait", [pr({ state: "MERGED" })]);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out)).toMatchObject({ state: "MERGED", ci: null, unresolvedThreads: 0 });
  expect(result.calls).not.toContain("listen");
  expect(result.calls).toContain("name=2048");
  expect(result.calls[result.calls.indexOf("name=2048") - 1]).toBe("-f");
});

test("wait rechecks on attachment even when a change predates the stream", () => {
  for (const change of [{ isDraft: true }, { mergeable: "CONFLICTING" }]) {
    const result = run("pr-wait", [pr(), pr(change)], ["7"], "attached");
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out)).toMatchObject("isDraft" in change ? { draft: true } : { mergeable: "CONFLICTING" });
    expect(result.calls).toContain(url);
  }
});

test("CI wait reports an already finished rollup without needing another event", () => {
  for (const state of ["SUCCESS", "FAILURE", "ERROR"]) {
    const result = run("pr-wait", [pr({ commits: commits(ci(state)) })], [...target, "--ci"]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out)).toMatchObject({ ci: state });
    expect(result.calls).not.toContain("listen");
  }
});

test("CI wait follows a new head past a review until checks finish or the PR closes", () => {
  const updated = { headRefOid: "new", reviews: { totalCount: 1 } };
  const pending = pr({ ...updated, commits: commits(ci("PENDING")) });
  for (const last of [{ commits: commits(ci("FAILURE")) }, { state: "CLOSED" }]) {
    const result = run("pr-wait", [pr(), pending, pr({ ...updated, ...last })], [...target, "--ci"], "changes");
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out)).toMatchObject({
      head: "new",
      ...("state" in last ? { state: "CLOSED" } : { ci: "FAILURE" }),
    });
  }
});

test("wait uses the head rollup, not duplicate suite events, and stops the active listener", () => {
  const pending = pr({ commits: commits(ci("PENDING")) });
  const result = run("pr-wait", [pr(), pending, pr({ commits: commits(ci("SUCCESS")) })], target, "changes");
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out)).toMatchObject({ ci: "SUCCESS", head: "abc" });
  expect(result.calls.filter((arg) => arg === "listen")).toHaveLength(1);
  expect(result.calls).toContain(url);
});

test("wait still finds an unannounced thread on a quiet stream", () => {
  const result = run(
    "pr-wait",
    [pr(), pr({ reviewThreads: page([thread]) })],
    [...target, "--interval", "1"],
    "silent",
  );
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out)).toMatchObject({ unresolvedThreads: 1 });
  expect(result.calls).toContain("listen");
});

test("wait never subscribes to a different host or PR", () => {
  for (const other of ["https://example.org/acme/2048/pull/7", `${url}0`]) {
    const result = run(
      "pr-wait",
      [pr({ url: other }), pr({ state: "CLOSED", url: other })],
      [...target, "--interval", "1"],
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out)).toMatchObject({ state: "CLOSED" });
    expect(result.calls).not.toContain("listen");
  }
});

test("wait ignores CI registration, survives a temporary outage and wakes on a push", () => {
  const pending = commits(ci("PENDING"));
  const result = run(
    "pr-wait",
    [pr(), pr({ commits: pending }), "temporary", pr({ commits: pending, headRefOid: "new" })],
    [...target, "--interval", "1"],
  );
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out)).toMatchObject({ head: "new", ci: "PENDING" });
  expect(result.err).toContain("503");
  expect(result.err).toContain("periodic checks");
  expect(result.calls.filter((arg) => arg === "listen")).toHaveLength(1);
}, 7000);

test("wait retries DNS and rate limits but exits on permission denial", () => {
  const result = run("pr-wait", [pr(), "network", "limited", "denied"], [...target, "--interval", "1"]);
  expect(result.err).toContain("no such host");
  expect(result.err).toContain("rate limit exceeded");
  expect(result.err).toContain("gh api failed");
  expect(result.code).toBe(1);
  expect(result.out).toBe("");
}, 7000);

test("comments retain outdated threads, replies and paginated conversation, excluding resolved threads", () => {
  const comment = { author: null, body: "確認", createdAt: "today", url: "https://example.org/" };
  const open = {
    ...thread,
    isOutdated: true,
    path: "a.ts",
    line: null,
    originalLine: 4,
    comments: page([{ ...comment, databaseId: "9007199254740993" }], "reply"),
  };
  const result = run("pr-comments", [
    pr({ reviewThreads: page([resolved, open]), comments: page([], "conversation") }),
    next([{ ...comment, databaseId: "456", body: "返信" }]),
    next([{ ...comment, id: "issue" }]),
  ]);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out).threads).toEqual([
    {
      ...open,
      comments: [
        { ...comment, databaseId: "9007199254740993" },
        { ...comment, databaseId: "456", body: "返信" },
      ],
    },
  ]);
  expect(JSON.parse(result.out).comments).toEqual([{ ...comment, id: "issue" }]);
});

test("failures fetch only the matching repository's failed Actions job and keep external failures visible", () => {
  const other = { context: "vendor", state: "ERROR", targetUrl: "https://example.org/job" };
  const external = failure.detailsUrl.replace("acme", "other");
  const checks = [
    failure,
    { ...failure, conclusion: "NEUTRAL" },
    { ...failure, conclusion: "STALE" },
    { ...failure, conclusion: "CANCELLED" },
    { ...failure, conclusion: null },
    other,
    { ...failure, name: "external", detailsUrl: external },
  ];
  const result = run("pr-failures", [pr({ commits: commits(ci("FAILURE", page(checks))) }), "lint: failed\n"]);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out).jobs).toEqual([
    { name: "lint", state: "FAILURE", url: failure.detailsUrl, jobId: "22", log: "lint: failed\n" },
    { name: "vendor", state: "ERROR", url: other.targetUrl, log: null },
    { name: "external", state: "FAILURE", url: external, log: null },
  ]);
  expect(result.calls.slice(-7)).toEqual(["run", "view", "-R", repo, "--job", "22", "--log-failed"]);
});

test("missing PR, malformed responses, partial GraphQL errors and denied pages never report success", () => {
  for (const responses of [
    ["denied"],
    ["not JSON"],
    [{ data: { repository: null } }],
    [{ ...pr(), errors: [{ message: "forbidden" }] }],
    [pr({ reviewThreads: page([], "next") }), "denied"],
    [pr({ commits: { nodes: [] } })],
  ]) {
    const result = run("pr-status", responses);
    expect(result.code).toBe(1);
    expect(result.out).toBe("");
    expect(result.err).not.toBe("");
  }
});

test("a denied job preserves the other job's diagnostic, tail and exact omitted byte count", () => {
  const checks = [failure, { ...failure, detailsUrl: failure.detailsUrl.replace("/22", "/23") }];
  const log = `${"前".repeat(8000)}\n##[error]broken\n${"a".repeat(8000)}\nexit 1\n`;
  const result = run("pr-failures", [pr({ commits: commits(ci("FAILURE", page(checks))) }), "denied", log]);
  expect(result.code).toBe(1);
  expect(result.err).toContain("403");
  const { jobs } = JSON.parse(result.out);
  expect(jobs[0]).toMatchObject({ jobId: "22", url: failure.detailsUrl, log: null, logError: true });
  expect(jobs[1].jobId).toBe("23");
  expect(jobs[1].log).toContain("##[error]broken");
  expect(jobs[1].tail).toEndWith("exit 1\n");
  const kept = jobs[1].log + jobs[1].tail;
  expect(kept.length).toBeLessThanOrEqual(6000);
  expect(jobs[1].omittedBytes).toBe(Buffer.byteLength(log) - Buffer.byteLength(kept));
});

test("wait wakes when an open thread gets a reply or another thread takes its place", () => {
  const open = (changes: Record<string, unknown>) => pr({ reviewThreads: page([{ ...thread, ...changes }]) });
  for (const changed of [open({ comments: { totalCount: 3 } }), open({ id: "other" })]) {
    const result = run("pr-wait", [open({}), changed], [...target, "--interval", "1"]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out)).toMatchObject({ unresolvedThreads: 1 });
  }
}, 12000);

test("an error near the end of a long log is excerpted without repeating the tail", () => {
  const log = `${"a".repeat(8000)}\n##[error]broken\n${"b".repeat(500)}\nexit 1\n`;
  const result = run("pr-failures", [pr({ commits: commits(ci("FAILURE", page([failure]))) }), log]);
  expect(result.code).toBe(0);
  const [job] = JSON.parse(result.out).jobs;
  expect(job.log + job.tail).toBe(log.slice(-6000));
  expect(job.omittedBytes).toBe(log.length - 6000);
});

test("a gh process killed by a signal is a failure, not a partial result", () => {
  const status = run("pr-status", ["killed"]);
  expect(status.code).toBe(1);
  expect(status.out).toBe("");
  const logs = run("pr-failures", [pr({ commits: commits(ci("FAILURE", page([failure]))) }), "killed"]);
  expect(logs.code).toBe(1);
  expect(JSON.parse(logs.out).jobs[0]).toMatchObject({ log: null, logError: true });
});

test("invalid PR, repository and polling inputs fail before contacting GitHub", () => {
  for (const args of [
    ["-1"],
    ["7", "-R", "host/owner/repo"],
    ["7", "--interval", "0"],
    // Above this the delay overflows a 32-bit timer, which fires at once and polls in a tight loop.
    ["7", "--interval", "2147484"],
    ["7", "--interval"],
    ["7", "--merge"],
  ]) {
    const result = run("pr-wait", [pr({ state: "CLOSED" })], args);
    expect(result.code).toBe(2);
    expect(result.calls).toEqual([]);
  }
});
