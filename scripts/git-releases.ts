import { createHash } from "node:crypto";
import { bytes, json, type Pin, sri, versions } from "./release-http";

const decoder = new TextDecoder("utf-8", { fatal: true });

type Release = { tag_name: string; draft: boolean; prerelease: boolean; assets: { name: string; digest: string }[] };

function releasePin(release: Release, version: string, asset: string): Pin {
  if (!Array.isArray(release.assets)) throw new Error(`Missing assets for ${asset}`);
  const matches = release.assets.filter((item) => item && item.name === asset);
  const digest = matches[0]?.digest;
  if (matches.length !== 1 || typeof digest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(digest))
    throw new Error(`Missing unique digest for ${asset}`);
  return { version, hash: sri(digest.slice(7)) };
}

async function git(): Promise<Pin> {
  const sums = decoder.decode(
    await bytes("https://www.kernel.org/pub/software/scm/git/sha256sums.asc", 2 * 1024 * 1024),
  );
  const sources = /^([a-f0-9]{64})  git-(\d{1,10}\.\d{1,10}\.\d{1,10})\.tar\.xz$/gm;
  const hashes = new Map<string, string>();
  let latest: Pin | undefined;
  for (const [, digest, version] of sums.matchAll(sources)) {
    const hash = sri(digest);
    if (hashes.has(version) && hashes.get(version) !== hash) throw new Error(`Conflicting Git ${version} hashes`);
    hashes.set(version, hash);
    if (!latest || versions.compare(version, latest.version) > 0) latest = { version, hash };
  }
  if (!latest) throw new Error("No stable Git source archive");
  return latest;
}

async function curl(): Promise<Pin> {
  const release = await json<Release>("https://api.github.com/repos/curl/curl/releases/latest");
  const match =
    typeof release?.tag_name === "string" && /^curl-(\d{1,10})_(\d{1,10})_(\d{1,10})$/.exec(release.tag_name);
  if (!match || release.draft !== false || release.prerelease !== false) throw new Error("Invalid stable curl release");
  const version = match.slice(1).join(".");
  return releasePin(release, version, `curl-${version}.tar.xz`);
}

function eligibleOpenSSL(release: Release): boolean {
  if (
    !release ||
    typeof release.tag_name !== "string" ||
    typeof release.draft !== "boolean" ||
    typeof release.prerelease !== "boolean"
  )
    throw new Error("Invalid OpenSSL release");
  return !release.draft && !release.prerelease && /^openssl-3\.5\.\d{1,10}$/.test(release.tag_name);
}

function selectOpenSSL(releases: Release[], selected?: Release): Release | undefined {
  for (const release of releases) {
    if (!eligibleOpenSSL(release)) continue;
    if (selected && release.tag_name === selected.tag_name)
      throw new Error(`Duplicate OpenSSL ${release.tag_name} release`);
    if (!selected || versions.compare(release.tag_name, selected.tag_name) > 0) selected = release;
  }
  return selected;
}

async function openssl(): Promise<Pin> {
  let selected: Release | undefined;
  for (let page = 1; page <= 10; page++) {
    const releases = await json<Release[]>(
      `https://api.github.com/repos/openssl/openssl/releases?per_page=100&page=${page}`,
    );
    if (!Array.isArray(releases) || releases.length > 100) throw new Error("Invalid OpenSSL releases");
    selected = selectOpenSSL(releases, selected);
    if (releases.length < 100) {
      if (!selected) throw new Error("No stable OpenSSL 3.5 release");
      const version = selected.tag_name.slice("openssl-".length);
      return releasePin(selected, version, `openssl-${version}.tar.gz`);
    }
  }
  throw new Error("OpenSSL release list exceeds page limit");
}

function caDate(text: string): string {
  const matches = [
    ...text.matchAll(
      /^## Certificate data from Mozilla as of: (\w{3}) (\w{3}) {1,2}(\d{1,2}) (\d{2}):(\d{2}):(\d{2}) (\d{4}) GMT$/gm,
    ),
  ];
  if (matches.length !== 1) throw new Error("Invalid CA bundle date");
  const [, weekday, month, day, hour, minute, second, year] = matches[0];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const m = months.indexOf(month);
  const date = new Date(
    `${year}-${String(m + 1).padStart(2, "0")}-${day.padStart(2, "0")}T${hour}:${minute}:${second}Z`,
  );
  if (
    m < 0 ||
    !Number.isFinite(date.getTime()) ||
    date.getUTCFullYear() !== Number(year) ||
    date.getUTCMonth() !== m ||
    date.getUTCDate() !== Number(day) ||
    ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][date.getUTCDay()] !== weekday
  )
    throw new Error("Invalid CA bundle date");
  return `${year}.${String(m + 1).padStart(2, "0")}.${day.padStart(2, "0")}`;
}

async function cacert(): Promise<Pin> {
  const [bundle, sums] = await Promise.all([
    bytes("https://curl.se/ca/cacert.pem", 2 * 1024 * 1024),
    bytes("https://curl.se/ca/cacert.pem.sha256", 1024),
  ]);
  const match = /^([a-f0-9]{64})  cacert\.pem\r?\n?$/.exec(decoder.decode(sums));
  const digest = createHash("sha256").update(bundle).digest("hex");
  if (!match || match[1] !== digest) throw new Error("CA bundle checksum mismatch");
  const version = caDate(decoder.decode(bundle));
  const dated = await bytes(`https://curl.se/ca/cacert-${version.replaceAll(".", "-")}.pem`, 2 * 1024 * 1024);
  if (createHash("sha256").update(dated).digest("hex") !== digest) throw new Error("Dated CA bundle checksum mismatch");
  return { version, hash: sri(digest) };
}

export async function gitRelease(name: string): Promise<Pin> {
  switch (name) {
    case "git":
      return git();
    case "curl":
      return curl();
    case "openssl":
      return openssl();
    case "cacert":
      return cacert();
    default:
      throw new Error(`Unknown Git TLS release: ${name}`);
  }
}
