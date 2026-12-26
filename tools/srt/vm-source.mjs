import { spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

const maxBytes = 64 * 1024 * 1024;
const maxFiles = 20_000;
const maxPathBytes = 4096;
const maxPaths = maxFiles * (maxPathBytes + 1);
// JSON can double every quote in a path. Allow 64 bytes per descriptor (including Base64 padding) and 128 for the envelope.
export const maxSnapshotRequestBytes = 4 * Math.ceil(maxBytes / 3) + maxFiles * (2 * maxPathBytes + 64) + 128;
const decoder = new TextDecoder("utf-8", { fatal: true });

export class SnapshotSizeError extends Error {
  constructor(bytes) {
    super(`source snapshot is ${bytes} bytes; limit is ${maxBytes} bytes (${maxBytes / 1024 / 1024} MiB)`);
  }
}

function invalid() {
  throw new Error("invalid source snapshot");
}

function validPath(path) {
  if (typeof path !== "string" || !path || Buffer.byteLength(path) > maxPathBytes || path.includes("\\")) return false;
  if ([...path].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return false;
  if (Buffer.from(path).toString("utf8") !== path) return false;
  return path.split("/").every((part) => {
    const name = part.toLowerCase();
    return (
      part &&
      part !== "." &&
      part !== ".." &&
      Buffer.byteLength(part) <= 255 &&
      name !== ".git" &&
      name !== ".agent-msgs" &&
      name !== ".env" &&
      !name.startsWith(".env.")
    );
  });
}

function validateData(data) {
  if (Buffer.from(data, "base64").toString("base64") !== data) invalid();
}

function validFile(file) {
  return (
    file &&
    typeof file === "object" &&
    !Array.isArray(file) &&
    Object.keys(file).length === 3 &&
    validPath(file.path) &&
    typeof file.data === "string" &&
    typeof file.executable === "boolean"
  );
}

export function validateSource(files) {
  if (!Array.isArray(files) || files.length > maxFiles) invalid();
  const paths = new Set();
  let size = 0;
  for (const file of files) {
    if (!validFile(file) || paths.has(file.path)) invalid();
    size += Buffer.byteLength(file.data, "base64");
    paths.add(file.path);
  }
  if (size > maxBytes) throw new SnapshotSizeError(size);
  for (const { path, data } of files) {
    validateData(data);
    let parent = dirname(path);
    while (parent !== ".") {
      if (paths.has(parent)) invalid();
      parent = dirname(parent);
    }
  }
  return size;
}

function gitOutput(git, checkout, args) {
  const result = spawnSync(git, args, { cwd: checkout, maxBuffer: maxPaths + 1 });
  if (result.error || result.status !== 0) {
    throw new Error("cannot list source files");
  }
  return result.stdout;
}

function pathList(output) {
  if (!output.length) return [];
  if (output[output.length - 1] !== 0) invalid();
  return decoder.decode(output.subarray(0, -1)).split("\0");
}

function regularFile(root, path, remaining) {
  let current = root;
  const parts = path.split("/");
  try {
    for (const part of parts.slice(0, -1)) {
      current = join(current, part);
      if (!lstatSync(current).isDirectory()) return undefined;
    }
    const fd = openSync(join(root, path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile()) return undefined;
      // Keep counting eligible files after overflow without reading their contents.
      if (stat.size > remaining) return { size: stat.size };
      const data = readFileSync(fd);
      return { size: data.length, data: data.toString("base64"), executable: Boolean(stat.mode & 0o111) };
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code)) return undefined;
    throw error;
  }
}

export function capture(git, checkout) {
  if (!isAbsolute(git) || !isAbsolute(checkout)) invalid();
  const listed = gitOutput(git, checkout, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]);
  const paths = pathList(listed);
  if (paths.length > maxFiles) invalid();
  const ignored = new Set(
    pathList(gitOutput(git, checkout, ["ls-files", "--cached", "--ignored", "--exclude-standard", "-z"])),
  );
  const files = [];
  let bytes = 0;
  for (const path of new Set(paths)) {
    if (!validPath(path) || ignored.has(path)) continue;
    const file = regularFile(checkout, path, maxBytes - bytes);
    if (!file) continue;
    bytes += file.size;
    if (bytes <= maxBytes) files.push({ path, data: file.data, executable: file.executable });
  }
  if (bytes > maxBytes) throw new SnapshotSizeError(bytes);
  return files;
}

export function unpack(files) {
  validateSource(files);
  if (readdirSync(".").length) throw new Error("source staging directory is not empty");
  for (const file of files) {
    mkdirSync(dirname(file.path), { recursive: true });
    writeFileSync(file.path, Buffer.from(file.data, "base64"), { flag: "wx", mode: 0o600 });
    chmodSync(file.path, file.executable ? 0o755 : 0o644);
  }
}
