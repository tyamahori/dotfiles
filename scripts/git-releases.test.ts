import { createHash } from "node:crypto";
import { expect, spyOn, test } from "bun:test";
import { gitRelease } from "./git-releases";

const digest = "11".repeat(32);
const hash = "sha256-ERERERERERERERERERERERERERERERERERERERERERE=";
const gh = (tag_name: string, asset: string) => ({
  tag_name,
  draft: false,
  prerelease: false,
  assets: [{ name: asset, digest: `sha256:${digest}` }],
});

async function withFetch(handler: (url: string) => Response, run: () => Promise<void>) {
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async (url) => handler(String(url)));
  try {
    await run();
  } finally {
    fetch.mockRestore();
  }
}

test("Git selects the newest stable source numerically, excluding RCs and manuals", async () => {
  const sums = [
    `${digest}  git-2.100.0.tar.xz`,
    `${"00".repeat(32)}  git-2.99.1.tar.xz`,
    `${digest}  git-3.0.0-rc1.tar.xz`,
    `${digest}  git-manpages-3.0.0.tar.xz`,
  ];
  await withFetch(
    () => new Response(sums.join("\n")),
    async () => {
      expect(await gitRelease("git")).toEqual({ version: "2.100.0", hash });
      sums.push(`${"00".repeat(32)}  git-2.100.0.tar.xz`);
      await expect(gitRelease("git")).rejects.toThrow("Conflicting");
      sums.splice(0, sums.length, "invalid  git-2.100.0.tar.xz");
      await expect(gitRelease("git")).rejects.toThrow("No stable");
    },
  );
});

test("curl uses the exact xz asset from a stable release", async () => {
  const release = gh("curl-8_24_0", "curl-8.24.0.tar.xz");
  release.assets.unshift({ name: "curl-8.24.0.tar.gz", digest: `sha256:${"00".repeat(32)}` });
  await withFetch(
    () => Response.json(release),
    async () => {
      expect(await gitRelease("curl")).toEqual({ version: "8.24.0", hash });
    },
  );
});

test.each([
  { tag_name: "curl-8_24_0-rc1" },
  { prerelease: true },
  { draft: true },
  { assets: [] },
  { assets: [{ name: "curl-8.24.0.tar.xz", digest: "sha256:bad" }] },
  { assets: [gh("curl-8_24_0", "curl-8.24.0.tar.xz").assets[0], gh("curl-8_24_0", "curl-8.24.0.tar.xz").assets[0]] },
])("curl refuses unstable or ambiguous metadata: %j", async (bad) => {
  await withFetch(
    () => Response.json({ ...gh("curl-8_24_0", "curl-8.24.0.tar.xz"), ...bad }),
    async () => {
      await expect(gitRelease("curl")).rejects.toThrow();
    },
  );
});

test("OpenSSL chooses the highest stable 3.5 patch rather than release order", async () => {
  const releases = [
    gh("openssl-4.0.0", "openssl-4.0.0.tar.gz"),
    gh("openssl-3.5.9", "openssl-3.5.9.tar.gz"),
    gh("openssl-3.5.10", "openssl-3.5.10.tar.gz"),
    gh("openssl-3.5.11-rc1", "openssl-3.5.11.tar.gz"),
    { ...gh("openssl-3.5.12", "openssl-3.5.12.tar.gz"), prerelease: true },
  ];
  await withFetch(
    () => Response.json(releases),
    async () => {
      expect(await gitRelease("openssl")).toEqual({ version: "3.5.10", hash });
    },
  );
});

test("OpenSSL scans later pages and refuses a newer candidate with no digest", async () => {
  const older = gh("openssl-3.5.9", "openssl-3.5.9.tar.gz");
  const irrelevant = gh("openssl-4.0.0", "openssl-4.0.0.tar.gz");
  const newer = gh("openssl-3.5.10", "openssl-3.5.10.tar.gz");
  await withFetch(
    (url) => Response.json(url.endsWith("page=1") ? [older, ...Array(99).fill(irrelevant)] : [newer]),
    async () => {
      expect(await gitRelease("openssl")).toEqual({ version: "3.5.10", hash });
      newer.assets = [];
      await expect(gitRelease("openssl")).rejects.toThrow("digest");
    },
  );
});

test("OpenSSL rejects malformed lists and absence of an eligible release", async () => {
  for (const response of [{}, [null], [gh("openssl-3.6.1", "openssl-3.6.1.tar.gz")]]) {
    await withFetch(
      () => Response.json(response),
      async () => {
        await expect(gitRelease("openssl")).rejects.toThrow();
      },
    );
  }
});

const ca = "## Certificate data from Mozilla as of: Thu Dec  3 04:12:02 2026 GMT\n";
const caHex = "acb9b1ab502a06f11a3a07b7b7317d7b0b8617bd5d3d18bd9a0bdac1846e87ab";
function caResponse(
  bundle: string,
  dated = bundle,
  sums = `${createHash("sha256").update(bundle).digest("hex")}  cacert.pem\n`,
) {
  return (url: string) => new Response(url.endsWith(".sha256") ? sums : url.endsWith("cacert.pem") ? bundle : dated);
}

test("CA pins the checksum-verified dated bundle using the Mozilla GMT date", async () => {
  const respond = caResponse(ca);
  await withFetch(
    (url) =>
      url.endsWith("cacert-2026-12-03.pem") || url.endsWith("cacert.pem") || url.endsWith("cacert.pem.sha256")
        ? respond(url)
        : new Response(null, { status: 404 }),
    async () => {
      expect(await gitRelease("cacert")).toEqual({
        version: "2026.12.03",
        hash: `sha256-${Buffer.from(caHex, "hex").toString("base64")}`,
      });
    },
  );
});

test("CA accepts a valid leap day", async () => {
  const bundle = "## Certificate data from Mozilla as of: Thu Feb 29 04:12:02 2024 GMT\n";
  await withFetch(caResponse(bundle), async () => {
    expect((await gitRelease("cacert")).version).toBe("2024.02.29");
  });
});

test.each([
  "Thu Feb 29 04:12:02 2026 GMT",
  "Fri Dec  3 04:12:02 2026 GMT",
  "Thu Dec  3 24:12:02 2026 GMT",
  "Thu Xxx  3 04:12:02 2026 GMT",
  "Thu Dec  3 04:12:02 2026 UTC",
])("CA rejects an invalid Mozilla date: %s", async (date) => {
  await withFetch(caResponse(`## Certificate data from Mozilla as of: ${date}\n`), async () => {
    await expect(gitRelease("cacert")).rejects.toThrow("date");
  });
});

test("CA rejects wrong checksums and a dated bundle that differs", async () => {
  for (const response of [caResponse(ca, ca, `${"00".repeat(32)}  cacert.pem\n`), caResponse(ca, "different")]) {
    await withFetch(response, async () => {
      await expect(gitRelease("cacert")).rejects.toThrow("checksum");
    });
  }
});

test("oversized and failed downloads do not produce a pin", async () => {
  await withFetch(
    () => new Response(new Uint8Array(2 * 1024 * 1024 + 1)),
    async () => {
      await expect(gitRelease("git")).rejects.toThrow("Oversized");
    },
  );
  await withFetch(
    () => new Response(null, { status: 503 }),
    async () => {
      await expect(gitRelease("git")).rejects.toThrow("503");
    },
  );
});

test("unknown feed names fail without a request", async () => {
  await expect(gitRelease("other")).rejects.toThrow("Unknown");
});
