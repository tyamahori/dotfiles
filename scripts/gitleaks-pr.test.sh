#!/usr/bin/env bash
set -euo pipefail

scan=$(cd "$(dirname "$0")" && pwd)/gitleaks-pr
repo=$(mktemp -d)
trap 'rm -rf -- "$repo"' EXIT
cd "$repo"
export HOME="$repo" GIT_CONFIG_NOSYSTEM=1
git init -q
git config user.name fixture
git config user.email fixture@example.org

# Create a diverged base and PR without touching the index.
empty=$(git mktree </dev/null)
root=$(git commit-tree "$empty" -m root)
token="ghp_$(openssl rand -hex 18)"
blob=$(printf 'token=%s\n' "$token" | git hash-object -w --stdin)
tree=$(printf '100644 blob %s\tfixture.txt\n' "$blob" | git mktree)
base_tree=$(printf '100644 blob %s\tbase.txt\n' "$blob" | git mktree)
base=$(git commit-tree "$base_tree" -p "$root" -m base)
plain=$(printf 'hello\n' | git hash-object -w --stdin)
safe=$(printf '100644 blob %s\tfixture.txt\n' "$plain" | git mktree)
clean=$(git commit-tree "$safe" -p "$root" -m clean)
added=$(git commit-tree "$tree" -p "$clean" -m added)
deleted=$(git commit-tree "$empty" -p "$added" -m deleted)

"$scan" "$base" "$clean"
inherited=$(printf '100644 blob %s\tbase.txt\n100644 blob %s\tfixture.txt\n' "$blob" "$plain" | git mktree)
synced=$(git commit-tree "$inherited" -p "$clean" -p "$base" -m sync)
"$scan" "$base" "$synced"

expect_leak() {
  local status=0
  "$scan" "$base" "$1" >report 2>&1 || status=$?
  [[ $status == 1 ]]
  grep -q "$2" report
  grep -q REDACTED report
  if grep -qF "$token" report; then exit 1; fi
}
expect_leak "$deleted" "$added"

# Both parents added different harmless text. Only the resolution leaks.
other=$(printf 'world\n' | git hash-object -w --stdin)
side_tree=$(printf '100644 blob %s\tfixture.txt\n' "$other" | git mktree)
side=$(git commit-tree "$side_tree" -p "$root" -m side)
merge=$(git commit-tree "$tree" -p "$clean" -p "$side" -m resolution)
removed=$(git commit-tree "$empty" -p "$merge" -m removed)
expect_leak "$removed" "$merge"

expect_invalid_range() {
  local result=0
  "$scan" "$@" || result=$?
  [[ $result == 2 ]]
}
expect_invalid_range --all "$clean"
expect_invalid_range "$base" "$tree"
expect_invalid_range "$base" 0000000000000000000000000000000000000000

octopus=$(git commit-tree "$tree" -p "$clean" -p "$side" -p "$base" -m octopus)
after=$(git commit-tree "$empty" -p "$octopus" -m removed)
expect_invalid_range "$base" "$after" 2>error
grep -q "$octopus" error
grep -qi 'split' error
"$scan" "$octopus" "$after"

printf '%s\n' "$clean" >.git/shallow
expect_invalid_range "$base" "$clean"
