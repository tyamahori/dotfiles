#!/bin/bash
set -euo pipefail

die() { echo "isolated-autoresearch: $*" >&2; exit 1; }
[[ $# == 1 || $# == 2 ]] || die 'usage: run.sh BASE_SHA [GOAL]'
[[ ${HERDR_ENV:-} == 1 && -n ${HERDR_WORKSPACE_ID:-} ]] || die 'run in a new Herdr worktree'
[[ -z ${GIT_DIR+x}${GIT_WORK_TREE+x}${GIT_INDEX_FILE+x}${GIT_COMMON_DIR+x} ]] || die 'unexpected Git overrides'
root=$(pwd -P)
[[ -f .git && $(git rev-parse --show-toplevel) == "$root" ]] || die 'expected a linked worktree root'
branch=$(git symbolic-ref --quiet --short HEAD) || die 'detached HEAD'
[[ $branch == autoresearch/* ]] || die 'not an autoresearch branch'
head=$(git rev-parse --verify HEAD)
[[ $head == "$1" ]] || die 'HEAD differs from approved base'
herdr worktree list --cwd "$root" | jq -e --arg root "$root" --arg id "$HERDR_WORKSPACE_ID" --arg branch "$branch" '
	any(.result.worktrees[]; .is_linked_worktree == true and .open_workspace_id == $id and .path == $root and .branch == $branch)
' >/dev/null || die 'not the current Herdr worktree'
changes=$(git status --porcelain --ignored --untracked-files=all --ignore-submodules=none)
[[ -z $changes ]] || die 'expected a pristine worktree, including ignored files'
[[ ! -e autoresearch.sh && ! -L autoresearch.sh ]] || die 'existing benchmark harness'
echo "Ready: $branch $head"
[[ $# == 2 ]] || exit 0
[[ $2 =~ [^[:space:]] ]] || die 'empty goal'

# Keep the experiment database outside the tree and never resume an older run.
umask 077
state=$(mktemp -d "$HOME/.omp/experiment.XXXXXXXX")
export OMP_AUTORESEARCH_DB_DIR="$state"
echo "Experiment logs: $state"
exec omp -p --max-time 10m -e "$(dirname "$0")/limit.ts" \
	"/autoresearch init_experiment では必ず max_iterations=5 を指定。新しいセグメント、委譲、ブランチ切替、外部への書き込みは禁止。既存テストを変更せず毎回通す。目的: $2" </dev/null
