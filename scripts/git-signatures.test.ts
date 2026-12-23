import { expect, test } from "bun:test";
import { verifyGitSource } from "./git-signatures";

const curl = { version: "8.24.0", hash: "sha256-/CGGgXo5ZsyZVn2l1yhLzV7QU41lSmNPZm6+7uvksXQ=" };
const flake = process.env.GIT_SIGNATURES_TEST_FLAKE;

test("rejects unsupported source names before invoking Nix", async () => {
  await expect(verifyGitSource("other", curl, "/tmp/flake")).rejects.toThrow("Unsupported source");
});

test("rejects malformed pins and relative flake paths", async () => {
  await expect(verifyGitSource("curl", { ...curl, version: "../8.24.0" }, "/tmp/flake")).rejects.toThrow();
  await expect(verifyGitSource("curl", { ...curl, hash: "sha256-wrong" }, "/tmp/flake")).rejects.toThrow();
  await expect(verifyGitSource("curl", curl, "relative")).rejects.toThrow();
});

const integration = flake ? test : test.skip;
integration(
  "rejects a source archive with the wrong digest",
  async () => {
    await expect(
      verifyGitSource("curl", { ...curl, hash: "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" }, flake!),
    ).rejects.toThrow("Hash mismatch");
  },
  180_000,
);

integration(
  "rejects a corrupted detached signature",
  async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input) === "https://curl.se/download/curl-8.24.0.tar.xz.asc") return new Response("invalid signature");
      return original(input, init);
    }) as typeof fetch;
    try {
      await expect(verifyGitSource("curl", curl, flake!)).rejects.toThrow();
    } finally {
      globalThis.fetch = original;
    }
  },
  180_000,
);

integration(
  "rejects redirects to an unrelated host",
  async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input) === "https://curl.se/download/curl-8.24.0.tar.xz.asc")
        return new Response(null, { status: 302, headers: { location: "https://example.com/signature" } });
      return original(input, init);
    }) as typeof fetch;
    try {
      await expect(verifyGitSource("curl", curl, flake!)).rejects.toThrow("Untrusted redirect");
    } finally {
      globalThis.fetch = original;
    }
  },
  180_000,
);
