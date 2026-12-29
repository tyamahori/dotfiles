import { expect, test } from "bun:test";
import { releaseFeed } from "./release-feeds";

const current = { version: "1.0.0", hash: "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" };
const hex = "11".repeat(32);
const hash = "sha256-ERERERERERERERERERERERERERERERERERERERERERE=";

async function withResponses(responses: Record<string, unknown>, run: () => Promise<void>) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (!(url in responses)) throw new Error(`Unexpected URL: ${url}`);
    return new Response(JSON.stringify(responses[url]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = original;
  }
}

test("source hash is accepted only for the Nix archive", async () => {
  const url = "https://formulae.brew.sh/api/formula/gawk.json";
  const data = {
    versions: { stable: "5.4.2" },
    urls: { stable: { url: "https://ftpmirror.gnu.org/gawk/gawk-5.4.2.tar.xz", checksum: hex } },
  };
  await withResponses({ [url]: data }, async () => {
    expect(await releaseFeed("gawk", "linux", current)).toEqual({ version: "5.4.2", hash });
    data.urls.stable.url = "https://example.com/other.tar.xz";
    await expect(releaseFeed("gawk", "linux", current)).rejects.toThrow();
  });
});

test("Sentry skips unrelated releases and uses the compressed macOS asset", async () => {
  const url = "https://api.github.com/repos/getsentry/toolkit/releases?per_page=30&page=1";
  const responses = {
    [url]: [
      { tag_name: "wizard@99.0.0", assets: [] },
      {
        tag_name: "cli@4.9.0",
        assets: [
          { name: "sentry-darwin-arm64", digest: `sha256:${"22".repeat(32)}` },
          { name: "sentry-darwin-arm64.gz", digest: `sha256:${hex}` },
        ],
      },
    ],
  };
  await withResponses(responses, async () => {
    expect(await releaseFeed("sentry", "darwin", current)).toEqual({ version: "4.9.0", hash });
    await expect(releaseFeed("sentry", "linux", current)).rejects.toThrow();
  });
});

test("Nushell requires the stable tag's Apple Silicon archive and digest", async () => {
  const url = "https://api.github.com/repos/nushell/nushell/releases/latest";
  const asset = { name: "nu-0.120.0-aarch64-apple-darwin.tar.gz", digest: `sha256:${hex}` };
  const release = {
    tag_name: "0.120.0",
    draft: false,
    prerelease: false,
    assets: [{ name: "nu-0.120.0-x86_64-apple-darwin.tar.gz", digest: `sha256:${"22".repeat(32)}` }, asset],
  };
  await withResponses({ [url]: release }, async () => {
    expect(await releaseFeed("nu", "darwin", current)).toEqual({ version: "0.120.0", hash });
    await expect(releaseFeed("nu", "linux", current)).rejects.toThrow("Unsupported Linux");
    release.prerelease = true;
    await expect(releaseFeed("nu", "darwin", current)).rejects.toThrow("stable");
    release.prerelease = false;
    asset.digest = "";
    await expect(releaseFeed("nu", "darwin", current)).rejects.toThrow("digest");
  });
});

test("GitHub feed rejects a missing digest for the exact architecture", async () => {
  const url = "https://api.github.com/repos/duckdb/duckdb/releases/latest";
  await withResponses(
    { [url]: { tag_name: "v2.0.1", assets: [{ name: "duckdb-cli-linux-arm64.tar.gz", digest: null }] } },
    async () => {
      await expect(releaseFeed("duckdb", "linux", current)).rejects.toThrow();
    },
  );
});

test("Google provenance must match the fixed Linux ARM download", async () => {
  const url = "https://raw.githubusercontent.com/we-the-rebel-alliance/gws-plugin/master/native/provenance.json";
  const download = { url: "https://dl.google.com/workspace-cli/linux_arm64/gwscli", sha256: hex };
  const targets = { "linux-arm64-gnu": { os: "linux", cpu: "arm64", download } };
  await withResponses({ [url]: { version: "1.2.3", targets } }, async () => {
    expect(await releaseFeed("gwscli", "linux", current)).toEqual({ version: "1.2.3", hash });
    download.url = "https://example.com/gwscli";
    await expect(releaseFeed("gwscli", "linux", current)).rejects.toThrow("target");
  });
});

test("AWS rejects a checksum for another version before fetching a package", async () => {
  const url = "https://formulae.brew.sh/api/cask/session-manager-plugin.json";
  const data = {
    version: "1.2.3",
    sha256: hex,
    url: "https://session-manager-downloads.s3.amazonaws.com/plugin/1.2.4/mac_arm64/session-manager-plugin.pkg",
  };
  await withResponses({ [url]: data }, async () => {
    await expect(releaseFeed("session-manager-plugin", "linux", current)).rejects.toThrow("URL");
  });
});

test(".NET selects the newest active stable SDK and exact Linux archive", async () => {
  const index = "https://dotnetcli.blob.core.windows.net/dotnet/release-metadata/releases-index.json";
  const releases = "https://builds.dotnet.microsoft.com/dotnet/release-metadata/11.0/releases.json";
  const sha512 = "22".repeat(64);
  const file = {
    name: "dotnet-sdk-linux-arm64.tar.gz",
    rid: "linux-arm64",
    url: "https://builds.dotnet.microsoft.com/dotnet/Sdk/11.0.101/dotnet-sdk-11.0.101-linux-arm64.tar.gz",
    hash: sha512,
  };
  await withResponses(
    {
      [index]: {
        "releases-index": [
          {
            "channel-version": "12.0",
            "release-type": "preview",
            "support-phase": "preview",
            "latest-sdk": "12.0.100",
          },
          { "channel-version": "10.0", "release-type": "lts", "support-phase": "active", "latest-sdk": "10.0.405" },
          { "channel-version": "11.0", "release-type": "sts", "support-phase": "active", "latest-sdk": "11.0.101" },
        ],
      },
      [releases]: { "latest-sdk": "11.0.101", releases: [{ sdks: [{ version: "11.0.101", files: [file] }] }] },
    },
    async () => {
      expect(await releaseFeed("dotnet", "linux", current)).toEqual({
        version: "11.0.101",
        hash: "sha512-IiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIg==",
      });
      file.url = "https://example.com/other.tar.gz";
      await expect(releaseFeed("dotnet", "linux", current)).rejects.toThrow();
    },
  );
});
