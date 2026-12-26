import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import test from "node:test";
import { clients } from "./clients.mjs";
import { gateway, omp } from "./gateway.mjs";
import { inference, routes } from "./inference.mjs";
import { hostPolicy, modelPolicy } from "./models.mjs";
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

const { codex, claude, grok } = routes;
const policy = modelPolicy(
  { default: `${codex.model},${claude.model}`, smol: "anthropic/claude-haiku-5-5", task: claude.model },
  { [codex.model]: [claude.model], "openai-codex/*": [grok.model] },
  [codex.model, claude.model, grok.model, "anthropic/claude-haiku-5-5"].map((model) => {
    const [provider, id] = model.split("/");
    return { provider, id, kind: "chat" };
  }),
);

test("omp-srt shares local caps across models without reporting provider rate limits", async (t) => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const broker = { stdin, stdout, on: stdin.on.bind(stdin), kill: () => stdout.end() };
  const bridge = await gateway(import.meta.dirname, "omp", () => broker, policy);
  t.after(bridge.close);
  const send = (model) =>
    fetch(`http://127.0.0.1:${bridge.port}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${bridge.key}` },
      body: JSON.stringify({ model: model.split("/")[1], messages: [], stream: true }),
    });
  const reply = (id) => stdout.write(`${JSON.stringify({ id, status: 200, body: "data: [DONE]\n\n" })}\n`);
  const started = once(stdin, "data");
  const first = send(codex.model);
  await started;
  const next = once(stdin, "data");
  const second = send(claude.model);
  await next;
  const busy = await send(grok.model);
  assert.equal(busy.status, 400);
  assert.match((await busy.json()).error.message, /in flight/);
  reply(1);
  reply(2);
  for (const response of await Promise.all([first, second])) assert.equal(response.status, 200);
  stdin.on("data", (line) => reply(JSON.parse(line).id));
  for (let i = 2; i < 14; i++) assert.equal((await send(grok.model)).status, 200);
  const exhausted = await send(codex.model);
  assert.equal(exhausted.status, 400);
  assert.match((await exhausted.json()).error.message, /budget exhausted/);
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
    async vm({ tool, args }) {
      if (tool === "docker" && args.join(" ") === "ps") return { output: "web running" };
      if (tool === "browser" && args.join(" ") === "snapshot") return { output: 'button "Submit" [ref=e2]' };
      throw new Error("unexpected VM operation");
    },
    async gh(args) {
      if (args[0] === "api") return JSON.stringify({ id: 23, full_name: repo, default_branch: "main" });
      assert.deepEqual(args, ["issue", "list", "--repo", "team/repo"]);
      return "from-gh\n";
    },
  };
}

function fixtureCall(name, field, skills) {
  const args = {
    [field]:
      "if git fetch other 2>err; then exit 1; fi; grep -q 'only origin' err && ! srt-read http://example.org 2>err && grep -q 'HTTPS only' err && jq -r .value input.json > output && gh issue list >> output" +
      " && docker compose ps >> output && srt-browser snapshot >> output && cat output" +
      ` && cd "$HOME/${skills}/skill-router" && grep 'Skill routing' SKILL.md && grep '精読する範囲の選び方' references/source-reading.md`,
  };
  if (name === "bash")
    Object.assign(args, { i: "Reading fixture", timeout: null, pty: null, notify: null, name: null, ready: null });
  return { index: 0, id: "call_1", type: "function", function: { name, arguments: JSON.stringify(args) } };
}

function checkSkills(client, dir, turns) {
  const catalog = JSON.stringify(turns[0].messages);
  assert.ok(catalog.includes("skill-router"), `${client} did not advertise skill-router`);
  for (const [skill, allowed] of [
    ["codex-insights", client === "codex"],
    ["omp-reflect", client === "omp" || client === "antigravity"],
  ]) {
    assert.equal(catalog.includes(skill), allowed, `${client} catalog: ${skill}`);
    assert.equal(existsSync(join(dir, skill)), allowed, `${client} files: ${skill}`);
  }
  const output = JSON.stringify(turns.at(-1).messages.filter((message) => message.role === "tool"));
  assert.match(output, /from-jq/);
  assert.match(output, /Skill routing/);
  assert.match(output, /精読する範囲の選び方/);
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
    const skills = client === "claude" ? ".claude/skills" : ".agents/skills";
    const server = createServer(async (req, res) => {
      if (req.method === "GET" && req.url === "/v1/models") return res.end('{"data":[{"id":"test"}]}');
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") return res.writeHead(404).end();
      let data = "";
      for await (const chunk of req) data += chunk;
      const turn = JSON.parse(data);
      // Grok may request a session title before or during the tool exchange.
      if (turn.tools?.length === 1 && turn.tools[0].function.name === "session_title") return respond(res, null);
      turns.push(turn);
      respond(res, turns.length === 1 ? fixtureCall(name, field, skills) : null);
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
    const launch = () => offlineBroker(root, url, requests);
    const bridge = await gateway(root, client, launch, client === "omp" ? policy : undefined);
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
    assert.equal(readFileSync("output", "utf8"), 'from-jq\nfrom-gh\nweb running\nbutton "Submit" [ref=e2]\n');
    assert.equal(execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" }).trim(), origin);
    assert.ok(turns[0].tools.some((tool) => tool.function.name === name));
    checkSkills(client, join(root, "home", skills), turns);
    for (const request of requests) assert.equal(request.body.model, model);
  });
}

async function runOmp(t, respondToTurn, setup = () => {}) {
  const cwd = process.cwd();
  const root = mkdtempSync("/private/tmp/srt-models-");
  const repo = join(root, "repo");
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/v1/models") return res.end('{"data":[{"id":"test"}]}');
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") return res.writeHead(404).end();
    let data = "";
    for await (const chunk of req) data += chunk;
    respondToTurn(res, requests, JSON.parse(data));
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
  const bridge = await gateway(root, "omp", () => offlineBroker(root, url, requests), {
    ...policy,
    ignoredSkills: ["codex-insights"],
  });
  t.after(bridge.close);
  execFileSync("git", ["init", "-q", repo]);
  process.chdir(repo);
  setup(repo, root);
  const result = await runTrial(
    root,
    bridge,
    { client: "omp", prompt: "Use the fixture", json: true },
    offlineRemote,
  ).catch((err) =>
    assert.fail(
      `${err.stderr?.slice(-400)} ${err.stdout?.slice(-500)} (${requests.map((r) => r.body.model)})`.replaceAll(
        bridge.key,
        "[redacted]",
      ),
    ),
  );
  assert.match(result.stdout, /fixture-complete/);
  return requests.map((r) => r.body.model);
}

const mac = { skip: process.platform !== "darwin", timeout: 35000 };

test("omp-srt treats an explicit null skill exclusion list as empty", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "srt-config-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = join(dir, "omp");
  writeFileSync(
    cli,
    `#!/bin/sh
case "$1" in
  config) echo '{"skills.ignoredSkills":{"value":null}}' ;;
  models) echo '{"models":[]}' ;;
esac
`,
    { mode: 0o700 },
  );
  assert.deepEqual((await hostPolicy(cli, dir)).ignoredSkills, []);
});

test("omp-srt advertises only selected dotfiles skills and reads their instructions and references", mac, async (t) => {
  const turns = [];
  const paths = ["skill://skill-router", "skill://skill-router/references/source-reading.md"];
  function readSkill(res, _requests, turn) {
    const path = paths[turns.length];
    turns.push(turn.messages);
    if (!path) return respond(res, null);
    const args = JSON.stringify({ i: "Reading skill", path });
    respond(res, {
      index: 0,
      id: `read_${turns.length}`,
      type: "function",
      function: { name: "read", arguments: args },
    });
  }
  let skills;
  await runOmp(t, readSkill, (repo, root) => {
    skills = join(root, "home/.agents/skills");
    const dir = join(repo, ".agents/skills/checkout-only");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "SKILL.md"),
      "---\nname: checkout-only\ndescription: Local fixture\n---\nLocal instructions",
    );
  });
  assert.ok(existsSync(join(skills, "natural-japanese/references/doctypes/guide.md")));
  for (const path of ["codex-insights", "model-migration-review/journal.md", "natural-japanese/scripts"]) {
    assert.ok(!existsSync(join(skills, path)), `unexpected skill data: ${path}`);
  }
  const catalog = JSON.stringify(turns[0]);
  const names = execFileSync("/usr/bin/git", ["ls-tree", "-d", "--name-only", "HEAD:agents/skills"], {
    cwd: join(import.meta.dirname, "../.."),
    encoding: "utf8",
  });
  for (const name of names.trim().split("\n")) {
    if (name !== "codex-insights") assert.ok(catalog.includes(`- ${name}:`), `missing skill: ${name}`);
  }
  assert.ok(!catalog.includes("checkout-only") && !catalog.includes("codex-insights"));
  const results = turns.at(-1).filter((message) => message.role === "tool");
  assert.match(JSON.stringify(results[0].content), /Skill routing/);
  assert.match(JSON.stringify(results[1].content), /精読する範囲の選び方/);
});

test("omp-srt uses the exact model fallback before the provider wildcard on rate limit", mac, async (t) => {
  const models = await runOmp(t, (res, requests) => {
    if (requests.at(-1).body.model === codex.model) {
      res.writeHead(429, { "content-type": "application/json", "retry-after": "0" });
      return res.end(JSON.stringify({ error: { type: "rate_limit_error", message: "Rate limit exceeded" } }));
    }
    respond(res, null);
  });
  assert.equal(models[0], codex.model);
  assert.equal(models.at(-1), claude.model);
  assert.ok(!models.includes(grok.model));
});

for (const [agent, expected] of [
  ["grok", grok.model],
  ["scout", "anthropic/claude-haiku-5-5"],
  ["task", claude.model],
]) {
  test(`omp-srt delegates to ${agent} and returns to its parent`, mac, async (t) => {
    let waited = false;
    const models = await runOmp(t, (res, requests, turn) => {
      if (requests.at(-1).body.model !== codex.model) return respond(res, null);
      if (requests.length === 1) {
        assert.ok(turn.tools.some((tool) => tool.function.name === "task"));
        const task = { name: "Inspect", task: "Return the word done", solutionSpace: "one exact answer", effort: "lo" };
        if (agent !== "task") task.agent = agent;
        const args = JSON.stringify({ tasks: [task], context: "Local fixture" });
        return respond(res, {
          index: 0,
          id: "delegate",
          type: "function",
          function: { name: "task", arguments: args },
        });
      }
      if (!waited && !JSON.stringify(turn.messages).includes("fixture-complete")) {
        waited = true;
        return respond(res, {
          index: 0,
          id: "await",
          type: "function",
          function: { name: "wait", arguments: '{"i":"Waiting for Inspect"}' },
        });
      }
      respond(res, null);
    });
    assert.ok(models.includes(expected), models.join(", "));
    assert.equal(models.at(-1), codex.model);
  });
}
