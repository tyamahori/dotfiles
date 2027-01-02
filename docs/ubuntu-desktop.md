# Ubuntu GNOME desktop setup

On an **Ubuntu 26.04 amd64 GNOME workstation**, run `./scripts/ubuntu-desktop`
after [Setup](../README.md#setup). Neither setup nor devvm installs these desktop packages. This
command uses sudo to refresh apt and install or update only the listed apps
and their dependencies. It checks the [Google](https://www.google.com/linuxrepositories/),
[1Password](https://support.1password.com/install-linux/) and
[Anthropic](https://code.claude.com/docs/en/desktop-linux) signing keys and
can re-enable the standard disabled `1password.sources`. It stops for a custom
repository definition instead of replacing it.

| Owner | Desktop applications | Updates |
| --- | --- | --- |
| Vendor apt | Chrome stable, 1Password, Claude Desktop, ChatGPT (if installed) | `update-tools` |
| Ubuntu archive | Ghostty, IBus Mozc, GNOME Extension Manager, Sushi (Space to preview in Files) | `update-tools` |
| [Sheprd releases](https://github.com/sheprd-labs/sheprd/releases) | Sheprd GUI in `~/.local/opt/sheprd` | `update-tools` |
| Snap | Firefox, Chromium, Discord (Snapcrafters) | `update-tools` and snapd automatic refresh |
| Flatpak | Installed user and system apps and runtimes | `update-tools` |
| Optional Mac layout | Existing Vicinae and WhiteSur Nix profile | `update-tools` |

Launch `claude-desktop`, sign in and select **Code**. The `claude` CLI is
installed separately. If you opted out of Anthropic's apt repository, review
`/etc/default/claude-desktop` before setup. Setup stops rather than overriding
an existing configuration when adding the repository.

For Codex in the GUI, install [OpenAI's ChatGPT `.deb`](https://learn.chatgpt.com/docs/linux/linux-app)
once, then launch `chatgpt`. `update-tools` and `update-tools --ubuntu-desktop`
check the signing key and update the installed app through apt. Removing
`/etc/apt/sources.list.d/chatgpt.sources` opts out. The Codex CLI updates separately.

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

## Desktop profiles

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
