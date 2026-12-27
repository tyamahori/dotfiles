import { linuxSentryRelease } from "./release-feeds";
import { json, type Pin, type Platform, sri, stable, versions } from "./release-http";
import { google } from "./release-vendors";

type Archive = Pin & { url: string };
type Release = { tag_name: string; draft: boolean; prerelease: boolean; assets: { name: string; digest: string }[] };
type Npm = { name: string; version: string; dist: { tarball: string; integrity: string } };
type Target = { platform: Platform; arch: string };

function githubAssets({ platform, arch }: Target) {
  const linux = platform === "linux";
  const cpu = arch === "arm64" ? "aarch64" : "x86_64";
  const go = arch === "arm64" ? "arm64" : "amd64";
  const triple = `${cpu}-${linux ? "unknown-linux-gnu" : "apple-darwin"}`;
  const suffix = `${platform}-${arch}.tar.gz`;
  const specs: Record<string, [string, string, string]> = {
    gh: ["cli/cli", "v", linux ? `gh_VERSION_linux_${go}.tar.gz` : "gh_VERSION_macOS_arm64.zip"],
    copilot: ["github/copilot-cli", "v", `copilot-${suffix}`],
    hunk: ["modem-dev/hunk", "v", `hunkdiff-${suffix}`],
    jj: ["jj-vcs/jj", "v", `jj-vVERSION-${triple.replace("-gnu", "-musl")}.tar.gz`],
    uv: ["astral-sh/uv", "", `uv-${triple}.tar.gz`],
    pnpm: ["pnpm/pnpm", "v", `pnpm-${suffix}`],
    dlv: ["go-delve/delve", "v", `dlv_VERSION_${platform}_${go}.tar.gz`],
    zizmor: ["zizmorcore/zizmor", "v", `zizmor-${triple}.tar.gz`],
    gitleaks: ["gitleaks/gitleaks", "v", `gitleaks_VERSION_${platform}_${arch}.tar.gz`],
  };
  if (linux) specs.herdr = ["herdrdev/herdr", "v", `herdr-linux-${cpu}`];
  return specs;
}

async function github([repo, prefix, template]: string[]): Promise<Archive> {
  const release = await json<Release>(`https://api.github.com/repos/${repo}/releases/latest`);
  const tag = release.tag_name;
  const version = tag.slice(prefix.length);
  if (release.draft !== false || release.prerelease !== false || !tag.startsWith(prefix) || !stable(version))
    throw new Error(`Invalid stable release for ${repo}`);
  const asset = template.replace("VERSION", version);
  const matches = release.assets.filter((a) => a.name === asset);
  const digest = matches[0]?.digest;
  if (matches.length !== 1 || typeof digest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(digest))
    throw new Error(`Missing unique digest for ${asset}`);
  return { version, hash: sri(digest.slice(7)), url: `https://github.com/${repo}/releases/download/${tag}/${asset}` };
}

async function npm(name: string, expectedVersion?: string): Promise<Archive> {
  const endpoint = `https://registry.npmjs.org/${name}/${expectedVersion ?? "latest"}`;
  const { name: actual, version, dist } = await json<Npm>(endpoint);
  const url = `https://registry.npmjs.org/${name}/-/${name.split("/").at(-1)}-${version}.tgz`;
  if (
    actual !== name ||
    (expectedVersion !== undefined && version !== expectedVersion) ||
    !stable(version) ||
    dist.tarball !== url ||
    typeof dist.integrity !== "string" ||
    !/^sha512-[A-Za-z0-9+/]{86}==$/.test(dist.integrity)
  )
    throw new Error(`Invalid npm distribution for ${name}`);
  return { version, hash: dist.integrity, url };
}

async function typescript({ platform, arch }: Target) {
  const name = `@typescript/typescript-${platform}-${arch}`;
  const latest = await json<{ name: string; version: string; optionalDependencies?: Record<string, string> }>(
    "https://registry.npmjs.org/typescript/latest",
  );
  if (latest.name !== "typescript" || !stable(latest.version) || latest.optionalDependencies?.[name] !== latest.version)
    throw new Error(`Invalid TypeScript release for ${name}`);
  return npm(name, latest.version);
}

async function pyright(current: Pin) {
  const pin = await npm("pyright");
  // The initial nixpkgs source pin and npm tarball are different artifacts.
  if (!("url" in current) && versions.compare(pin.version, current.version) <= 0) return current;
  return pin;
}

const supportedHosts = ["darwin-arm64", "linux-arm64", "linux-x64"];

export async function developerRelease(name: string, target: Target, current: Pin): Promise<Pin> {
  const { platform, arch } = target;
  if (!supportedHosts.includes(`${platform}-${arch}`)) throw new Error("Unsupported developer host");
  if (name === "ccusage") return npm(`@ccusage/ccusage-${platform}-${arch}`);
  if (platform === "linux") {
    if (name === "portless") return npm(name);
    if (name === "sentry") return linuxSentryRelease(arch);
    if (name === "gwscli") return google(platform, current, arch);
  }
  if (name === "pyright") return pyright(current);
  if (name === "tsc") return typescript(target);
  const specs = githubAssets(target);
  if (!Object.hasOwn(specs, name)) throw new Error(`Unsupported developer tool: ${name}`);
  return github(specs[name]);
}
