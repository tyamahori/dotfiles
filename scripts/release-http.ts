import { AsyncLocalStorage } from "node:async_hooks";
import { spawnSync } from "node:child_process";

export type Platform = "darwin" | "linux";
export type Pin = { version: string; hash: string };

// Scope the credential to one update, never to the environment inherited by builds.
const githubToken = new AsyncLocalStorage<string>();

export function withGitHubAuth<T>(run: () => Promise<T>): Promise<T> {
  const result = spawnSync("gh", ["auth", "token", "--hostname", "github.com", "--no-refresh"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 5000,
    maxBuffer: 4096,
  });
  const token = result.status === 0 && !result.error ? result.stdout.trim() : "";
  if (token && !/^[\w.~+/-]+=*$/.test(token)) throw new Error("Invalid GitHub CLI credential");
  return githubToken.run(token, run);
}

// Only the flake updater reads this setting, via stdin rather than argv or the environment.
export function nixpkgsAuthConfig() {
  const token = githubToken.getStore();
  return token ? `extra-access-tokens = github.com/NixOS/nixpkgs=${token}\n` : undefined;
}

function releaseTarget(url: string) {
  const target = new URL(url);
  if (target.protocol !== "https:" || target.username || target.password)
    throw new Error("Expected HTTPS without credentials");
  const github =
    target.origin === "https://api.github.com" &&
    /^\/repos\/[\w.-]+\/[\w.-]+\/releases(?:\/latest)?$/.test(target.pathname);
  return { href: target.href, github };
}

function rateLimit(headers: Headers) {
  const details = [];
  for (const key of ["x-ratelimit-remaining", "x-ratelimit-reset", "retry-after"]) {
    const value = headers.get(key);
    if (value && /^\d{1,12}$/.test(value)) details.push(`${key}=${value}`);
  }
  return details.length ? ` (${details.join(", ")})` : "";
}

export async function bytes(url: string, limit: number): Promise<Uint8Array> {
  const { href, github } = releaseTarget(url);
  const token = github && githubToken.getStore();
  const response = await fetch(href, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok || !response.body) {
    const detail = github ? rateLimit(response.headers) : "";
    throw new Error(`${url}: HTTP ${response.status}${detail}`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error(`Oversized response: ${url}`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export async function json<T>(url: string): Promise<T> {
  return JSON.parse(new TextDecoder().decode(await bytes(url, 8 * 1024 * 1024)));
}

export function sri(hex: string): string {
  if (typeof hex !== "string" || !/^(?:[a-f\d]{64}){1,2}$/i.test(hex)) throw new Error("Invalid release digest");
  return `sha${hex.length * 4}-${Buffer.from(hex, "hex").toString("base64")}`;
}

export function stable(value: unknown): value is string {
  return typeof value === "string" && /^\d{1,10}(?:\.\d{1,10}){1,3}$/.test(value);
}

export const versions = new Intl.Collator("en", { numeric: true });
