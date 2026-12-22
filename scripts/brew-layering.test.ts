import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");

type DevboxPackageSpec = string | { platforms?: string[]; excluded_platforms?: string[] };
type DevboxConfig = { packages: Record<string, DevboxPackageSpec> };

// Build/runtime dependencies that Homebrew formulae in dotfiles/.Brewfile may
// pull in; documented in homebrew/brew.env.
const ALLOWED_BREW_BUILD_DEPS = new Set(["go", "cmake", "nodejs", "harfbuzz"]);

// Devbox keys whose Homebrew counterpart has a different formula name or lives
// in Homebrew Cask (`cask:<token>`). Any new macOS-applicable devbox package not
// listed here defaults to a formula with the same name.
const DEVBOX_TO_BREW: Record<string, string | string[]> = {
  "path:./cli#cli": [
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
  "path:./mac-tools#tools": ["gnu-sed", "coreutils", "ax", "sentry", "cask:sonarqube-cli"],
  "zsh-fzf-tab": "fzf-tab",
  awscli2: "awscli",
  "path:./developer#developer": [
    "ccusage",
    "cask:copilot-cli",
    "gh",
    "hunk",
    "jj",
    "uv",
    "pnpm",
    "delve",
    "pyright",
    "zizmor",
    "gitleaks",
  ],
  "path:./runtimes#runtimes": ["go", "gopls", "nodejs", "php", "composer"],
  "github:NixOS/nixpkgs/nixpkgs-unstable#typescript": "typescript",
  gnumake: "make",
  "google-cloud-sdk": "cask:gcloud-cli",
  "path:./semgrep#semgrep": "semgrep",
  typos: "typos-cli",
  "yq-go": "yq",
};

function appliesOnMacos(spec: DevboxPackageSpec): boolean {
  if (typeof spec === "string") return true;
  if (spec.excluded_platforms?.includes("aarch64-darwin")) return false;
  if (spec.platforms && !spec.platforms.includes("aarch64-darwin")) return false;
  return true;
}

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

test("every macOS-applicable devbox package is forbidden in homebrew/brew.env unless explicitly allowed", () => {
  const devbox = JSON.parse(readFileSync(resolve(root, "devbox/devbox.json"), "utf8")) as DevboxConfig;
  const forbidden = parseBrewEnv(readFileSync(resolve(root, "homebrew/brew.env"), "utf8"));
  const missing: string[] = [];

  for (const [pkg, spec] of Object.entries(devbox.packages)) {
    if (!appliesOnMacos(spec)) continue;
    const key = pkg.replace(/-v\d+#/, "#");
    for (const target of [DEVBOX_TO_BREW[key] ?? pkg].flat()) {
      if (ALLOWED_BREW_BUILD_DEPS.has(target)) continue;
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
