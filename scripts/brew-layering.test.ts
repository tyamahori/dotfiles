import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");

type NixPackages = { common: string[]; darwin: string[] };

// Homebrew build dependencies of the Brewfile (homebrew/brew.env).
const ALLOWED_BREW_BUILD_DEPS: Record<string, true> = {
  go: true,
  cmake: true,
};

// Nix attributes whose Homebrew counterpart has a different formula name or
// lives in Homebrew Cask (`cask:<token>`); other attributes use the same name.
const NIX_TO_BREW: Record<string, string | string[]> = {
  "nix:cli": [
    "ast-grep",
    "duckdb",
    "ffmpeg",
    "gawk",
    "harfbuzz",
    "poppler",
    "cask:dotnet-sdk",
    "cask:session-manager-plugin",
    "cask:gwscli",
  ],
  "nix:tools": ["gnu-sed", "coreutils", "diffutils", "ax", "nushell", "sentry", "cask:sonarqube-cli"],
  awscli2: "awscli",
  bashInteractive: "bash",
  "nix:git": "git",
  "nix:developer": [
    "ccusage",
    "cask:copilot-cli",
    "gh",
    "hunk",
    "jj",
    "uv",
    "pnpm",
    "delve",
    "pyright",
    "typescript",
    "zizmor",
    "gitleaks",
  ],
  "nix:runtimes": ["zsh", "fzf-tab", "go", "gopls", "php", "composer"],
  gnumake: "make",
  gnupg_25_experimental: "gnupg",
  "google-cloud-sdk": "cask:gcloud-cli",
  jdk27: "openjdk",
  libwebp: "webp",
  nss_latest: "nss",
  openssl_4_1: "openssl@4",
  "pinentry-curses": "pinentry",
  "nix:semgrep": "semgrep",
  "sonar-scanner-cli": "sonar-scanner",
  typos: "typos-cli",
  "yq-go": "yq",
};

function parseBrewEnv(text: string): { formulae: Set<string>; casks: Set<string> } {
  const vars = new Map<string, string>();
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq > 0) vars.set(line.slice(0, eq), line.slice(eq + 1));
  }
  const split = (key: string) => new Set((vars.get(key) ?? "").split(/\s+/).filter(Boolean));
  return { formulae: split("HOMEBREW_FORBIDDEN_FORMULAE"), casks: split("HOMEBREW_FORBIDDEN_CASKS") };
}

function parseBrewfile(text: string): { formulae: Set<string>; casks: Set<string> } {
  const formulae = new Set<string>();
  const casks = new Set<string>();
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const brewMatch = /^brew\s+"([^"]+)"/.exec(line);
    if (brewMatch) formulae.add(brewMatch[1].split("/").at(-1)!);
    const caskMatch = /^cask\s+"([^"]+)"/.exec(line);
    if (caskMatch) casks.add(caskMatch[1].split("/").at(-1)!);
  }
  return { formulae, casks };
}

test("Mac-only tools stay out of both Ubuntu profiles", () => {
  const packages: Record<string, string[]> = JSON.parse(readFileSync(resolve(root, "nix/packages.json"), "utf8"));
  const macOnly = ["mas", "terminal-notifier", "sleepwatcher", "pam-reattach"];
  for (const system of ["aarch64-linux", "x86_64-linux"]) {
    const ubuntu = [...packages.common, ...packages.linux, ...(packages[system] ?? [])];
    expect(ubuntu.filter((name) => macOnly.includes(name))).toEqual([]);
  }
});

test("Ubuntu desktop packages stay out of macOS Nix and Homebrew", () => {
  const packages: Record<string, string[]> = JSON.parse(readFileSync(resolve(root, "nix/packages.json"), "utf8"));
  const brew = parseBrewfile(readFileSync(resolve(root, "dotfiles/.Brewfile"), "utf8"));
  const mac = [
    ...packages.common,
    ...packages.darwin,
    ...(packages["aarch64-darwin"] ?? []),
    ...brew.formulae,
    ...brew.casks,
  ];
  const ubuntuOnly = ["ibus-mozc", "ibus-engines.mozc", "gnome-shell-extension-manager", "gnome-extension-manager"];
  expect(mac.filter((name) => ubuntuOnly.includes(name))).toEqual([]);
});

test("every macOS Nix package is forbidden in homebrew/brew.env unless explicitly allowed", () => {
  const packages = JSON.parse(readFileSync(resolve(root, "nix/packages.json"), "utf8")) as NixPackages;
  const forbidden = parseBrewEnv(readFileSync(resolve(root, "homebrew/brew.env"), "utf8"));
  const missing: string[] = [];

  const localModules = ["nix:git", "nix:runtimes", "nix:developer", "nix:cli", "nix:tools", "nix:semgrep"];
  for (const pkg of [...packages.common, ...packages.darwin, ...localModules]) {
    for (const target of [NIX_TO_BREW[pkg] ?? pkg].flat()) {
      if (Object.hasOwn(ALLOWED_BREW_BUILD_DEPS, target)) {
        expect(forbidden.formulae.has(target)).toBe(false);
        continue;
      }
      const cask = target.startsWith("cask:");
      const token = cask ? target.slice("cask:".length) : target;
      const list = cask ? forbidden.casks : forbidden.formulae;
      if (!list.has(token)) missing.push(`${pkg} -> ${target}`);
    }
  }
  expect(missing).toEqual([]);
});

test("nothing forbidden in homebrew/brew.env is declared in dotfiles/.Brewfile", () => {
  const forbidden = parseBrewEnv(readFileSync(resolve(root, "homebrew/brew.env"), "utf8"));
  const brewfile = parseBrewfile(readFileSync(resolve(root, "dotfiles/.Brewfile"), "utf8"));

  const conflictingFormulae = [...forbidden.formulae].filter((name) => brewfile.formulae.has(name));
  const conflictingCasks = [...forbidden.casks].filter((name) => brewfile.casks.has(name));
  expect({ conflictingFormulae, conflictingCasks }).toEqual({ conflictingFormulae: [], conflictingCasks: [] });
});
