import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { json, type Pin, versions } from "./release-http";

const run = promisify(execFile);
const moduleName = "golang.org/x/tools/gopls";
const hashPattern = /^sha256-[A-Za-z0-9+/]{43}=$/;

function stableVersion(latest: unknown): string {
  if (
    !latest ||
    typeof latest !== "object" ||
    !("Version" in latest) ||
    typeof latest.Version !== "string" ||
    !/^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(latest.Version)
  )
    throw new Error("Invalid stable gopls version");
  return latest.Version.slice(1);
}

function cachePath(value: unknown, cache: string): string {
  if (typeof value !== "string" || !resolve(value).startsWith(`${cache}/`))
    throw new Error("Invalid downloaded gopls path");
  return value;
}

function modulePaths(data: unknown, version: string, cache: string): { zip: string; dir: string } {
  if (
    !data ||
    typeof data !== "object" ||
    !("Path" in data) ||
    data.Path !== moduleName ||
    !("Version" in data) ||
    data.Version !== `v${version}` ||
    !("Zip" in data) ||
    !("Dir" in data)
  )
    throw new Error("Invalid downloaded gopls module");
  return { zip: cachePath(data.Zip, cache), dir: cachePath(data.Dir, cache) };
}

export async function goplsVersion() {
  return stableVersion(await json<unknown>(`https://proxy.golang.org/${moduleName}/@latest`));
}

export async function goplsRelease(current: Pin): Promise<Pin & { vendorHash?: string }> {
  const version = await goplsVersion();
  if (versions.compare(version, current.version) <= 0) return current;

  const dir = await mkdtemp(join(tmpdir(), "gopls-release-"));
  try {
    const env = {
      PATH: process.env.PATH,
      HOME: dir,
      GOPATH: join(dir, "go"),
      GOMODCACHE: join(dir, "go", "pkg", "mod"),
      GOENV: "off",
      GOWORK: "off",
      GOFLAGS: "-modcacherw",
      GOTOOLCHAIN: "local",
      GOPROXY: "https://proxy.golang.org",
      GOSUMDB: "sum.golang.org",
      GOPRIVATE: "",
      GONOSUMDB: "",
      GONOPROXY: "",
    };
    const options = { cwd: dir, env, timeout: 300_000, maxBuffer: 1024 * 1024 };
    const { stdout } = await run("go", ["mod", "download", "-json", `${moduleName}@v${version}`], options);
    const downloaded = modulePaths(JSON.parse(stdout), version, env.GOMODCACHE);
    const hash = `sha256-${createHash("sha256")
      .update(await readFile(downloaded.zip))
      .digest("base64")}`;
    const source = join(dir, "source");
    await cp(downloaded.dir, source, { recursive: true });
    await chmod(source, 0o700);
    await run("go", ["mod", "vendor"], { ...options, cwd: source });
    const result = await run(
      "nix",
      ["--extra-experimental-features", "nix-command", "hash", "path", join(source, "vendor")],
      options,
    );
    const vendorHash = result.stdout.trim();
    if (!hashPattern.test(vendorHash)) throw new Error("Invalid gopls vendor hash");
    return { version, hash, vendorHash };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
