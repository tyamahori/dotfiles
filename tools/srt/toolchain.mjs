import { copyFileSync, existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const dotfiles = resolve(import.meta.dirname, "../..");
const user = realpathSync(homedir());

function profileBin() {
  const profile = realpathSync(join(user, ".local/state/nix/profiles/dotfiles/bin"));
  if (!profile.startsWith("/nix/store/") || !existsSync(join(profile, "git"))) throw new Error("Nix Git required");
  return profile;
}

function clientBinary(client) {
  const installs = {
    claude: ".local/share/claude/versions",
    codex: ".codex/packages/standalone/releases",
    grok: ".grok/downloads",
  };
  const file = realpathSync(join(user, ".local/bin", client));
  if (!file.startsWith(`${join(user, installs[client])}/`)) throw new Error(`unexpected install path for ${client}`);
  return file;
}

function remoteTools(bin, profile) {
  copyFileSync(join(import.meta.dirname, "remote-client.mjs"), join(bin, "remote-client.mjs"));
  copyFileSync(join(import.meta.dirname, "vm-source.mjs"), join(bin, "vm-source.mjs"));
  const client = 'exec "$(dirname "$0")/node" "$(dirname "$0")/remote-client.mjs"';
  const git = `#!/bin/sh
case "$1" in
  fetch|pull|push) ${client} git "$@" ;;
  *) exec "${profile}/git" "$@" ;;
esac
`;
  writeFileSync(join(bin, "git"), git, { mode: 0o755, flag: "wx" });
  writeFileSync(join(bin, "gh"), `#!/bin/sh\n${client} gh "$@"\n`, { mode: 0o755, flag: "wx" });
  writeFileSync(join(bin, "srt-read"), `#!/bin/sh\n${client} web "$@"\n`, { mode: 0o755, flag: "wx" });
  writeFileSync(join(bin, "docker"), `#!/bin/sh\n${client} docker "$@"\n`, { mode: 0o755, flag: "wx" });
  writeFileSync(join(bin, "srt-browser"), `#!/bin/sh\n${client} browser "$@"\n`, { mode: 0o755, flag: "wx" });
}

// Never expose a host bin directory, dotfiles checkout or package manager home wholesale.
export function toolchain(root, client) {
  const profile = profileBin();
  const bin = join(root, "bin");
  mkdirSync(bin);
  const paths = new Set([bin]);
  function expose(path) {
    if (realpathSync(path) !== path) throw new Error(`unexpected link in tool path: ${path}`);
    paths.add(path);
  }
  function link(name, source, library = source) {
    if (!existsSync(source)) return;
    const file = realpathSync(source);
    if (file !== library && !file.startsWith(`${library}/`)) throw new Error(`unexpected install path for ${name}`);
    expose(library);
    symlinkSync(file, join(bin, name));
  }
  function packages(dir, library, names) {
    for (const name of names) link(name, join(user, dir, name), library);
  }
  link("node", process.execPath);
  remoteTools(bin, profile);
  for (const name of ["bun", "bunx"]) link(name, join(user, ".bun/bin/bun"));
  packages(".npm-global/bin", join(user, ".npm-global/lib/node_modules/npm"), ["npm", "npx"]);
  packages(".npm-global/bin", join(user, ".npm-global/lib/node_modules/intelephense"), ["intelephense"]);
  packages(".bun/bin", join(user, ".bun/install/global/node_modules"), ["ctx7", "gemini", "opensrc", "pi", "portless"]);
  packages(".local/bin", join(user, ".local/share/typescript-language-server/node_modules"), [
    "typescript-language-server",
  ]);
  packages(".local/bin", join(user, ".local/share/uv/python"), ["python", "python3"]);
  packages(".local/bin", join(user, ".local/share/uv/tools/debugpy"), ["debugpy", "debugpy-adapter"]);
  packages(".local/bin", join(dotfiles, "tools/playwright/node_modules"), ["playwright-cli", "playwright-mcp"]);
  for (const name of ["git-wt", "runn"]) link(name, join(user, "go/bin", name));
  for (const name of ["plannotator", "terminal-browser", "tode"]) link(name, join(user, ".local/bin", name));
  // Bun enumerates the entry point's parent. Stage just the checker instead of granting scripts/.
  copyFileSync(join(dotfiles, "scripts/ts-js-check"), join(bin, "ts-js-check"));
  copyFileSync(join(dotfiles, "scripts/ts-js-check.ts"), join(bin, "ts-js-check.ts"));
  copyFileSync(join(dotfiles, ".oxlintrc.json"), join(root, ".oxlintrc.json"));
  expose(join(root, ".oxlintrc.json"));
  link("php-check", join(dotfiles, "scripts/php-check"));
  expose(join(dotfiles, "tools/php"));
  if (client === "codex") expose(join(dotfiles, "codex/config.toml"));
  if (client !== "omp" && client !== "antigravity") {
    link(client, clientBinary(client));
  }
  return {
    git: join(profile, "git"),
    path: `${bin}:${profile}:/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin`,
    read: Array.from(paths, (path) => ({ path, literal: true })),
  };
}
