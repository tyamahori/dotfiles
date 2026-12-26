import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { createInterface } from "node:readline";

export const omp = "/opt/homebrew/bin/omp";
const route = "/v1/chat/completions";

function textOnly({ content }) {
  if (content == null || typeof content === "string") return true;
  return Array.isArray(content) && content.every((part) => part.type === "text" && typeof part.text === "string");
}

async function chat(req) {
  let data = "";
  req.setEncoding("utf8");
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 350000) throw new Error("request too large");
  }
  const { model, messages, tools, stream } = JSON.parse(data);
  if (model !== "trial" || stream !== true || !Array.isArray(messages) || !messages.every(textOnly)) {
    throw new Error("expected text chat");
  }
  return { model: "openai-codex/gpt-6.3-astra", messages, tools, stream, max_tokens: 4096 };
}

// Keep provider credentials in the host CLI. The sandbox gets only this run's bounded chat capability.
export async function gateway(cwd) {
  const key = randomUUID();
  const pending = new Map();
  let count = 0;
  let broker;
  const server = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== route || req.headers.authorization !== `Bearer ${key}`) {
      return res.writeHead(403).end();
    }
    try {
      const body = await chat(req);
      if (count >= 14 || pending.size >= 2) return res.writeHead(429).end();
      broker ??= startBroker(cwd, pending);
      if (!broker.stdin.writable) return res.writeHead(502).end();
      const id = ++count;
      pending.set(id, res);
      broker.stdin.write(`${JSON.stringify({ id, path: route, body })}\n`);
    } catch {
      res.writeHead(400).end();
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

function startBroker(cwd, pending) {
  const child = spawn(omp, ["auth-gateway", "stdio"], { cwd, stdio: ["pipe", "pipe", "ignore"], timeout: 185000 });
  function fail() {
    for (const res of pending.values()) res.writeHead(502).end();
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
    const res = pending.get(reply.id);
    if (!res) return;
    pending.delete(reply.id);
    if (reply.status !== 200 || typeof reply.body !== "string") return res.writeHead(502).end();
    res.writeHead(200, { "content-type": "text/event-stream" }).end(reply.body);
  });
  return child;
}
