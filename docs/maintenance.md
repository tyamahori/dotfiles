# Maintenance and project checks

## Syncing and pulling dotfiles

`./scripts/sync` never runs `git add`: stage exactly the files you want synced
first. It refuses to run while `docs/ops` has staged changes (unstage the
journal entries first) or while the index has unmerged paths, and it only
fast-forwards — a diverged or conflicting pull stops before commit/push so it
never rebases, stashes, or force-resolves on your behalf. Unstaged and
untracked changes are left exactly as they were.

`scripts/link` installs `update-my-dotfiles` in `~/.local/bin`. On a machine
that has not linked it yet, run `~/dotfiles/scripts/update-my-dotfiles` once.
The command fast-forwards the checkout's current branch from its configured
upstream, then runs the existing `omp-apply` workflow. A failed pull stops
before application; local edits are not stashed, committed, or pushed.
Diverged history or conflicting local edits require manual resolution.
Application failures leave the fetched changes in place; fix the error and
rerun the command. Open a new shell or agent session to load updated settings.
This command does not schedule updates or upgrade installed tools.

## `update-tools` execution order

`update-tools` (`scripts/update-tools`, linked into `~/.local/bin` by
`scripts/link`) updates machine-global tools in one pass.
After `./scripts/ubuntu-desktop` setup, running `update-tools` in an Ubuntu
GNOME terminal also updates the desktop apps in [Ubuntu GNOME desktop setup](ubuntu-desktop.md). Both update modes
automatically confirm APT and Flatpak updates. APT stops if an update would
remove packages. Initial setup still asks for confirmation, and sudo may
still ask for your password.
Close running Snap apps first. Headless sessions,
devvm and non-interactive runs skip the privileged desktop step. They still
update a previously installed user-local Sheprd without sudo.
Use `update-tools --ubuntu-desktop` to run only the desktop updates and
checks, without publishing Nix changes.

On Ubuntu, plain `update-tools` also upgrades installed Docker CE packages,
containerd, Buildx and Compose through apt, including on headless hosts.
It checks the local system daemon regardless of your Docker context. If
containers are running or the check fails, it defers Docker and prints a
notice. Rerun after stopping the containers or restoring daemon access.
Non-interactive runs defer Docker if sudo needs a password. Avoid starting
containers during the upgrade: apt may restart Docker.

1. Homebrew formulae and casks (`--greedy`) with install cleanup deferred, or
   `omp update` and a verified native update for `ax` on Linux.
2. If Nix is installed but the `dotfiles` profile is missing, `update-tools`
   runs `scripts/nix-setup` first. The new tools are available to the rest of
   the update. Open a new shell afterwards to pick them up.
   On Linux, `scripts/claude-linux` checks the [Anthropic signing fingerprint](https://code.claude.com/docs/en/setup#binary-integrity-and-code-signing),
   manifest signature and binary SHA-256 before activating a release. The Linux
   launcher disables self-updates. Use `update-tools` or `~/dotfiles/scripts/claude-linux`
   instead of `claude update`; neither Claude Code step needs `sudo`.
   On Ubuntu, setup and `update-tools` install missing `agy`, `grok` and
   `kiro-cli` from checksum-pinned releases. They leave existing installs alone.
   `update-tools` sets the global Node.js runtime to the latest stable release with pnpm.
   `scripts/update-toolchains` updates npm and npx, uv-managed Python
   patch releases, .NET global tools, and existing Go installs of `git-wt`
   and `runn`. It only replaces Go binaries with a matching package path
   and an embedded module checksum, leaving local builds alone.
   `scripts/nix-releases.ts` stages upstream pins and nixpkgs updates, builds
   and checks the candidate, then switches the dedicated profile. A failed
   group keeps its pins; verified groups can still update locally. The command
   reports failure and skips publication. A failed profile switch restores the
   exact generation in use before the update.
3. `scripts/agent-tools`: installs newly declared agent tooling and, in an
   interactive terminal, updates herdr plugins after herdr's own preview.
   On macOS it refreshes the [Google Workspace CLI skill](https://developers.google.com/workspace/guides/workspace-cli#update)
   in `~/.agents/skills/gwscli` from the Nix binary, replacing local edits.
   Claude Code, VS Code's Copilot harness, and JetBrains AI Assistant use links
   to that same directory when installed. Existing local skills take precedence.
   `scripts/cli-setup` then updates the upstream CLIs on macOS before their plugins.
   It runs up to four installers at once, keeping the Bun installs together
   and updating Cursor before Grok so Grok doesn't take the `cursor-agent` name.
   On both platforms it then checks [Blood](../README.md#blood) against ctxdu and
   installs or updates the standalone Blood CLIs under their own names.
4. AI plugins and skills: Claude Code marketplaces and every user-scope plugin
   (`claude plugin update`, which shows a changed install command for
   confirmation), Codex marketplaces, OMP marketplace plugins
   (`omp plugin upgrade`; exact pins from `omp/plugins.txt` stay), and
   global skills (`npx -y skills@latest update -g -y`).
   While Claude Code has the terminal, Codex, OMP and the read-only
   `skill-sync --check` for vendored skills run in the background.
   Global skills wait for all of them.
5. The Plannotator CLI, when its version is behind the latest GitHub release,
   through its installer with `--verify-attestation`, and OpenHack through
   `openhack update`.
6. Three updates run in parallel: `bun upgrade` followed by `scripts/pi-setup`
   (Pi CLI), `scripts/python` followed by `uv tool upgrade --all`, and
   `npm update -g`. `omp-apply` waits for all three.
7. Hook state older than a week in `~/.cache` (`agent-japanese-prose`,
   `agent-fail-fast`), the herdr skill, `skill-catalog`, and `tool-release-review`.
8. On macOS, in an interactive terminal outside Herdr and Sheprd,
   `tool-restart --apply`; then `brew cleanup --prune=all` (old kegs and the
   whole download cache) unless `tool-restart --cleanup-check` still finds a
   running tool on an old or unidentifiable executable. Inside Herdr or
   Sheprd, when a restart is pending it opens a Terminal.app window running
   `tool-restart --apply` (`scripts/tool-restart-apply.command`) for you to
   confirm, and that window runs `brew cleanup --prune=all` once nothing waits
   any more. A failed brew upgrade leaves cleanup to the next `update-tools`.
9. Reports any AI CLI (claude, codex, omp, pi, herdr, grok, cursor-agent,
   kiro-cli, copilot, plannotator, openhack, and others) that has a second, different
   copy on PATH: the first one runs and the updated one never does. Remove
   the copy the owning layer does not manage.
10. On a Mac with OrbStack, [apply published pins and update OMP and Claude Code in running VMs](orbstack-vm.md#updating-vm-tools).
    A failed Mac update or skipped Nix publication check reports the targets
    without updating them.

Background output is grouped by step and printed once the group finishes.
`cli-setup` and `update-tools` each print elapsed seconds per step and a
wall-clock total. Parallel steps overlap, so their times don't add up to the
total. Ctrl+C stops the running update groups.

A failed step does not stop the later ones; the command exits with the first
failure's status in the order above, regardless of which job finished first,
or 1 when only a PATH shadow was found. When `update-tools`
runs `tool-restart --apply` directly, a deferred or declined restart (exit 3)
does not count as a failure. Other nonzero statuses do.

## Project checks

- **TypeScript and JavaScript lint** — run `ts-js-check` at a trusted project
  root for all sources, `ts-js-check --changed` for working copies of staged,
  unstaged and non-ignored untracked files, or `ts-js-check --staged` for the
  Git index (including staged configs, with the installed `node_modules`).
  Both checks must pass. The CLI runs the project's ESLint, Biome lint and
  Oxlint first, using the nearest config for each tool and preferring local
  binaries. From a workspace package it selects only files under the current
  directory but looks up configs and dependencies as far as the Git root.
  Then it runs Oxlint with this dotfiles' `.oxlintrc.json` even
  when the project permits the same code. Edit that file to change the
  shared rules. Global warnings fail too. Without project configs only the
  shared check runs. The CLI checks whole files, skips symlinks, dependencies
  and build output, and never asks a linter to fix files.
  Run `ts-js-check --changed` after coding and `ts-js-check --staged`
  on the exact candidate before committing. For selective commits, use a
  matching temporary `GIT_INDEX_FILE` without changing the user's staging.
  Inspect findings, fix in-scope issues yourself and rerun the same check.
  Ask before changing intended behavior or resolving conflicting rules.
  Run custom package scripts and type checks separately. Configs and local
  binaries run as your user. `scripts/link` installs the command; it needs
  Bun and Oxlint on `PATH` and the linters configured by the project.
  Run `bun test scripts/ts-js-check.test.ts` after changes.
- **PHP checks** — run `php-check` from a trusted project root, or select
  checks (e.g. `php-check phpstan mago`). Use `php-check --changed` for the
  working copies of staged, unstaged and non-ignored untracked PHP files, or
  `php-check --staged` for an index snapshot with the installed `vendor/`.
  Run `--changed` after implementation and `--staged` just before
  committing PHP. For selective commits, check
  the proposed contents with a matching temporary `GIT_INDEX_FILE` without
  changing the user's staging. Keep project checks not covered by `php-check`.
  Both CLI modes accept check names, e.g. `php-check --changed phpstan ecs`.
  They check whole files, including existing findings, and skip deleted files,
  symlinks, Blade templates and dependency/build directories. An empty
  selection succeeds without running any check. Run the full command before
  a PR to catch issues in unchanged callers. For each check, a standalone
  Composer check script wins, then project configuration at the root,
  `libConfig/`, `config/` or `tools/<tool>/`. Psalm can replace PHPStan;
  Pint, PHP-CS-Fixer or PHPCS can replace ECS. For custom wrappers or other
  locations, use the project's command directly. Scoped checks forward
  paths to simple Composer checks; scripts with fixed targets or unsupported
  arguments fail explicitly instead of running a wider check. If that happens,
  run the remaining checks by name with the same scope flag and report the
  skipped check. Don't silently widen scope or auto-fix. Project scripts and
  configuration run as your user.
  Missing checks use `tools/php/`: PHPStan at max with bleeding edge, strict
  and deprecation rules, Mago lint, ECS and Rector in dry-run mode. Laravel
  apps with `laravel/framework` and `bootstrap/app.php` also get Larastan
  on the PHPStan fallback. For targets below PHP 8.0 the CLI and hooks warn
  and skip only the shared Mago check. Project Mago commands are unchanged.
  `scripts/nix-setup` installs the locked Composer
  dependencies, `scripts/link` links the CLI and `update-tools` updates the
  locks. Run `bun test tools/php/php-check.test.ts` after updates.
