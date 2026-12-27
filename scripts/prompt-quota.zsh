# Run in the background by interactive Zsh and the OMP quota widget.
emulate -L zsh
setopt err_exit pipe_fail
umask 077
cd "$HOME"
export PATH="$HOME/.local/state/nix/profiles/dotfiles/bin:/usr/bin:/bin"
local cli=$1 dir=$HOME/.cache/agent-quota
[[ $cli == grok || $cli == agy ]] || exit 2
mkdir -p "$dir"
# Concurrent panes share the five-minute cooldown, including failed attempts.
zmodload zsh/system
: >> "$dir/$cli.lock"
# OMP rereads the cache on exit, including when the shell started the fetch first.
local wait_seconds=0
[[ $cli == agy ]] && wait_seconds=16
zsystem flock -t "$wait_seconds" "$dir/$cli.lock" || exit 0
local -a recent=( "$dir/$cli.checked"(N.ms-300) )
(( $#recent == 0 )) || exit 0
: > "$dir/$cli.checked"
local tmp
tmp=$(mktemp "$dir/$cli.XXXXXXXX")
trap 'rm -f -- "$tmp"' EXIT

# Persist only fixed window names, usage percentages and reset times, never the CLI response.
timeout 15 "$HOME/.local/bin/$cli" usage --json </dev/null | jq -er --arg cli "$cli" '
  def row($key; $used; $reset):
    select($key != null and ($used | type == "number" and . >= 0 and . <= 100)) |
    (if $reset == null and $used == 0 then 0 else $reset | sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601 end) as $at |
    select($at == 0 or $at > now) | [$key, ($used | round), $at] | @tsv;
  if $cli == "grok" then
    select(.status == "ok" and .period == "weekly") | row("C"; .usedPercent; .resetsAt)
  else
    select(.status == "SUCCESS") | .command.data.groups[].buckets[] |
    ({"gemini-weekly":"GW", "gemini-5h":"G5", "3p-weekly":"CW", "3p-5h":"C5"}[.id]) as $key |
    (.remaining_fraction | numbers) as $left | row($key; (1 - $left) * 100; .reset_time)
  end
' > "$tmp"
mv -f "$tmp" "$dir/$cli"
