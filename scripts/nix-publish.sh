#!/bin/bash
# Called by update-tools with its private scratch directory.
set -euo pipefail
repo=$1
scratch=$2
snapshot=$scratch/snapshot
[[ -e $repo/.git && -z ${GIT_DIR:-}${GIT_WORK_TREE:-}${GIT_INDEX_FILE:-} ]] || exit 1
cd "$repo"

check_base() {
	[[ $(git symbolic-ref -q HEAD) == refs/heads/main ]] || exit 1
	[[ $(git rev-parse --symbolic-full-name '@{upstream}') == refs/remotes/origin/main ]] || exit 1
	[[ $(git rev-parse HEAD) == "$base" && $(git rev-parse refs/remotes/origin/main) == "$base" ]] || exit 1
}

if [[ $3 == prepare ]]; then
	base=$(git rev-parse HEAD)
	check_base
	[[ -z $(git status --porcelain --untracked-files=all -- nix) ]] || exit 1
	mkdir "$snapshot"
	git archive "$base" -- nix | tar -x -C "$snapshot"
	printf '%s\n' "$base" >"$scratch/base"
	exit 0
fi

[[ $3 == publish ]] || exit 1
base=$(<"$scratch/base")
export GIT_INDEX_FILE="$scratch/index"
git read-tree "$base"
git --work-tree="$snapshot" add -A -- nix
expected=$(git write-tree)
unset GIT_INDEX_FILE
original=$(git rev-parse "$base^{tree}")
[[ $expected != "$original" ]] || exit 0

# Only release pins and the shared input lock may come from the snapshot.
git diff-tree -r --no-renames --name-only -z "$base" "$expected" >"$scratch/changed"
while IFS= read -r -d '' path; do
	case "$path" in
		nix/flake.lock | nix/git/pins.json | nix/developer/aarch64-darwin.json | nix/developer/aarch64-linux.json | nix/developer/x86_64-linux.json | nix/runtimes/aarch64-darwin.json | nix/runtimes/aarch64-linux.json | nix/runtimes/x86_64-linux.json | nix/cli/darwin.json | nix/cli/linux.json | nix/mac-tools/darwin.json) ;;
		*) echo "nix-publish: refusing unexpected snapshot change: $path" >&2; exit 1 ;;
	esac
done <"$scratch/changed"
check_base
git diff --cached --quiet "$base" -- nix
GIT_INDEX_FILE="$scratch/index" git diff --quiet "$expected" -- nix
remote=$(git remote get-url --push --all origin)
[[ -n $remote && $remote != *$'\n'* && $remote == "$(git remote get-url origin)" ]] || exit 1
tip=$(git ls-remote --exit-code origin refs/heads/main)
[[ $tip == "$base"$'\t'refs/heads/main ]] || exit 1

git diff-tree -r --no-renames --diff-filter=A --name-only -z "$base" "$expected" >"$scratch/new"
if [[ -s $scratch/new ]]; then
	git --literal-pathspecs add -N --pathspec-from-file="$scratch/new" --pathspec-file-nul
fi
git diff --quiet "$expected" -- nix
git commit --only -m 'Nix のパッケージを更新する' \
	-m 'ほかの環境でも同じバージョンを使えるよう、検証した依存関係を固定する。' -- nix
commit=$(git rev-parse HEAD)
[[ $(git show -s --format=%P "$commit") == "$base" && $(git rev-parse "$commit^{tree}") == "$expected" ]] || exit 1
[[ $(git remote get-url --push --all origin) == "$remote" ]] || exit 1
git push --no-follow-tags origin "$commit:refs/heads/main"
