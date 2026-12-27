import { expect, spyOn, test } from "bun:test";
import { developerRelease } from "./developer-releases";

const current = { version: "1.0.0", hash: "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" };
const mac = { platform: "darwin", arch: "arm64" } as const;
const linux = { platform: "linux", arch: "x64" } as const;
const digest = `sha256:${"11".repeat(32)}`;
const hash = "sha256-ERERERERERERERERERERERERERERERERERERERERERE=";

async function withRelease(data: unknown, run: () => Promise<void>) {
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(data));
  try {
    await run();
  } finally {
    fetch.mockRestore();
  }
}

const gh = {
  tag_name: "v2.1.0",
  draft: false,
  prerelease: false,
  assets: [
    { name: "gh_2.1.0_linux_amd64.tar.gz", digest },
    { name: "gh_2.1.0_macOS_arm64.zip", digest: `sha256:${"00".repeat(32)}` },
  ],
};

test("GitHub CLI pins the matching ZIP or tarball rather than the first digest", async () => {
  await withRelease(gh, async () => {
    const base = "https://github.com/cli/cli/releases/download/v2.1.0/";
    expect(await developerRelease("gh", mac, current)).toEqual({
      version: "2.1.0",
      hash: current.hash,
      url: `${base}gh_2.1.0_macOS_arm64.zip`,
    });
    expect(await developerRelease("gh", linux, current)).toEqual({
      version: "2.1.0",
      hash,
      url: `${base}gh_2.1.0_linux_amd64.tar.gz`,
    });
    await expect(developerRelease("gh", { platform: "linux", arch: "arm64" }, current)).rejects.toThrow("digest");
  });
});

test.each([{ draft: true }, { prerelease: true }, { tag_name: "v2.1.0-rc1" }, { assets: gh.assets.concat(gh.assets) }])(
  "rejects unpublished or ambiguous archives: %j",
  async (bad: Partial<typeof gh>) => {
    await withRelease({ ...gh, ...bad }, async () => {
      await expect(developerRelease("gh", linux, current)).rejects.toThrow();
    });
  },
);

test("amd64 Workspace updates require Google's exact x64 binary and CPU", async () => {
  const download = { url: "https://dl.google.com/workspace-cli/linux/gwscli", sha256: "11".repeat(32) };
  const target = { os: "linux", cpu: "x64", download };
  const targets = { "linux-x64-gnu": target };
  await withRelease({ version: "1.0.24.1047115588", targets }, async () => {
    expect(await developerRelease("gwscli", linux, current)).toEqual({ version: "1.0.24.1047115588", hash });
    target.cpu = "arm64";
    await expect(developerRelease("gwscli", linux, current)).rejects.toThrow("target");
    target.cpu = "x64";
    download.url = "https://dl.google.com/workspace-cli/linux_arm64/gwscli";
    await expect(developerRelease("gwscli", linux, current)).rejects.toThrow("target");
  });
});

test("Herdr only selects native Linux executables", async () => {
  await withRelease({ ...gh, assets: [{ name: "herdr-linux-aarch64", digest }] }, async () => {
    await expect(developerRelease("herdr", mac, current)).rejects.toThrow("Unsupported");
    expect(await developerRelease("herdr", { platform: "linux", arch: "arm64" }, current)).toEqual({
      version: "2.1.0",
      hash,
      url: "https://github.com/herdrdev/herdr/releases/download/v2.1.0/herdr-linux-aarch64",
    });
  });
});

const integrity = `sha512-${"A".repeat(86)}==`;

test("Linux Sentry selects the native CLI, excluding wizard releases and other architectures", async () => {
  const assets = [{ name: "sentry-linux-x64", digest }];
  await withRelease(
    [
      { ...gh, tag_name: "wizard@3.0.0" },
      { ...gh, tag_name: "cli@2.1.0", assets },
    ],
    async () => {
      expect(await developerRelease("sentry", linux, current)).toEqual({
        version: "2.1.0",
        hash,
        url: "https://github.com/getsentry/toolkit/releases/download/cli@2.1.0/sentry-linux-x64",
      });
      await expect(developerRelease("sentry", { platform: "linux", arch: "arm64" }, current)).rejects.toThrow("digest");
      await expect(developerRelease("sentry", mac, current)).rejects.toThrow("Unsupported");
    },
  );
});

test("Linux portless accepts only the matching npm tarball", async () => {
  const tarball = "https://registry.npmjs.org/portless/-/portless-2.1.0.tgz";
  const data = { name: "portless", version: "2.1.0", dist: { tarball, integrity } };
  await withRelease(data, async () => {
    expect(await developerRelease("portless", linux, current)).toEqual({
      version: "2.1.0",
      hash: integrity,
      url: tarball,
    });
    await expect(developerRelease("portless", mac, current)).rejects.toThrow("Unsupported");
    data.dist.tarball = "https://example.invalid/portless.tgz";
    await expect(developerRelease("portless", linux, current)).rejects.toThrow("npm");
  });
});

test("ccusage requires the matching npm platform tarball and SHA-512", async () => {
  const name = "@ccusage/ccusage-linux-x64";
  const tarball = `https://registry.npmjs.org/${name}/-/ccusage-linux-x64-2.1.0.tgz`;
  const data = { name, version: "2.1.0", dist: { tarball, integrity } };
  await withRelease(data, async () => {
    expect(await developerRelease("ccusage", linux, current)).toEqual({
      version: "2.1.0",
      hash: integrity,
      url: tarball,
    });
    await expect(developerRelease("ccusage", mac, current)).rejects.toThrow("npm");
    data.dist.tarball = "https://example.invalid/evil.tgz";
    await expect(developerRelease("ccusage", linux, current)).rejects.toThrow("npm");
    data.dist = { tarball, integrity: "sha512-bad" };
    await expect(developerRelease("ccusage", linux, current)).rejects.toThrow("npm");
  });
});

test("tsc follows typescript@latest and requires the same native package version", async () => {
  const name = "@typescript/typescript-darwin-arm64";
  const version = "7.1.2";
  const latest = { name: "typescript", version, optionalDependencies: { [name]: version } };
  const url = `https://registry.npmjs.org/${name}/-/typescript-darwin-arm64-${version}.tgz`;
  const native = { name, version, dist: { tarball: url, integrity } };
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async (request: unknown) => {
    if (request === "https://registry.npmjs.org/typescript/latest") return Response.json(latest);
    if (request === `https://registry.npmjs.org/${name}/${version}`) return Response.json(native);
    throw new Error(`Unexpected request: ${request}`);
  });
  try {
    expect(await developerRelease("tsc", mac, current)).toEqual({ version, hash: integrity, url });
    await expect(developerRelease("tsc", linux, current)).rejects.toThrow("TypeScript");
    native.version = "7.1.3";
    native.dist.tarball = url.replace(version, native.version);
    await expect(developerRelease("tsc", mac, current)).rejects.toThrow("npm");
    latest.optionalDependencies[name] = "7.2.0-beta";
    await expect(developerRelease("tsc", mac, current)).rejects.toThrow("TypeScript");
    latest.version = "7.2.0-beta";
    await expect(developerRelease("tsc", mac, current)).rejects.toThrow("TypeScript");
  } finally {
    fetch.mockRestore();
  }
});

test("Pyright keeps its newer source build until npm overtakes it", async () => {
  const tarball = "https://registry.npmjs.org/pyright/-/pyright-2.1.0.tgz";
  await withRelease({ name: "pyright", version: "2.1.0", dist: { tarball, integrity } }, async () => {
    const newer = { ...current, version: "2.1.1" };
    expect(await developerRelease("pyright", mac, newer)).toEqual(newer);
    expect(await developerRelease("pyright", mac, current)).toEqual({
      version: "2.1.0",
      hash: integrity,
      url: tarball,
    });
  });
});
