import { bytes, json, type Pin, sri, stable, versions } from "./release-http";

type Transport = { json(url: string): Promise<unknown>; bytes(url: string, limit: number): Promise<Uint8Array> };
type Archive = { filename: string; sha256: string };
type Go = { version: string; stable: boolean; files: Archive[] };
type Node = { version: string; lts: string | false };
type Php = { version: string; source: Archive[] };

function newest<T extends { version: string }>(candidates: T[]): T {
  const latest = candidates.filter((c) => stable(c.version)).sort((a, b) => versions.compare(b.version, a.version))[0];
  if (!latest) throw new Error("No stable release found");
  return latest;
}

function archive(files: Archive[], filename: string): Pin["hash"] {
  const matches = files.filter((f) => f.filename === filename);
  if (matches.length !== 1 || matches[0].sha256.length !== 64)
    throw new Error(`Missing or ambiguous checksum for ${filename}`);
  return sri(matches[0].sha256);
}

async function checksum(transport: Transport, url: string, filename: string) {
  const text = new TextDecoder().decode(await transport.bytes(url, 1024 * 1024));
  const files = text.split(/\r?\n/).flatMap((line) => {
    const match = /^([a-f\d]{64})\s+\*?(\S+)\s*$/i.exec(line);
    return match ? [{ sha256: match[1], filename: match[2] }] : [];
  });
  return archive(files, filename);
}

export function createRuntimeRelease(transport: Transport) {
  return async (name: string): Promise<Pin> => {
    switch (name) {
      case "go": {
        const entries = (await transport.json("https://go.dev/dl/?mode=json")) as Go[];
        const { version, files } = newest(
          entries
            .filter((r) => r.stable === true && r.version.startsWith("go"))
            .map((r) => ({ version: r.version.slice(2), files: r.files })),
        );
        return { version, hash: archive(files, `go${version}.src.tar.gz`) };
      }
      case "nodejs": {
        const entries = (await transport.json("https://nodejs.org/dist/index.json")) as Node[];
        const { version } = newest(
          entries
            .filter((r) => typeof r.lts === "string" && r.lts && r.version.startsWith("v"))
            .map((r) => ({ version: r.version.slice(1) })),
        );
        const hash = await checksum(
          transport,
          `https://nodejs.org/dist/v${version}/SHASUMS256.txt`,
          `node-v${version}.tar.xz`,
        );
        return { version, hash };
      }
      case "php": {
        const entries = (await transport.json("https://www.php.net/releases/index.php?json")) as Record<string, Php>;
        const { version, source } = newest(
          Object.entries(entries)
            .filter(([major, r]) => /^\d+$/.test(major) && r.version.startsWith(`${major}.`))
            .map(([, r]) => r),
        );
        return { version, hash: archive(source, `php-${version}.tar.bz2`) };
      }
      case "composer": {
        const data = (await transport.json("https://getcomposer.org/versions")) as { stable: { version: string }[] };
        const version = data.stable[0].version;
        if (!stable(version)) throw new Error("Invalid Composer stable version");
        const hash = await checksum(
          transport,
          `https://getcomposer.org/download/${version}/composer.phar.sha256sum`,
          "composer.phar",
        );
        return { version, hash };
      }
      default:
        throw new Error(`Unknown runtime: ${name}`);
    }
  };
}

export const runtimeRelease = createRuntimeRelease({ json, bytes });
