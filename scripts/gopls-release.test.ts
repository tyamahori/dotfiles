import { expect, spyOn, test } from "bun:test";
import { goplsRelease } from "./gopls-release";

const current = {
  version: "0.25.0",
  hash: "sha256-B+eoNM+jGaN59m4XioKTeYDFj3QBVKt2Do3ekF8r2Ak=",
  vendorHash: "sha256-fPnB0e+WJRNpL3ue7tbMFwqT3tMOzISfxFurx3yUGUw=",
};

test("an unchanged stable release preserves both source and vendor hashes", async () => {
  const fetch = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ Version: "v0.25.0" })));
  try {
    expect(await goplsRelease(current)).toEqual(current);
  } finally {
    fetch.mockRestore();
  }
});

test("a prerelease or malformed version is rejected", async () => {
  const fetch = spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ Version: "v2.0.0-rc.1" })));
  try {
    await expect(goplsRelease(current)).rejects.toThrow("Invalid stable gopls version");
  } finally {
    fetch.mockRestore();
  }
});

test("a failed upstream request is not treated as an unchanged pin", async () => {
  const fetch = spyOn(globalThis, "fetch").mockResolvedValue(new Response("unavailable", { status: 503 }));
  try {
    await expect(goplsRelease(current)).rejects.toThrow("503");
  } finally {
    fetch.mockRestore();
  }
});
