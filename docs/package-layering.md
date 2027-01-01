# Package layering

Each tool has one owner per platform. See the [installation policy](../README.md#package-layering)
for platform coverage. Run the commands below from the dotfiles root.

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
  See [Setup](../README.md#setup) for the switch from system Zsh to Nix Zsh and the
  exception for terminal integrations. `/bin/zsh -f` skips the switch.
  Open a new pane after updates and check `echo $ZSH_VERSION`.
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
- **Bun global** (`scripts/pi-setup`) — install and update the [Pi CLI](../README.md#pi) directly from npm on macOS and Linux.
- **[Blood](../README.md#blood)** (`scripts/blood-setup`) — the official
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
  login shell. See [When to use Nushell](../README.md#when-to-use-nushell).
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

## Why the flake has several nixpkgs inputs

The input names in `nix/flake.nix` mark which recipes can change together.
Two inputs can point at the same revision today and still need separate
lock entries on the next update.

- `nixpkgs` supplies the common profile and Ubuntu desktop. `gitPkgs` and
  `macPkgs` can advance independently when transport libraries or GNU tools
  change. `runtimesPkgs` moves with runtime candidates. A failed group check
  can then restore that group's recipes without rolling back the others.
- `developerPkgs` and `cliPkgs` keep the build recipes for developer tools
  and ARM64 binaries and source builds stable while upstream pins change.
  `masPkgs` isolates the Mac App Store client from general updates.
  Test a shared revision on the affected hosts before removing these pins.
- `lintPkgs` must match the CI versions. Keep `hadolintPkgs` separate until
  the same revision supplies all four versions in `nix/ci-pins.json`.
  `semgrepPkgs` isolates the macOS MCP 1.x override. Revisit it when the
  common package passes the repository scan on macOS.

Consolidate inputs when they can share an update and rollback schedule
and the affected builds and runtime probes pass together. Each distinct
revision adds a nixpkgs tree to a cold evaluation.

Run `scripts/nix-check` locally as in CI. It evaluates the three default
derivations and the x86-64 Ubuntu desktop without building them, updating
the lock or allowing import from derivation. It checks `nix/**/*.nix`
with nixfmt and deadnix from the locked `nixpkgs`. These tools need binary
substitutes and do not enter the profile. To format the sources, run:

```sh
nix shell --no-update-lock-file --no-write-lock-file --inputs-from "path:$PWD/nix" \
  nixpkgs#nixfmt -c find nix -type f -name '*.nix' -exec nixfmt --verify {} +
```
