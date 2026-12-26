import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { authorized, inference, routes } from "./inference.mjs";

export const omp = "/opt/homebrew/bin/omp";

// Keep provider credentials in the host CLI. Each run can use only its own model and wire format.
export async function gateway(cwd, client = "omp", launch = startBroker) {
  const route = routes[client];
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
    if (count >= 14 || pending.size >= 2) return res.writeHead(429).end();
    try {
      broker ??= connect(launch(cwd, route.model), pending);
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
  return { port: server.address().port, key, close };
}

function startBroker(cwd, model) {
  // Do not inherit cross-provider fallback chains for this invocation.
  const config = join(cwd, "broker.yml");
  writeFileSync(config, JSON.stringify({ retry: { fallbackChains: { [model]: [] } } }), { flag: "wx", mode: 0o400 });
  return spawn(omp, ["auth-gateway", "stdio"], {
    cwd,
    env: { ...process.env, PI_CONFIG_FILES: config },
    stdio: ["pipe", "pipe", "ignore"],
  });
}

function connect(child, pending) {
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
    if (reply.status === 429) return res.writeHead(429).end();
    if (reply.status !== 200 || typeof reply.body !== "string") return res.writeHead(502).end();
    res.writeHead(200, { "content-type": "text/event-stream" }).end(reply.body);
  });
  return child;
}
