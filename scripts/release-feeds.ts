import { goplsRelease } from "./gopls-release";
import { json, type Pin, type Platform, sri, stable, versions } from "./release-http";
import { vendorFeed } from "./release-vendors";
import { runtimeRelease } from "./runtime-releases";

type Formula = { versions: { stable: string }; urls: { stable: { url: string; checksum: string } } };
type Release = { tag_name: string; draft: boolean; prerelease: boolean; assets: { name: string; digest: string }[] };
type Channel = { "channel-version": string; "latest-sdk": string; "support-phase": string; "release-type": string };
type Sdk = { version: string; files: { rid: string; url: string; hash: string }[] };
type Releases = { "latest-sdk": string; releases: { sdk?: Sdk; sdks?: Sdk[] }[] };

async function formula(name: string): Promise<Pin> {
  const data = await json<Formula>(`https://formulae.brew.sh/api/formula/${name}.json`);
  const version = data.versions.stable;
  const { url, checksum } = data.urls.stable;
  const sources: Record<string, string[]> = {
    gawk: [
      `https://ftpmirror.gnu.org/gawk/gawk-${version}.tar.xz`,
      `https://ftp.gnu.org/gnu/gawk/gawk-${version}.tar.xz`,
    ],
    harfbuzz: [`https://github.com/harfbuzz/harfbuzz/releases/download/${version}/harfbuzz-${version}.tar.xz`],
    poppler: [`https://poppler.freedesktop.org/poppler-${version}.tar.xz`],
    ffmpeg: [`https://ffmpeg.org/releases/ffmpeg-${version}.tar.xz`],
  };
  if (!sources[name].includes(url) || checksum.length !== 64) throw new Error(`Unexpected source: ${url}`);
  return { version, hash: sri(checksum) };
}

async function sentry(base: string): Promise<Release> {
  // /latest can refer to wizard rather than the CLI.
  for (let page = 1; page <= 10; page++) {
    const releases = await json<Release[]>(`${base}?per_page=30&page=${page}`);
    const cli = releases.filter(
      (r) => !r.draft && !r.prerelease && r.tag_name.startsWith("cli@") && stable(r.tag_name.slice(4)),
    );
    if (cli.length) return cli.sort((a, b) => versions.compare(b.tag_name, a.tag_name))[0];
    if (releases.length < 30) break;
  }
  throw new Error("No stable Sentry CLI release");
}

function assetHash(release: Release, asset: string): string {
  const matches = release.assets.filter((a) => a.name === asset);
  const digest = matches[0]?.digest;
  if (matches.length !== 1 || typeof digest !== "string" || !/^sha256:[a-f\d]{64}$/i.test(digest))
    throw new Error(`Missing digest: ${asset}`);
  return sri(digest.slice(7));
}

async function nushell(): Promise<Pin> {
  const release = await json<Release>("https://api.github.com/repos/nushell/nushell/releases/latest");
  const version = release.tag_name;
  if (release.draft !== false || release.prerelease !== false || !stable(version))
    throw new Error("Expected a stable Nushell release");
  return { version, hash: assetHash(release, `nu-${version}-aarch64-apple-darwin.tar.gz`) };
}

async function github(name: string, platform: Platform, arch = "arm64"): Promise<Pin> {
  if (name === "nu") return nushell();
  const specs: Record<string, string[]> = {
    duckdb: ["duckdb/duckdb", "v", `duckdb-cli-${platform === "darwin" ? "osx" : "linux"}-arm64.tar.gz`],
    "ast-grep": [
      "ast-grep/ast-grep",
      "",
      `app-aarch64-${platform === "darwin" ? "apple-darwin" : "unknown-linux-gnu"}.zip`,
    ],
    ax: ["yusukebe/ax", "v", "ax-darwin-arm64"],
    sentry: ["getsentry/toolkit", "cli@", platform === "darwin" ? "sentry-darwin-arm64.gz" : `sentry-linux-${arch}`],
  };
  const [repo, prefix, asset] = specs[name];
  const base = `https://api.github.com/repos/${repo}/releases`;
  const release = name === "sentry" ? await sentry(base) : await json<Release>(`${base}/latest`);
  const tag = release.tag_name;
  if (release.draft || release.prerelease || !tag.startsWith(prefix)) throw new Error(`Unexpected release: ${tag}`);
  return { version: tag.slice(prefix.length), hash: assetHash(release, asset) };
}

export async function linuxSentryRelease(arch: string) {
  const pin = await github("sentry", "linux", arch);
  const url = `https://github.com/getsentry/toolkit/releases/download/cli@${pin.version}/sentry-linux-${arch}`;
  return { ...pin, url };
}

async function dotnet(platform: Platform): Promise<Pin> {
  const index = await json<{ "releases-index": Channel[] }>(
    "https://dotnetcli.blob.core.windows.net/dotnet/release-metadata/releases-index.json",
  );
  const active = index["releases-index"].filter(
    (c) => c["support-phase"] === "active" && ["lts", "sts"].includes(c["release-type"]) && stable(c["latest-sdk"]),
  );
  const channel = active.sort((a, b) => versions.compare(b["latest-sdk"], a["latest-sdk"]))[0];
  if (!stable(channel?.["channel-version"])) throw new Error("No stable .NET SDK channel");
  const version = channel["latest-sdk"];
  const data = await json<Releases>(
    `https://builds.dotnet.microsoft.com/dotnet/release-metadata/${channel["channel-version"]}/releases.json`,
  );
  const sdk = data.releases.flatMap((r) => r.sdks ?? [r.sdk]).find((s) => s?.version === version);
  const rid = platform === "darwin" ? "osx-arm64" : "linux-arm64";
  const url = `https://builds.dotnet.microsoft.com/dotnet/Sdk/${version}/dotnet-sdk-${version}-${rid}.tar.gz`;
  const file = sdk?.files.find((f) => f.rid === rid && f.url === url);
  if (data["latest-sdk"] !== version || file?.hash.length !== 128) throw new Error(`Missing SDK: ${url}`);
  return { version, hash: sri(file.hash) };
}

export async function releaseFeed(name: string, platform: Platform, current: Pin): Promise<Pin> {
  if (platform === "linux" && ["ax", "nu", "sentry", "sonar"].includes(name))
    throw new Error(`Unsupported Linux tool: ${name}`);
  if (platform === "darwin" && name === "harfbuzz") throw new Error("macOS HarfBuzz requires CoreText tests");
  if (["gawk", "harfbuzz", "poppler", "ffmpeg"].includes(name)) return formula(name);
  if (["duckdb", "ast-grep", "ax", "nu", "sentry"].includes(name)) return github(name, platform);
  if (name === "dotnet") return dotnet(platform);
  if (name === "gopls") return goplsRelease(current);
  if (["zsh", "go", "php", "composer"].includes(name)) return runtimeRelease(name);
  return vendorFeed(name, platform, current);
}
