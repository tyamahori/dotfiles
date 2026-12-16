#!/bin/bash
# Shared by update-tools and cli-setup. Each lane owns one process group;
# only the foreground shell reports failures, in the original update order.
update_started=$SECONDS
job_dir=$(mktemp -d) || exit 1
cleanup_jobs() { rm -rf "$job_dir"; }
trap cleanup_jobs EXIT

cancel_updates() {
	local signal=$1 pid groups=()
	trap '' INT TERM HUP
	jobs -p >"$job_dir/active"
	while read -r pid; do
		if kill -TERM -- "-$pid" 2>/dev/null; then
			groups+=("$pid")
		fi
	done <"$job_dir/active"
	# A lane shell can exit before a TERM-ignoring installer it started.
	if ((${#groups[@]})); then
		sleep 1
		for pid in "${groups[@]}"; do
			kill -KILL -- "-$pid" 2>/dev/null || true
		done
	fi
	wait
	# Propagate a real signal to a calling Bash waiting for cli-setup.
	trap - "$signal"
	kill -s "$signal" "$$"
}
trap 'cancel_updates INT' INT
trap 'cancel_updates TERM' TERM
trap 'cancel_updates HUP' HUP

# Call in a subshell: fail fast within an installer but not across steps.
job() {
	set -e
	step=$1
	start=$SECONDS
	trap 'printf "%s %s\n" "$?" "$((SECONDS - start))" >"$job_dir/$step.result"' EXIT
	exec </dev/null >"$job_dir/$step.out" 2>"$job_dir/$step.err"
}

status=0
fail() {
	echo "${0##*/}: $2 failed (exit $1)" >&2
	[[ $status != 0 ]] || status=$1
}

record_time() {
	printf '%5ds  %s\n' "$2" "$1" >>"$job_dir/times"
}

timed() {
	local start=$SECONDS rc
	"$@"
	rc=$?
	record_time "${1##*/}${2:+ ${*:2}}" "$((SECONDS - start))"
	return "$rc"
}

show_log() {
	if [[ -s $job_dir/$1.$2 ]]; then
		printf '==> %s\n' "$1"
		cat "$job_dir/$1.$2"
	fi
}

finish_lanes() {
	local step rc elapsed
	wait
	for step in "$@"; do
		show_log "$step" out
		show_log "$step" err >&2
		if [[ -f $job_dir/$step.result ]] && read -r rc elapsed <"$job_dir/$step.result"; then
			record_time "$step" "$elapsed"
			[[ $rc == 0 ]] || fail "$rc" "$step"
		else
			fail 1 "$step (missing result)"
		fi
	done
}

show_times() {
	printf '\n%s: elapsed time (parallel steps overlap)\n' "${0##*/}"
	cat "$job_dir/times"
	printf '%5ds  total\n' "$((SECONDS - update_started))"
}
