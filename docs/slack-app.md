# Slack.app CLI (Apple Silicon)

Build separately with Blood and Xcode Command Line Tools (macOS 27.3 SDK or newer):

```sh
cd tools/slack-app
blood build --release -o "$HOME/.local/bin/slack-app"
```

## Cache watcher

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

## Accessibility and permissions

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

## Workspaces, reading, and drafting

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
