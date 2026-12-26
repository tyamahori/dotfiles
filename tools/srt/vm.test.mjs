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

test("invalid preset ports and changes to VM identity or isolation are refused", () => {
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

test("ps reports absent and stopped VMs without approval or starting them", async () => {
  for (const current of [undefined, { ...active, state: "stopped" }]) {
    const dispatch = vmSession(undefined, assert.fail, signal, { machine: () => current });
    const { output } = await dispatch(docker("ps"), signal);
    assert.match(output, current ? /VM stopped; use docker compose up -d/ : /VM not created; use docker compose up -d/);
    await assert.rejects(dispatch(docker("stop"), signal), /not running/);
  }
});

test("without a port, up binds the approved source, ps skips approval and stop asks separately", async () => {
  const request = up();
  let current;
  const approvals = [];
  const dispatch = vmSession(
    undefined,
    (message) => {
      assert.doesNotMatch(message, /localhost:/);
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
    },
  );
  assert.match((await dispatch(request, signal)).output, /web running/);
  assert.equal((await dispatch(docker("ps"), signal)).output, "web running");
  assert.match((await dispatch(docker("stop"), signal)).output, /stopped/);
  assert.equal(approvals.length, 2);
});

test("first open asks once for one VM and port; invalid targets never prompt", async () => {
  const approvals = [];
  let current = active;
  const dispatch = vmSession(undefined, (message) => approvals.push(message), signal, {
    machine: () => current,
    browser: (id, port) => async () => ({ output: `${id}:${port}` }),
  });
  await assert.rejects(dispatch(browser("snapshot"), signal), /open .* first/);
  for (const target of ["localhost:0", "localhost:65536", "localhost:080", "other:80", "localhost:80@other"]) {
    await assert.rejects(dispatch(browser("open", `http://${target}/`), signal), /expected http/);
  }
  assert.deepEqual(approvals, []);
  const open = browser("open", "http://127.0.0.1:8025/inbox");
  assert.equal((await dispatch(open, signal)).output, "project-vm:8025");
  assert.match(approvals[0], /localhost:8025 in srt-[a-f0-9]{16} for this session/);
  assert.equal((await dispatch(browser("snapshot"), signal)).output, "project-vm:8025");
  await dispatch(browser("open", "http://localhost:8025/"), signal);
  await assert.rejects(dispatch(browser("open", "http://localhost:3000/"), signal), /expected http.*8025/);
  current = { ...active, id: "replacement" };
  await assert.rejects(dispatch(open, signal), /VM changed/);
  assert.equal(approvals.length, 1);
});

test("a declined browser request leaves the session free to approve another port", async () => {
  const approvals = [];
  const dispatch = vmSession(
    undefined,
    (message) => {
      approvals.push(message);
      if (approvals.length === 1) refuse("declined");
    },
    signal,
    { machine: () => active, browser: (_id, port) => async () => ({ output: port }) },
  );
  await assert.rejects(dispatch(browser("open", "http://localhost:3000/"), signal), /declined/);
  await assert.rejects(dispatch(browser("snapshot"), signal), /open .* first/);
  assert.equal((await dispatch(browser("open", "http://localhost:8080/"), signal)).output, "8080");
  assert.match(approvals[1], /localhost:8080/);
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

test("decline, disconnect or machine replacement prevents VM actions", async () => {
  const operations = [];
  const vm = {
    machine: () => active,
    start: () => operations.push("start"),
    compose: () => operations.push("compose"),
    browser: () => operations.push("browser"),
  };
  const open = browser("open", "http://localhost:3000/");
  for (const request of [up(), docker("stop"), open]) {
    const denied = vmSession(undefined, () => refuse("declined"), signal, vm);
    await assert.rejects(denied(request, signal), /declined/);
    const call = new AbortController();
    const cancelled = vmSession(undefined, () => call.abort(), signal, vm);
    await assert.rejects(cancelled(request, call.signal), /failed/);
  }
  for (const request of [docker("stop"), open]) {
    vm.machine = () => active;
    const changed = vmSession(
      undefined,
      () => {
        vm.machine = () => ({ ...active, id: "replacement" });
      },
      signal,
      vm,
    );
    await assert.rejects(changed(request, signal), /changed during approval/);
  }
  assert.deepEqual(operations, []);
});
