import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bytes, json, sri, stable, versions, type Pin, type Platform } from "./release-http";

// https://docs.aws.amazon.com/systems-manager/latest/userguide/install-plugin-linux-verify-signature.html
const awsKey = `-----BEGIN PGP PUBLIC KEY BLOCK-----

mFIEZ5ERQxMIKoZIzj0DAQcCAwQjuZy+IjFoYg57sLTGhF3aZLBaGpzB+gY6j7Ix
P7NqbpXyjVj8a+dy79gSd64OEaMxUb7vw/jug+CfRXwVGRMNtIBBV1MgU1NNIFNl
c3Npb24gTWFuYWdlciA8c2Vzc2lvbi1tYW5hZ2VyLXBsdWdpbi1zaWduZXJAYW1h
em9uLmNvbT4gKEFXUyBTeXN0ZW1zIE1hbmFnZXIgU2Vzc2lvbiBNYW5hZ2VyIFBs
dWdpbiBMaW51eCBTaWduZXIgS2V5KYkBAAQQEwgAqAUCZ5ERQ4EcQVdTIFNTTSBT
ZXNzaW9uIE1hbmFnZXIgPHNlc3Npb24tbWFuYWdlci1wbHVnaW4tc2lnbmVyQGFt
YXpvbi5jb20+IChBV1MgU3lzdGVtcyBNYW5hZ2VyIFNlc3Npb24gTWFuYWdlciBQ
bHVnaW4gTGludXggU2lnbmVyIEtleSkWIQR5WWNxJM4JOtUB1HosTUr/b2dX7gIe
AwIbAwIVCAAKCRAsTUr/b2dX7rO1AQCa1kig3lQ78W/QHGU76uHx3XAyv0tfpE9U
oQBCIwFLSgEA3PDHt3lZ+s6m9JLGJsy+Cp5ZFzpiF6RgluR/2gA861M=
=2DQm
-----END PGP PUBLIC KEY BLOCK-----
`;
const awsFingerprint = "7959637124CE093AD501D47A2C4D4AFF6F6757EE";
const maxPackage = 100 * 1024 * 1024;

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid vendor metadata");
  return value as Record<string, unknown>;
}

function version(value: unknown): string {
  if (!stable(value)) throw new Error("Invalid vendor version");
  return value;
}

function sha256(value: unknown): string {
  if (typeof value !== "string" || !/^[a-fA-F0-9]{64}$/.test(value)) throw new Error("Invalid vendor SHA-256");
  return sri(value);
}

function digest(data: Uint8Array): string {
  return sri(createHash("sha256").update(data).digest("hex"));
}

function run(command: string, args: string[]): string {
  return execFileSync(command, args, {
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function temporary<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "release-vendors-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function googleDirectory(platform: Platform, arch: string): string {
  if (platform === "darwin") return "macos_silicon";
  return arch === "x64" ? "linux" : "linux_arm64";
}

export async function googleMetadata(platform: Platform, arch: string) {
  const manifest = object(
    await json<unknown>(
      "https://raw.githubusercontent.com/we-the-rebel-alliance/gws-plugin/master/native/provenance.json",
    ),
  );
  const ver = version(manifest.version);
  const target = object(object(manifest.targets)[platform === "darwin" ? "darwin-arm64" : `linux-${arch}-gnu`]);
  const download = object(target.download);
  const url = `https://dl.google.com/workspace-cli/${googleDirectory(platform, arch)}/gwscli`;
  if (target.os !== platform || target.cpu !== arch || download.url !== url)
    throw new Error("Unexpected Google provenance target");
  return { version: ver, hash: sha256(download.sha256), url };
}

export async function google(platform: Platform, current: Pin, arch = "arm64"): Promise<Pin> {
  const { version: ver, hash, url } = await googleMetadata(platform, arch);
  if (platform === "darwin" && versions.compare(ver, current.version) > 0) {
    const data = await bytes(url, maxPackage);
    if (digest(data) !== hash) throw new Error("Google binary does not match provenance");
    await temporary(async (dir) => {
      const file = join(dir, "gwscli");
      await writeFile(file, data);
      run("/usr/bin/codesign", [
        "--verify",
        "--strict",
        "-R",
        '=identifier gwscli and anchor apple generic and certificate leaf[subject.OU] = "EQHXZ8M8AV"',
        file,
      ]);
    });
  }
  return { version: ver, hash };
}

export async function cask(name: "session-manager-plugin" | "sonarqube-cli"): Promise<Pin> {
  const data = object(await json<unknown>(`https://formulae.brew.sh/api/cask/${name}.json`));
  const ver = version(data.version);
  const expected =
    name === "sonarqube-cli"
      ? `https://binaries.sonarsource.com/Distribution/sonarqube-cli/${ver}/macos/sonarqube-cli-${ver}-macos-arm64.bin`
      : `https://session-manager-downloads.s3.amazonaws.com/plugin/${ver}/mac_arm64/session-manager-plugin.pkg`;
  if (data.url !== expected) throw new Error(`Unexpected ${name} cask URL`);
  return { version: ver, hash: sha256(data.sha256) };
}

async function awsLinux(ver: string): Promise<Pin> {
  const url = `https://s3.amazonaws.com/session-manager-downloads/plugin/${ver}/ubuntu_arm64/session-manager-plugin.deb`;
  const [packageData, signature] = await Promise.all([bytes(url, maxPackage), bytes(`${url}.sig`, 64 * 1024)]);
  await temporary(async (dir) => {
    const key = join(dir, "aws.asc");
    const pkg = join(dir, "plugin.deb");
    const sig = join(dir, "plugin.deb.sig");
    await Promise.all([writeFile(key, awsKey), writeFile(pkg, packageData), writeFile(sig, signature)]);
    const opts = ["--homedir", dir, "--no-options", "--batch", "--no-auto-key-retrieve"];
    run("gpg", [...opts, "--import", key]);
    const status = run("gpg", [...opts, "--status-fd", "1", "--verify", sig, pkg]);
    if (!status.split("\n").some((line) => line.startsWith(`[GNUPG:] VALIDSIG ${awsFingerprint} `)))
      throw new Error("Unexpected AWS signing key");
  });
  return { version: ver, hash: digest(packageData) };
}

export async function vendorFeed(name: string, platform: Platform, current: Pin): Promise<Pin> {
  if (name === "gwscli") return google(platform, current);
  if (name === "sonar" && platform === "darwin") return cask("sonarqube-cli");
  if (name === "session-manager-plugin") {
    const mac = await cask("session-manager-plugin");
    if (platform === "darwin") return mac;
    return versions.compare(mac.version, current.version) > 0 ? awsLinux(mac.version) : current;
  }
  throw new Error(`Unsupported vendor feed: ${name} on ${platform}`);
}
