import { createHash } from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, isAbsolute } from "node:path";
import { promisify } from "node:util";
import { pipeline } from "node:stream/promises";
import { Transform, Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import type { Pin } from "./release-http";

const exec = promisify(execFile);
const keys = {
  git: {
    fingerprint: "96E07AF25771955980DAD10020D04E5A713660A7",
    key: "https://keyserver.ubuntu.com/pks/lookup?op=get&search=0x96E07AF25771955980DAD10020D04E5A713660A7",
  },
  curl: {
    fingerprint: "27EDEAF22F3ABCEB50DB9A125CC908FDB71E12C2",
    key: "https://keyserver.ubuntu.com/pks/lookup?op=get&search=0x27EDEAF22F3ABCEB50DB9A125CC908FDB71E12C2",
  },
  openssl: {
    fingerprint: "B146647E45A7B33947AB226B2A2C87D161692D40",
    key: "https://openssl-library.org/source/pubkeys.asc",
  },
} as const;
type Name = keyof typeof keys;
const maxArchive = 256 * 1024 * 1024;

async function responseFor(url: string): Promise<Response> {
  const signal = AbortSignal.timeout(180_000);
  const response = await fetch(url, { redirect: "manual", signal });
  if (response.status < 300 || response.status >= 400) return response;
  const location = response.headers.get("location");
  if (!location) throw new Error(`Invalid redirect: ${url}`);
  const next = new URL(location, url);
  if (
    new URL(url).hostname !== "github.com" ||
    next.protocol !== "https:" ||
    next.hostname !== "release-assets.githubusercontent.com"
  )
    throw new Error(`Untrusted redirect: ${url}`);
  return fetch(next, { redirect: "error", signal });
}
async function download(url: string, file: string, limit: number, hash?: string): Promise<void> {
  const response = await responseFor(url);
  if (!response.ok || !response.body) throw new Error(`Download failed: ${url} (${response.status})`);
  const digest = createHash("sha256");
  let size = 0;
  const bounded = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      if (size > limit) return callback(new Error(`Oversized download: ${url}`));
      digest.update(chunk);
      callback(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(response.body as ReadableStream), bounded, createWriteStream(file, { mode: 0o600 }));
  if (hash && `sha256-${digest.digest("base64")}` !== hash) throw new Error(`Hash mismatch: ${url}`);
}

async function tool(flakeDir: string, name: "gnupg" | "xz"): Promise<string> {
  const output = name === "xz" ? "bin" : "out";
  const { stdout } = await exec(
    "nix",
    [
      "build",
      "--extra-experimental-features",
      "nix-command flakes",
      "--no-link",
      "--no-update-lock-file",
      "--print-out-paths",
      `path:${flakeDir}#${name}^${output}`,
    ],
    { timeout: 180_000, maxBuffer: 1024 * 1024 },
  );
  const path = stdout.trim();
  if (!/^\/nix\/store\/[^\n]+$/.test(path)) throw new Error(`Invalid Nix output for ${name}`);
  return join(path, "bin", name === "gnupg" ? "gpg" : "xz");
}

async function decompress(xz: string, archive: string, output: string): Promise<void> {
  const child = spawn(xz, ["--decompress", "--memlimit-decompress=256MiB", "--stdout", "--", archive], {
    stdio: ["ignore", "pipe", "pipe"],
    signal: AbortSignal.timeout(180_000),
  });
  let size = 0;
  let stderr = "";
  child.stderr.on("data", (data: Buffer) => {
    if (stderr.length < 4096) stderr += data.toString().slice(0, 4096 - stderr.length);
  });
  const { promise: done, resolve, reject } = Promise.withResolvers<void>();
  child.on("error", reject);
  child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`xz failed: ${stderr}`))));
  const bounded = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      if (size > 1024 * 1024 * 1024) return callback(new Error("Decompressed archive too large"));
      callback(null, chunk);
    },
  });
  try {
    await Promise.all([pipeline(child.stdout, bounded, createWriteStream(output, { mode: 0o600 })), done]);
  } catch (error) {
    child.kill();
    await done.catch(() => {});
    throw error;
  }
}

function source(name: string, pin: Pin, flakeDir: string): { kind: Name; base: string } {
  if (!Object.hasOwn(keys, name)) throw new Error(`Unsupported source: ${name}`);
  if (
    !/^\d{1,10}(?:\.\d{1,10}){1,3}$/.test(pin.version) ||
    !/^sha256-[A-Za-z0-9+/]{43}=$/.test(pin.hash) ||
    !isAbsolute(flakeDir)
  )
    throw new Error("Invalid source pin or flake path");
  const kind = name as Name;
  const base =
    kind === "git"
      ? `https://www.kernel.org/pub/software/scm/git/git-${pin.version}.tar.xz`
      : kind === "curl"
        ? `https://curl.se/download/curl-${pin.version}.tar.xz`
        : `https://github.com/openssl/openssl/releases/download/openssl-${pin.version}/openssl-${pin.version}.tar.gz`;
  return { kind, base };
}
export async function verifyGitSource(name: string, pin: Pin, flakeDir: string): Promise<void> {
  const { kind, base } = source(name, pin, flakeDir);
  const { fingerprint, key } = keys[kind];
  const signature = kind === "git" ? base.replace(/\.tar\.xz$/, ".tar.sign") : `${base}.asc`;
  const dir = await mkdtemp(join(tmpdir(), "git-signatures-"));
  try {
    const archive = join(dir, "archive"),
      sig = join(dir, "signature"),
      keyfile = join(dir, "key");
    const gpg = await tool(flakeDir, "gnupg");
    const downloads = await Promise.allSettled([
      download(base, archive, maxArchive, pin.hash),
      download(signature, sig, 1024 * 1024),
      download(key, keyfile, 8 * 1024 * 1024),
    ]);
    const failed = downloads.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
    const args = ["--no-options", "--homedir", dir, "--batch", "--no-auto-key-retrieve"];
    await exec(gpg, [...args, "--import", keyfile], { timeout: 30_000, maxBuffer: 1024 * 1024 });
    let signed = archive;
    if (kind === "git") {
      signed = join(dir, "archive.tar");
      await decompress(await tool(flakeDir, "xz"), archive, signed);
    }
    const { stdout } = await exec(gpg, [...args, "--status-fd", "1", "--verify", sig, signed], {
      timeout: 60_000,
      maxBuffer: 1024 * 1024,
    });
    if (/^\[GNUPG:\] (?:EXPKEYSIG|EXPSIG|REVKEYSIG|BADSIG|ERRSIG) /m.test(stdout))
      throw new Error(`Invalid signature for ${name}`);
    const valid = stdout.split("\n").filter((line) => line.startsWith("[GNUPG:] VALIDSIG "));
    if (valid.length !== 1 || valid[0].trim().split(/\s+/).at(-1) !== fingerprint)
      throw new Error(`Unexpected signature key for ${name}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
