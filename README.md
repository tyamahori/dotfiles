# dotfiles

tyamahori's setup for Apple Silicon Macs and Ubuntu machines (amd64 or arm64).
Both use `./scripts/setup`. OrbStack is optional; see [OrbStack VM](#orbstack-vm-ubuntu-2404).

[スキル早見表](docs/skills.md) — 何を入れているか、どんな依頼で自動的に選ばれるか、どれを名前で呼ぶか。

## Setup

Run as your normal user, not with `sudo`. Back up any existing dotfiles first:
`scripts/link` replaces files such as `~/.gitconfig` and `~/.zshrc` with symlinks.

On a fresh Mac, run `xcode-select --install` before cloning; the clone needs
the Command Line Tools' `git`. The Brewfile's `mas` entries are commented out;
uncomment them after signing in to the App Store to install those apps.

On Ubuntu (24.04 or 26.04 with systemd), use an account with sudo access.
Setup installs Docker CE and adds you to the `docker` group, which grants
root-equivalent access. If Git is missing, run this before cloning:

```bash
sudo apt-get update
sudo apt-get install -y git ca-certificates
```

On either OS:

```bash
git clone https://github.com/tyamahori/dotfiles.git ~/project/dotfiles
cd ~/project/dotfiles
./scripts/setup
```

On Ubuntu, run `exec /usr/bin/zsh -l` to use the environment immediately.
To make it permanent, run `chsh -s /usr/bin/zsh` and log out and back in.
A new login also picks up Docker group membership. Setup does not change
your login shell on a standalone machine.

On both systems, interactive system Zsh switches to the Nix Zsh that matches
the fzf-tab module when it loads `.zshenv` directly. If a terminal integration
such as Ghostty sources `.zshenv` itself, the switch is skipped. Ubuntu's
system Zsh uses fzf-tab's shell implementation instead of loading the
native module linked against Nix glibc.

`scripts/setup` runs the following in order:

1. `scripts/init` — install Homebrew (macOS) or missing base packages with apt (Ubuntu), then Nix
2. `scripts/nix-setup` — build `nix#default` into `~/.local/state/nix/profiles/dotfiles`, install Bun from its official distribution, and install lockfile-pinned dependencies for scripts and local hooks. `scripts/setup` then uses pnpm to install Node.js and sets up npm and npx in `~/.npm-global`
3. `scripts/apps` — macOS: install the repository Brewfile; Linux: install Claude Code from Anthropic's signed native release manifest (latest channel), Docker CE from Docker's signed apt repository (asks for sudo and adds you to the `docker` group), Codex with npm, Antigravity CLI (`agy`), Grok CLI (`grok`) and Kiro CLI (`kiro-cli`) from checksum-pinned Linux releases, OMP with its upstream installer, and `ax` from its upstream release binary. It stops if the Docker snap is installed: remove it first with `sudo snap remove --purge docker` (this deletes the snap's images and volumes), because its AppArmor profile can block dockerd's DNS lookups so every pull fails
4. `scripts/cli-setup` installs the [upstream CLIs](#package-layering) on macOS. On both platforms, `scripts/blood-tools-setup` installs standalone Blood tools, [`scripts/blood-setup`](#blood) installs the compiler and builds ctxdu, and `scripts/pi-setup` installs Pi with Bun
5. `scripts/python` — install the latest CPython via `uv`, register it as the global `python` / `python3`, and install or upgrade the debugpy and Strix CLI tools
6. `scripts/link` — local placement only: create the stable `~/dotfiles` alias, symlink dotfiles, shared instructions, runtime adapters, and OMP configuration, set this repo's `core.hooksPath`, and load launchd jobs (macOS). It also writes files derived from what is installed: the herdr skill and agent-state hook scripts (from the `herdr` binary), and the Codex `skills.config` entries; on Linux it removes the Ghostty GL wrapper and desktop entry that older links generated. It never touches the network, so it is safe to rerun after any pull
7. `scripts/agent-tools` — refresh the bundled [Sentry CLI](#sentry-cli-macos) and Google Workspace CLI skills on macOS and install missing Playwright tooling, Plannotator, OpenHack, the `global_skills` set, and the Codex ponytail plugin
8. `scripts/omp-plugins` — install the declared OMP plugin set (`omp plugin install`)

When `sheprd` is on `PATH`, `scripts/link` sets Caffeine to keep the system
awake while allowing the display to sleep and lock. It does not turn Caffeine
on or off. If it was already on, toggle it off and back on to use the new scope.

Spotlight indexing is no longer disabled by setup; run `scripts/disable-spotlight`
to opt in (undo with `sudo mdutil -a -i on`).
`scripts/touchid-sudo` (also opt-in) lets sudo accept Touch ID, including inside
tmux/herdr; undo with `sudo rm /etc/pam.d/sudo_local`.

On an **Ubuntu 26.04 amd64 GNOME workstation**, run `./scripts/ubuntu-desktop`
after setup. Neither setup nor devvm installs these desktop packages. This
command uses sudo to refresh apt and install or update only the listed apps
and their dependencies. It checks the [Google](https://www.google.com/linuxrepositories/),
[1Password](https://support.1password.com/install-linux/) and
[Anthropic](https://code.claude.com/docs/en/desktop-linux) signing keys and
can re-enable the standard disabled `1password.sources`. It stops for a custom
repository definition instead of replacing it.

| Owner | Desktop applications | Updates |
| --- | --- | --- |
| Vendor apt | Chrome stable, 1Password, Claude Desktop | `update-tools` |
| Ubuntu archive | Ghostty, IBus Mozc, GNOME Extension Manager, Sushi (Space to preview in Files) | `update-tools` |
| [Sheprd releases](https://github.com/sheprd-labs/sheprd/releases) | Sheprd GUI in `~/.local/opt/sheprd` | `update-tools` |
| Snap | Firefox, Chromium, Discord (Snapcrafters) | `update-tools` and snapd automatic refresh |
| Flatpak | Installed user and system apps and runtimes | `update-tools` |
| Optional Mac layout | Existing Vicinae and WhiteSur Nix profile | `update-tools` |

Launch `claude-desktop`, sign in and select **Code**. The `claude` CLI is
installed separately. If you opted out of Anthropic's apt repository, review
`/etc/default/claude-desktop` before setup. Setup stops rather than overriding
an existing configuration when adding the repository.

Sheprd uses the stable Ubuntu package without installing it system-wide.
Desktop setup installs its runtime libraries and clipboard tools through apt.
Run `./scripts/sheprd-linux` to install or update just the GUI if those
dependencies are present. It checks the release SHA-256 before switching
versions. Reopen Sheprd after an update; existing Herdr sessions keep running.

Run `./scripts/ubuntu-desktop check` without sudo to check sources, keys and
installed apps, and report overlapping Nix and Flatpak copies. It does not
uninstall anything. Keep an existing Home Manager profile intact when it also
provides IDEs or other apps. Review browser profiles before removing a second
copy. The desktop installer does not change the default browser or input method.

On Ubuntu GNOME Wayland, choose **one** desktop profile. `./scripts/gnome`
applies the original Cica, IBus Mozc and Workspace Matrix preferences.
For the Mac layout, run these as the desktop user instead:

```sh
./scripts/ubuntu-desktop mac  # install/update Vicinae and WhiteSur in a separate Nix profile
./scripts/gnome mac           # save the original settings and apply the layout
```

The Mac layout puts the Dock at the bottom, moves window buttons to the left
and uses a single row of workspaces. Swipe up with three fingers for the
overview or sideways to change workspaces. Use Alt+Space for Vicinae,
Alt+Tab for apps, Super+Tab for windows, Alt+F3 for the window menu and
Super+Left/Right/Up to tile or maximize. Editing and terminal Ctrl shortcuts
stay unchanged. If Fcitx5 is already running when you apply the layout, it
keeps Ctrl+Space. Otherwise GNOME uses it to switch input sources.
The profile does not install a keyboard remapper,
switch input frameworks or enable clipboard monitoring.

Reapply with `./scripts/gnome mac`. `./scripts/gnome restore` stops the
managed launcher and restores the affected preferences from the first run
(`~/.local/state/ubuntu-mac/`). It keeps installed packages, launcher data
and unrelated extensions and shortcuts. Restore before moving this checkout.
Neither profile runs during setup or in headless guests.

Versions: Nix packages are pinned by `nix/flake.lock` and the modules'
JSON files. npm OMP plugins are pinned
in `omp/plugins.txt`. `scripts/omp-plugins` reinstalls the declared version
on drift, so it can downgrade. Blood pins the initial install only.
Everything else setup installs
(Homebrew formulae and casks, native Claude Code, Codex (npm) on Linux, OMP marketplace plugins, OMP and other
upstream installers, `skills@latest`) tracks latest by design, so a rerun
months apart can produce newer tools than the last machine. Pin one only after
a release breaks it, and record why next to the pin.

The repository can be cloned anywhere. `scripts/link` maintains
`~/dotfiles` as the stable path used by hooks and shared skills.

For a full Mac migration — including the manual steps `scripts/setup`
does not cover (sign-ins, 1Password SSH agent, launchd choices, machine-local
state) — follow [`docs/new-machine.md`](docs/new-machine.md).

`scripts/link` also enables this repository's local hooks. The pre-commit guard
blocks staged UUIDs, dollar-denominated measurements, and absolute `$HOME/`
paths. Add machine-specific project or customer names to the gitignored
`git/sensitive-patterns.local`, one literal string per line. Intentional public
content can bypass the guard with `git commit --no-verify`. The same hook
checks staged TS/JS against `biome.json` (Biome formatter, installed via
Nix) and prints the `biome format --write` command for the files to fix.
Pass Biome file paths only, never `.` or a directory: it follows symlinks out
of the repository (scratch links into `$HOME`) and rewrites what it finds there.
The post-merge hook
runs `scripts/link` when a pull changes a managed placement (the path list is
in `git/hooks/post-merge`), refreshes root Bun dependencies without lifecycle
scripts when `package.json` or `bun.lock` changes, reruns
`scripts/agent-tools` when it changes, and says when running OMP sessions need
a restart or Codex needs the changed `codex/hooks.json` trusted in `/hooks`.

`.gitconfig` also standardizes `main` as the initial branch, readable non-ASCII
paths, histogram/moved-line diffs, stale remote pruning, fast-forward-only
pulls, and first-push upstream setup. It defines the `jq-sort-keys` clean
filter, which this repository's `.gitattributes` applies to the Claude, Codex,
and OMP JSON configuration: Git stores `jq --sort-keys` output, so a tool that
rewrites one of those files in its own key order leaves no diff.

### Interactive CLI tools

`scripts/nix-setup` installs these tools; open a new Zsh session or run `reload`
after installation to enable the shell integrations.

| Tool | Everyday use |
| --- | --- |
| `fzf` | `Ctrl-R` searches history, `Ctrl-T` selects files (listed by `fd`, previewed by `bat`), and `Alt-C` selects a directory (listed by `fd`). |
| `zoxide` | Replaces `cd`: real paths work as before, and `cd <name>` jumps to a previously visited directory; `cdi <name>` selects one with fzf. |
| `bat` | `bat <file>` displays highlighted source with line numbers and automatic paging; it is also the `man` pager. |
| `xh` | `xh GET <url>` or `xh POST <url> name=value count:=2` sends HTTP requests. |
| `starship` | Shows Git working state and command feedback in the Zsh prompt; configured in [`starship/starship.toml`](starship/starship.toml). |

`cd` is the only standard command replaced (by zoxide); `cat`, `ls`, `curl`, and
`jq` are not aliased.
In interactive Zsh, `nix-curl --version` runs the curl pinned for Git with
its Mozilla CA bundle. Plain `curl` still uses the OS version.
Use `bat` for human-readable output, not as a required step in scripts or agent
pipelines. `xh` replaces HTTPie, not the OS curl or ax web-reading workflow.
Before using xh with corporate endpoints, verify its certificate/proxy behavior
in that environment.

#### Searchable Tab completion

Nix supplies `fzf-tab` and `fzf` on both macOS and Linux.
Run `reload` after installation, or open a new Zsh pane.

Press `Tab` after a command, option prefix, or path to open the completion
menu, then type to filter candidates. `Enter` inserts the selected candidate;
check the resulting command before pressing `Enter` again to execute it.
`Esc` cancels selection. No previews or popup windows are enabled.

History suggestions and `Ctrl-R` / `Ctrl-T` / `Alt-C` remain available.
fzf-tab selects candidates provided by Zsh; missing command-specific
candidates require that CLI's completion definitions, not a Starship setting.
Shells without the plugin retain the normal Zsh completion menu.

Kiro's optional graphical autocomplete uses its existing shell integration;
keep the Kiro pre block first and the post block last in `.zshrc`, after
prompt initialization. It is separate from fzf-tab and history suggestions.
Inside Herdr panes, `.zshenv` sets `Q_TERM_DISABLED=1` so the Kiro terminal
wrapper does not start: it would become the pane's foreground process
(`zsh (kiro-cli-term)`), and `herdr agent start` rejects such a pane as
not an available shell (`agent_pane_busy`). The graphical dropdown is
therefore unavailable in Herdr panes.
If `kiro-cli doctor --all` reports an outdated terminal integration or a
failed Qterm socket connection, try `Q_NEW_SESSION=1 zsh -il` in a spare
terminal pane and rerun the diagnostic there. This starts a nested shell;
use `exit` to return. `reload` alone does not replace the Kiro terminal
wrapper. Verify the graphical dropdown in the visible terminal as well;
a passing socket check does not prove that it is displayed correctly.
Ghostty also has an unresolved
[popup-positioning report](https://github.com/kirodotdev/Kiro/issues/4635);
successful shell integration does not rule out this separate issue.
To use fzf-tab without Kiro's graphical dropdown, run
`kiro-cli settings autocomplete.disable true`; this leaves Tab completion
and history suggestions intact.
If an existing dropdown remains visible, run `kiro-cli quit` to close the
Kiro desktop app without closing the terminal.

#### Zsh prompt

Run `./scripts/nix-setup` and `./scripts/link`, then `reload` in existing shells
or open a new pane. `scripts/link` links `starship/starship.toml` to
`~/.config/starship.toml`. The Git and status segments use plain-text symbols;
quota labels pair icons with names. Linux and Antigravity's built-in terminal
use standard characters instead of relying on Nerd Font glyphs.

The prompt shows three parts:

1. Directory (repository name in bold), branch, and Git state: `+N` staged,
   `!N` modified, `?N` untracked, `-N` deleted, `rN` renamed, plus
   `conflict:N`, `stash:N`, `ahead:N`, and `behind:N` when applicable.
   Merge/rebase state and detached commit IDs are also shown. After that,
   `direnv:not allowed` / `direnv:denied` appears only when the directory's
   `.envrc` needs `direnv allow`, and `task` marks a directory with a
   `Taskfile.yml`. In OrbStack VMs, a dim `@hostname` follows these details.
   Root shells keep the full `user@hostname` prefix.
2. Remaining quota (`left:`) for Claude (P: personal, T: team), Codex, Grok and
   Google AI. Claude's `F`/`A`/`S` mean Fable weekly, all-model weekly and session.
   Codex shows its primary window and Grok its weekly credits. Google AI shows
   Ultra separately from Antigravity's Gemini (`GW`/`G5`) and Claude/GPT
   (`CW`/`C5`) weekly and five-hour windows. Parentheses show time until reset.
   Remaining quota turns yellow at 50% and red at 20%. `--` means unavailable.
   The shell reads OMP snapshots once a minute. `*` marks data over an hour old;
   expired windows and hour-old samples without a reset time are omitted.
   Without an OMP reading, the shell runs `grok usage --json` or `agy usage --json`
   in the background at most every five minutes. Open another prompt to see the
   first result. Only window codes, percentages and reset times are cached in
   `~/.cache/agent-quota`, and readings expire after ten minutes. Managed guests
   keep using the shared Grok reading when they lack a local OMP login.
3. `exit:N` on failure, `pipe:…` for failed pipeline stages, duration for
   commands taking at least two seconds, and the input marker. The current
   time (`HH:MM`) sits at the right edge of this line. Commands running 45
   seconds or longer also raise a macOS notification when they finish.

Language/cloud modules stay out of the prompt. Use `starship timings` in a
slow repository to identify expensive modules before enabling more.

### Machine-global git hooks

`.gitconfig` sets a global `core.hooksPath` to `git/global-hooks/`, so the
hooks there run for every repository on the machine — manual commits and all
agent CLIs (Claude Code, Codex, OMP) alike, since they all shell out to
`git commit`. Each hook name is a symlink to `dispatch`, which runs the
machine-global check and then delegates to the repository's own
`.git/hooks/<name>` (a global hooksPath would otherwise silently shadow it).
Repositories that set a local `core.hooksPath` — husky, lefthook, and this
repository itself — bypass the global directory entirely.

Current checks:

- **commit-msg Why guard**
  (`git/global-hooks/checks/commit-msg-why`) — enforces the "commit logs carry
  the Why" rule from `agents/global-instructions.md` by rejecting subject-only
  messages for changes over 3 lines. Merge/cherry-pick/rebase messages,
  `fixup!`/`squash!`/`amend!`/`Revert` subjects, and tiny diffs are exempt.
- **pre-commit semgrep** (`checks/pre-commit-semgrep`) — runs the same rules
  as `semgrep-quality-gate` on the staged files only (repo `.semgrep.yaml`,
  falling back to `semgrep/default.yaml`, plus the always-on Compose security
  rules in `semgrep/security-compose.yaml`: privileged, Docker socket mounts,
  host namespaces, `cap_add` ALL/SYS_ADMIN, unconfined `security_opt`), so the
  gate holds structurally without an agent-side completion step. See
  [`docs/semgrep.md`](docs/semgrep.md).
- **pre-commit zizmor** (`checks/pre-commit-zizmor`) — audits staged
  `.github/workflows/*.yml` and `*.yaml` files for GitHub Actions security
  issues in offline mode. It complements `actionlint`: actionlint checks
  workflow syntax and expressions, while zizmor checks security-sensitive
  workflow patterns.
- **pre-commit gitleaks** (`checks/pre-commit-gitleaks`) — scans the staged
  diff for secrets; false positives are silenced with a `gitleaks:allow`
  comment.
- **pre-commit dclint** (`checks/pre-commit-dclint`) — lints staged Docker
  Compose files with all default rules, including style warnings
  (`--max-warnings 0`). A repo's own `.dclintrc` wins;
  `# dclint disable-line <rule>` opts out a line.
- **pre-commit compose canonical** (`checks/pre-commit-compose-canonical`) —
  rejects short-form syntax in staged Compose files for fields the Compose
  Specification also offers as a long (mapping) form: `build`, `ports`,
  `volumes`, `environment`, `env_file`, `depends_on`, `networks`, `secrets`,
  and `configs`. No opt-out; rewrite to the long form. Skipped without `yq`.
- **pre-commit compose config** (`checks/pre-commit-compose-config`) — runs
  `docker compose config --quiet` on the project of each staged Compose file,
  catching schema errors, unknown keys, and missing `env_file`/`extends`
  targets. A variant such as `compose.prod.yaml` is layered on the
  directory's base file. No daemon needed; skipped without the Docker CLI.
- **pre-commit hadolint** (`checks/pre-commit-hadolint`) — lints staged
  `Dockerfile`, `Dockerfile.*`, and `*.Dockerfile` files, including shell
  commands in `RUN`. All severities fail (`--failure-threshold style`).
- **pre-commit oxlint** (`checks/pre-commit-oxlint`) — lints staged TS/JS with
  oxlint, the same way lint on edit does (`lib/oxlint.bash`). A repository that
  tracks its own lint config (`.oxlintrc.json`, `oxlint.config.ts`,
  `eslint.config.*`, `.eslintrc*`, `biome.json(c)`) keeps it: its oxlint config
  applies, or oxlint's correctness defaults when the team lints with another
  tool. Every other repository gets this dotfiles' `.oxlintrc.json`
  readability rules (complexity 10, nesting depth 3, 60-line functions,
  4 parameters, no `any`, no non-null assertions, no `@ts-` comment
  suppressions; test files may have long functions and non-null assertions).
  To make control flow easier to follow, keep assignments out of conditions
  and return values, avoid nested ternaries and shadowed names, and mark
  intentional `switch` fallthroughs. Warnings fail too.
  Numbers in the message do not count, so a complexity that
  drops from 12 to 11 is still the committed finding.
- **pre-commit PHP** (`checks/pre-commit-php`) — checks staged PHP with Mago
  and ECS. Only new findings relative to HEAD block a commit. On agent edits,
  `scripts/lint-on-edit` runs `php -l` and checks for new Mago findings.
  Both hooks skip Blade templates and dependencies. Each leaves a check
  owned by the project to that project, without running its scripts or PHP
  configuration. The fallback tools require `scripts/nix-setup`.
- **pre-commit sqruff** (`checks/pre-commit-sqruff`) — lints staged `*.sql`
  files with [sqruff](https://github.com/quarylabs/sqruff) (ansi dialect by
  default; a repo's own `.sqruff`/`.sqlfluff` config wins).
- **pre-commit agents-local** (`checks/pre-commit-agents-local`) — refuses a
  staged `AGENTS.local.md` at any depth. The global ignore keeps the personal
  rules file out of ordinary adds; this stops `git add -f`.
- **pre-commit json** (`checks/pre-commit-json`) — validates staged JSON files
  with `jq empty` and requires `jq --sort-keys` canonical formatting for files
  that `.gitattributes` marks `filter=jq-sort-keys`; where that clean filter is
  configured, staging already produces it. JSONC dialects are skipped (the
  `case` list in the check names them).
- **pre-push base freshness** (`checks/pre-push-base-freshness`) — blocks a
  branch whose intended base has advanced since it forked, preventing stale
  unrelated commits from entering a PR. The base is the open PR's base, else
  `branch.<name>.gh-merge-base` (declare a stack before its first push; `gh pr
  create` uses the same config), else the default branch. Network or GitHub
  failures skip the check because the intended base cannot be established.

The whole-file checks (semgrep, zizmor, dclint, compose canonical, compose
config, hadolint, oxlint, sqruff) block only findings the commit adds. When one fails,
`git/global-hooks/lib/baseline.bash` re-runs the same tool on the staged files
as committed at `HEAD` (real blobs, plus their tool config and, for Compose
config, the whole `HEAD` tree) and blocks a finding if it touches a line the
commit adds, or if the staged files have more findings with its rule and
flagged text than `HEAD` has. So an unrelated edit to a file with old findings
commits, while a new, copied, moved, or rewritten finding blocks. Every step
that cannot complete (temporary directory, extraction, diff, tool run,
unrecognized tool output) blocks with the tool's output; `docker compose
config` gets a placeholder for each missing `${VAR:?}` variable so validation
reaches the rest of the file. Without `jq`, semgrep, zizmor, hadolint, oxlint, and sqruff fall
back to blocking on every finding.

Residual cases that still need `--no-verify`: a finding on a line the commit
edits blocks even when only the line's formatting changed (the first line of a
Compose file carries file-level dclint findings); a new or renamed file
reports all its findings; an old finding whose flagged text the commit changes
is new; and compose canonical and compose config report no line positions, so
swapping one finding for another with the same file, service, and field (or
the same diagnostic text) is not noticed.

Genuinely exceptional commits bypass all checks with `git commit --no-verify`.
This repository sets a local `core.hooksPath`, so it wires the same checks
through `git/hooks/commit-msg` and `git/hooks/pre-push` (symlinks) and a
hand-off to the dispatcher at the end of its `git/hooks/pre-commit`.

This repository's CI (`.github/workflows/ci.yml`) also runs three of these
scanners over the whole repository, with no baseline: `semgrep-quality-gate`
(`.semgrep.yaml` plus the Compose security rules, on files Git does not
ignore), gitleaks on the tree committed at `HEAD` (ignored or generated files
and older history are not scanned), and `zizmor --offline` on the workflows,
alongside Biome formatting, oxlint correctness, dclint and canonical Compose
checks, JSON formatting, shellcheck (including sourced `# shellcheck shell=`
libraries), and the Bun and Python skill test suites.
Any finding, tool error, or missing scanner fails the job. Release-downloaded
linters use `nix/ci-pins.json` or the developer module's Linux x86-64
pins (`scripts/ci-pins.test.ts` guards against drift); semgrep uses the
version pinned in the workflow. The job
covers this repository only: other repositories get the hooks, not this CI.
Whether a failure blocks a merge depends on branch protection, which these
files do not configure.

## OMP (Oh My Pi)

日常の起動方法、セッション操作、モデル運用、local memory、自動学習、定期レビュー、設定変更、トラブル対応は [`docs/omp.md`](docs/omp.md) にまとめています。

最短では、対象リポジトリで `omp`、場所を間違えたくない場合は `omp-repo <repository-path>`、非 trivial な実装は `omp-build` を使います。

## Pi

Use `pi` for a normal [Pi](https://pi.dev/) session. Run `/login` in Pi to
connect a provider. Pi keeps its own configuration under `~/.pi/agent`;
the OMP configuration and credentials are not linked there.

For a second opinion, open a new zsh shell and run `pi-review` or
`pi-review "Review the error handling in src/"`. The model gets only
`read`, `grep`, `find`, and `ls`. This shortcut disables extensions
(including MCP), skills, and session persistence. Project instructions
still apply. It does not sandbox file access.

On an existing machine, run `./scripts/pi-setup` to install or update just
Pi. On macOS and Linux, `update-tools` runs the same script to pick up
`@earendil-works/pi-coding-agent@latest` directly from npm via Bun, without
running package lifecycle scripts. Do not install a second copy via Homebrew.

## Agent instructions

`agents/global-instructions.md` is a single set of guidance for the LLM coding
CLIs on this machine (Claude Code, OpenAI Codex, GitHub Copilot CLI, Grok Build,
OMP, and Antigravity CLI). `scripts/link` wires it into each host's native
global instruction location:

- Claude Code     → `~/.claude/CLAUDE.md` (and `~/.claude-team`, `~/.claude-personal`)
- Codex           → `~/.codex/AGENTS.md`
- Copilot CLI     → `~/.copilot/copilot-instructions.md`
- OMP             → `~/.omp/agent/AGENTS.md`
- Antigravity CLI → `~/.gemini/config/plugins/dotfiles/rules/AGENTS.md`
- Grok Build      → inherits `~/.claude/CLAUDE.md` via its Claude compatibility layer (`~/.grok/AGENTS.md` is intentionally left unlinked so the file is not loaded twice)

Edit that one file to change the always-loaded rules across all six. Bare Python
calls are redirected to the uv-managed Python (`scripts/python`) by
`agents/command-rules.json`.

Infrequent procedures live in `agents/references/task-procedures.md`. No host
loads it automatically, so `agents/global-instructions.md`,
`omp/APPEND_SYSTEM.md`, and the `github-pr-create` skill name when to read
each section. Edit the reference file to change those procedures.

### Playwright CLI and MCP

`scripts/agent-tools` calls `scripts/playwright-setup`. The setup owns a Bun project in
`tools/playwright`, where `@playwright/cli@0.1.19` and
`@playwright/mcp@0.0.80` are exact, lockfile-pinned dependencies. It installs
from that frozen lockfile, links the executables and the official Playwright CLI
skill, and registers Claude Code's user-scope `playwright` MCP server as
`playwright-mcp --browser chrome --headless --isolated --output-dir .agent-msgs/screenshots/playwright-mcp`.
An existing conflicting Claude user entry is preserved with a warning. Install or update this tooling through
`tools/playwright`; do not use a global npm/Bun install or an `@latest` runtime fetch.

The [official Playwright CLI](https://github.com/microsoft/playwright-cli) is
the default browser path for Claude Code and Codex: it is headless and isolated
by default. Use the CLI skill for command-oriented work, and opt into
[Playwright MCP](https://github.com/microsoft/playwright-mcp) only when a task
needs sustained, tool-native page exploration. OMP keeps its native `browser`
as the default.

`scripts/link` checks the `/etc/codex/config.toml` link to `codex/config.toml`
and prints the one-time sudo command if it is missing. A user setting in
`~/.codex/config.toml` takes precedence over this system-layer MCP entry.
OMP reads its managed entry from `omp/mcp.json`. Restart the agents after linking
or updating so each agent discovers the MCP server. Existing logged-in Chrome
connections and the optional Playwright Extension remain explicit-consent paths;
setup does not install or attach either one.

For an existing machine, install and check the tools without rerunning unrelated setup:

```sh
./scripts/playwright-setup
playwright-cli --version
playwright-mcp --version
claude mcp get playwright
codex mcp get playwright
```

The CLI skill is linked to Claude Code, Codex, Copilot and the shared
`~/.agents/skills` directory; a new OMP session discovers it there.
macOS setup supplies the Chrome cask. On Linux without Chrome, setup installs
Playwright's Chromium and maps the shared MCP Chrome preset to that binary.
On a minimal Ubuntu image, run `bun run playwright install-deps chromium`
once from `tools/playwright` after setup to install Chromium's system libraries.
This substitution is MCP-only. Without Google Chrome, use MCP in the VM;
the CLI's default browser still requires Chrome.

Run browser work from the target repository root. For example, ask an agent:
“Use playwright-cli to check the form at http://localhost:3000, save a screenshot,
and close only your named session.” For manual commands, session naming,
output paths and headed mode, use
[`browser-verify`](agents/skills/browser-verify/SKILL.md).
MCP is registered but does not launch a browser until used. Do not use multiple
drivers for the same task, or store authentication state in tracked files.

To update, choose reviewed versions and run
`bun add --dev --exact @playwright/cli@VERSION @playwright/mcp@VERSION`
inside `tools/playwright`, then run `../../scripts/playwright-setup`.
Keep the manifest and `bun.lock` together; never update by fetching `@latest`
when a browser command runs.

### Keep personal project settings local

このdotfilesの設定は個人利用を前提としています。
既存の共有repositoryへ任意の設定ファイルを個人用として追加する場合は、共有の`.gitignore`を変更せず、そのrepositoryだけに効く`.git/info/exclude`へpathを追加します。
チームで共有することを合意した設定だけをversion管理します。

### Codex config

Codex の好みの設定（model、approval/sandbox、features、TUI 通知）は
`codex/config.toml` が正本で、`/etc/codex/config.toml`（system 層）に symlink
する。Codex 自身が書き換える `~/.codex/config.toml`（プロジェクトの trust
list、hooks.state、plugin 状態、デスクトップアプリ由来の MCP 定義、`/model` の
選択）は machine-local のまま追跡しない。user 層が system 層より優先されるの
で、設定を dotfiles 側で変えたら同じキーが `~/.codex/config.toml` に残って
いないことを確認する。`/etc` は root 所有のため `scripts/link` は link の有無だ
けを検証し、未設定なら実行すべき `sudo ln` を表示する。

Codex の承認通知は `codex/hooks.json` の `PermissionRequest` から
`scripts/codex-notify` で送る。端末側の通知と重複しないよう、
`tui.notifications = false` にしている。完了通知の `notify` 設定は変更しない。
macOS では「システム設定 → 通知 → terminal-notifier」で通知を許可し、
表示形式を「バナー」にする。届かない場合は `terminal-notifier -diagnose` で
通知許可を確認する。

例外は `[[skills.config]]`（skill 単位の有効/無効）で、system 層では無視され
user 層でしか効かない（0.153.2 で実測）。`scripts/link` が
`~/.codex/config.toml` へ一度だけ追記し、terminal-browser の default 版
（`~/.agents/skills`）と、Claude Code / OMP でも抑止している `freee-api-skill`・
`claude-api`・`mcp-builder` を無効化して、二重掲載と不要な説明文による枠の圧迫を防ぐ。パスは
Codex 側で `~` を展開するので home の場所に依存しない。

通常は permission profile `dev`（`:workspace` を継承し、ネットワークを許可）を
`default_permissions` にし、`approval_policy = "on-request"` と
`approvals_reviewer = "auto_review"` で承認要求を自動レビューへ送る。`dev` は
workspace 直下と `apps/*/` の `.env`・`.env.local` を読み書きとも拒否する。
`**/.env` にしないのは、glob の deny がその前方一致に当たる全ディレクトリの
削除・改名まで止め、`rm -rf` や `pnpm install` が失敗するため。それ以外の場所の
`.env`（`sub/.env` など）は sandbox 内のコマンドから読める。`agents/command-rules.json`
の `env-file-read` は `cat` などの呼び出しを止めるだけで、node や python が開くのは
止めない。ツール状態（`~/.semgrep`、`~/.cache` など）への書き込みは許さない。
sandbox 内から symlink に差し替えられ、sandbox 外で動く semgrep や docker が
それ越しに書き込むため。macOS の Codex sandbox では、`UV_CACHE_DIR` が未設定なら
zsh が書き込み可能なユーザー所有の `$TMPDIR` にスレッド別の uv キャッシュを置く。
マシン固有の書き込み先は `~/.codex/config.toml` の `[permissions.dev.filesystem]` に足す
（profile は層をまたいで名前でマージされる）。どの層にも `sandbox_mode` と
`[sandbox_workspace_write]` を書かない。書くと旧方式に戻り、`.env` の拒否が外れる。
ルールの最終判定が `allow` の操作（docker、make など）は sandbox の外で動き、
レビューも通らない。
自動レビューは許可・拒否をモデルが判断するため、人による確認や拒否を保証しない。

承認なしで sandbox 外実行を許すコマンドは `codex/rules/default.rules`
（→ `~/.codex/rules/default.rules`）で prefix 単位に管理する。TUI の「常に許可」は
同じファイルへコマンド文字列の完全一致ルールを追記するだけなので、溜まったら
prefix に畳んで一回限りの行を消す。リポジトリ固有のコマンドはそのリポジトリの
`.codex/rules/` に置く。判定の確認は
`codex execpolicy check --pretty --rules codex/rules/default.rules -- <cmd>`。
`git push` は通常・force とも一律 `prompt` とし、push のオプション順に依存せず
自動レビューへ送る。`git reset` も許可リストに入れない。prefix では
フラグの位置を固定できず、`git reset HEAD~1 --hard` が `prompt` ルールを
すり抜けるため。`git branch`（削除を含む）と `gh pr merge`・`gh pr close` は
利用者の判断で確認なしに通す（2026-11-29、Claude Code に揃えた）。
設定・ルールの変更後は Codex を再起動する。

### Codex fixed-task evaluation

`scripts/agent-eval` (`agent-eval` once `scripts/link` has run) runs five fixed
tasks through the real Codex CLI and records independently graded results and
elapsed time, so the default settings and the opt-in `light` profile can be
compared. A run calls the model and spends quota, so it starts only when you ask;
records stay in private local state. Commands, what each task proves, and limits
are in [`docs/agent-eval.md`](docs/agent-eval.md).

### Local SonarQube quality gate

SonarQube Server、Scanner、runner、認証情報、AIエージェントの実行規約はdotfilesがmachine-globalに管理します。
解析対象のrepositoryには、opt-inと解析範囲を表すroot-levelの`sonar-project.properties`だけを置きます。
runnerはGit未追跡のファイルを解析から自動除外し、Git管理済みファイルとそのworking tree上の変更だけを解析対象にします。

通常の検証後に`sonar-quality-gate`を実行すると、OrbStack上のSonarQube Serverで解析し、Macから`https://sonarqube.local`でQuality Gateの判定を確認します。
初回導入、project設定、日常操作、Dashboard、初期化、troubleshootingは[`docs/sonarqube.md`](docs/sonarqube.md)を参照してください。

### Local Semgrep quality gate

Semgrep runner（`semgrep-quality-gate`）、machine-globalのdefault ruleset（`semgrep/default.yaml`）、AIエージェントの実行規約はdotfilesが管理します。
repository固有ruleを使う場合だけ、root-levelの`.semgrep.yaml`を置いてdefaultを置き換えます。
SonarQubeが履歴つきの品質判定を担い、Semgrepはserverなしの高速なpattern検査とrepository固有ruleを担います。

通常の検証後に`semgrep-quality-gate`を実行すると、repositoryのruleかdefault rulesetをlocalだけで解析し、指摘があれば失敗します。
rule作成、registry rulesetの取り込み、SonarQubeとの使い分けは[`docs/semgrep.md`](docs/semgrep.md)を参照してください。

### ponytail (minimal-code mode)

All three coding CLIs (OMP, Claude Code, Codex) run the
[ponytail](https://github.com/DietrichGebert/ponytail) plugin, which injects a
YAGNI ladder every turn (default level: full). Daily usage, per-host wiring,
reinstall steps, and uninstall order are in
[`docs/ponytail.md`](docs/ponytail.md). Installs are reproduced automatically:
Claude Code declaratively via `claude/settings.json`, OMP by
`scripts/omp-plugins`, Codex by `scripts/agent-tools` (its hook trust stays a one-time
manual `/hooks` step).

### diagram / artifact workflow

Architecture, workflow, sequence, data-flow, and lifecycle diagrams go through
[`archify`](https://github.com/tt-a1i/archify). Plans, diffs, and generated
HTML are reviewed with Plannotator before sharing when that extra pass matters.
For stakeholder handoff, the preferred presentation layer is a Claude artifact;
the repository-owned source of truth stays the diagram JSON IR or Markdown. The
daily workflow, host wiring, verification commands, and anti-"AIっぽさ" rules
are in [`docs/diagram-workflow.md`](docs/diagram-workflow.md). Which design
skill handles new screens, existing app screens (`unslop`), and reading
documents is in [`docs/design-skills.md`](docs/design-skills.md).

On macOS and Ubuntu, `scripts/nix-setup` installs the locked
[Impeccable](https://github.com/pbakaus/impeccable) CLI. Agents check changed
web UI from the target project with
`"$HOME/dotfiles/node_modules/.bin/impeccable" detect ./path/to/component.tsx`
and inspect the rendered page. See the design guide for viewport checks and
how to handle findings. No global Impeccable skill or provider hook is needed.
After a manual checkout, run `bun install --frozen-lockfile --ignore-scripts`
in dotfiles and `bash scripts/design-check.test.sh` to verify the detector.

### Japanese prose review

Claude Code, Codex, OMP, and Antigravity run the same Japanese prose review around file
edits. The runtime-specific adapters capture the file's pre-edit findings and
call `scripts/japanese-prose-lint` when the agent tries to finish. Only findings
introduced by that agent are reported. The first report asks the agent to
review the wording; an unchanged second result passes so a contextual judgment
cannot create an infinite rewrite loop.

This is an agent-runtime check, not a git hook. The Codex hooks feature is
enabled in `codex/config.toml`. After `codex/hooks.json` changes, open `/hooks`
in Codex and trust the updated definition before relying on it.

### Blood

Run `./scripts/blood-setup` to install [Blood](https://github.com/anomalyco/blood)
and its official skill without running the full setup. Use Xcode Command Line
Tools on Apple Silicon (macOS 15+) or the Nix profile's Clang on Ubuntu.
The first install checks the version and SHA-256 in `scripts/blood-version`
on macOS or `scripts/blood-version-linux-{x86_64,arm64}` on Ubuntu. Rerunning setup
keeps the current default and restores missing links. An existing personal
`blood` skill is left in place with a warning. A conflicting `~/.local/bin/blood`
stops setup so the command cannot silently run a different compiler.

`~/.local/bin/blood` runs the compiler in `~/.blood`. OMP, Claude Code,
Codex and Copilot use the skill bundled with the default toolchain. Restart
open sessions to pick it up.

The same setup builds [ctxdu](tools/ctxdu) from source and links it into
`~/.local/bin`. Rerun `./scripts/blood-setup` after pulling changes to ctxdu
or a manual compiler switch. If the build fails, setup stops before the remaining steps
and leaves the previous executable in place. An unrelated `~/.local/bin/ctxdu`
also stops setup rather than being overwritten.

`update-tools` runs `scripts/blood-setup` to install the pinned version if
Blood is missing. On subsequent runs it checks for a newer stable release.
Unlike `blood update`, it tests the candidate before switching the default:
the archive digest, bundled skill, ctxdu tests, release build and CLI tests
must all pass. It updates the platform's pin locally only if both fields
still match the previous default. Review that change separately; the updater
does not commit or push it.

For the standalone CLIs, run `./scripts/blood-tools-setup` or `update-tools`.
Each tracks its own official stable release, independently of the compiler.
The installer checks SHA-256 and `--version` before publishing each command
under `~/.local/bin`. It never installs aliases or shims over existing tools.
After `scripts/link`, the [blood-tools skill](agents/skills/blood-tools/SKILL.md)
helps agents choose between these commands and the original tools.

```sh
ctxdu                         # last seven days of local OMP sessions
ctxdu --today                 # local calendar day
ctxdu --session latest        # most recently modified session file
ctxdu --days 30 --json        # machine-readable report
```

`ctxdu` reads `~/.omp/agent/sessions` without modifying the logs. It counts
completed tool results (including errors) and UTF-8 text bytes, not tokens.
It lists the ten largest outputs and the ten most frequently reread paths.
Reports omit commands and result bodies but include file paths and session
filenames. Check them before sharing.

### Slack.app CLI (Apple Silicon)

Build separately with Blood and Xcode Command Line Tools (macOS 27.3 SDK or newer):

```sh
cd tools/slack-app
blood build --release -o "$HOME/.local/bin/slack-app"
```

`watch` only reads Slack's local cache. It uses the Python 3 included with
Xcode Command Line Tools, without Accessibility, an API token or a Slack app
registration. Keep Slack running; the channel need not be selected.

```sh
slack-app watch --workspace 'Example Team' --channel general |
  while IFS= read -r event; do
    printf '%s\n' "$event"  # replace with your local command
  done
```

Wait for `watching` on stderr. Each new post found in the cache then produces
one JSON line on stdout with UTC `posted_at` and `observed_at` timestamps,
without message text or account IDs. Only the loop body runs per event.
Press Ctrl-C to stop. Restarts begin with a fresh baseline, not a replay.

This is best effort: Slack can delay or skip caching posts, especially for
channels you haven't opened. The watcher checks for changes every two seconds.
Startup requires a unique cached target and a supported local snapshot.
If the cache log rotates or the snapshot disappears, the watcher reports
the gap on stderr and waits for the same account and channel to return.
Only posts still cached on return can be detected. A changed target or
an unsupported snapshot causes an error instead of switching channels.
Do not use it where missing a post is unacceptable.

For the other commands, grant the following permissions.

In **System Settings → Privacy & Security**, grant access to the terminal
running the CLI, not to Slack itself:

- macOS 27.3 or later: **System & App Protection Override → +**. Pick your
  terminal, then **Choose Apps → Slack**. Use the info button to edit an
  existing list of allowed apps. To [switch from full control to specific
  apps](https://support.apple.com/149699), remove the terminal's entry and
  add it again. This also affects other tools running in that terminal.
- macOS 27.0–27.2: **Device Control and Data Access**.
- Earlier versions: **Accessibility**.

To switch workspaces, show the workspace sidebar in Slack.app and use the
exact name from `workspace list`. The list is JSON with `name` and `current`
for each signed-in workspace visible to Slack's accessibility interface.

```sh
slack-app workspace list
slack-app workspace use 'Example Team'
slack-app read --workspace 'Example Team' | jq '{window, composer}'
```

Only `workspace use` switches Slack's workspace. It may change read status.
It waits up to 30 seconds for the title and selected workspace to agree.
If confirmation fails, check Slack before retrying: the switch may still
complete.

`read` and `write` never switch workspaces or channels, search the sidebar,
or bring Slack forward. `--workspace` and `--channel` check the current
selection. If Slack isn't already showing the requested conversation or
the selection is ambiguous, the command fails. Slack itself controls the
read status of conversations you display.

With `--channel` (optional leading `#`), `read` returns only the rendered
message pane in `text`. Omit `--workspace` to use the current workspace.

```sh
ws='Example Team'
channel='general'
target=$(slack-app read --workspace "$ws" --channel "$channel" | jq -ce '{window, composer}')
printf '%s\n' "$target"  # inspect the channel and workspace
window=$(jq -er '.window' <<<"$target")
composer=$(jq -er '.composer // empty' <<<"$target")
printf '%s' 'Draft for review' | slack-app write --workspace "$ws" --channel "$channel" "$window" "$composer"
```

Without `--channel`, the CLI reads the whole window as before.
Open a channel or DM in `/Applications/Slack.app`. You can switch to another app:
`slack-app` uses the single recognized message box in Slack's current window
without bringing Slack forward. If a thread leaves two boxes open, close it
before running the command. When Slack is frontmost, focus the intended box.

Run `slack-app read` to see JSON for that window. `text` contains rendered static
text in accessibility order, including UI and sidebar text, not a message archive.
If the CLI can't identify one target, `composer` and `draft` are null and
`write` refuses to change anything. Treat the output as private.

```sh
target=$(slack-app read | jq -ce '{window, composer}')
printf '%s\n' "$target"       # inspect the destination before continuing
window=$(jq -er '.window' <<<"$target")
composer=$(jq -er '.composer // empty' <<<"$target")
printf '%s' 'Draft for review' | slack-app write "$window" "$composer"
```

Use `jq` to decode the names rather than pasting JSON into the shell.
The CLI recognizes English and Japanese message labels. It checks
for an empty field, sets the text once and reads it back. Don't switch windows
or type during the write. If confirmation fails, inspect Slack before retrying.
Slack may sync drafts. Send manually in the app. No Web API, clipboard or
keystrokes are used. Run `blood test` and `bash tests/test.sh` in
`tools/slack-app` for offline checks.

### Sentry CLI (macOS)

Nix installs the pinned upstream `sentry` binary. `scripts/agent-tools`
refreshes the [bundled skill](https://cli.sentry.dev/agentic-usage/) from that
same binary during setup and updates. Open a new agent session to discover
`sentry-cli`. Run `sentry auth login` in your terminal to connect your account.

### Vendored third-party skills

Most third-party skills are installed with `npx -y skills@latest add <owner/repo> -g`
into `~/.agents/skills/` and tracked by `~/.agents/.skill-lock.json`;
the machine-wide ones are declared in `global_skills` in `scripts/agent-tools`, and
`npx -y skills@latest update -g -y` keeps them current (`@latest` stops npx from
running any other `skills` binary on PATH). A skill is
vendored into `agents/skills/<name>/` instead when the repo depends on its
files (the prose lint above calls `natural-japanese/scripts/lint.py`), it
carries deliberate local edits, or it isn't in the `npx skills add`
registry at all (`blader/humanizer` returns "not found in registry").
Each vendored skill has `.openskills.json` (`repoUrl`, `subpath`, synced
`commit`) and, if edited, a `local.patch` holding the diff against
upstream. Omit `subpath` or set it to `"."` for a root-level `SKILL.md`.
A GitHub gist is a git repository too: `japanese-tech-writing`
tracks `https://gist.github.com/<id>.git` with `subpath: "."`. `humanizer`
also uses `subpath: "."` (its `SKILL.md` sits at the repo root next to
`README.md`/`LICENSE`/CI scaffolding), so its `local.patch` drops
everything but `SKILL.md` on every sync; its only content edit is one
description line pointing Japanese prose to `natural-japanese`.

When a globally installed skill moves into `agents/skills/`, drop it from
`global_skills`. If the repository URL and skill path in `.skill-lock.json`
match the vendored skill, `scripts/link` removes that entry and moves the
old directory to `~/.agents/skill-backup.XXXXXXXX/<name>` before linking.
It prints the backup path so you can recover local edits. Otherwise it
leaves existing directories and files in place and prints a warning.
Move a conflicting skill aside and rerun `scripts/link` to use the repo copy.

The global set includes all nine skills from `usestrix/strix` for security
testing, remediation, and CI scanning. `scripts/python` installs the Strix CLI
with `uv tool install --upgrade --python 3.14 strix-agent`. Local scans still require running
Docker and LLM provider credentials; the managed cloud requires an account.
Only scan targets you own or have explicit permission to test.
`update-tools` also calls `scripts/python`, so one update covers debugpy
and Strix through the same installation script.

`scripts/agent-tools` also installs [OpenHack](https://github.com/openhackai/OpenHack)
into `~/.local/bin/openhack` on macOS and Linux via its official installer, and
`update-tools` keeps it current with `openhack update` (which verifies both
SHA-256 and OpenHack's Ed25519 release signature). Source scans can reuse an
existing Claude Code or Codex login or use API keys; pentests require Docker
and an OpenAI, Morph, or OpenAI-compatible endpoint. Scan history and settings
stay local in `~/.openhack`, or in `~/.openhack-team` / `~/.openhack-personal`
when started through the `openhack-team` / `openhack-personal` aliases, which
also select the matching Claude profile. Only scan or pentest targets you are authorized to
test.

`security-audit` (`cloudflare/security-audit-skill`) is global too. Agents
use its guidance mode for the independent review that `software-design`'s
security gate asks for when a change touches auth, secrets, untrusted input,
file or command execution, outbound requests, or CI/deploy privileges. Its
six-phase full audit, which writes report files, runs only when you ask for
a full audit. In either mode it executes target code only inside an
OS-enforced sandbox without external network, and reports the point as
needing validation when that sandbox is unavailable. Loading it authorizes
no live probes, paid scans, or Strix runs.

`scripts/skill-sync --check` compares the recorded commit with upstream HEAD;
`update-tools` runs it so drift shows up during the routine update.
`scripts/skill-sync --apply` applies `local.patch` in a temporary clone,
then syncs the patched files and records the new commit. Review with `git diff`
and commit. A patch conflict leaves that skill and its recorded commit unchanged.
To resolve a conflict, copy the new upstream skill into a scratch Git repo
and commit it. Reapply only the intended local edits there by hand, using
the old patch as a guide. Stage the edited, added, and deleted paths in the
scratch repo and save `git diff --cached --binary` as the vendored skill's
`local.patch`.
Then rerun `scripts/skill-sync --apply <skill>`.

`scripts/tool-release-review` runs near the end of `update-tools`. When
the installed version of herdr, omp, Claude Code, Codex, Antigravity CLI
(`agy`), or GitHub Copilot CLI differs from the last reviewed one, the
script fetches the release notes in that range verbatim
with `gh`, and `claude -p --restricted` (Read/Glob/Grep confined to this repo
and the state directory; no shell, web, or MCP tools, since the notes are
untrusted) compares them with this repo's config, writing a report to
`~/.local/state/tool-release-review/` (mode 0700), sorted into required
changes, optional features, and checked non-impacts. A published release with
no body is identified in the notes without blocking other tools. A failed
fetch, missing upgrade tag, or empty report is retried on the next run;
the review is capped at 15 minutes
so `update-tools` cannot hang on it. A macOS notification follows; inside herdr
a review pane opens unfocused (`TOOL_RELEASE_REVIEW_PANE=off` disables it).
`--apply` (herdr `prefix+shift+u`) starts Claude on the latest report with the
same `--restricted` confinement (file tools only, no shell, web, or MCP; every
edit asks for permission) and edits only the items you approve. Run the
one-line `--ack REPORT` command shown by `--apply` yourself. It records the
versions only if the report is still the latest and the installed versions
still match. If either changed, rerun `scripts/tool-release-review` and
review the latest report with `--apply`. The first run only records a
baseline, and so does the first sight of a tool the baseline has never held.
A tool that is not found on a run (mid-upgrade, off `PATH`) keeps its reviewed
version, so its next review starts from there.

Global skills that were removed on purpose (Cloudflare vendor packs,
`orchestration` from stablyai/orca) are listed in `retired_global_skills` in
`scripts/link`; a reinstall shows up as a warning on the next `link` run.

Claude Code caps its skill listing at `contextWindow × 4 × 0.01` characters
(8k on a 200k window) and drops whole descriptions past that cap in priority
order; `claude/settings.json` raises `skillListingBudgetFraction` to `0.03125`
(1/32: exact in binary, so every JSON writer prints the same text) and sets the
rarely invoked global skills (marketing, Strix, `claude-api`, `mcp-builder`) to
`name-only` plus `freee-api-skill` to `off`, keeping `/skill` invocation
available without carrying their full descriptions on every 1M-window turn.

Claude Code runs Bash inside its OS sandbox (`sandbox.enabled`) so shell
commands cannot read `.env` files: `sandbox.filesystem.denyRead` plus the
`Read(...)` deny rules, which the sandbox also enforces. `allowUnsandboxedCommands
= true` keeps the unsandboxed retry: a command that fails in the sandbox may rerun
outside it through the regular permission flow, where `denyRead` no longer
applies. `excludedCommands` keeps a few commands
outside: `docker *` (Docker cannot run in the sandbox) and `make *` (caps
reaches Docker through `make`), plus `gh *`, the four read-only PR commands
below, and the `git` subcommands listed in `claude/settings.json`. These fail
inside it (`gh` cannot read its denied
`hosts.yml`, and SSH remotes fail under the macOS sandbox). Excluded commands follow the regular permission flow:
those matching a `permissions.allow` rule (`gh api *`, `gh pr *`,
`git fetch *`, `git pull *`, `docker compose *`, `docker exec *`, ...) run
unsandboxed with no prompt and no classifier review; the rest go to auto mode's
classifier. Anything they run (for example `make exec ARGS='-- cat .env'` or
`docker compose exec api env`) is not covered.
`Bash(op *)` is denied so agents never drive the 1Password CLI. Sandboxed
commands also lose direct network access; see the Codex section for the
matching `.env` deny there. On macOS, sandboxed Claude Code zsh commands
use a per-session uv cache under Claude's writable `$TMPDIR` unless
`UV_CACHE_DIR` is already set. A fresh cache cannot fetch packages from
PyPI under the network restriction. For local wheels, use
`uv run --offline --no-index --find-links ./wheels --script script.py`.
Run authenticated `gh` as a standalone command so the exclusion can match;
use `--jq` instead of a shell pipeline.

Antigravity CLI shares the same `auto` execution mode (`agentMode: "auto"`
with `enableTerminalSandbox: true`, `toolPermission: "proceed-in-sandbox"`,
`notifications: true`, and `usageIndicators` for context/quota/reset,
approving workspace file edits automatically while keeping outside-workspace
and `.env` writes on confirmation), command, sandbox
read-mount (`/nix`, the Nix profile, Bun, shared skills, `dotfiles`), and credential
deny (`~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.config/gh`, `~/.config/gcloud`,
`~/.config/op`, `~/.config/sonar-quality-gate`) rules through
`antigravity/permissions.json` (plus clean `Bash(...)` and `WebFetch(domain:...)`
rules from `~/.claude/settings.local.json`), which
`scripts/sync-antigravity-settings` (run from `scripts/link`) merges into
`~/.gemini/antigravity-cli/settings.json` without touching machine-local keys
(`trustedWorkspaces`, `model`, `gcp`) or user-added `/permissions` entries.
`scripts/link` also links `antigravity/skills.json` to `~/.gemini/config/skills.json`
to exclude disabled, retired, bulk manual-only, and OMP/Codex-only skills (kept in sync with
`agents/skill-policy.json` by `scripts/skill-policy.test.ts` across Claude's
`skillOverrides`, OMP's `ignoredSkills`/`manualSkills`, Codex's `[[skills.config]]`,
and Antigravity's `skills.json`) so Antigravity's 20,000-token shared
skill and MCP budget does not evict active skills, retires duplicate skill links
in `~/.gemini/config/skills` and `~/.gemini/skills`, exposes `plannotator-inbox`
through `antigravity/plugins/dotfiles/mcp_config.json`, and propagates user
toolchain `PATH` entries to GUI apps and non-login shells via `dotfiles/.zshenv`,
`antigravity/hooks/path.sh`, and `launchd/com.tyamahori.gui-path.plist`.
`scripts/agent-tools` also installs the `ponytail` plugin for `agy` when missing.

### Runtime guard hooks

Claude Code, Codex, Grok Build, OMP, Copilot CLI, and Antigravity CLI share a
set of guard hooks. Claude Code and Codex wire them through
`claude/settings.json` (which Grok Build also inherits) and `codex/hooks.json`;
Antigravity CLI loads the native plugin `antigravity/plugins/dotfiles` (linked
at `~/.gemini/config/plugins/dotfiles`); OMP uses extensions in
`omp/extensions/`:

- **command substitution guard** — `agents/command-rules.json` declares
  client-specific rules. All runtimes use `scripts/command-policy.ts`;
  Claude/Codex/Copilot CLI/Antigravity CLI invoke `scripts/deny-command-hook.ts`
  with Bun (Copilot through `copilot/hooks/dotfiles.json`, sharing Codex's
  rules; Antigravity through `antigravity/plugins/dotfiles/hooks.json`, denying
  `.env`-style and credential-directory reads plus `gh repo delete` and `op`,
  holding flag-order-sensitive destructive commands and package publishes on
  `ask`, auto-approving workspace-local scripts and commands allowed by the
  workspace's `.claude/settings*.json`, `~/.claude/settings.local.json`, or
  `.codex/rules/*.rules`, and delegating other non-denied calls via `allow` to
  Antigravity's native `permissions` engine and `auto` mode), and OMP loads
  `omp/extensions/deny-commands.ts`. Antigravity asks before running Playwright
  MCP tools. The `mcp(dotfiles_playwright/*)` ask rule takes precedence over
  individual local allow rules. Remove it from `antigravity/permissions.json`
  and rerun `scripts/sync-antigravity-settings` to restore those approvals.
  The command guard returns `deny` if Bun fails to start, runs for
  more than seven seconds, or returns an invalid decision. This requires the
  launcher itself to run before Antigravity's ten-second timeout.
  What each rule denies, for which client, and what it offers
  instead is the rule table itself:
  `jq -r '.rules[] | [.id, (.clients | join(",")), (.reason // (.reasons | to_entries[0].value))] | @tsv' agents/command-rules.json`.
  A rule whose replacement is a command applies only when that executable is
  available. Slack MCP posting tools (send/schedule/update, not drafts) are
  rejected unless the body ends with the required automated-post notice
  (`scripts/slack-notice.ts`; Claude and Codex match `mcp__.*[Ss]lack.*`,
  Antigravity matches `.*[sS][lL][aA][cC][kK].*`, and Copilot checks `preToolUse`).
  Authentication, mutations, downloads, and diagnostic curl options remain
  available. This checks agent shell calls, not commands inside existing
  scripts, and never rewrites or runs the rejected command.
  Rule maintenance and activation: [OMP guide](docs/omp.md#代替ツールのルールを追加する).
- **lint on edit** — `scripts/lint-on-edit` lints files right after an agent
  writes or edits them (shellcheck for shell, ruff for Python, oxlint for
  TypeScript/JavaScript, actionlint and zizmor for GitHub workflow files, jq
  syntax validation for JSON, hadolint for Dockerfiles, dclint plus
  `scripts/compose-canonical-check` for Docker Compose files, and sqruff for
  SQL) and feeds findings back for an immediate fix.
  Hadolint reports all severities; dclint permits no warnings, including
  ordering/style rules. Project configs and inline rule exceptions still apply.
  TS/JS inside a git work tree is judged like the pre-commit oxlint check: the
  same config choice, and only findings the edit adds since `HEAD` come back,
  so editing a legacy file is not blocked by its old findings. Outside a git
  work tree oxlint reports every finding under its defaults.
  `scripts/compose-canonical-check` has no opt-out: it rejects short-form
  `build`, `ports`, `volumes`, `environment`, `env_file`, `depends_on`,
  `networks`, `secrets`, and `configs`, in favor of the Compose
  Specification's long (mapping) form, by converting the file with
  [yq](https://github.com/mikefarah/yq) (which preserves the source's
  array/object shapes) and checking those shapes with `jq`.
  Hadolint, zizmor, sqruff, and yq are installed via Nix; DCLint is
  a locked Node dependency in `tools/dclint` (also via `scripts/nix-setup`).
  Run the same strict checks manually with:

  ```sh
  hadolint --failure-threshold style Dockerfile
  ~/dotfiles/tools/dclint/node_modules/.bin/dclint --max-warnings 0 compose.yaml
  ~/dotfiles/scripts/compose-canonical-check compose.yaml
  zizmor --offline .github/workflows/
  sqruff lint query.sql
  docker compose -f compose.yaml config -q
  ```

  Compose's official validation complements linting: supply the actual
  environment files/variables and the same `-f` override files used at runtime.
  It is not run per edited file because override fragments need not be valid
  standalone configurations. These checks do not build or start services.
- **agent config clobber check** — `scripts/jbcontext-clobber-check` warns at
  session start when `agents/global-instructions.md`,
  `antigravity/plugins/dotfiles/hooks.json`, `claude/settings.json`,
  `codex/hooks.json`, or `copilot/hooks/dotfiles.json` carry uncommitted
  changes — the signature of an external CLI installer or auto-updater (`rex`,
  `herdr`, `plannotator`, `jbcontext`) rewriting them through the home-directory
  symlinks. For `jbcontext`, prevention is `jbcontext config set
  skip-agents-on-upgrade true` (machine-local; see `docs/new-machine.md`).
- **worktree include sweep** — `scripts/worktree-copy-hook` runs
  `worktree-include-copy` automatically after a raw `git worktree add`
  (see "Worktree-local files" below).
- **locked-1Password hint** — `scripts/push-agent-hint` intercepts
  `communication with agent failed` on commands that reach the SSH agent
  (`git push`/`pull`/`fetch`/`clone`/`ls-remote`, `git remote update`/`show`/`prune`,
  `git submodule update`, `ssh`/`scp`/`sftp`; single- and double-quoted
  substrings are replaced by one word before matching) and feeds
  back that the only fix is unlocking 1Password, so agents stop misdiagnosing
  it as a network or SSH-config problem. Other git commands are ignored, so
  showing a file that quotes the message does not trigger it.
- **session hygiene** — `scripts/session-hygiene-hook` (Claude Code and
  Codex `SessionStart`) warns on day-crossing resumes, hour-idle
  large-transcript resumes, and from the second compaction of a session
  onward. OMP covers the same three cases with extensions:
  `session-day-guard` warns on day-crossing resumes at startup and on
  hour-idle large-transcript resumes at startup or `/resume`, and
  `session-compaction-guard` handles repeated compaction. One difference:
  the OMP day check compares today with the session's first entry, while
  the shared hook compares it with the transcript's last write. OMP's
  `handoff-switch` extension closes
  the loop: once the agent saves the handoff note and calls the
  `handoff_switch` tool, the extension fills `/handoff-switch <path>` into
  the editor after the current response and submits it, which opens a fresh
  session and feeds it the note.
- **Read-only PR commands** — `scripts/link` installs four commands that use
  the existing `gh` login. Run `pr-status 123` for the base and head SHAs,
  checks, review and merge state; `pr-comments 123` for unresolved threads
  with replies and the PR conversation; `pr-failures 123` for failed checks
  and failed-step logs from GitHub Actions; `pr-wait 123` to return the
  status when the head, CI conclusion, reviews, comments, open threads or
  draft state change, or a merge conflict appears. Closed and merged PRs
  return immediately. On github.com, `pr-wait` uses `gh event listen` to
  create or reuse a 24-hour subscription and rechecks the PR on connection
  and notification. It also checks periodically for missed events and
  thread replies, and uses only periodic checks if events are unavailable.
  Append `-R owner/repo` for another repository. Use `pr-wait 123 --ci`
  when you expect CI: it follows the latest head until CI finishes or the
  PR closes, including when already finished. Check `ci` for success, not
  the exit code. Put `--interval 60` last to change the periodic check
  interval (default 300 seconds).
  Each prints JSON; a nonzero exit means retrieval
  failed. A null CI state or log means no result is available. Cancelled
  and stale checks are not failed jobs; use `ci` for the overall result.
  For long logs, `log` and `tail` are excerpts with `omittedBytes` removed.
  Use `gh run view -R owner/repo --job <jobId> --log-failed` for the full
  failed steps. A log fetch error sets `logError: true` and exits nonzero
  but preserves the other jobs. The summary does not authorize merging.
  Claude Code, Codex and Antigravity CLI allow these four commands without
  prompting. Claude Code also excludes them from its sandbox for `gh` access.
  In Antigravity, request the same command outside the sandbox if necessary.
  Restart OMP after updating so `pr-wait` runs without a tool timeout.
- **done contract** — `scripts/done-contract` lets the agent declare a task's
  goal, acceptance checks, and scope before the first edit; the `Stop` hook
  (Claude Code, Codex, Grok Build, Antigravity CLI) and
  `omp/extensions/done-gate.ts` (OMP) refuse to end the turn while a check is
  unrun, failing, or older than the last edit, or while a changed file lies
  outside the scope. See `docs/done-contract.md`.
- **unattended batches** — `scripts/agent-batch` runs several briefs in
  parallel, each in its own worktree with a done contract opened from the
  brief, and reports which ones its own `done-contract verify` found met.
  It never pushes or merges. See `docs/agent-batch.md`.
- **always-loaded budget and reform ledger** — `agents/instruction-budget.json`
  caps the bytes every session loads (shared instructions, OMP's appended
  instructions, Codex's `developer_instructions`, skill descriptions); `scripts/instruction-budget.test.ts`
  fails above the cap and when a cut is not locked in. `scripts/agent-reform`
  prints the ledger the four-weekly reform cycle starts from
  (`agents/skills/agent-usage-review/references/reform.md`).
- **personal project rules** — a gitignored `AGENTS.local.md` at a
  repository root (ignored globally via `git/ignore`) holds per-project
  personal rules. OMP loads it natively (`contextFiles.extra` in
  `omp/config.yml`, also from the primary checkout inside a linked
  worktree); Claude Code, Codex, Grok Build, and Antigravity CLI get it from
  `scripts/agents-local-context` on `SessionStart`, with the same worktree
  fallback.

### Worktree-local files
Repository-local `.worktreeinclude` files are the shared allowlist for
gitignored setup files needed by agent worktrees. Claude Code and Codex managed
worktrees process the file natively. Herdr runs the same copy behavior from its
`worktree.created` plugin. OMP task isolation clones the full checkout, so the
same files are already present there.

When an agent creates a worktree with raw `git worktree add` (outside Herdr;
OMP inside Herdr must use `herdr worktree create`), the shared instructions
require it to run:

```bash
worktree-include-copy <source-repository> <new-worktree>
```

The helper uses gitignore-style patterns, copies only files that are also
gitignored, skips source symlinks, and leaves existing destination files
unchanged. `scripts/link` installs it in `~/.local/bin` and links the Herdr
plugin that invokes it automatically.

The `worktree-copy-hook` guard above also runs the helper automatically right
after a raw `git worktree add` in Claude Code, Codex, and OMP sessions.

### efficient-python skill & quarterly review

How the agents use Python is governed by the `efficient-python` skill
(`agents/skills/efficient-python/`), written 2026-07 from an audit of real
session logs to cut token waste (bare-python denials, missing-module retries,
re-running failed commands unchanged). Because its advice can rot as uv and
the ecosystem move, a self-checking loop keeps it honest:

- **`scripts/audit-python-usage`** — re-runs the audit over
  `~/.claude/projects` transcripts any time; fixed-schema JSON to stdout,
  `--save` archives a snapshot to `~/.local/state/python-usage-audit/` and
  prints a delta vs the previous one. This is how to tell whether the skill
  is actually improving agent behavior.
- **`launchd/com.tyamahori.python-skill-review.plist`** (rendered & loaded by
  `scripts/link`) fires **`scripts/python-skill-review`** quarterly
  (Jan/Apr/Jul/Oct 15th, 09:47; a sleeping Mac runs it on wake). The script
  runs the audit and fetches uv release notes with `gh`, both over the days
  since the previous snapshot (90 on the first run),
  then a headless `claude -p --restricted` (Read/Glob/Grep only, confined to
  this repo and the state directory) compares them with the skill and writes a
  **proposal-only** report (no files are edited) to
  `~/.local/state/python-usage-audit/review-YYYY-MM-DD.md`, announced via a
  macOS notification.
- **When the notification appears**: read the report; if it proposes skill
  changes, apply the ones you agree with to
  `agents/skills/efficient-python/SKILL.md` (or hand the report to an agent
  session) and commit. Applying is deliberately manual.
- Run `./scripts/python-skill-review` (or `launchctl kickstart
  gui/$(id -u)/com.tyamahori.python-skill-review`) to trigger a review
  off-schedule.

### efficient-ts-js skill

`agents/skills/efficient-ts-js/SKILL.md` governs generated JavaScript/TypeScript
scripts, from one-offs and JS Eval cells to reusable CLI helpers. Shared
instructions require loading it before writing or running those scripts;
`scripts/link` distributes it to the agent skill directories.

For nested shapes and combinations of states, dotfiles scripts and standalone
TypeScript one-offs can share the `ts-pattern` version pinned at the repo root.
`scripts/nix-setup` installs it. Worktree tools that honor `.worktreeinclude`
copy just `ts-pattern`. If the copy is missing or `bun.lock` changes, run
`bun install --frozen-lockfile --ignore-scripts` at the root.
Put independent one-offs in `~/dotfiles/.agent-msgs/scratch/` and run them
with `bun run --no-install` from the directory whose data they use.
Other projects keep their own runtime and dependencies. Bun runs TypeScript
without type checking, so use `tsc` to check exhaustiveness.

### software-design and test-design skills

`agents/skills/software-design/SKILL.md` holds the design norms (deep
modules, dependency direction, invariants, one error policy, when to
abstract), the refactoring procedure, and the ADR template with its
placement rule; `agents/skills/test-design/SKILL.md` decides which tests a
change needs, walks a viewpoint table for missing cases, sets test depth by
kind of code, has the agent write a behaviour list for a human to check
before implementing, and covers what to assert, test doubles,
characterisation and property-based tests, and the mutation check. The
behaviour list opens with a one-line security triage; a change it flags
answers `software-design`'s security gate and gets the `security-audit`
review described under "Vendored third-party skills". Each skill's
description carries its trigger; `docs/software-engineering.md` maps every engineering norm on this
machine to its file and explains why they were authored rather than
vendored.

### verified-review and its entry points

`agents/skills/verified-review/SKILL.md` is the single method for reviewing a
diff, a PR, or a peer's work: fix the revision, write the rules the change must
keep from the spec (never from the implementation), run tests and acceptance
checks first, derive candidates from the viewpoint table in
`references/viewpoints.md`, settle every candidate by execution (a failing
test, a reproduction, a stateful property test or Quint for ordering bugs),
grade severity by frequency × impact, keep the checks that settled the
findings, and close in one round. Findings are hypotheses until a run or a
cited source settles them. The entry points only fix the target and deliver:
`github-pr-review` posts to GitHub, `copilot-preflight` runs before asking
Copilot, `omp-herdr-collab`'s reviewer instructions carry it into Herdr
cross-review, and `herdr/agent-launcher/code-review/prompt.md` drives the
Herdr launcher. `docs/software-engineering.md` records why the review skills
were rebuilt this way.

### Tool restarts

`scripts/tool-restart` (`tool-restart` once `scripts/link` has run) finds OMP,
Herdr, Sheprd, Claude Code, Codex, and Grok processes still running something
older than what is installed, and restarts them through Herdr's native session
restore after one approval. It compares the executable each process actually
maps (`lsof` path and inode, plus Herdr's and Sheprd's own status) with the
installed one, so it needs no baseline and also catches self-updates made
outside `update-tools`. A process whose executable cannot be identified,
including one `lsof` reports without an inode, is reported as unknown, never as
current or as an update to restart for.

The Antigravity CLI (`agy`) is detected but never restarted: an old one shows
in `--status` and notifications, holds `brew cleanup`, and defers its session
until you quit and reopen it yourself, since Herdr's restore of its
conversations is unmeasured. Google AI (`google-ai-ultra`) runs inside OMP, so
an OMP restart covers it.

| Command | What it does |
| --- | --- |
| `tool-restart`, `--status`, `--json` | Reports installed and running versions, pending and unknown processes, each affected session, and why it would be deferred. The JSON carries no conversation references or argv. |
| `--notify` | Sends one `terminal-notifier` alert per stale state and stops nothing. `launchd/com.tyamahori.tool-restart.plist` runs it at load and every 30 minutes. |
| `--cleanup-check` | Exits nonzero while an old or unidentifiable executable could still be using a Homebrew keg. `update-tools` skips `brew cleanup` then, and the window it opens inside Herdr runs it after the restart. |
| `--apply` | Shows the plan, asks for `yes` once, and restarts what is ready. There is no unattended form. |
| `--apply --session <name>` | The same for one local session; other sessions and the GUI are left alone even when stale. |

Run `--apply` from a separate terminal such as Terminal.app, outside Herdr and
Sheprd; it refuses to run under either, because stopping the server would end
the command itself. It exits 0 when nothing remains, 3 when something was
deferred or declined, and 1 on a failure.

A restart covers a whole local Herdr session: an updated agent or Herdr binary
stops every pane of that session with `herdr session stop`, and Herdr brings
the same panes and conversations back once a client attaches. The command
attaches a short-lived client of its own, closes only that client, and checks
that the pane IDs, directories, and conversation references match on current
executables. Conversations come back; commands that were running do not, and
start flags are not kept. So a session is deferred before anything stops when
any of its panes is working or waiting for approval, has no saved conversation,
was started with flags other than a resume, runs a foreground command or
background job, or has a process under the agent that cannot be identified.
An update to Sheprd alone quits and reopens the GUI and leaves the servers
running; fullscreen and log windows may not return. Remote servers are never
stopped.

A process group says nothing about what a process is doing, so each process
under an agent needs its own identification or the session is deferred. Two
things count. OMP's own `omp ps` listing names it as infrastructure
(`owner: null`, or the broker). Or the agent started it directly, the exact
argument list Herdr reports for it (`herdr pane process-info`) matches a stdio
MCP server in that agent's user-level configuration, and the file it maps (`lsof`
path and inode) is the file that configuration resolves to. The configurations
are `~/.claude.json`, `~/.codex/config.toml`, `~/.omp/agent/mcp.json`, and
`~/.grok/config.toml` (Grok also takes Claude's). The file is the command as
found on this command's `PATH`, the interpreter a script's shebang names, or what
a launcher that only `exec`s goes on to run. Nothing configured is ever run to
find this out, and a command that does not resolve, a `PATH` that finds another
file, or a missing mapping leaves the process unidentified. Each exempts that
process only, so a job under an identified process still defers the session.
Shared stdin and stdout prove nothing, because a quiet job inherits them too.
`ps` text proves nothing either, because it joins arguments with spaces and
different commands can print alike. Configured arguments and environment are
only compared, never printed or saved.

An unidentified child holds only its own session; other ready sessions still
restart. So ordinary MCP setups can need a manual restart. Whatever a wrapper
runs stays unidentified (the `perl` and binary under the `jbcontext` launcher,
for example). So does a server in its own process group, which Herdr does not
list, a server an agent inherits from another tool's configuration or a plugin,
one from a repository's `.mcp.json` (the repository controls that file), a server
an agent started under a different `PATH`, and a browser opened by an MCP server.
Wait for the child to exit, or check that the session holds no work you need,
stop it from outside Herdr with `herdr session stop <name>`, and attach a client
to bring it back.

Approval covers what the plan showed, including the update it was for. Before
each stop the command does the slow part once: version checks, recovery records,
MCP configuration, and saved conversations. It then reads the Codex daemon state,
OMP's and Grok's inventories of detached work, and the restore setting. After
those it reads the socket owner, the mapped executables, the native pane state,
each pane's argument lists, the process table, and the path and inode of each
installed tool. It judges the session on those newest reads and on the answers
from the slow part, and reads no configuration or saved conversation while
judging: a pane the slow part could not ask about, because its process list or
directory was missing at that moment, defers the session even if it has since
returned. It stops nothing if a blocker appears or anything differs from what was
approved, such as an argument list, a parent or process group, or an installed
file that was replaced, removed, or rolled back.

`herdr session stop` has no conditional form, so no check is atomic with the stop.
Whatever changes after its own read still stops with the session: a job started
after the last process table read, a state change after the native state read, a
detached service after the inventories, an exec after the argument lists, and an
edit to MCP configuration or a saved conversation after the slow part. The restart
also accepts whatever is installed once the session has stopped, so an update
rolled back during the restore is checked against the rolled-back version.

A target that changes after approval is skipped while the other approved targets
still restart, and the run exits 3 even if the final report no longer shows it. A
failed stop or restore ends the run with 1 and touches nothing further. For the
GUI, approval covers the running process and the executable it maps, and a missing,
inode-less, or replaced mapping refuses the quit even when its version report shows
an update.
Concurrent `--apply` runs are excluded with `flock(2)` on
`~/.local/state/tool-restart/apply.lock`; the kernel releases it however the run
ends, so there is no stale lock to clear, and the file stays in place.

Some things stay with you. An old Codex app-server daemon defers the sessions
with Codex panes; run `codex app-server daemon update` yourself when no work
depends on it, since it may interrupt running work. A daemon whose state cannot
be read defers them too; only its own report of not running counts as absent.
A stale process outside Herdr is listed but left alone.

If a postcheck fails, the command exits 1 and keeps the expected panes and
conversation references in
`~/.local/state/tool-restart/recovery/<session>.json` (mode 0600). Rerunning
`--apply` compares the session with that record, attaches a client if needed,
and never stops the session again; the record clears once the session matches.
The record is only ever compared, never used to decide what to stop. If you
resolve a session by hand and it no longer matches, inspect the record and
delete it, and the session becomes eligible again.

### Model migration review

`scripts/model-pins` reports the model pins in `claude/settings.json`,
`codex/config.toml`, and `omp/config.yml`; for OMP that covers `modelRoles`
and each `retry.fallbackChains` entry. Its `check` command compares them
with the last reviewed values; `ack` records the current values after a
completed review.

The post-commit hook calls `check` when one of those files changes. The Monday
`omp-learning-weekly` notification independently reports an outstanding review.
Run `model-migration-review` (or `/skill:model-migration-review`) to compare
the pins with official sources, propose changes for approval, and record the
outcome in `agents/skills/model-migration-review/journal.md`.

### Agent collaboration (Herdr only)

Agents collaborate without manual copy-pasting. The coordinator is always an
**omp session** that has loaded the `omp-herdr-collab` skill; Claude Code and
Codex participate as peers (reviewers or task recipients) and receive their
contract via the skill's shipped templates — peers never read the skill.

`review-mode` absent is the **single** review: one fresh reviewer from a
model family different from the implementer, following
`REVIEW-REQ → FINDINGS → APPLIED` (when needed)
`→ VERIFIED → DECISION` (for unresolved high/mid). Revisions are pinned as
`commit:` only; uncommitted work gets a temporary commit in a worktree.

Explicit `review-mode: panel` selects the **Herdr-only**
[panel procedure](agents/skills/omp-herdr-collab/references/panel.md)
in `omp-herdr-collab`: exactly two distinct fresh reviewers
(reviewer-a from the opposite model family as the independent
`correctness-contract` anchor, reviewer-b same-family with a documented
failure-mode lens), a FINDINGS independence barrier, CROSS-CHECK, a lossless
CONSOLIDATED ledger, owner-scoped VERIFIED partitions, and group fanout. A
decline or timeout is non-go: panel never silently becomes single.

- **Inside Herdr**: `omp-herdr-collab` stores one flow ledger under
  `.agent-msgs/`, validates every review tag before delivery, scaffolds
  return-file skeletons (`review-flow.py scaffold`), lets reviewers check a
  return file before handing it back (`review-flow.py check-return`), and
  prints the next action with `review-flow.py status`.
- **Outside Herdr**: there is no skill-based transport. An occasional second
  opinion from a GUI Claude or Codex session is a manual paste of the
  template and artifact; it carries no review tags and never claims review
  closure.

Shared closure accepts only `closed-pass`, `closed-low`, and `closed-risk`;
unresolved high/mid needs a user DECISION. Direct message transport is not
itself mutual review.

- **Then ask in plain words**:
  - 「Codex にレビューさせて」
  - 「Codex が実装、Claude がレビューで」
  - 「この変更を Herdr の panel review にかけて」
  - 「この調査結果を Codex に共有して」
  - 「このタスクを Codex に渡して」
  All of these run inside Herdr, coordinated from omp; panel included.
- **Inspect a conversation**: inside Herdr, use
  `~/.agents/skills/omp-herdr-collab/scripts/inbox.sh --flow <flow>`. Formal
  reviews use `.agent-msgs/<flow>` as the ledger and must pass
  `review-flow.py require-closed --dir .agent-msgs/<flow>`.

The omp-herdr-collab scripts that act on panes (`spawn.sh`, `send.sh`,
`despawn.sh`, `pi-opinion.py`) exit unless `HERDR_ENV=1`, so Herdr sessions are
never operated from outside. `inbox.sh` and `review-flow.py` only read and
validate the ledger files and carry no such guard.

Sources of truth (this section is only the human entry point): the review
contract, tags/templates, lifecycle, validator, and Herdr transport live in
`agents/skills/omp-herdr-collab/`; routing lives in
`agents/global-instructions.md`.

## OrbStack VM (Ubuntu 24.04)

Reproduces this dev environment in an OrbStack Linux VM via cloud-init.

```bash
orb create --isolated --isolate-network --forward-ssh-agent -c cloud-init/ubuntu.yaml ubuntu:24.04 dev
orb -m dev   # default user inherits from the macOS host
```

cloud-init installs zsh and build tools, clones this repo, and runs
`./scripts/setup` as the default user, so the VM gets the same steps as macOS
minus the Brewfile; `scripts/apps` adds Docker CE and the `docker` group.
After setup the login shell becomes the Nix profile's Zsh for native fzf-tab support.
The unattended VM bootstrap needs passwordless sudo. On a standalone Ubuntu
machine, follow [Setup](#setup) instead and enter your password when prompted.

Some parts stay macOS-only by design, and Linux skips them: the Brewfile
(apps, Keychain/GUI tools) and the launchd jobs (`scripts/link` has no systemd
equivalent, so the weekly/quarterly reviews do not run). The Linux
`scripts/sonar-quality-gate` client needs a reachable server and a token.
For isolated project VMs, [run the analysis on the Mac](docs/sonarqube.md).
On Linux, Ghostty comes from the Ubuntu archive rather than Nix: the
nixpkgs build needs the host's mesa through `LD_LIBRARY_PATH`, which leaked
into every shell and broke nix binaries once nixpkgs' glibc was newer than the
host's.

> Note: the docker group membership only takes effect after the next login —
> reconnect with `orb -m dev` or run `newgrp docker` once.

### One VM per project (`devvm`)

[VM setup, sign-in and daily operations (日本語)](docs/devvm.md)

`scripts/devvm` (linked as `devvm`) gives each project its own clone of a
golden VM. For daily development, open the project's VM pane in Herdr,
change to `~/project/<repo>` and run `omp` there. Use OMP on the Mac for
cross-project coordination, shared tools and settings, VM management and
Mac-only work. Projects that stay on the Mac can skip `devvm` entirely.

Run these management commands on the Mac:

```bash
devvm base   # once: build dev-base from cloud-init
devvm doctor --base  # while running; no project credentials required
cd ~/projects/<repo>
devvm up     # clone dev-base as <repo>, clone origin to ~/project/<repo>, seed its .worktreeinclude files, log gh in, pre-trust it for claude, register with Herdr
devvm doctor # check the running VM without repairing it or logging in
devvm update # retry the published tool update across running managed VMs
devvm allow  # refresh the VM firewall after changing devvm.allow or container addresses
devvm down   # stop; devvm rm deletes the VM and its Herdr machine
```

In a managed VM's interactive zsh, `claude`, `codex` and `agy` skip tool
approval prompts by default. Codex also runs without its sandbox. Use
`command claude`, `command codex` or `command agy` for the CLI's usual
policy. Explicit permission options, scripts and Mac shells keep their
existing behavior.

Optionally, start a separate agent from the Mac with one of these commands.
You can watch and interrupt it in the VM pane.

```bash
herdr --machine <repo> agent start <name> --kind claude --pane <pane>
herdr --machine <repo> agent start <name> --kind codex --pane <pane>
herdr --machine <repo> agent start <name> --kind agy --pane <pane>
```

Use `orb -m <repo> zsh -lc '<command>'` only for short commands whose exit
code and output are the result, such as tests, git, and package installs.

Keep the Herdr client, desktop apps, Keychain and sign-in browser on
the Mac. In the VM, use the Herdr server, local agent skills and hooks,
`tsc --lsp --stdio`, `php-check`, `ts-js-check` and isolated headless
Chromium. A Mac login or an IDE language server does not establish VM access.
Sign in to Claude, Codex, Grok (`grok login --device-auth`) and Antigravity
(`agy login --no-browser`) in each project VM, never in the template.
For OMP, sign in on the Mac. `devvm up`
connects an unconfigured project VM to a dedicated, loopback-only SSH forward
to the Mac's OMP Gateway. The VM gets a temporary grant, not the provider
tokens, for the Codex, Anthropic, Google AI Ultra and xAI models that the Mac's
`omp/config.yml` names. Any process with access to the guest user's files can
use that grant. Both isolation settings stay on. The Mac's `agy` is never
shared: sign in to it in each VM, and run `/login antigravity-cli` in the VM's
OMP to use it as a fallback there. An existing guest model file, or an active
guest OMP login to Codex or Anthropic, keeps the VM off the Gateway. A guest
login to Google AI Ultra or xAI replaces only that provider. After changing
the grant or a Mac login, run `devvm down` and `devvm up` for the VM. After
updating `scripts/devvm-omp*`, first run `devvm down` for every connected VM.
See [OMP in the VM](docs/devvm.md#プロジェクト-vm-の-omp-を使う).
The diagnostic does not send model requests.

`devvm doctor` returns nonzero for missing prerequisites or failed probes.
It reports files and executables separately from running browser navigation,
Herdr's pane API and project login status. It does not start stopped machines.
`devvm up` installs the project Herdr user service if absent. For a missing
socket, check `systemctl --user status herdr.service` in the VM.

`devvm up` also starts Playwright Dashboard in the isolated project VM.
Open the printed `https://dashboard.<repo>.orb.local/` URL on the Mac.
For Japanese input, select the tab, enable interactive mode and click the
remote field. The Mac IME handles conversion; only committed text goes to the VM.
Press `⌘V` there to paste plain text from the Mac. The Dashboard does not
sync the two clipboards.
New `playwright-cli` Chromium sessions stream at three times the pixel density
without changing the page layout. `devvm up` seeds the VM's
`~/.playwright/cli.config.json` only if absent. The launch flag applies to
all CLI browsers; see [the VM guide](docs/devvm.md) for existing settings
and how to restore a project's `<vm>-auto` browser command on a new VM.
This requires OrbStack Docker, automatic HTTPS and LAN domain sharing off.
The first run may pull the pinned nginx image. A relay failure leaves the VM
usable; `devvm doctor` checks the connection and `devvm up` retries it.
`devvm down` and confirmed `devvm rm` close the SSH tunnel and remove the
temporary relay container. Start project apps and databases separately.

For project VMs, `devvm doctor` checks SonarQube health on the Mac only.
Run `sonar-quality-gate` in a clean Mac checkout of the same commit. Changes
that exist only in the VM are not analyzed. Keep network isolation enabled
and LAN sharing disabled. `devvm up` no longer issues or copies SonarQube
tokens. It does not remove or revoke tokens already in a VM.

The VM inherits `--isolated --isolate-network --forward-ssh-agent` from
dev-base: the Mac's files are not mounted, `host.orb.internal` is refused, and
GitHub writes go through the forwarded SSH agent. Run the project's containers
inside its VM. `devvm allow` has no default exceptions. To add one, run
`git config --local --add devvm.allow <domain>` in the Mac checkout, then
`devvm allow`. The VM resolves each domain and allows its addresses in the
guest firewall. These exceptions cannot override OrbStack isolation.
The firewall drops the rest of OrbStack's container range,
`host.docker.internal`, and the IPv6 path to `docker.orb.internal`, whose
published ports belong to every project. The rule lives in
`/etc/nftables.conf`, so it holds when OrbStack starts the VM on its own.

That rule is a fence against accidents, not an isolation boundary. Agents in
the VM have passwordless sudo and can rewrite or delete it, and when an
allowed address is freed and handed to another project's container, that
container stays reachable until the next `devvm allow`. Everything given to
the VM is usable by its agents: the forwarded SSH agent, logins made there or
left in dev-base, the Mac's GitHub CLI token, the gitignored files
listed in `.worktreeinclude`, and any previously issued tokens still there.

### Updating VM tools

After a successful Mac update and Nix publication check, `update-tools`
reports each running `dev-base` and project VM separately. A project VM
must be registered in Herdr with label `<name>` and target `<name>@orb`.
Stopped machines stay stopped. The next `devvm up` applies the release to
that project, including a new clone of an older template. To refresh a
stopped template itself, start it deliberately and run `devvm update`.

`devvm update` uses the commit recorded in the Mac's `origin/main`, not
unpublished Mac edits or a newer remote tip. The VM fast-forwards
`~/dotfiles` on clean `main` only. It builds the locked Linux Nix profile,
checks its zsh, installs locked Bun, Composer and Playwright dependencies,
refreshes changed managed links with `scripts/link`, then activates the
profile. Older releases that lack the Linux MCP wrapper keep the
guest's existing browser links.
When a release introduces or changes `scripts/agy-linux` or `scripts/grok-linux`,
the VM installs the corresponding pinned CLI if missing. Existing installations
are left alone. The Grok installer adds only `grok`, not `agent` or `cursor-agent`.
A completed revision with the same active profile needs no rebuild.

On a clean checkout, `devvm up` installs native Claude Code if missing and
`devvm update` checks for a new verified release even on the same revision.
For older VMs, follow the one-time apt removal steps below inside the guest.

`devvm update` runs `~/.local/bin/omp update` after applying the release,
even when the revision is unchanged. If local edits in the VM's `~/dotfiles`
block the sync, it leaves the edits intact and still updates OMP. The command
returns a failure for the incomplete sync. OMP follows its own release
channel, not the Nix pins. This does not run the guest's full
`update-tools`, upgrade other global CLIs or publish Git changes.
`devvm up` does not update OMP itself. For a stopped VM, run `devvm update`
after starting it to update OMP.

After a clean sync, both commands check the npm plugins pinned in the
published `omp/plugins.txt`, even when the revision is unchanged. They
install missing or mismatched versions without changing Marketplace or
unlisted plugins. If plugin sync fails, `devvm up` warns and continues
provisioning, while `devvm update` reports the VM as failed. Both retry
on the next run. Restart any running OMP sessions to load changed plugins.

Both commands also install missing global skills declared in `scripts/agent-tools`
and refresh them from upstream, including new members of the marketing pack.
The Strix pack, personal installs and skills bundled with other plugins are
outside this refresh. Unlike pinned OMP plugins, external skills track upstream,
so the VM may differ from the Mac. The VM reports remaining differences in
skill names, sources and descriptions without rewriting `docs/skills.md`.
A failed skill sync warns on `up`, fails `update`, and retries even if the
published commit has not changed. If an existing skill has no matching source
in `~/.agents/.skill-lock.json`, save the local copy outside `~/.agents/skills`
before retrying. A successful Mac `update-tools` uses this same VM update
path; do not run the full `update-tools` inside a VM to sync skills.

If a VM fails, the others still run. Save local edits in that VM, reconcile
its `~/dotfiles` branch without discarding work, fix the reported error and
retry `devvm update` on the Mac. A dependency failure can leave the checkout
fast-forwarded with the old profile active. The next run retries unfinished
work. If `devvm up` stopped before provisioning, rerun it in the project.

### Project VM snapshots (OrbStack 2.3+)

Run these from the project's Git checkout on the Mac. Stop the VM first for
a consistent disk snapshot. A live snapshot recovers like a power loss.

```bash
devvm down
devvm snapshot before-upgrade
devvm snapshots
devvm up
```

To roll back, save any work you want to keep **outside the VM** first.
`devvm restore before-upgrade` asks for confirmation in a terminal, stops
the VM and replaces its disk, including uncommitted work and local credentials.
It keeps the snapshot and leaves machine settings unchanged. Run `devvm up`
to restart the VM and refresh the allowed addresses. Older machines may need
a clone before they support snapshots.

## Maintenance

```bash
# Pull dotfiles and apply OMP plugins and managed links (from any directory)
update-my-dotfiles

# Sync only what you've staged with remote (fast-forward pull, commit, push)
git add -- <files you chose>
./scripts/sync

# Update machine-global tools, check stale sessions and publish verified Nix pins
update-tools
```

The Nix updater uses the current `gh` login for GitHub release metadata
and for `nix flake update` requests to `github.com/NixOS/nixpkgs`. It does
not save the token in `nix.conf` or pass it to builds. Without a login,
requests share the IP address's rate limit. If GitHub reports `x-ratelimit-remaining=0`,
check `gh auth status --hostname github.com` or wait until the reset time
(`x-ratelimit-reset`, Unix seconds).

On `main` tracking `origin/main`, `update-tools` automatically commits and
pushes the verified `nix/flake.lock` and release pin changes from that run.
Unrelated staged files stay staged.
No changes means no commit. Start with `nix/` clean and the branch in
sync. Otherwise, or if an update fails, review the local changes manually.
If a push fails, the commit stays local: check `git status` and the remote
before pushing it yourself.

### Mac storage

`mac-clean` records a scan without deleting anything. `mac-clean --history`
reads the latest breakdown and ranks the five largest increases over roughly
7 and 30 days. Each comparison shows the actual interval. Missing measurements
are not zero. Don't add overlapping figures: project outputs, app caches and
Docker's build cache are also part of their parent totals.

`scripts/link` installs `com.tyamahori.mac-clean`. At 09:00 local time
`mac-clean --monitor` checks free space; on the first run and every seven days
it also measures directories. It notifies on entering a lower free-space band
(below 100 GB or below 50 GB), or when a category grows by at least 10 GB in
a week. A delayed scan shows the actual interval; after two weeks without
a scan the weekly baseline resets. No automatic cleanup.
The last 45 scheduled and 30 manual readings
stay in `~/.local/state/mac-clean/`. For unexplained growth, `./scripts/clean`
is a separate manual full-volume report that needs sudo and writes to Desktop.

Check `mac-clean --history` after setup. A launch agent can have less access
than Terminal, particularly to `mediaanalysisd`, `~/Library/Caches` and
OrbStack. Items marked `計測不可` in the scheduled scan cannot trigger growth
alerts. Run `mac-clean` from a terminal with access to get a separate reading.
Don't grant a general-purpose runtime Full Disk Access just for this job.
For diagnostics check `~/.local/state/mac-clean/launchd.log`.

When asked to clean up Mac storage in OMP:

1. Use `mac-clean --history` and `mac-clean` to identify growth, then follow
   the Mole skill. Preview with `mo clean --dry-run` and, for project outputs,
   `mo purge --dry-run`. Explain permanent loss, rebuilds and downloads.
2. Ask for explicit approval of the actual targets, including Trash separately.
   Never schedule removal or run a broader command than approved. If the preview
   includes Homebrew cleanup or Nix garbage collection, don't run the entire
   clean. Leave Homebrew cleanup to `update-tools`. Keep Nix generations for rollback.
   Use `mac-clean --interactive` in a terminal to approve uv, pnpm, Bun or npm
   individually. Keep VMs, volumes, databases and local history.
3. Re-run `mac-clean` after cleanup and report the measured free-space change.
   For Mole operations check `mo history --json --limit 1` for failures too.

### Semgrep

`nix/semgrep` selects nixpkgs' `mcp_1` because the CLI imports `FastMCP`,
which is incompatible with MCP 2.x. The package's build tests stay enabled.
To update its recipe separately, run `nix flake update semgrepPkgs --flake path:./nix`
and `./scripts/nix-setup` from the repository root.

On Linux, nixpkgs' patchelf aborts on the prebuilt `semgrep-core`
(`Assertion splitIndex == -1 failed`). The flake omits Semgrep there and
`scripts/python` installs the PyPI wheel with `uv tool install semgrep`
for pre-commit and `semgrep-quality-gate`. Retire the exception once the
Nix build succeeds on aarch64-linux and x86_64-linux.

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

`update-tools` (`scripts/update-tools`, linked into `~/.local/bin` by
`scripts/link`) updates machine-global tools in one pass.
After `./scripts/ubuntu-desktop` setup, running `update-tools` in an Ubuntu
GNOME terminal also updates the desktop apps listed above. Both update modes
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
   On both platforms it then checks [Blood](#blood) against ctxdu and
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
10. On a Mac with OrbStack, [apply published pins and update OMP and Claude Code in running VMs](#updating-vm-tools).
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

## Optional / Manual steps

These are not run automatically. Copy & paste as needed.

### Package layering

Install tools on **both macOS and Ubuntu** by default. For cross-platform
CLIs, cover setup and updates on Apple Silicon, Ubuntu amd64 and Ubuntu arm64.
Prefer `common` in `nix/packages.json` when one package works everywhere.
If the provider differs, check that each platform exposes the same command.

Install OS-specific tools only on the OS that supports them. Keep Mac-only
tools such as `mas`, `terminal-notifier`, `sleepwatcher` and `pam-reattach`
out of Ubuntu. Keep Ubuntu desktop packages such as `ibus-mozc` and
`gnome-shell-extension-manager` in `scripts/ubuntu-desktop`, out of macOS
and headless setup. Apply the same exclusions to updates.

Every global tool has exactly one owning layer per platform; never install the same tool
in two layers. The dedicated Nix profile precedes `/opt/homebrew/bin` in PATH, so a
duplicate silently shadows the brew copy and forks behavior.

- **System (no reinstall)** — `curl`. The OS Git is needed for the initial clone.
  macOS CLI clients can read `/etc/ssl/cert.pem` rather than Keychain's
  revocation policy. For the eMudhra incident, follow
  [Apple's CLI mitigation](https://support.apple.com/en-us/149555);
  check again after macOS updates, which can replace that bundle.
  With Determinate Nix on macOS, select an updated CA bundle using
  `ssl-cert-file` in both `~/.config/nix/nix.conf` and
  `/var/root/.config/nix/nix.conf` (for the daemon), then restart the daemon.
  The global profile's `etc/ssl/certs/ca-bundle.crt` follows its installed
  `nss-cacert` package; it does not include private Keychain CAs.
  `nix.custom.conf` cannot override the later generated `ssl-cert-file`.
- **Nix** — edit `nix/packages.json` for ordinary CLI tools by platform.
  `nix/packages.nix` selects recipes and `nix/flake.lock` pins them. Run
  `./scripts/nix-setup` and open a new shell. The default Nix profile stays
  separate. `update-tools` keeps old generations and does not run Nix GC.
  On Linux, Nix installs the 1Password CLI (`op`). `update-tools` tracks
  the version in nixpkgs-unstable; `devvm update` installs the published
  revision. Sign in only in a project VM, never in the template.
  Both platforms get `aws2-wrap`, `rclone`, LazySQL (`lazysql`), GnuPG 2.5, NSS tools (`certutil`),
  OpenSSL 4.1, WebP, LZ4, XZ, Zstandard and JDK 27.
  On Linux the profile also supplies `act`, `vim`, `git-wt`, `runn`, `devbox`, `kubectl`, `docker-compose`,
  `ctx7`, `opensrc`, `intelephense`, `socat`, `typescript-language-server`, `trafilatura`
  and `sonar`. It also supplies Clang, `gemini` and `cursor-agent`. Cursor's
  launcher disables background updates so it cannot overwrite `agent`.
  Only 1Password CLI, Cursor CLI, Intelephense and SonarQube CLI are opted
  into nixpkgs' unfree packages. No account or license is configured.
  On Ubuntu amd64, nixpkgs supplies the same CLIs as the ARM64 group
  below except `gwscli`. `update-tools` checks its official provenance
  and updates the pin in `nix/developer/x86_64-linux.json`. The profile
  exposes `clang` without replacing Ubuntu's `cc`, `c++`, `cpp` or `ld`.
  `code-tunnel`, `intent-cli`, `jbcontext`, `terminal-browser` and `tode` use fixed versions
  in `nix/linux-tools.nix`. The last two need a compatible terminal and a
  working Chromium sandbox. Installing the commands does not install Herdr
  plugins or change the VM's sandbox policy.
  GnuPG uses a macOS dialog by default. For
  terminal-only sessions, the profile also provides `bin/pinentry` (curses).
  For Java on macOS, set the IDE's JDK home to
  `~/.local/state/nix/profiles/dotfiles/libexec/jdk` (JDK 27).
  `update-tools` sets global `python` and `python3` to the latest stable
  Python 3 available through uv. On Linux the Nix profile also exposes
  `python3.14` without changing either default. Project `.python-version`
  files still apply to `uv run`. Before removing an old runtime, check IDE SDK paths and
  virtual environments: `brew autoremove --dry-run` cannot see those references.
  Nix supplies `sonar-scanner` on macOS and Linux. The macOS quality gate
  still runs its scanner in a container; `sonar` is a separate CLI.
  To switch binaries back, run
  `nix profile rollback --profile "$HOME/.local/state/nix/profiles/dotfiles"`.
  This leaves repository pins unchanged; restore those separately before rebuilding.
  Update `lintPkgs` separately from the regular package set, keeping
  `nix/ci-pins.json`, CI downloads and checksums in sync.
- **Runtimes** (`nix/runtimes`) — `update-tools` checks upstream for stable Zsh, Go,
  stable PHP and stable Composer on the current
  host (Apple Silicon, Linux ARM64 or Linux x86-64).
  It uses stock nixpkgs packages when versions match. Otherwise it builds
  the pinned source with the nixpkgs recipe, or uses the official Composer
  PHAR. A first source build can take time. Composer must report the same
  PHP version as the CLI. `gopls` tracks its stable Go module release and
  builds with the same Go as the CLI. Zsh uses the official release checksums;
  fzf-tab builds its native module against the same Zsh source. These runtimes
  are checked together before switching. `jq` and `ripgrep` follow nixpkgs.
  See [Setup](#setup) for the switch from system Zsh to Nix Zsh and the
  exception for terminal integrations. `/bin/zsh -f` skips the switch.
  Open a new pane after updates and check `echo $ZSH_VERSION`.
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
  and build output, and never asks a linter to fix files. The edit and Git
  hooks keep their narrower policy above.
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
  The edit and Git hooks still run their own narrower checks.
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
- **Private project shells** — run `dev-env-init` at a Git project root
  after `scripts/link`. It copies `~/.envrc.sample` and `~/.flake.nix.sample`
  to `.envrc` and `.tyamahori/nix/flake.nix`, then locks the inputs locally.
  It refuses existing files or paths that Git would track. If the project
  already has an `.envrc`, merge only into a private file; leave shared files
  alone. Keep only Nix sources in `.tyamahori/nix/`: Nix copies that directory
  into the store. Keep secrets and virtual environments outside it.
  The package list starts empty. Uncomment any combination of PHP with
  Composer, Node.js, Python and Go in `.tyamahori/nix/flake.nix`, or add
  other packages. Leave Node.js and Python commented out to keep using
  pnpm and `uv run` for project versions. For a project-local Composer home,
  add `export COMPOSER_HOME="$PWD/.direnv/.composer"` and then
  `PATH_add "$COMPOSER_HOME/vendor/bin"` to `.envrc`.
  Review both files and run `direnv allow`. Use `direnv exec . <command>`
  in scripts. Leaving the directory restores the previous environment.
  After changing inputs, run `nix flake lock "path:$PWD/.tyamahori/nix"`.
  To upgrade just this project, run `nix flake update --flake "path:$PWD/.tyamahori/nix"`.
  Template updates never overwrite existing projects. Back up `.envrc` and
  `.tyamahori/nix/` together and copy both to new worktrees. Git ignores
  them and the `.direnv/` cache. If an older `.envrc` still selects a shared
  shell from this repository's `nix/flake.nix`, switch to the local template
  and move the package list into the project's Flake. The shared shells
  have been removed.
- **Git** (`nix/git`) — `update-tools` checks stable Git and curl,
  OpenSSL 3.5 LTS patches, the Mozilla CA bundle from curl.se and nixpkgs
  even when Git hasn't changed. These source pins are shared across the
  three runtime platforms. Nix uses the nixpkgs recipes with upstream
  sources when versions differ. New Git, curl and OpenSSL archives must
  match the upstream SHA-256 and release signing key. The CA bundle is
  checked against curl.se's checksum and dated archive.
  `update-tools` checks loaded libraries and HTTPS on the updating host
  before activation. Installing existing pins doesn't repeat these checks.
  Run `./scripts/nix-setup` and open a new shell. `type -a git` should list
  the dedicated profile first. The system `curl` is unchanged. For private roots, configure
  Git's `http.sslCAInfo` for the relevant host; Git doesn't use Keychain trust.
- **Developer tools** (`nix/developer`) — on the same hosts as the runtimes, `update-tools`
  tracks stable upstream versions of `ccusage`, GitHub Copilot CLI, `gh`,
  Hunk (including its skills), Jujutsu (`jj`), `uv`, `pnpm`, Delve
  (`dlv`), Pyright, `tsc`, `zizmor` and `gitleaks`. Linux also tracks `herdr`,
  `portless` and `sentry` (also available as `sentry-cli`).
  macOS keeps its existing installations. Pyright starts with the
  pinned nixpkgs build until npm publishes a newer version.
  Only the global `tsc` follows npm's `typescript@latest`, using the matching
  native package. Project dependencies and the language server's private
  TypeScript installation stay separate.
  Updates apply only to the current host. CI downloads `zizmor` and
  `gitleaks` with the same archive hashes as the Linux x86-64 profile.
  Run the update on that platform to advance the CI pins.
  As with ARM64 tools, failed candidates keep their previous versions.
- **ARM64 CLI tools** (`nix/cli`) — Nix installs DuckDB, ast-grep,
  .NET SDK, AWS Session Manager Plugin and Google `gwscli` from pinned upstream
  binaries on macOS and Linux. It builds gawk, Poppler and FFmpeg from source.
  HarfBuzz follows stable releases on Linux but stays on nixpkgs on macOS
  because 15.2.0 fails CoreText tests. The macOS FFmpeg build lacks the
  `yadif_videotoolbox` filter and `libcurl` protocol. On both platforms, Nix provides
  `hb-info`, `hb-shape`, `hb-subset`, `hb-view`, `hb-raster` and `hb-vector`.
  Run `./scripts/nix-setup` and open a new shell. Check `type -a dotnet ffmpeg`
  and `dotnet --list-runtimes`. Zsh sets `DOTNET_ROOT` for apphosts unless
  already set. Before the next `update-tools`, check `brew list` for old copies
  of `ast-grep`, `duckdb`, `ffmpeg`, `gawk`, `poppler`, `dotnet-sdk`,
  `session-manager-plugin` and `gwscli`. Also check `shfmt`, `glow`, `ripgrep`,
  `fd`, `jq` and `jaq`: macOS now uses the same Nix packages as Linux.
  Retire those copies after checking
  their dependents: Homebrew can reject upgrades of these now-forbidden
  packages. Nothing is uninstalled automatically.
  `update-tools` checks stable releases for the current ARM64 host using
  Homebrew formula/cask metadata, GitHub releases, Microsoft's SDK index and
  the `gws-plugin` provenance manifest. Linux needs `gpg` for new AWS plugin
  signatures. The Google download URL is mutable; a changed checksum alone
  never updates a pin. Nix checks the archive digest and builds each candidate
  before `update-tools` checks the executable's version. Failed candidates
  keep their previous pins and the command reports failure.
  Run on each OS to update both sets of pins.
- **Node.js, npm and npx** — Nix supplies pnpm. `scripts/setup` and `update-tools`
  run `pnpm runtime set node latest -g` outside the project. This tracks the
  latest stable Node.js, including Current releases. To pin a project, put an
  exact version in `.node-version` or `.nvmrc` at its root. The pnpm shim
  selects it automatically for `node`, `npm` and `npx` in that directory and
  its children. `update-tools` keeps npm and npx current in `~/.npm-global`,
  so global CLIs are shared across versions. Run `exec zsh -l` after migration.
- **Official Bun** (`scripts/nix-setup`) — install to `~/.bun/bin` from
  `https://bun.com/install` so security updates do not wait for nixpkgs.
  `update-tools` runs `bun upgrade`. If GitHub returns `HTTPForbidden`,
  the step succeeds only when the public latest release tag confirms the
  installed stable version. Otherwise it reports the original failure.
  Do not add Bun back to Nix or Homebrew.
- **Bun global** (`scripts/pi-setup`) — install and update the [Pi CLI](#pi) directly from npm on macOS and Linux.
- **[Blood](#blood)** (`scripts/blood-setup`) — the official
  toolchain supplies both the compiler and the agent skill.
- **Upstream CLIs on macOS** (`scripts/cli-setup`) — Bun installs `portless`,
  `@google/gemini-cli`, `opensrc` and `ctx7` globally. The shared `opensrc` skill
  retrieves public dependency source; `context7` queries documentation only
  on request, without registering a permanent MCP server. TypeScript Language Server has a private
  TypeScript 6 under `~/.local/share/typescript-language-server` so Nix
  still supplies `tsc`. Claude Code (latest), Codex, Antigravity CLI, Kiro CLI,
  Grok and Cursor Agent use their official distributions in `~/.local/bin`.
  `agent` belongs to Grok; use `cursor-agent` for Cursor. The Cursor launcher
  disables background updates because Cursor would overwrite `agent`.
  Update it with `update-tools`, not `cursor-agent update`.
  To migrate an existing Mac, run `./scripts/cli-setup`, open a new shell,
  and check `type -a` and `--version` for each replacement. Once sessions
  using the old binaries have exited, uninstall only the installed Homebrew
  copies (`portless`, `gemini-cli`, `typescript-language-server` and casks
  `claude-code@latest`, `codex`, `antigravity-cli`, `kiro-cli`, `grok-build`,
  `cursor-cli`). Never use `--zap`: it can delete logins or the new binaries.
- **`~/.Brewfile`** (`scripts/apps`) — macOS-integrated tools and casks:
  anything touching Keychain, launchd, notifications, or a GUI.
  `homebrew/brew.env` lists CLIs owned by other layers in
  `HOMEBREW_FORBIDDEN_FORMULAE` and `HOMEBREW_FORBIDDEN_CASKS`, so brew
  refuses duplicates (`scripts/brew-layering.test.ts` fails when the lists and
  the owners disagree).
- **Difftastic** (`difft`) — Nix supplies it on macOS and Linux. Start with
  `git diff --no-ext-diff`. If reformatting obscures the edits, also run
  `DFT_DISPLAY=inline DFT_COLOR=never git -c diff.external=difft diff`
  with the same revisions, staging options and paths. Check the original
  patch even when Difftastic reports no syntactic changes: a line break
  after `return` can change JavaScript behavior. Git's default is unchanged.
- **Zsh plugins and Hunk** — Nix supplies both on macOS and Linux. Run
  `scripts/nix-setup` and then `scripts/link` to switch the `hunk-review` links
  before retiring the Homebrew copies. Open a new Zsh pane to load the plugins.
- **Apple Silicon** — `update-tools` tracks `ax`, `nu`, `sentry` and `sonar`
  in `nix/mac-tools`. Run `nu` to start Nushell and `exit` to return to
  your shell. Nushell follows stable GitHub releases without changing your
  login shell. See [When to use Nushell](#when-to-use-nushell).
  `update-tools` also checks for newer GNU coreutils, sed and diffutils
  through `macPkgs` even when those apps are unchanged. Use `gdiff -Z`
  to ignore trailing whitespace, `gdate -d` for GNU date parsing and `gsed`
  for GNU sed. The unprefixed `diff`, `date`, `sed` and `ls` stay native.
  Never `--zap` SonarQube CLI.
- **Linux** — Nix supplies herdr on Linux only. apt owns the base packages,
  Docker CE (`scripts/apps`; not the snap) and the opt-in desktop packages
  (`scripts/ubuntu-desktop`). To migrate an older dotfiles Claude Code installation,
  run `~/dotfiles/scripts/claude-linux` and check `~/.local/bin/claude --version`.
  Only after that succeeds, remove the old package with `sudo dpkg --remove claude-code`
  and its dedicated source and key with
  `sudo rm -f /etc/apt/sources.list.d/claude-code.list /etc/apt/keyrings/claude-code.asc`.
  Open a new shell so it forgets `/usr/bin/claude`. The OS provides coreutils,
  sed and `awk`; Nix adds `gawk` without replacing `awk`. The Homebrew
  version of Mole is Mac-only. Install the separate [Linux edition](https://github.com/tw93/Mole/tree/linux#install)
  manually if needed.

### When to use Nushell

Use `nu -n -c` for a one-off join of small JSON and CSV files on Apple Silicon.
For example, to list failed CI jobs with their PR titles, match the CSV's
`number` column to the numeric PR number in the JSON array:

```sh
nu -n -c 'open ci.csv | where status == failed | into int number | join (open prs.json) number | select number title job | to tsv'
```

Use `to tsv` for flat rows and `to json -r` when you need nested values or
types. For a text search, a JSON filter or a count in one file, stick with
`rg`, `jq` or `awk`. Keep shared scripts on the tools their project requires.
