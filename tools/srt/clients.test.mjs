import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import test from "node:test";
import { clients } from "./clients.mjs";
import { gateway, omp } from "./gateway.mjs";
import { inference, routes } from "./inference.mjs";
import { runTrial } from "./omp-srt.mjs";

// Use the installed OMP gateway for wire conversion. Only the upstream model is local and scripted.
function offlineBroker(root, url, requests) {
  const agent = join(root, "fixture");
  mkdirSync(agent);
  const local = {
    api: "openai-completions",
    baseUrl: url,
    apiKey: "FIXTURE_KEY",
    models: [{ id: "test", name: "test", reasoning: false, input: ["text"], contextWindow: 100000, maxTokens: 4096 }],
  };
  writeFileSync(join(agent, "models.yml"), JSON.stringify({ providers: { fixture: local } }));
  const child = spawn(omp, ["auth-gateway", "stdio", "--no-extensions"], {
    cwd: root,
    env: { HOME: agent, PATH: "/usr/bin:/bin", PI_CODING_AGENT_DIR: agent, FIXTURE_KEY: "offline" },
    stdio: ["pipe", "pipe", "inherit"],
    timeout: 25000,
  });
  const stdin = new PassThrough();
  stdin.on("data", (line) => {
    const req = JSON.parse(line);
    requests.push(req);
    child.stdin.write(`${JSON.stringify({ ...req, body: { ...req.body, model: "fixture/test" } })}\n`);
  });
  return { stdin, stdout: child.stdout, on: child.on.bind(child), kill: () => child.kill() };
}

function respond(res, call) {
  const delta = call ? { role: "assistant", tool_calls: [call] } : { role: "assistant", content: "fixture-complete" };
  const stream = { id: "chatcmpl-test", object: "chat.completion.chunk", created: 1, model: "test" };
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const choice of [
    { index: 0, delta, finish_reason: null },
    { index: 0, delta: {}, finish_reason: call ? "tool_calls" : "stop" },
  ])
    res.write(`data: ${JSON.stringify({ ...stream, choices: [choice] })}\n\n`);
  res.end("data: [DONE]\n\n");
}

test("codex-srt forwards text instructions but rejects structured instructions", async () => {
  function request(instructions) {
    const body = JSON.stringify({ model: "trial", stream: true, input: [], instructions });
    return inference(Readable.from([body]), routes.codex);
  }
  assert.equal((await request("Keep file names")).instructions, "Keep file names");
  await assert.rejects(request({ text: "Keep file names" }), /expected text instructions/);
});

test("grok-srt reports incomplete answers even when Grok exits successfully", async (t) => {
  for (const stopReason of ["max_tokens", "refusal", "unknown"]) {
    const home = mkdtempSync(join(tmpdir(), "grok-test-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const stdout = JSON.stringify({ result: "partial", is_error: false, stopReason });
    const run = async () => ({ stdout, stderr: "" });
    await assert.rejects(clients.grok({ home, daemon: home, run }, "http://localhost", "test", { prompt: "test" }), {
      stderr: `Grok stop reason: ${stopReason}\n`,
      stdout: "partial\n",
    });
  }
});

const cases = [
  ["claude", "anthropic/claude-opus-5-6", "Bash", "command"],
  ["codex", "openai-codex/gpt-6.3-astra", "exec_command", "cmd"],
  ["grok", "xai-oauth/grok-4.7", "Shell", "command"],
  ["antigravity", "antigravity-cli/gemini-4-neon", "bash", "command"],
  ["omp", "openai-codex/gpt-6.3-astra", "bash", "command"],
];

function offlineRemote(_dir, repo) {
  return {
    async gh(args) {
      if (args[0] === "api") return JSON.stringify({ id: 23, full_name: repo, default_branch: "main" });
      assert.deepEqual(args, ["issue", "list", "--repo", "team/repo"]);
      return "from-gh\n";
    },
  };
}

for (const [client, model, name, field] of cases) {
  test(`${client}-srt runs a tool and returns its result over the scoped gateway`, {
    skip: process.platform !== "darwin",
    timeout: 35000,
  }, async (t) => {
    const cwd = process.cwd();
    const root = mkdtempSync("/private/tmp/srt-app-");
    const repo = join(root, "repo");
    const requests = [];
    const turns = [];
    const server = createServer(async (req, res) => {
      if (req.method === "GET" && req.url === "/v1/models") return res.end('{"data":[{"id":"test"}]}');
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") return res.writeHead(404).end();
      let data = "";
      for await (const chunk of req) data += chunk;
      const turn = JSON.parse(data);
      turns.push(turn);
      const args = {
        [field]:
          "if git fetch other 2>err; then exit 1; fi; grep -q 'only origin' err && ! srt-read http://example.org 2>err && grep -q 'HTTPS only' err && jq -r .value input.json > output && gh issue list >> output && cat output",
      };
      if (name === "bash")
        Object.assign(args, { i: "Reading fixture", timeout: null, pty: null, notify: null, name: null, ready: null });
      const call = { index: 0, id: "call_1", type: "function", function: { name, arguments: JSON.stringify(args) } };
      respond(res, turns.length === 1 ? call : null);
    });
    t.after(() => {
      process.chdir(cwd);
      server.close();
      server.closeAllConnections();
      rmSync(root, { recursive: true, force: true });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = `http://127.0.0.1:${server.address().port}/v1`;
    const bridge = await gateway(root, client, () => offlineBroker(root, url, requests));
    t.after(bridge.close);
    execFileSync("git", ["init", "-q", repo]);
    process.chdir(repo);
    const origin = "git@github.com:team/repo.git";
    execFileSync("git", ["remote", "add", "origin", origin]);
    writeFileSync("input.json", '{"value":"from-jq"}');
    const options = { client, prompt: "Read the fixture", json: true };
    const result = await runTrial(root, bridge, options, offlineRemote).catch((e) => {
      assert.fail(
        `${e.code}: ${e.stderr?.slice(-800)} ${e.stdout?.slice(-800)} (${requests.length} requests, ${turns.length} turns)`.replaceAll(
          bridge.key,
          "[redacted]",
        ),
      );
    });
    assert.match(result.stdout, /fixture-complete/);
    assert.equal(readFileSync("output", "utf8"), "from-jq\nfrom-gh\n");
    assert.equal(execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" }).trim(), origin);
    assert.ok(turns[0].tools.some((tool) => tool.function.name === name));
    assert.ok(
      turns.some((turn) =>
        turn.messages.some((m) => m.role === "tool" && JSON.stringify(m.content).includes("from-jq")),
      ),
    );
    for (const request of requests) assert.equal(request.body.model, model);
  });
}
