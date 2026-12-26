import assert from "node:assert/strict";
import test from "node:test";
import { github } from "./github.mjs";

function fixture({ cancel = false, response = "result", pullRequest } = {}) {
  const calls = [];
  const approvals = [];
  const context = {
    repo: "owner/project",
    defaultBranch: "main",
    async gh(args) {
      calls.push(args);
      if (pullRequest && args.length === 2 && args[0] === "api") return JSON.stringify(pullRequest);
      return response;
    },
    async mutate(method, path, payload) {
      calls.push({ method, path, payload: { ...payload } });
      return response;
    },
    async approve(text) {
      approvals.push(text);
      if (cancel) throw new Error("cancelled");
    },
  };
  return { context, calls, approvals };
}

const pullRequest = {
  title: 'A title "with quotes"\nsecond line',
  head: { ref: "topic", sha: "a".repeat(40) },
  base: { ref: "main", repo: { full_name: "owner/project" } },
};

test("read operations are pinned to the trusted repository and preserve allowed filters", async () => {
  const cases = [
    [
      ["pr", "list", "--state", "open", "--head", "topic", "--json", "number,title"],
      ["pr", "list", "--repo", "owner/project", "--state=open", "--head=topic", "--json=number,title"],
    ],
    [
      ["pr", "view", "12", "--comments"],
      ["pr", "view", "12", "--repo", "owner/project", "--comments"],
    ],
    [
      ["pr", "diff", "12", "--patch"],
      ["pr", "diff", "12", "--repo", "owner/project", "--patch"],
    ],
    [
      ["pr", "checks", "12", "--json", "name,state"],
      ["pr", "checks", "12", "--repo", "owner/project", "--json=name,state"],
    ],
    [
      ["issue", "list", "--limit=5"],
      ["issue", "list", "--repo", "owner/project", "--limit=5"],
    ],
    [
      ["issue", "view", "4", "--comments"],
      ["issue", "view", "4", "--repo", "owner/project", "--comments"],
    ],
    [
      ["run", "list", "--branch", "topic"],
      ["run", "list", "--repo", "owner/project", "--branch=topic"],
    ],
    [
      ["run", "view", "17", "--json", "databaseId,status"],
      ["run", "view", "17", "--repo", "owner/project", "--json=databaseId,status"],
    ],
  ];
  for (const [args, expected] of cases) {
    const { context, calls, approvals } = fixture();
    assert.equal(await github(args, context), "result");
    assert.deepEqual(calls, [expected]);
    assert.deepEqual(approvals, []);
  }
});

test("unsafe commands, ambiguous item selectors, and escape flags never reach gh", async () => {
  const cases = [
    ["api", "repos/other/repo"],
    ["pr", "view"],
    ["pr", "view", "topic"],
    ["issue", "view", "https://github.com/other/repo/issues/1"],
    ["run", "view", "-1"],
    ["pr", "view", "1", "--repo", "other/repo"],
    ["pr", "view", "1", "--web"],
    ["pr", "diff", "1", "--", "--repo=other/repo"],
    ["pr", "list", "--json", "number --jq ."],
    ["pr", "create", "--title", "x", "--head", "other:topic"],
    ["pr", "create", "--title", "x", "--head", "topic", "--body-file", "secret"],
    ["pr", "merge", "1", "--delete-branch"],
    ["issue", "comment", "1", "--editor"],
    ["issue", "create", "--title", "x", "--title", "y"],
  ];
  for (const args of cases) {
    const { context, calls, approvals } = fixture();
    await assert.rejects(github(args, context), undefined, args.join(" "));
    assert.deepEqual(calls, [], args.join(" "));
    assert.deepEqual(approvals, [], args.join(" "));
  }
});

test("pull request creation approves exact literal text and explicit head and base", async () => {
  const { context, calls, approvals } = fixture();
  assert.equal(
    await github(["pr", "create", "--title", "@title", "--body", "@secret\nline", "--head", "topic"], context),
    "result",
  );
  assert.deepEqual(JSON.parse(approvals[0]), {
    action: "pr create",
    repo: "owner/project",
    payload: { title: "@title", body: "@secret\nline", head: "topic", base: "main" },
  });
  assert.deepEqual(calls, [
    {
      method: "POST",
      path: "repos/owner/project/pulls",
      payload: { title: "@title", body: "@secret\nline", head: "topic", base: "main" },
    },
  ]);
});

test("edits, comments and issue creation approve and send only their requested payload", async () => {
  const cases = [
    [
      ["pr", "edit", "2", "--title", "new", "--base", "release"],
      "PATCH",
      "repos/owner/project/pulls/2",
      { title: "new", base: "release" },
    ],
    [["pr", "comment", "2", "--body", "hello"], "POST", "repos/owner/project/issues/2/comments", { body: "hello" }],
    [
      ["issue", "create", "--title", "bug", "--body", "details"],
      "POST",
      "repos/owner/project/issues",
      { title: "bug", body: "details" },
    ],
    [["issue", "comment", "3", "--body", "hello"], "POST", "repos/owner/project/issues/3/comments", { body: "hello" }],
  ];
  for (const [args, method, path, payload] of cases) {
    const { context, calls, approvals } = fixture();
    assert.equal(await github(args, context), "result");
    assert.deepEqual(JSON.parse(approvals[0]).payload, payload);
    assert.deepEqual(calls, [{ method, path, payload }]);
  }
});

test("merge approval shows the actual pull request and binds the write to its head SHA", async () => {
  const { context, calls, approvals } = fixture({ pullRequest });
  await github(["pr", "merge", "7", "--squash", "--subject", "subject", "--body", "message"], context);
  assert.deepEqual(JSON.parse(approvals[0]), {
    action: "pr merge",
    repo: "owner/project",
    id: "7",
    pullRequest: { title: pullRequest.title, head: "topic", base: "main", sha: "a".repeat(40) },
    payload: { sha: "a".repeat(40), merge_method: "squash", commit_title: "subject", commit_message: "message" },
  });
  assert.deepEqual(calls[2], {
    method: "PUT",
    path: "repos/owner/project/pulls/7/merge",
    payload: { sha: "a".repeat(40), merge_method: "squash", commit_title: "subject", commit_message: "message" },
  });
  assert.ok(approvals[0].includes("\\nsecond line"));
});

test("cancellation and invalid merge metadata never perform the write", async () => {
  const cancelled = fixture({ cancel: true, pullRequest });
  await assert.rejects(github(["pr", "merge", "7"], cancelled.context), /cancelled/);
  assert.deepEqual(cancelled.calls, [["api", "repos/owner/project/pulls/7"]]);
  const invalid = fixture({
    pullRequest: { ...pullRequest, base: { ref: "main", repo: { full_name: "other/repo" } } },
  });
  await assert.rejects(github(["pr", "merge", "7"], invalid.context));
  assert.equal(invalid.calls.length, 1);
  assert.deepEqual(invalid.approvals, []);
  const conflict = fixture({ pullRequest });
  await assert.rejects(github(["pr", "merge", "7", "--squash", "--rebase"], conflict.context));
  assert.deepEqual(conflict.calls, []);
});

test("a pull request changed during approval is not merged", async () => {
  const { context, calls } = fixture({ pullRequest });
  context.approve = async () => {
    pullRequest.base.ref = "other";
  };
  try {
    await assert.rejects(github(["pr", "merge", "7"], context));
    assert.equal(calls.length, 2);
  } finally {
    pullRequest.base.ref = "main";
  }
});
