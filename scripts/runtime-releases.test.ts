import { expect, test } from "bun:test";
import { createRuntimeRelease } from "./runtime-releases";

const hex = "11".repeat(32);
const hash = "sha256-ERERERERERERERERERERERERERERERERERERERERERE=";
const goUrl = "https://go.dev/dl/?mode=json";
const nodeUrl = "https://nodejs.org/dist/index.json";
const phpUrl = "https://www.php.net/releases/index.php?json";
const composerUrl = "https://getcomposer.org/versions";

function fixture(jsonResponses: Record<string, unknown>, textResponses: Record<string, string> = {}) {
  return createRuntimeRelease({
    async json(url) {
      if (!Object.hasOwn(jsonResponses, url)) throw new Error(`Unexpected URL: ${url}`);
      return jsonResponses[url];
    },
    async bytes(url) {
      if (!Object.hasOwn(textResponses, url)) throw new Error(`Unexpected URL: ${url}`);
      return new TextEncoder().encode(textResponses[url]);
    },
  });
}

test("Zsh selects the latest stable source, not documentation, signatures or test builds", async () => {
  const url = "https://www.zsh.org/pub/SHA256SUM";
  const other = ["5.9.9", "5.11-doc", "5.12-test"].map((v) => `${"22".repeat(32)}  zsh-${v}.tar.xz`);
  const source = `${hex}  zsh-5.10.tar.xz`;
  const release = fixture({}, { [url]: [...other, `${source}.asc`, source].join("\n") });
  expect(await release("zsh")).toEqual({ version: "5.10", hash });
  await expect(fixture({}, { [url]: `${source}.asc` })("zsh")).rejects.toThrow("No stable release");
  await expect(fixture({}, { [url]: `${source}\n${source}` })("zsh")).rejects.toThrow("ambiguous");
});

test("Go chooses the newest stable version and the exact source archive", async () => {
  const release = fixture({
    [goUrl]: [
      { version: "go1.12.0", stable: true, files: [{ filename: "go1.12.0.src.tar.gz", sha256: hex }] },
      { version: "go2.0.0rc1", stable: false, files: [] },
      { version: "go1.9.9", stable: true, files: [] },
    ],
  });
  expect(await release("go")).toEqual({ version: "1.12.0", hash });
});

test("Go refuses a digest for a different archive", async () => {
  const release = fixture({
    [goUrl]: [{ version: "go1.12.0", stable: true, files: [{ filename: "go1.12.0.linux-arm64.tar.gz", sha256: hex }] }],
  });
  await expect(release("go")).rejects.toThrow();
});

test("Node chooses the newest LTS instead of a newer Current or prerelease", async () => {
  const version = "26.15.1";
  const release = fixture(
    {
      [nodeUrl]: [
        { version: "v27.0.0", lts: false },
        { version: "v26.99.0-rc1", lts: "LTS" },
        { version: "v24.20.0", lts: "Older" },
        { version: `v${version}`, lts: "Current LTS" },
      ],
    },
    {
      [`https://nodejs.org/dist/v${version}/SHASUMS256.txt`]: `${"22".repeat(32)}  node-v${version}-linux-arm64.tar.xz\n${hex}  node-v${version}.tar.xz\n`,
    },
  );
  expect(await release("nodejs")).toEqual({ version, hash });
});

test("Node refuses missing or ambiguous source checksums", async () => {
  const version = "26.15.1";
  const url = `https://nodejs.org/dist/v${version}/SHASUMS256.txt`;
  for (const text of [
    `${hex}  node-v${version}.tar.gz\n`,
    `${hex}  node-v${version}.tar.xz\n${hex}  node-v${version}.tar.xz\n`,
  ]) {
    const release = fixture({ [nodeUrl]: [{ version: `v${version}`, lts: "LTS" }] }, { [url]: text });
    await expect(release("nodejs")).rejects.toThrow();
  }
});

test("PHP discovers a new major series and uses its bz2 source digest", async () => {
  const release = fixture({
    [phpUrl]: {
      "8": { version: "8.9.1", source: [] },
      "9": {
        version: "9.0.0",
        source: [
          { filename: "php-9.0.0.tar.xz", sha256: "22".repeat(32) },
          { filename: "php-9.0.0.tar.bz2", sha256: hex },
        ],
      },
      "10": { version: "10.0.0RC1", source: [] },
      preview: { version: "99.0.0", source: [] },
    },
  });
  expect(await release("php")).toEqual({ version: "9.0.0", hash });
});

test("Composer uses the first stable release and its named PHAR checksum", async () => {
  const version = "2.11.4";
  const url = `https://getcomposer.org/download/${version}/composer.phar.sha256sum`;
  const release = fixture(
    { [composerUrl]: { stable: [{ version }, { version: "2.2.34" }] } },
    { [url]: `${hex}  composer.phar\n` },
  );
  expect(await release("composer")).toEqual({ version, hash });
});

test("Composer rejects prereleases and a checksum for another file", async () => {
  const prerelease = fixture({ [composerUrl]: { stable: [{ version: "3.0.0-RC1" }] } });
  await expect(prerelease("composer")).rejects.toThrow();
  const version = "3.0.0";
  const url = `https://getcomposer.org/download/${version}/composer.phar.sha256sum`;
  const wrongFile = fixture({ [composerUrl]: { stable: [{ version }] } }, { [url]: `${hex}  other.phar\n` });
  await expect(wrongFile("composer")).rejects.toThrow();
});

test("unknown runtime names fail without network access", async () => {
  await expect(fixture({})("ruby")).rejects.toThrow();
});
