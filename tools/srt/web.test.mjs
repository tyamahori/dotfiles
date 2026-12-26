import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import dns from "node:dns";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import https from "node:https";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { refuse } from "./remote-common.mjs";
import { sessionRemote } from "./remote.mjs";
import { sandbox } from "./sandbox.mjs";
import { webReader } from "./web.mjs";

const page = "https://docs.example.org/file?q=hello%20world";
const signal = new AbortController().signal;

function offline(t, events, { data = "docs", type = "text/plain", statusCode = 200 } = {}) {
  t.mock.method(dns, "resolve4", (name, cb) => {
    events.push(name);
    cb(null, ["93.184.216.34"]);
  });
  t.mock.method(https, "get", (url, options, received) => {
    const request = new EventEmitter();
    options.lookup(url.hostname, {}, (err, address, family) => {
      assert.ifError(err);
      events.push({ address, family, url: url.href, headers: options.headers });
      const stream = Readable.from([Buffer.from(data)]);
      received(
        Object.assign(stream, { statusCode, headers: { "content-type": type, location: "https://other.example/" } }),
      );
    });
    return request;
  });
}

test("srt-read without a GitHub origin approves before DNS, reuses a page, and never enables gh", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const cwd = process.cwd();
  const root = mkdtempSync("/private/tmp/srt-web-");
  t.after(() => {
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  });
  execFileSync("git", ["init", "-q", join(root, "repo")]);
  process.chdir(join(root, "repo"));
  const box = sandbox(root, 12345);
  const events = [];
  offline(t, events, { data: "<p>documentation</p>", type: "text/html; charset=utf-8" });
  const close = await sessionRemote(root, "", () => ({ approveWeb: (text) => events.push(text) }));
  try {
    for (const url of [page, `${page}#section`]) {
      const result = await box.run(["srt-read", url]);
      assert.equal(result.stdout, "<p>documentation</p>");
    }
    assert.ok(events[0].includes(page) && events[0].includes("q=hello world"));
    assert.deepEqual(events.slice(1), [
      "docs.example.org.",
      {
        address: "93.184.216.34",
        family: 4,
        url: page,
        headers: { "user-agent": "srt-read", "accept-encoding": "identity" },
      },
    ]);
    await assert.rejects(box.run(["gh", "issue", "list"]), (error) => error.stderr.includes("single GitHub origin"));
  } finally {
    await close();
  }
});

test("declines, disconnects and invalid targets do not contact DNS or HTTP", async (t) => {
  const events = [];
  offline(t, events);
  const read = webReader(() => refuse("declined"));
  for (const url of [
    "http://example.org",
    "https://user:pw@example.org",
    "https://example.org:444/",
    "https://localhost",
    "https://127.0.0.1/",
    "https://[::1]/",
    "https://a.local",
    "https://docs.example.org/%0A",
  ]) {
    await assert.rejects(read(url, signal), /HTTPS only|public DNS|invalid URL/);
  }
  await assert.rejects(read(page, signal), /declined/);
  const connection = new AbortController();
  const cancelled = webReader(() => connection.abort());
  await assert.rejects(cancelled(page, connection.signal), /cannot read/);
  assert.deepEqual(events, []);
});

test("the HTTPS client refuses non-public and mixed DNS results", async (t) => {
  let addresses;
  t.mock.method(dns, "resolve4", (_name, cb) => queueMicrotask(() => cb(null, addresses)));
  const read = webReader(() => {});
  for (addresses of [["127.0.0.1"], ["169.254.169.254"], ["192.168.1.1"], ["93.184.216.34", "10.0.0.1"]]) {
    await assert.rejects(read(page, signal), /public IPv4/);
  }
});

for (const [data, type, status, message] of [
  ["moved", "text/plain", 302, /redirects/],
  ["file", "application/octet-stream", 200, /text responses/],
  [Buffer.alloc(2 * 1024 * 1024 + 1), "text/plain", 200, /exceeds/],
  [Buffer.of(255), "text/plain", 200, /UTF-8/],
]) {
  test(`rejects ${message.source} without following or caching the response`, async (t) => {
    const events = [];
    offline(t, events, { data, type, statusCode: status });
    const read = webReader(() => events.push("approve"));
    await assert.rejects(read(page, signal), message);
    await assert.rejects(read(page, signal), message);
    assert.deepEqual(
      events.filter((entry) => entry.url).map((entry) => entry.url),
      [page, page],
    );
    assert.equal(events.filter((entry) => entry === "approve").length, 2);
  });
}

test("a changed query and a fresh session each need approval; cached reads work at the limit", async (t) => {
  const events = [];
  offline(t, events);
  const approve = (text) => events.push(text);
  const read = webReader(approve);
  for (let i = 0; i < 16; i++) await read(`${page}${i}`, signal);
  await assert.rejects(read(page, signal), /16 cached/);
  assert.equal((await read(`${page}0`, signal)).output, "docs");
  await webReader(approve)(`${page}0`, signal);
  assert.equal(events.filter((entry) => entry.url).length, 17);
  assert.equal(events.filter((entry) => typeof entry === "string" && entry.includes(page)).length, 17);
});
