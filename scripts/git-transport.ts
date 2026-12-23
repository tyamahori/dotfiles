import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { Pin } from "./release-http";

const remote = "https://github.com/git/git.git";

function library(trace: string, name: string, expected: string) {
  const paths = new Set<string>();
  // macOS also loads system libraries for CoreServices. Check the Nix transport.
  for (const [, root, lib] of trace.matchAll(/(\/nix\/store\/[^/\s]+)\/lib\/lib(curl|crypto|ssl)\./g)) {
    if (lib === name) paths.add(root);
  }
  const [path] = paths;
  if (paths.size !== 1 || !path.endsWith(`-${expected}`)) {
    throw new Error(`Expected lib${name} from ${expected}, loaded: ${[...paths].join(", ")}`);
  }
  return path;
}

export function verifyGitTransport(output: string, curlBin: string, pins: Record<string, Pin>, home: string) {
  const env = {
    HOME: home,
    PATH: `${output}/bin:/usr/bin:/bin`,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
  };
  const loader = process.platform === "darwin" ? { DYLD_PRINT_LIBRARIES: "1" } : { LD_TRACE_LOADED_OBJECTS: "1" };
  const probe = Bun.spawnSync([join(output, "libexec/git-core/git-remote-https"), "origin", remote], {
    cwd: home,
    env: { ...env, ...loader },
    // A blank command ends the remote-helper protocol successfully; EOF signals failure.
    stdin: Buffer.from("\n"),
    timeout: 30_000,
  });
  if (!probe.success) throw new Error(`Cannot inspect Git transport: ${probe.stderr}`);
  const trace = `${probe.stderr}\n${probe.stdout}`;
  const curl = library(trace, "curl", `curl-${pins.curl.version}`);
  const openssl = `openssl-${pins.openssl.version}`;
  if (library(trace, "ssl", openssl) !== library(trace, "crypto", openssl)) throw new Error("Mixed OpenSSL builds");
  const refs = execFileSync("nix-store", ["--query", "--references", curlBin, curl], { encoding: "utf8" }).split("\n");
  if (!refs.includes(curl)) throw new Error("curl and Git load different libcurl builds");
  const versions = execFileSync(join(curlBin, "bin/curl"), ["--version"], {
    cwd: home,
    env,
    encoding: "utf8",
    timeout: 30_000,
  }).split(/\s+/);
  if (!versions.includes(`libcurl/${pins.curl.version}`) || !versions.includes(`OpenSSL/${pins.openssl.version}`))
    throw new Error(`Unexpected libcurl or OpenSSL version: ${versions.slice(0, 6).join(" ")}`);
  const bundle = `-cacert-${pins.cacert.version.replaceAll(".", "-")}.pem`;
  if (!refs.some((path) => path.endsWith(bundle))) throw new Error(`Missing CA bundle ${bundle}`);
  execFileSync(join(output, "bin/git"), ["ls-remote", "--exit-code", remote, "HEAD"], {
    cwd: home,
    env,
    timeout: 30_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
}
