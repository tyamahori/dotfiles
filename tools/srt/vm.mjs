import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { RemoteError, refuse } from "./remote-common.mjs";
import { orbStack } from "./vm-orb.mjs";
import { validateSource } from "./vm-source.mjs";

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
  } catch {
    refuse("invalid project snapshot");
  }
}

function running(current) {
  if (current?.state !== "running") refuse("SRT VM not running; use docker compose up -d");
  return current.id;
}

async function docker(request, context, signal) {
  const { name, checkout, vm, approve, port } = context;
  const { args, files } = request;
  const upload = deployment(args, files);
  const current = await vm.machine(name, signal);
  if (args[0] === "ps") return vm.compose(running(current), args, undefined, signal);
  const action = upload
    ? `${current ? "Start/use" : "Create and start"} ${name} and send source`
    : `Stop containers in ${name}`;
  const details = upload ? `\n${upload.detail}\nThis runs project code with Internet access. Use test data only.` : "";
  if (!upload) running(current);
  await approve(`${action}?\n${checkout}\nlocalhost:${port}\ndocker compose ${args.join(" ")}${details}`, signal);
  signal.throwIfAborted();
  const id = upload ? await vm.start(name, current, signal) : running(await vm.machine(name, signal));
  if (current && current.id !== id) refuse("SRT VM changed during approval");
  const result = await vm.compose(id, args, upload?.source, signal);
  return `${name}: ${args[0]} complete\n${result}`;
}

function browserArgs(args, port) {
  if (!Array.isArray(args) || args.some((value) => typeof value !== "string" || value.length > 4096))
    refuse("invalid browser arguments");
  const [action, target] = args;
  if (action === "open" && args.length === 2) {
    if (!new RegExp(`^http://(?:localhost|127\\.0\\.0\\.1):${port}(?:/[^\\\\\\s]*)?$`).test(target))
      refuse(`expected http://localhost:${port}/`);
    return;
  }
  if (args.length === 1 && ["snapshot", "screenshot"].includes(action)) return;
  if (validInteraction(action, target, args.length)) return;
  refuse("use srt-browser open URL, snapshot, fill REF TEXT, click REF or screenshot");
}

function validInteraction(action, target, count) {
  return (
    ((action === "click" && count === 2) || (action === "fill" && count === 3)) && /^(?:f\d+)?e[1-9]\d*$/.test(target)
  );
}

export function vmSession(port, approve, session, vm = orbStack) {
  if (port === undefined) return () => refuse("start the launcher on the Mac with SRT_APP_PORT set");
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) refuse("invalid SRT_APP_PORT");
  const checkout = realpathSync(".");
  if (join(homedir(), ".local/state/srt-vms").startsWith(`${checkout}/`)) refuse("VM registry inside checkout");
  const name = `srt-${digest(checkout).slice(0, 16)}`;
  const context = { checkout, name, port, vm, approve };
  let browser;
  return async (request, signal) => {
    try {
      signal.throwIfAborted();
      if (request.tool === "docker") return { output: await docker(request, context, signal) };
      browserArgs(request.args, port);
      const id = running(await vm.machine(name, signal));
      browser ??= vm.browser(id, port, session);
      const reply = await browser(request.args, signal).catch((error) => {
        browser = undefined;
        throw error;
      });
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
