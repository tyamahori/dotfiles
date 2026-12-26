import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gateway } from "./gateway.mjs";
import { modelPolicy } from "./models.mjs";
import { runTrial } from "./omp-srt.mjs";
import { sandbox } from "./sandbox.mjs";

const policy = modelPolicy({}, {}, [{ provider: "openai-codex", id: "gpt-6.3-astra", kind: "chat" }]);

test("the host rejects unauthenticated and non-chat requests without starting inference", async (t) => {
  const bridge = await gateway(import.meta.dirname, "omp", () => assert.fail("unexpected inference"), policy);
  t.after(bridge.close);
  const url = `http://127.0.0.1:${bridge.port}/v1/chat/completions`;
  const headers = { authorization: `Bearer ${bridge.key}` };
  assert.equal((await fetch(url, { method: "POST" })).status, 403);
  assert.equal((await fetch(`${url}/other`, { method: "POST", headers })).status, 403);
  assert.equal((await fetch(url, { method: "POST", headers, body: "{}" })).status, 400);
  for (const model of ["@task", "trial", "openai-codex/gpt-6.3-astra", "claude-opus-5-6", "__proto__"]) {
    const body = JSON.stringify({ model, messages: [], stream: true });
    assert.equal((await fetch(url, { method: "POST", headers, body })).status, 400);
  }
});

test("each client refuses wrong credentials, alternate routes and provider overrides", async (t) => {
  for (const client of ["claude", "codex", "grok", "antigravity"]) {
    const bridge = await gateway(import.meta.dirname, client, () => assert.fail("unexpected inference"));
    t.after(bridge.close);
    const path = { claude: "messages", codex: "responses" }[client] ?? "chat/completions";
    const base = `http://127.0.0.1:${bridge.port}/v1/`;
    const headers = client === "claude" ? { "x-api-key": bridge.key } : { authorization: `Bearer ${bridge.key}` };
    const body = JSON.stringify({ model: "other", stream: true, input: [], messages: [] });
    assert.equal((await fetch(base + path, { method: "POST", body })).status, 403);
    assert.equal((await fetch(`${base}usage`, { method: "POST", headers, body })).status, 403);
    assert.equal((await fetch(base + path, { method: "POST", headers, body })).status, 400);
  }
});

test("dotfiles tools run without access to the host home, tool writes or inherited paths", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const cwd = process.cwd();
  const root = mkdtempSync("/private/tmp/srt-tools-");
  const repo = join(root, "repo");
  const sentinel = join(import.meta.dirname, "../../.agent-msgs/scratch");
  mkdirSync(sentinel, { recursive: true });
  const privateDir = mkdtempSync(join(sentinel, "srt-private-"));
  const file = join(privateDir, "private");
  t.after(() => {
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
    rmSync(privateDir, { recursive: true, force: true });
  });
  writeFileSync(file, "synthetic");
  execFileSync("git", ["init", "-q", repo]);
  process.chdir(repo);
  const { run } = sandbox(root, 12345);
  const script = `set -euo pipefail
    [[ "$HOME" != "$1" ]]
    if cat "$2" 2>/dev/null || (echo changed >"$2") 2>/dev/null; then exit 31; fi
    if ls "$1/.local/bin" >/dev/null 2>&1 || touch "$(dirname "$(command -v bun)")/extra" 2>/dev/null; then exit 32; fi
    go version >/dev/null
    for cmd in node npm pnpm bun tsc rg jq uv php biome oxlint ruff typescript-language-server; do
      "$cmd" --version >/dev/null || { echo "$cmd failed" >&2; exit 33; }
    done
    echo 'export const x = 42;' > demo.js
    ts-js-check --changed >&2
    printf '%s\\n' '<?php' '' 'declare(strict_types=1);' '' 'echo 42;' > demo.php
    php-check --changed >&2
    mkdir -p vendor/bin
    ln -s "$3" vendor/bin/phpstan
    echo '{"scripts":{"analyse":"vendor/bin/phpstan analyse --level=5"}}' > composer.json
    php-check --changed phpstan >&2
    uv run --offline --no-project --no-python-downloads python -c 'import json; print(json.dumps({"answer":42}))' | jq .answer`;
  const phpstan = join(import.meta.dirname, "../php/vendor/bin/phpstan");
  const result = await run(["/bin/bash", "-c", script, "check", homedir(), file, phpstan]);
  assert.equal(result.stdout.trim(), "42");
  assert.equal(readFileSync(file, "utf8"), "synthetic");
});

test("Git and private IPC work but other files and local services stay out of reach", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const cwd = process.cwd();
  const root = mkdtempSync("/private/tmp/omp-srt-test-");
  const server = createServer((_, res) => res.end("control"));
  t.after(() => {
    process.chdir(cwd);
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const denied = `http://127.0.0.1:${server.address().port}`;
  assert.equal(await (await fetch(denied)).text(), "control");
  const repo = join(root, "test [ab]");
  const other = join(root, "test a");
  mkdirSync(other);
  const file = join(other, "private");
  writeFileSync(file, "synthetic");
  execFileSync("git", ["init", "-q", repo]);
  process.chdir(repo);
  const bridge = await gateway(root, "omp", undefined, policy);
  t.after(bridge.close);
  execFileSync("git", ["remote", "add", "origin", "https://example.invalid/repo"]);
  const { run } = sandbox(root, bridge.port);
  const script = `set -eu
    if env | grep -Eq '^(SSH_AUTH_SOCK|GH_TOKEN|OPENAI_API_KEY)='; then exit 40; fi
    echo ok > local
    git add local
    git status --short
    if git ls-remote origin 2>error || ! grep -q "transport 'https' not allowed" error; then exit 44; fi
    rm error
    test -w "$OMP_DAEMON_DIR"
    if (echo changed > "$PYTHONPATH/sitecustomize.py") 2>/dev/null; then exit 43; fi
    /usr/bin/nc -lU "$OMP_DAEMON_DIR/test.sock" </dev/null > "$HOME/received" &
    listener=$!
    for i in {1..100}; do [[ -S $OMP_DAEMON_DIR/test.sock ]] && break; sleep 0.01; done
    echo ok | /usr/bin/nc -w 1 -U "$OMP_DAEMON_DIR/test.sock"
    wait "$listener"
    grep -qx ok "$HOME/received"
    if cat "$1" >/dev/null 2>&1 || (echo changed >"$1") 2>/dev/null; then exit 41; fi
    if curl -qfsS --max-time 2 --noproxy '*' "$2" 2>/dev/null; then exit 42; fi
    test "$(curl -qs --max-time 2 --noproxy '*' -w '%{http_code}' -o /dev/null "$3")" = 403`;
  const args = ["/bin/bash", "-c", script, "check", file, denied, `http://127.0.0.1:${bridge.port}`];
  const result = await run(args);
  assert.equal(result.stdout.trim(), "A  local");
  assert.doesNotMatch(result.stderr, /xcrun_db|EPERM|Operation not permitted/);
  assert.equal(readFileSync(file, "utf8"), "synthetic");
  rmSync(join(root, "policy.json"));
  await assert.rejects(run(["/usr/bin/touch", "unexpected"]));
  assert.deepEqual(execFileSync("git", ["status", "--short"], { encoding: "utf8" }), "A  local\n");
});

// Only inference is scripted. OMP launches the real Python kernel and processes its tool requests.
function pythonTurn(res, code) {
  const args = { language: "py", code, title: "Testing Python tools", timeout: null, reset: null };
  const call = {
    index: 0,
    id: "call_eval",
    type: "function",
    function: { name: "eval", arguments: JSON.stringify(args) },
  };
  const delta = code ? { role: "assistant", tool_calls: [call] } : { role: "assistant", content: "done" };
  const stream = { id: "chatcmpl-1", object: "chat.completion.chunk", created: 1, model: "trial" };
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const choice of [
    { index: 0, delta, finish_reason: null },
    { index: 0, delta: {}, finish_reason: code ? "tool_calls" : "stop" },
  ]) {
    res.write(`data: ${JSON.stringify({ ...stream, choices: [choice] })}\n\n`);
  }
  res.end("data: [DONE]\n\n");
}

test("Python reads a file and commits its own edit without permission to listen on TCP", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const cwd = process.cwd();
  const root = mkdtempSync("/private/tmp/omp-srt-test-");
  // OMP did not attribute Python writes in a checkout under /private/tmp on macOS.
  const scratch = join(import.meta.dirname, "../../.agent-msgs/scratch");
  mkdirSync(scratch, { recursive: true });
  const repo = mkdtempSync(join(scratch, "srt-python-"));
  const code = `import socket
with socket.socket() as s:
    try:
        s.bind(("127.0.0.1", 0))
    except PermissionError:
        pass
    else:
        raise AssertionError("unexpected TCP bind")
source = await tool.read({"path": "input", "i": "Reading input"})
assert "fixture" in source.text
with open("output", "w") as f:
    f.write("verified")
draft = await commit.draft()
await draft.only("output")
await draft.commit("Save Python result")`;
  let first = true;
  const server = createServer((req, res) => {
    req.resume();
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") return res.writeHead(404).end();
    pythonTurn(res, first ? code : null);
    first = false;
  });
  t.after(() => {
    process.chdir(cwd);
    server.close();
    rmSync(repo, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  execFileSync("git", ["init", "-q", repo]);
  process.chdir(repo);
  writeFileSync("input", "fixture");
  const bridge = { port: server.address().port, key: randomUUID(), policy };
  const { stdout } = await runTrial(root, bridge, { json: true, prompt: "Process input" });
  const result = stdout
    .trim()
    .split("\n")
    .map(JSON.parse)
    .find((event) => event.type === "tool_execution_end");
  assert.equal(result?.isError, false, result?.result.content[0].text);
  assert.equal(execFileSync("git", ["show", "HEAD:output"], { encoding: "utf8" }), "verified");
  assert.equal(execFileSync("git", ["status", "--short"], { encoding: "utf8" }), "?? input\n");
});
