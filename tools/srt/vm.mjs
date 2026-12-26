import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { RemoteError, refuse } from "./remote-common.mjs";
import { orbStack } from "./vm-orb.mjs";
import { SnapshotSizeError, validateSource } from "./vm-source.mjs";

const digest = (value) => createHash("sha256").update(value).digest("hex");

function deployment(args, files) {
  if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string")) refuse("invalid Docker arguments");
  if (args.length === 1 && ["ps", "stop"].includes(args[0])) return;
  if (
    args[0] !== "up" ||
    args.length > 3 ||
    args.slice(1).some((flag) => !["--build", "-d", "--detach", "--wait"].includes(flag))
  )
    refuse("supported: docker compose up -d [--build], ps or stop");
  try {
    const bytes = validateSource(files);
    const source = JSON.stringify(files);
    return { source, detail: `${files.length} files, ${bytes} bytes\nSHA-256 ${digest(source)}` };
  } catch (error) {
    if (error instanceof SnapshotSizeError) refuse(error.message);
    refuse("invalid project snapshot");
  }
}

function running(current) {
  if (current?.state !== "running") refuse("SRT VM not running; use docker compose up -d");
  return current.id;
}

function status(current, { name, vm }, signal) {
  if (!current || current.state === "stopped")
    return `${name}: SRT VM ${current ? "stopped" : "not created"}; use docker compose up -d`;
  return vm.compose(running(current), ["ps"], undefined, signal);
}

async function docker(request, context, signal) {
  const { name, checkout, vm, approve } = context;
  const { args, files } = request;
  const upload = deployment(args, files);
  const current = await vm.machine(name, signal);
  if (args[0] === "ps") return status(current, context, signal);
  const action = upload
    ? `${current ? "Start/use" : "Create and start"} ${name} and send source`
    : `Stop containers in ${name}`;
  const details = upload ? `\n${upload.detail}\nThis runs project code with Internet access. Use test data only.` : "";
  if (!upload) running(current);
  await approve(`${action}?\n${checkout}\ndocker compose ${args.join(" ")}${details}`, signal);
  signal.throwIfAborted();
  const id = upload ? await vm.start(name, current, signal) : running(await vm.machine(name, signal));
  if (current && current.id !== id) refuse("SRT VM changed during approval");
  const result = await vm.compose(id, args, upload?.source, signal);
  return `${name}: ${args[0]} complete\n${result}`;
}

function validPort(port) {
  return /^[1-9]\d{0,4}$/.test(port) && Number(port) <= 65535;
}

function openPort(url, port) {
  const requested = /^http:\/\/(?:localhost|127\.0\.0\.1):(\d+)(?:\/[^\\\s]*)?$/.exec(url)?.[1];
  if (!validPort(requested) || (port !== undefined && requested !== port))
    refuse(`expected http://localhost:${port ?? "PORT"}/`);
  return requested;
}

function browserArgs(args, port) {
  if (!Array.isArray(args) || args.some((value) => typeof value !== "string" || value.length > 4096))
    refuse("invalid browser arguments");
  const [action, target] = args;
  if (action === "open" && args.length === 2) return openPort(target, port);
  if (args.length === 1 && ["snapshot", "screenshot"].includes(action)) return;
  if (validInteraction(action, target, args.length)) return;
  refuse("use srt-browser open URL, snapshot, fill REF TEXT, click REF or screenshot");
}

function validInteraction(action, target, count) {
  return (
    ((action === "click" && count === 2) || (action === "fill" && count === 3)) && /^(?:f\d+)?e[1-9]\d*$/.test(target)
  );
}

function browserSession({ checkout, name, vm, approve }, port, session) {
  let browser;
  let browserId;
  return async (args, signal) => {
    const requested = browserArgs(args, port);
    if (!port && !requested) refuse("use srt-browser open http://localhost:PORT/ first");
    const id = running(await vm.machine(name, signal));
    if (browserId && browserId !== id) refuse("SRT VM changed; restart the launcher");
    if (!port) {
      await approve(`Allow browser access to localhost:${requested} in ${name} for this session?\n${checkout}`, signal);
      signal.throwIfAborted();
      if (running(await vm.machine(name, signal)) !== id) refuse("SRT VM changed during approval");
      signal.throwIfAborted();
      port = requested;
    }
    browserId = id;
    browser ??= vm.browser(id, port, session);
    return browser(args, signal).catch((error) => {
      browser = undefined;
      throw error;
    });
  };
}

export function vmSession(port, approve, session, vm = orbStack) {
  if (port !== undefined && !validPort(port)) refuse("invalid SRT_APP_PORT");
  const checkout = realpathSync(".");
  if (join(homedir(), ".local/state/srt-vms").startsWith(`${checkout}/`)) refuse("VM registry inside checkout");
  const name = `srt-${digest(checkout).slice(0, 16)}`;
  const context = { checkout, name, vm, approve };
  const browse = browserSession(context, port, session);
  return async (request, signal) => {
    try {
      signal.throwIfAborted();
      if (request.tool === "docker") return { output: await docker(request, context, signal) };
      const reply = await browse(request.args, signal);
      if (reply.error) refuse("browser action failed; check the application, URL and current snapshot");
      if (request.args[0] === "screenshot" && typeof reply.png === "string") return { png: reply.png };
      if (typeof reply.output !== "string") refuse("invalid browser reply");
      return { output: reply.output };
    } catch (err) {
      if (err instanceof RemoteError) throw err;
      refuse(`SRT ${request.tool} failed in ${name}; check OrbStack and the application on the Mac`);
    }
  };
}
