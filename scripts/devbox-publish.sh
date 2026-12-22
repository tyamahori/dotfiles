#!/bin/bash
# Called by update-tools with its private scratch directory.
set -euo pipefail
repo=$1
scratch=$2
snapshot=$scratch/snapshot
# macOS Bash 3.2 does not apply errexit to a failed [[ ... ]].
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
	pending=$(git status --porcelain --untracked-files=all -- devbox)
	[[ -z $pending ]] || exit 1
	mkdir "$snapshot"
	git archive "$base" -- devbox | tar -x -C "$snapshot"
	printf '%s\n' "$base" >"$scratch/base"
	exit 0
fi

# Build the expected tree from the original revision plus the updater's verified
# edits. Never take an untracked file from the live flake directories.
expected_tree() {
	export GIT_INDEX_FILE="$scratch/index"
	git read-tree "$base" || return 1
	git --work-tree="$snapshot" add -A -- devbox || return 1
	git write-tree
}

[[ $3 == publish ]] || exit 1
base=$(<"$scratch/base")
expected=$(expected_tree)
original=$(git rev-parse "$base^{tree}")
[[ $expected != "$original" ]] || exit 0
check_base
git diff --cached --quiet "$base" -- devbox
GIT_INDEX_FILE="$scratch/index" git diff --quiet "$expected" -- devbox
remote=$(git remote get-url --push --all origin)
[[ -n $remote && $remote != *$'\n'* && $remote == "$(git remote get-url origin)" ]] || exit 1
tip=$(git ls-remote --exit-code origin refs/heads/main)
[[ $tip == "$base"$'\t'refs/heads/main ]] || exit 1

# --only leaves unrelated staging intact. New flake paths need intent-to-add.
git diff-tree -r --no-renames --diff-filter=A --name-only -z "$base" "$expected" >"$scratch/new"
if [[ -s $scratch/new ]]; then
	git --literal-pathspecs add -N --pathspec-from-file="$scratch/new" --pathspec-file-nul
fi
git diff --quiet "$expected" -- devbox
git commit --only -m 'Devbox のパッケージを更新する' \
	-m 'ほかの環境でも同じバージョンを使えるよう、update-tools で更新した依存関係をまとめて固定する。' -- devbox
commit=$(git rev-parse HEAD)
[[ $(git show -s --format=%P "$commit") == "$base" && $(git rev-parse "$commit^{tree}") == "$expected" ]] || exit 1
[[ $(git remote get-url --push --all origin) == "$remote" ]] || exit 1
git push --no-follow-tags origin "$commit:refs/heads/main"
