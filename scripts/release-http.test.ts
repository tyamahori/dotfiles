import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, spyOn, test } from "bun:test";
import { json, nixpkgsAuthConfig, withGitHubAuth } from "./release-http";

const releases = "https://api.github.com/repos/curl/curl/releases";

async function withGh(script: string | null, run: () => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "release-http-"));
  const previous = process.env.PATH;
  try {
    if (script !== null) {
      writeFileSync(
        join(dir, "gh"),
        `#!/bin/sh\n[ "$*" = 'auth token --hostname github.com --no-refresh' ] || exit 2\n${script}\n`,
        { mode: 0o755 },
      );
    }
    process.env.PATH = dir;
    await withGitHubAuth(run);
  } finally {
    process.env.PATH = previous;
    rmSync(dir, { recursive: true });
  }
}

test("only GitHub release metadata in the current update gets credentials, without following redirects", async () => {
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
    expect(init?.redirect).toBe("error");
    return Response.json(new Headers(init?.headers).get("authorization"));
  });
  try {
    await withGh("echo fixture", async () => {
      expect(await json(`${releases}/latest`)).toBe("Bearer fixture");
      expect(await json(`${releases}?per_page=100`)).toBe("Bearer fixture");
      for (const url of [
        releases.replace("github.com", "github.com.example.org"),
        releases.replace("github.com", "github.com:8443"),
        `${releases}/assets/1`,
        "https://github.com/curl/curl/releases",
      ])
        expect(await json(url)).toBeNull();
      await expect(json(releases.replace("https:", "http:"))).rejects.toThrow("Expected HTTPS");
      await expect(json(releases.replace("//", "//user@"))).rejects.toThrow("Expected HTTPS");
    });
    expect(await json(releases)).toBeNull();
    expect(nixpkgsAuthConfig()).toBeUndefined();
    for (const script of [null, "echo partial; exit 1"]) {
      await withGh(script, async () => {
        expect(await json(releases)).toBeNull();
        expect(nixpkgsAuthConfig()).toBeUndefined();
      });
    }
    await expect(withGh("echo fixture; echo invalid", async () => json(releases))).rejects.toThrow(
      "Invalid GitHub CLI credential",
    );
  } finally {
    fetch.mockRestore();
  }
});

test.each([403, 429])("GitHub HTTP %i reports rate limits without a retry or response body", async (status) => {
  const fetch = spyOn(globalThis, "fetch").mockImplementation(
    async () =>
      new Response("private details", {
        status,
        headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1800000000", "retry-after": "60" },
      }),
  );
  try {
    await withGh("echo fixture", async () => {
      await expect(json(releases)).rejects.toEqual(
        new Error(
          `${releases}: HTTP ${status} (x-ratelimit-remaining=0, x-ratelimit-reset=1800000000, retry-after=60)`,
        ),
      );
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    fetch.mockRestore();
  }
});
