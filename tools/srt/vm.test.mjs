import assert from "node:assert/strict";
import test from "node:test";
import { refuse } from "./remote-common.mjs";
import { checkMachine } from "./vm-orb.mjs";
import { vmSession } from "./vm.mjs";

const signal = new AbortController().signal;
const active = { id: "project-vm", state: "running" };
const docker = (...args) => ({ tool: "docker", args });
const browser = (...args) => ({ tool: "browser", args });
const up = () => ({
  ...docker("up", "-d", "--build"),
  files: [{ path: "compose.yaml", data: "YQ==", executable: false }],
});

test("VM access requires an explicit app port and a registered isolated machine", () => {
  assert.throws(() => vmSession(undefined)(docker("ps"), signal), /SRT_APP_PORT/);
  for (const port of ["", "0", "65536", "8080/path"]) assert.throws(() => vmSession(port), /invalid SRT_APP_PORT/);
  const config = { isolated: true, isolate_network: true, forward_ssh_agent: false };
  assert.equal(checkMachine({ ...active, config }, active.id).id, active.id);
  assert.throws(() => checkMachine({ ...active, config }, "another-id"), /identity/);
  for (const change of [
    { isolated: false },
    { isolate_network: false },
    { forward_ssh_agent: true },
    { mounts: ["host"] },
  ]) {
    assert.throws(() => checkMachine({ ...active, config: { ...config, ...change } }, active.id), /isolation/);
  }
});

test("unsupported operations fail before approval or VM access", async () => {
  const dispatch = vmSession("3000", assert.fail, signal, {});
  for (const request of [
    docker("exec"),
    docker("down"),
    docker("ps", "-a"),
    docker("up", "--force-recreate"),
    docker("up"),
  ]) {
    await assert.rejects(dispatch(request, signal), /supported:|invalid project snapshot/);
  }
  for (const url of [
    "http://localhost:3001",
    "https://localhost:3000/",
    "http://example.org:3000/",
    "http://localhost:3000@other/",
  ]) {
    await assert.rejects(dispatch(browser("open", url), signal), /expected http/);
  }
  await assert.rejects(dispatch(browser("click", "#submit"), signal), /use srt-browser/);
});

test("approval binds the source before creation; status and browser do not prompt, stop does", async () => {
  const request = up();
  let current;
  const approvals = [];
  const dispatch = vmSession(
    "3000",
    (message) => {
      approvals.push(message);
      request.files[0].data = "Yg==";
    },
    signal,
    {
      machine: () => current,
      start(name) {
        assert.match(approvals[0], /Create and start srt-[a-f0-9]{16} and send source/);
        assert.ok(approvals[0].includes(name));
        assert.match(approvals[0], /docker compose up -d --build\n1 files, 1 bytes\nSHA-256 [a-f0-9]{64}/);
        current = active;
        return current.id;
      },
      compose(id, args, source) {
        assert.equal(id, active.id);
        if (args[0] === "up") assert.equal(JSON.parse(source)[0].data, "YQ==");
        if (args[0] === "stop") assert.match(approvals[1], /docker compose stop/);
        return args[0] === "stop" ? "stopped" : "web running";
      },
      browser: () => async () => ({ output: "button Submit" }),
    },
  );
  await assert.rejects(dispatch(docker("ps"), signal), /not running/);
  assert.match((await dispatch(request, signal)).output, /web running/);
  assert.equal((await dispatch(docker("ps"), signal)).output, "web running");
  assert.equal((await dispatch(browser("open", "http://localhost:3000/"), signal)).output, "button Submit");
  assert.match((await dispatch(docker("stop"), signal)).output, /stopped/);
  assert.equal(approvals.length, 2);
});

test("a closed browser can be reopened without restarting the launcher", async () => {
  let first = true;
  const dispatch = vmSession("3000", assert.fail, signal, {
    machine: () => active,
    browser() {
      const closed = first;
      first = false;
      return async () => {
        if (closed) refuse("browser closed");
        return { output: "Submit" };
      };
    },
  });
  const open = browser("open", "http://localhost:3000/");
  await assert.rejects(dispatch(open, signal), /browser closed/);
  assert.equal((await dispatch(open, signal)).output, "Submit");
});

test("decline, disconnect or machine replacement prevents deployment and stop", async () => {
  const operations = [];
  const vm = {
    machine: () => active,
    start: () => operations.push("start"),
    compose: () => operations.push("compose"),
  };
  for (const request of [up(), docker("stop")]) {
    const denied = vmSession("3000", () => refuse("declined"), signal, vm);
    await assert.rejects(denied(request, signal), /declined/);
    const call = new AbortController();
    const cancelled = vmSession("3000", () => call.abort(), signal, vm);
    await assert.rejects(cancelled(request, call.signal), /failed/);
  }
  const changed = vmSession(
    "3000",
    () => {
      vm.machine = () => ({ ...active, id: "replacement" });
    },
    signal,
    vm,
  );
  await assert.rejects(changed(docker("stop"), signal), /changed during approval/);
  assert.deepEqual(operations, []);
});
