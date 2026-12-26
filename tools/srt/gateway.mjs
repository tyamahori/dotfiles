import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { authorized, inference, routes } from "./inference.mjs";
import { hostPolicy } from "./models.mjs";

export const omp = "/opt/homebrew/bin/omp";

// Only the host's startup snapshot authorizes models, not the sandbox's editable models.yml.
export async function gateway(cwd, client = "omp", launch = startBroker, policy) {
  if (client === "omp") policy ??= await hostPolicy(omp, cwd);
  const route = client === "omp" ? { ...routes.omp, models: policy.models } : routes[client];
  const key = randomUUID();
  const pending = new Map();
  let count = 0;
  let broker;
  const server = createServer(async (req, res) => {
    if (!authorized(req, route.path, key)) {
      return res.writeHead(403).end();
    }
    let body;
    try {
      body = await inference(req, route);
    } catch {
      return res.writeHead(400).end();
    }
    if (count >= 14 || pending.size >= 2) {
      if (!route.models) return res.writeHead(429).end();
      const message = count >= 14 ? "SRT session request budget exhausted" : "SRT already has two requests in flight";
      const error = { type: "invalid_request_error", message };
      return res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error }));
    }
    try {
      broker ??= connect(launch(cwd, route), pending, client);
      if (!broker.stdin.writable) return res.writeHead(502).end();
      const id = ++count;
      // Bound inference even if the client cancels, not the time spent at the prompt.
      const timer = setTimeout(() => broker.kill(), 185000);
      pending.set(id, { res, timer });
      broker.stdin.write(`${JSON.stringify({ id, path: route.path, body })}\n`);
    } catch {
      res.writeHead(502).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  function close() {
    server.close();
    server.closeAllConnections();
    broker?.stdin.end();
    broker?.kill();
  }
  return { port: server.address().port, key, close, policy };
}

function startBroker(cwd, route) {
  // Let the visible OMP session choose fallbacks. The host only serves the requested model.
  const config = join(cwd, "broker.yml");
  const models = route.models ? Array.from(route.models.values()) : [route.model];
  const fallbackChains = Object.fromEntries(models.map((model) => [model, []]));
  const retry = { modelFallback: false, fallbackChains };
  writeFileSync(config, JSON.stringify({ retry }), { flag: "wx", mode: 0o400 });
  return spawn(omp, ["auth-gateway", "stdio"], {
    cwd,
    env: { ...process.env, PI_CONFIG_FILES: config },
    stdio: ["pipe", "pipe", "ignore"],
  });
}

// auth-gateway may emit an assistant role before an upstream error, but never replay partial output.
function roleOnly(event) {
  const { choices } = JSON.parse(event.slice(6));
  const delta = choices[0].delta;
  return choices.length === 1 && delta.role === "assistant" && Object.keys(delta).length === 1;
}

function providerLimit({ status, body }) {
  if (status === 429) return true;
  if (status !== 200 || typeof body !== "string" || !body.includes('data: {"error":')) return false;
  try {
    const [first, second] = body.split("\n\n", 2);
    const event = first.startsWith('data: {"error":') ? first : second;
    if (event !== first && !roleOnly(first)) return false;
    const { error } = JSON.parse(event.slice(6));
    return error.type === "upstream_error" && error.message.startsWith("429 ");
  } catch {
    return false;
  }
}

function connect(child, pending, client) {
  function fail() {
    for (const { res, timer } of pending.values()) {
      clearTimeout(timer);
      res.writeHead(502).end();
    }
    pending.clear();
  }
  child.on("error", fail);
  child.stdin.on("error", fail);
  child.on("close", fail);
  createInterface({ input: child.stdout }).on("line", (line) => {
    let reply;
    try {
      reply = JSON.parse(line);
    } catch {
      fail();
      return;
    }
    const request = pending.get(reply.id);
    if (!request) return;
    const { res, timer } = request;
    clearTimeout(timer);
    pending.delete(reply.id);
    if (client === "omp" && providerLimit(reply)) {
      const error = { type: "upstream_error", message: "429 Provider usage limit reached (type=usage_limit_reached)" };
      return res.writeHead(200, { "content-type": "text/event-stream" }).end(`data: ${JSON.stringify({ error })}\n\n`);
    }
    if (reply.status === 429) {
      const error = { type: "rate_limit_error", message: "Model rate limit reached" };
      return res.writeHead(429, { "content-type": "application/json" }).end(JSON.stringify({ error }));
    }
    if (reply.status !== 200 || typeof reply.body !== "string") return res.writeHead(502).end();
    res.writeHead(200, { "content-type": "text/event-stream" }).end(reply.body);
  });
  return child;
}
