# OrbStack VM (Ubuntu 24.04)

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
machine, follow [Setup](../README.md#setup) instead and enter your password when prompted.

Some parts stay macOS-only by design, and Linux skips them: the Brewfile
(apps, Keychain/GUI tools) and the launchd jobs (`scripts/link` has no systemd
equivalent, so the weekly/quarterly reviews do not run). The Linux
`scripts/sonar-quality-gate` client needs a reachable server and a token.
For isolated project VMs, [run the analysis on the Mac](sonarqube.md).
On Linux, Ghostty comes from the Ubuntu archive rather than Nix: the
nixpkgs build needs the host's mesa through `LD_LIBRARY_PATH`, which leaked
into every shell and broke nix binaries once nixpkgs' glibc was newer than the
host's.

> Note: the docker group membership only takes effect after the next login —
> reconnect with `orb -m dev` or run `newgrp docker` once.

## One VM per project (`devvm`)

[VM setup, sign-in and daily operations (日本語)](devvm.md)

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
See [OMP in the VM](devvm.md#プロジェクト-vm-の-omp-を使う).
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
all CLI browsers; see [the VM guide](devvm.md) for existing settings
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

## Updating VM tools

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
For older VMs, follow the one-time apt removal steps in [Package layering](package-layering.md) inside the guest.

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

## Project VM snapshots (OrbStack 2.3+)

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
