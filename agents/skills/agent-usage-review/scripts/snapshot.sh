#!/usr/bin/env bash
# agent-usage-review の計測スナップショット。合計は ccusage、警告フラグ診断は raw JSONL。
# 出力は markdown 一枚。通常は保存済みの評価だけを読む。
set -u

feedback_arg=""
if [[ "${1:-}" == "--evaluate-feedback" ]]; then
	feedback_arg="--evaluate"
	shift
fi

case "$#" in
	0) DAYS=7 ;;
	2)
		if [ "$1" = "--days" ] && [[ "$2" =~ ^[1-9][0-9]*$ ]]; then
			DAYS="$2"
		else
			echo "usage: snapshot.sh [--days N]  (N: positive integer)" >&2
			exit 2
		fi
		;;
	*)
		echo "usage: snapshot.sh [--days N]  (N: positive integer)" >&2
		exit 2
		;;
esac
if date -v-1d +%Y%m%d >/dev/null 2>&1; then
	SINCE=$(date -v-"$((DAYS - 1))"d +%Y%m%d)
	CUTOFF=$(date -v-"$((DAYS - 1))"d +%Y-%m-%d)
else
	SINCE=$(date -d "-$((DAYS - 1)) days" +%Y%m%d)
	CUTOFF=$(date -d "-$((DAYS - 1)) days" +%Y-%m-%d)
fi
if /bin/date -j -f "%Y-%m-%d %H:%M:%S" "$CUTOFF 00:00:00" +%s >/dev/null 2>&1; then
	CUTOFF_EPOCH=$(/bin/date -j -f "%Y-%m-%d %H:%M:%S" "$CUTOFF 00:00:00" +%s)
else
	CUTOFF_EPOCH=$(date -d "$CUTOFF 00:00:00" +%s)
fi
CUTOFF_MS="$((CUTOFF_EPOCH * 1000))"

LOW_CACHE_MIN_INPUT=100000
LOW_CACHE_PERCENT=70
LARGE_TOOL_RESULT_SIZE=50000
CONTEXT_JUMP_TOKENS=50000
CONTEXT_PEAK_TOKENS=200000
AGY_TOKENS_PER_GEN_LIMIT=150000


# Nix profileのccusageを直接実行。PATHから消えた場合はbunx経由へfallbackし、
# 日次合計・コスト上位の節が無音で空になる事故を防ぐ。
if command -v ccusage >/dev/null 2>&1; then
	CCUSAGE="ccusage"
else
	CCUSAGE="bunx ccusage"
fi

# Claude Code は CLAUDE_CONFIG_DIR のプロファイルごとに履歴を持つ（dotfiles/.zshrc の
# alias、scripts/link の claude_homes）。全プロファイルを走査し、ccusage にも渡す。
# 片方だけだと、実行したプロファイルの合計しか出ず、他プロファイルの警告も消える。
CLAUDE_PROJECT_DIRS=()
CLAUDE_PROFILES=""
for profile in "$HOME/.claude" "$HOME/.claude-team" "$HOME/.claude-personal"; do
	[ -d "$profile/projects" ] || continue
	CLAUDE_PROJECT_DIRS+=("$profile/projects")
	CLAUDE_PROFILES="${CLAUDE_PROFILES:+$CLAUDE_PROFILES,}$profile"
done
[ -z "$CLAUDE_PROFILES" ] || export CLAUDE_CONFIG_DIR="$CLAUDE_PROFILES"

# 明示的な skill 起動、または SKILL.md / skill:// の読込だけを発火シグナルとして数える。
# 会話本文、tool 引数、パス、session ID は集計キーにだけ使い、snapshot へ出力しない。
claude_skill_activation_records() {
	[ "${#CLAUDE_PROJECT_DIRS[@]}" -gt 0 ] || return
	find "${CLAUDE_PROJECT_DIRS[@]}" -name '*.jsonl' -newermt "$CUTOFF" -print0 2>/dev/null |
		while IFS= read -r -d '' file; do
			jq -r --arg session "$file" --argjson cutoff_epoch "$CUTOFF_EPOCH" '
				def epoch: sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601;
				. as $record
				| select((try (.timestamp | epoch) catch 0) >= $cutoff_epoch)
				| select(.type == "user"
					and (.toolUseResult.success // false) == true
					and ((.toolUseResult.commandName // "") | test("^[A-Za-z0-9][A-Za-z0-9._:-]*$")))
				| [
					"Claude Code",
					$record.toolUseResult.commandName,
					$session,
					"skill_tool",
					(.uuid // .timestamp)
				]
				| @tsv
			' "$file" 2>/dev/null
		done
}

codex_skill_activation_records() {
	[ -d "$HOME/.codex/sessions" ] || return
	find "$HOME/.codex/sessions" -name '*.jsonl' -newermt "$CUTOFF" -print0 2>/dev/null |
		while IFS= read -r -d '' file; do
			jq -r --arg session "$file" --argjson cutoff_epoch "$CUTOFF_EPOCH" '
				def epoch: sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601;
				. as $record
				| select((try (.timestamp | epoch) catch 0) >= $cutoff_epoch)
				| select(.type == "response_item"
					and (.payload.type == "function_call" or .payload.type == "custom_tool_call"))
				| ((.payload.input // .payload.arguments // "") | tostring) as $raw
				| (
					[($raw | scan("skills/[A-Za-z0-9][A-Za-z0-9._:-]*/SKILL\\.md")
						| sub("^skills/"; "") | sub("/SKILL\\.md$"; ""))]
					+ [($raw | scan("skill://[A-Za-z0-9][A-Za-z0-9._-]*")
						| sub("^skill://"; ""))]
				)
				| unique[]
				| [
					"Codex",
					.,
					$session,
					"skill_file_read",
					(($record.payload.id // $record.payload.call_id // $record.timestamp) + ":" + .)
				]
				| @tsv
			' "$file" 2>/dev/null
		done
}

omp_skill_activation_records() {
	[ -d "$HOME/.omp/agent/sessions" ] || return
	find "$HOME/.omp/agent/sessions" -name '*.jsonl' -newermt "$CUTOFF" -print0 2>/dev/null |
		while IFS= read -r -d '' file; do
			jq -r --arg session "$file" --argjson cutoff_epoch "$CUTOFF_EPOCH" '
				def epoch: sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601;
				. as $record
				| select((try (.timestamp | epoch) catch 0) >= $cutoff_epoch)
				| (
					if .type == "custom_message"
						and .customType == "skill-prompt"
						and ((.content // "") | test("User invoked the \"[A-Za-z0-9][A-Za-z0-9._:-]*\" skill"))
					then {
						skill: ((.content | capture("User invoked the \"(?<name>[A-Za-z0-9][A-Za-z0-9._:-]*)\" skill")).name),
						signal: "skill_prompt"
					}
					elif .type == "custom"
						and .customType == "tool_execution_start"
						and .data.toolName == "read"
						and ((.data.args.path // "") | test("^skill://[A-Za-z0-9][A-Za-z0-9._-]*(:.+)?$"))
					then {
						skill: ((.data.args.path // "") | sub("^skill://"; "") | sub(":.*$"; "")),
						signal: "skill_file_read"
					}
					else empty
					end
				)
				| [
					"OMP",
					.skill,
					$session,
					.signal,
					(($record.id // $record.timestamp) + ":" + .skill)
				]
				| @tsv
			' "$file" 2>/dev/null
		done
}

skill_activation_summary() {
	{
		claude_skill_activation_records
		codex_skill_activation_records
		omp_skill_activation_records
	} | awk -F '\t' '
		NF == 5 {
			key = $1 SUBSEP $2
			event = key SUBSEP $5
			session = key SUBSEP $3
			signal = key SUBSEP $4
			if (!seen_event[event]++) activations[key]++
			if (!seen_session[session]++) sessions[key]++
			if (!seen_signal[signal]++) {
				signals[key] = signals[key] (signals[key] == "" ? "" : ",") $4
			}
		}
		END {
			for (key in activations) {
				split(key, fields, SUBSEP)
				printf "%s\t%s\t%d\t%d\t%s\n",
					fields[1], fields[2], activations[key], sessions[key], signals[key]
			}
		}
	' | sort -t $'\t' -k3,3nr -k1,1 -k2,2
}

echo "# usage snapshot ${SINCE}..$(date +%Y%m%d)"
echo
echo "## 日次合計 (agent 別)"
echo
echo 'date	model	fresh_input	cache_read	cache_write	output	raw_total	cache_read_share	cost'
# jq は空入力でも 0 で終わるため、パイプの `||` では ccusage の失敗を拾えない。先に出力を受ける。
CCUSAGE_DAILY="$($CCUSAGE daily --since "$SINCE" --json 2>/dev/null)"
if [ -z "$CCUSAGE_DAILY" ]; then
	echo "(取得不能: \`$CCUSAGE daily\` が出力を返さない)"
elif ! printf '%s\n' "$CCUSAGE_DAILY" | jq -r '
	.daily[]
	| .period as $d
	| .modelBreakdowns // [] | .
	| map(
		(.inputTokens // 0) as $fresh
		| (.cacheReadTokens // 0) as $cr
		| (.cacheCreationTokens // 0) as $cw
		| (.outputTokens // 0) as $out
		| ($fresh + $cr + $cw) as $seen
		| "\($d)\t\(.modelName // "?")\t\($fresh)\t\($cr)\t\($cw)\t\($out)\t\($seen + $out)\t\(if $seen > 0 then ($cr * 100 / $seen | round) else 0 end)%\t$\((.cost // 0) * 100 | round / 100)"
	)
	| .[]' 2>/dev/null; then
	$CCUSAGE daily --since "$SINCE" 2>/dev/null | grep -v '^\s*$'
fi

echo
echo "## コスト上位セッション"
echo
echo 'agent	session	fresh_input	cache_read	cache_write	output	cache_read_share	cost'
CCUSAGE_SESSION="$($CCUSAGE session --since "$SINCE" --json 2>/dev/null)"
if [ -z "$CCUSAGE_SESSION" ] || ! printf '%s\n' "$CCUSAGE_SESSION" | jq -r '
	.session
	| sort_by(-.totalCost) | .[0:8][]
	| (.inputTokens // 0) as $fresh
	| (.cacheReadTokens // 0) as $cr
	| (.cacheCreationTokens // 0) as $cw
	| ($fresh + $cr + $cw) as $seen
	| "\(.agent)\t\(.period)\t\($fresh)\t\($cr)\t\($cw)\t\(.outputTokens // 0)\t\(if $seen > 0 then ($cr * 100 / $seen | round) else 0 end)%\t$\((.totalCost // 0) * 100 | round / 100)"' 2>/dev/null; then
	echo "(取得不能: \`$CCUSAGE session\` が出力を返さない)"
fi

echo
agy_generations() (
	local db=$1 count tmp
	local sql='select count(*) from gen_metadata'
	if count=$(sqlite3 -init /dev/null -readonly "$db" "$sql" 2>&1); then
		[[ "$count" =~ ^[0-9]+$ ]] || return 1
		printf '%s\n' "$count"
		return
	fi

	# macOS の sqlite3 は終了済みの WAL を補助ファイルなしで開けないことがある。
	# immutable は更新中の WAL を無視するため、元 DB には指定しない。
	[[ $count == *'(14)'* && ! -e $db-wal && ! -e $db-shm && ! -e $db-journal ]] || return 1
	umask 077
	tmp=$(mktemp -d) || return 1
	trap 'rm -f "$tmp/session.db"; rmdir "$tmp"' EXIT
	cd "$tmp" || return 1
	if [[ $OSTYPE == darwin* ]]; then
		cp -c "$db" session.db || return 1
	else
		cp "$db" session.db || return 1
	fi
	[[ ! -e $db-wal && ! -e $db-shm && ! -e $db-journal ]] || return 1
	sqlite3 -init /dev/null -readonly 'file:session.db?immutable=1' "$sql"
)

echo "## agy (Antigravity) セッション"
echo "# ccusage は単価未登録の model を \$0 と数えるため、コスト上位に出ない。トークン順に並べ、1 生成あたり ${AGY_TOKENS_PER_GEN_LIMIT} トークン超を文脈肥大の疑いとして数える"
echo
if [ -z "$CCUSAGE_SESSION" ]; then
	echo "(取得不能: \`$CCUSAGE session\` が出力を返さない)"
else
	agy_table="$(printf '%s\n' "$CCUSAGE_SESSION" | jq -r '.session[]? | select(.agent == "antigravity") | [.period, (.totalTokens // 0)] | @tsv' 2>/dev/null |
		while IFS=$'\t' read -r id tokens; do
			# ccusage は両方の保存先をまとめる。同じ ID は CLI 側を優先し、生成数を足さない。
			gens="-"
			if [[ "$id" =~ ^[a-zA-Z0-9_-]+$ ]]; then
				for db in "$HOME"/.gemini/{antigravity-cli,antigravity}/conversations/"$id.db"; do
					[ -f "$db" ] || continue
					gens="$(agy_generations "$db" 2>/dev/null)" || gens="-"
					break
				done
			fi
			printf '%s\t%s\t%s\n' "$id" "$gens" "$tokens"
		done | sort -t $'\t' -k3,3nr -k1,1)"
	if [ -z "$agy_table" ]; then
		echo "(期間内のセッションなし)"
	else
		printf '%s\n' "$agy_table" | awk -F '\t' -v limit="$AGY_TOKENS_PER_GEN_LIMIT" '
			BEGIN { OFS = "\t" }
			{
				n++; tokens += $3
				if ($2 == "-") unknown++
				else gens += $2
				per = $2 + 0 > 0 ? int($3 / $2) : "-"
				if ($2 + 0 > 0 && $3 / $2 > limit) over++
				if (n <= 8) top[n] = $1 OFS $2 OFS $3 OFS per
			}
			END {
				print "sessions", "known_generations", "total_tokens", "over_per_gen_limit", "unknown_sessions"
				print n, (unknown == n ? "-" : gens), tokens, over + 0, unknown + 0
				print ""
				print "session", "generations", "total_tokens", "tokens_per_gen"
				for (i = 1; i <= n && i <= 8; i++) print top[i]
			}'
	fi
fi

echo
echo "## 警告フラグ: Claude セッション"
echo "# 基準: 人間の入力が日跨ぎ(days>1) / cache 書き込み>1M / 20k 字超の人間入力 / cache read率<${LOW_CACHE_PERCENT}% (input>${LOW_CACHE_MIN_INPUT}) / 同一長大contextで複数model / 最終context>${CONTEXT_PEAK_TOKENS} / 1時間超のidle後に${CONTEXT_PEAK_TOKENS}超contextを再開"
echo
[ "${#CLAUDE_PROJECT_DIRS[@]}" -eq 0 ] || find "${CLAUDE_PROJECT_DIRS[@]}" -name '*.jsonl' -newermt "$CUTOFF" 2>/dev/null | while IFS= read -r f; do
	jq -rs --arg f "$(basename "$f" .jsonl)" \
		--argjson cutoff_epoch "$CUTOFF_EPOCH" \
		--argjson cache_min "$LOW_CACHE_MIN_INPUT" \
		--argjson low_cache_percent "$LOW_CACHE_PERCENT" \
		--argjson context_peak "$CONTEXT_PEAK_TOKENS" '
		def epoch: sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601;
		def ctx: .message.usage
			| ((.input_tokens // 0) + (.cache_read_input_tokens // 0) + (.cache_creation_input_tokens // 0));
		. as $records
		| [$records[] | select(.type=="assistant" and .message.usage
			and (try (.timestamp | epoch) catch 0) >= $cutoff_epoch)]
			| unique_by(.message.id) | sort_by(.timestamp) as $a
		| [$records[] | select(.type=="user"
			and (.origin.kind=="human" or .promptSource=="typed")
			and (try (.timestamp | epoch) catch 0) >= $cutoff_epoch)] as $human
		| select(($a | length) > 0)
		| ([$human[] | try (.timestamp | epoch | localtime | strftime("%Y-%m-%d")) catch empty]
			| unique | length) as $days
		| ([$a[].message.usage.input_tokens // 0] | add // 0) as $fresh
		| ([$a[].message.usage.cache_read_input_tokens // 0] | add // 0) as $cr
		| ([$a[].message.usage.cache_creation_input_tokens // 0] | add // 0) as $cw
		| ($fresh + $cr + $cw) as $seen
		| (if $seen > 0 then $cr / $seen else 1 end) as $hit
		| ([$a[].message.model // "?" | select(. != "<synthetic>")] | unique | length) as $models
		| ([$human[]
			| .message.content
			| if type=="string" then length
			  elif type=="array" then ([.[]? | .text? // "" | length] | add // 0)
			  else 0 end
			| select(. > 20000)] | length) as $big
		| ($a[-1] | ctx) as $final
		| ([range(1; ($a | length)) as $i
			| select(
				(($a[$i].timestamp | epoch) - ($a[$i - 1].timestamp | epoch)) > 3600
				and ($a[$i] | ctx) > $context_peak
				and ($a[$i].message.usage.cache_creation_input_tokens // 0) > 100000
			)] | length) as $idle
		| select(
			$days > 1
			or $cw > 1000000
			or $big > 0
			or ($seen > $cache_min and ($hit * 100) < $low_cache_percent)
			or ($seen > $cache_min and $models > 1)
			or $final > $context_peak
			or $idle > 0
		)
		| "\($f)\tdays=\($days)\tfresh=\($fresh)\tcacheR=\($cr)\tcacheW=\($cw)\thit=\($hit * 100 | round)%\tmodels=\($models)\tbig_user_msgs=\($big)\tturns=\($a | length)\tfinal_ctx=\($final)\tidle_resumes=\($idle)"
	' "$f" 2>/dev/null
done

echo
echo "## 警告フラグ: Codex セッション"
echo "# 基準: cache hit < ${LOW_CACHE_PERCENT}% (input>${LOW_CACHE_MIN_INPUT}) / 最終またはピークのコンテキスト > ${CONTEXT_PEAK_TOKENS}"
echo
find "$HOME/.codex/sessions" -name '*.jsonl' -newermt "$CUTOFF" 2>/dev/null | while IFS= read -r f; do
	jq -rs --arg f "$(basename "$f" .jsonl)" \
		--argjson cutoff_epoch "$CUTOFF_EPOCH" \
		--argjson cache_min "$LOW_CACHE_MIN_INPUT" \
		--argjson low_cache_percent "$LOW_CACHE_PERCENT" \
		--argjson context_peak "$CONTEXT_PEAK_TOKENS" '
		def epoch: sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601;
		[.[] | select(.type=="event_msg" and .payload.type=="token_count"
			and (try (.timestamp | epoch) catch 0) >= $cutoff_epoch)
		 | .payload.info.last_token_usage | select(. != null)] as $t
		| select(($t | length) > 0)
		| ([$t[].input_tokens] | add) as $in
		| ([$t[].cached_input_tokens] | add) as $cached
		| ($t[-1].total_tokens) as $ctx
		# 最終値だけでは、ターン内で膨らんで compaction 後に小さく終わったセッションを見逃す。
		| ([$t[].input_tokens] | max) as $peak
		| (if $in > 0 then $cached / $in else 1 end) as $hit
		| select(($in > $cache_min and ($hit * 100) < $low_cache_percent) or $ctx > $context_peak or $peak > $context_peak)
		| "\($f)\tin=\($in)\tcached=\($cached)\thit=\($hit * 100 | round)%\tfinal_ctx=\($ctx)\tpeak_ctx=\($peak)"
	' "$f" 2>/dev/null
done

echo
echo "(警告フラグゼロの節は空 = 問題なし)"

echo
echo "## Codex tool 出力の切り詰め"
echo
echo "> tool 出力に「N tokens truncated」が残った呼び出しを数える。code-mode の exec は 1 スクリプト 10,000 トークンが既定の上限で、先頭行の // @exec pragma で上げられる（codex/config.toml の developer_instructions）。"
echo
find "$HOME/.codex/sessions" -name '*.jsonl' -newermt "$CUTOFF" -print0 2>/dev/null |
	while IFS= read -r -d '' file; do
		jq -r --argjson cutoff_epoch "$CUTOFF_EPOCH" '
			def epoch: sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601;
			select((.payload.type == "custom_tool_call_output" or .payload.type == "function_call_output")
				and (try (.timestamp | epoch) catch 0) >= $cutoff_epoch)
			| [.payload.output | tostring | scan("([0-9]+) tokens truncated") | .[0] | tonumber] as $dropped
			| [(if ($dropped | length) > 0 then 1 else 0 end), ($dropped | add // 0)] | @tsv
		' "$file" 2>/dev/null
	done |
	awk -F'\t' '
		{ outputs += 1; truncated += $1; dropped += $2 }
		END {
			if (outputs == 0) { print "(Codex の tool 出力なし)"; exit }
			print "tool_outputs\ttruncated\ttruncated_share\tdropped_tokens"
			printf "%d\t%d\t%d%%\t%d\n", outputs, truncated, truncated * 100 / outputs, dropped
		}'

echo
echo "## スキル発火シグナル"
echo
echo '> 明示的な skill 起動、または SKILL.md / skill:// の読込を集計する。skill listing・本文中の言及・tool result は数えない。会話本文、引数、パス、session ID は出力しない。'
echo
echo 'agent	skill	activations	sessions	signal'
SKILL_ACTIVATIONS="$(skill_activation_summary)"
if [ -n "$SKILL_ACTIVATIONS" ]; then
	printf '%s\n' "$SKILL_ACTIVATIONS"
else
	echo "(対象期間に発火シグナルなし)"
fi


echo
echo "## ツール鮮度 (brew outdated)"
echo
echo '> ローカルの brew metadata 基準（この snapshot は brew update を実行しない）。更新判断は人間が行い、実行は update-tools を使う。'
echo
if command -v brew >/dev/null 2>&1; then
	BREW_OUTDATED="$(brew outdated --formula 2>/dev/null)"
	if [ -n "$BREW_OUTDATED" ]; then
		printf '%s\n' "$BREW_OUTDATED"
	else
		echo "(陳腐化した formula なし)"
	fi
else
	echo "(brew なし: 取得不能)"
fi


echo
echo "## OMP 改善診断"
echo
# shellcheck disable=SC2016 # backticks are literal markdown code-span text, not expansion
echo '> 集計期間は上記と同じ '"${CUTOFF}"' 以降（ローカル日付境界を含む）。利用量は `~/.omp/stats.db` の正規化済み記録を使い、raw JSONL を再集計しない。compaction / handoff / prewalk は同DBにないため、`~/.omp/agent/sessions` のイベントIDを重複排除して数える。'
echo

SCRIPT_PATH="$(realpath "${BASH_SOURCE[0]}")"
SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_PATH")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../../.." && pwd)"
OMP_STATS="$HOME/.omp/stats.db"
OMP_SESSIONS="$HOME/.omp/agent/sessions"
OMP_CONFIG="$HOME/.omp/agent/config.yml"
CANONICAL_CONFIG="$REPO_ROOT/omp/config.yml"


omp_latest_event_epoch() {
	find "$OMP_SESSIONS" -name '*.jsonl' -newermt "$CUTOFF" -print0 2>/dev/null |
		while IFS= read -r -d '' file; do
			jq -r --argjson cutoff_epoch "$CUTOFF_EPOCH" '
				def epoch: sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601;
				select((try (.timestamp | epoch) catch 0) >= $cutoff_epoch)
				| select(.type == "message" and (.message.role == "assistant" or .message.role == "toolResult"))
				| try (.timestamp | epoch) catch empty
			' "$file" 2>/dev/null
		done | sort -nr | sed -n '1p'
}

omp_result_entry_ids() {
	local pattern="$1"
	find "$OMP_SESSIONS" -name '*.jsonl' -newermt "$CUTOFF" -print0 2>/dev/null |
		while IFS= read -r -d '' file; do
			jq -r --argjson cutoff_epoch "$CUTOFF_EPOCH" --arg pattern "$pattern" '
				def epoch: sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601;
				select((try (.timestamp | epoch) catch 0) >= $cutoff_epoch)
				| select(.type == "message" and .message.role == "toolResult")
				| select((.message.content // [] | map(.text? // "") | join(" ")) | test($pattern; "i"))
				| .id // empty
			' "$file" 2>/dev/null
		done | sort -u
}

echo




omp_event_ids() {
	local kind="$1"
	find "$OMP_SESSIONS" -name '*.jsonl' -newermt "$CUTOFF" -print0 2>/dev/null |
		while IFS= read -r -d '' file; do
			jq -r --argjson cutoff_epoch "$CUTOFF_EPOCH" --arg kind "$kind" '
				def epoch: sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601;
				select((try (.timestamp | epoch) catch 0) >= $cutoff_epoch)
				| select(
					($kind == "compaction" and .type == "compaction")
					or ($kind == "handoff" and .type == "custom_message" and .customType == "handoff")
					or ($kind == "prewalk" and .type == "custom_message" and .customType == "prewalk-continue")
				)
				| .id // empty
			' "$file" 2>/dev/null
		done | sort -u
}
OMP_STATS_USABLE=1
if [ ! -f "$OMP_STATS" ] || ! command -v sqlite3 >/dev/null 2>&1; then
	OMP_STATS_USABLE=0
elif ! command -v omp >/dev/null 2>&1; then
	OMP_STATS_USABLE=0
	echo "- stats index sync: **失敗**（omp command がないため、stats.db は照会しない）。"
elif ! OMP_STATS_SYNC_OUTPUT="$(omp stats --summary 2>&1)"; then
	OMP_STATS_USABLE=0
	# shellcheck disable=SC2016 # backticks are literal markdown code-span text, not expansion
	echo '- stats index sync: **失敗**（`omp stats --summary` が失敗したため、stats.db は照会しない）。'
	printf '%s\n' "$OMP_STATS_SYNC_OUTPUT" | sed 's/^/> /'
else
# shellcheck disable=SC2016 # backticks are literal markdown code-span text, not expansion
	echo '- stats index sync: 完了（`omp stats --summary`）。'
	OMP_LATEST_EVENT="$(omp_latest_event_epoch)"
	OMP_LATEST_DB="$(
		sqlite3 -noheader "$OMP_STATS" "
			SELECT COALESCE(MAX(timestamp), 0)
			FROM (
				SELECT timestamp FROM messages
				UNION ALL
				SELECT timestamp FROM tool_calls
			)
			WHERE timestamp >= $CUTOFF_MS;
		" 2>/dev/null
	)"
	# クエリ失敗（テーブル欠落など）で OMP_LATEST_DB が空でも、JSONLイベントがあるなら鮮度は確認できていない。
	if [ -n "$OMP_LATEST_EVENT" ] && { [ -z "$OMP_LATEST_DB" ] ||
		[ "$OMP_LATEST_EVENT" -gt $((OMP_LATEST_DB / 1000 + 3600)) ]; }; then
		OMP_STATS_USABLE=0
		echo "- stats freshness: **失敗**（当期間のJSONLイベントがDBより1時間以上新しい、またはDBを照会できないため、stats.db は照会しない）。"
	elif [ -z "$OMP_LATEST_EVENT" ]; then
		echo "- stats freshness: 当期間のmodel/tool JSONLイベントなし（休止期間のため判定対象外）。"
	else
		echo "- stats freshness: 確認済み（当期間のmodel/tool JSONLイベントとDBの遅延は1時間未満）。"
	fi
fi

if [ "$OMP_STATS_USABLE" -eq 0 ]; then
	echo "- **OMP stats:** 取得不能（sync/freshness guard failed）。"
fi

if [ "$OMP_STATS_USABLE" -eq 0 ] || [ ! -f "$OMP_STATS" ] || ! command -v sqlite3 >/dev/null 2>&1; then
	echo '- **利用・長大セッション・cache churn・tool error:** 取得不能（stats.db がない、または sync/freshness guard failed）。'
	echo '- **OMP の回答後の反応:** 取得不能（統計を参照できないため）。'
else
	echo "### モデル × agent type"
	echo
	echo 'model	agent_type	calls	sessions	fresh_input	cache_read	cache_write	cache_read_share	output	cost'
	OMP_MODELS="$(
		sqlite3 -noheader -separator $'\t' "$OMP_STATS" "
			SELECT model, agent_type, COUNT(*), COUNT(DISTINCT session_file),
			       SUM(input_tokens), SUM(cache_read_tokens), SUM(cache_write_tokens),
			       COALESCE(ROUND(
			           100.0 * SUM(cache_read_tokens)
			           / NULLIF(SUM(input_tokens) + SUM(cache_read_tokens) + SUM(cache_write_tokens), 0),
			           1
			       ), 0) || '%',
			       SUM(output_tokens), ROUND(SUM(cost_total), 2)
			FROM messages
			WHERE timestamp >= $CUTOFF_MS
			GROUP BY model, agent_type
			ORDER BY SUM(input_tokens) + SUM(cache_read_tokens) + SUM(cache_write_tokens) DESC;
		" 2>/dev/null
	)"
	if [ -n "$OMP_MODELS" ]; then
		printf '%s\n' "$OMP_MODELS"
	else
		echo "(対象期間に完了記録なし)"
	fi

	echo
	echo "### OMP の回答後の反応"
	echo
	if ! command -v uv >/dev/null 2>&1; then
		echo "- 取得不能（uv がない）。"
	elif ! uv run --script "$SCRIPT_DIR/model-feedback.py" --since-ms "$CUTOFF_MS" ${feedback_arg:+"$feedback_arg"} 2>/dev/null; then
		echo "- 取得不能（反応の集計に失敗）。"
	fi

	echo
	echo "### Cache economics"
	echo
	echo '> raw token と価格表換算を分離する。actual_input_cost / no_cache_input_cost は stats.db の価格表による入力コスト比較であり、subscription quota の算定値ではない。'
	echo
	OMP_CACHE_ECONOMICS="$(
		sqlite3 -noheader -separator $'\t' "$OMP_STATS" "
			SELECT COALESCE(SUM(input_tokens), 0),
			       COALESCE(SUM(cache_read_tokens), 0),
			       COALESCE(SUM(cache_write_tokens), 0),
			       COALESCE(ROUND(
			           100.0 * SUM(cache_read_tokens)
			           / NULLIF(SUM(input_tokens) + SUM(cache_read_tokens) + SUM(cache_write_tokens), 0),
			           1
			       ), 0),
			       ROUND(COALESCE(SUM(cost_input + cost_cache_read + cost_cache_write), 0), 2),
			       ROUND(COALESCE(SUM(cost_no_cache_input), 0), 2)
			FROM messages
			WHERE timestamp >= $CUTOFF_MS;
		" 2>/dev/null
	)"
	if [ -n "$OMP_CACHE_ECONOMICS" ]; then
		IFS=$'\t' read -r OMP_FRESH OMP_CACHE_READ OMP_CACHE_WRITE OMP_CACHE_SHARE OMP_ACTUAL_INPUT_COST OMP_NO_CACHE_INPUT_COST <<<"$OMP_CACHE_ECONOMICS"
		echo "- fresh=$OMP_FRESH / cache_read=$OMP_CACHE_READ / cache_write=$OMP_CACHE_WRITE / cache_read_share=${OMP_CACHE_SHARE}%"
		echo "- actual_input_cost=\$$OMP_ACTUAL_INPUT_COST / no_cache_input_cost=\$$OMP_NO_CACHE_INPUT_COST"
	else
		echo "- 取得不能（stats.db の照会に失敗）。"
	fi

	echo
	echo "### 長大 main / subagent セッション"
	echo
	echo '> session_file はローカル調査用で、skillのjournal以外へ保存しない。閾値: 累計 tokens 500k または 50 calls。'
	echo
	echo 'session_file	role	calls	total_tokens	cache_write'
	OMP_LONG_SESSIONS="$(
		sqlite3 -noheader -separator $'\t' "$OMP_STATS" "
			SELECT session_file, agent_type, COUNT(*), SUM(total_tokens), SUM(cache_write_tokens)
			FROM messages
			WHERE timestamp >= $CUTOFF_MS
			GROUP BY session_file, agent_type
			HAVING SUM(total_tokens) >= 500000 OR COUNT(*) >= 50
			ORDER BY SUM(total_tokens) DESC
			LIMIT 8;
		" 2>/dev/null
	)"
	if [ -n "$OMP_LONG_SESSIONS" ]; then
		printf '%s\n' "$OMP_LONG_SESSIONS"
	else
		echo "(該当なし)"
	fi

	echo
	echo "### Context growth"
	echo
	echo "> 会話のみ（補助呼び出しを除く）。閾値: peak context >= ${CONTEXT_PEAK_TOKENS} tokens または同一モデルの応答間の増分 >= ${CONTEXT_JUMP_TOKENS} tokens。session_file はローカル調査用。"
	echo
	echo 'session_file	role	calls	peak_context	max_context_jump	models'
	# 増分は同一モデル内で取る。main には数 k 文脈の小モデル呼出（haiku 等）が挟まり、
	# モデルをまたいで差を取ると急増に見える（2026-11-01: 50k 超 110 件中 107 件がこれ）。
	# 直前の文脈が 0 のレコード（中断した呼出）も起点にしない。
	# 同じモデルの補助呼び出しも、LAG の前に除かないと会話への復帰が急増に見える。
	if ! OMP_CONTEXT_GROWTH="$(
		sqlite3 -noheader -separator $'\t' "$OMP_STATS" "
			WITH ordered AS (
				SELECT session_file, agent_type, timestamp, model,
				       input_tokens + cache_read_tokens + cache_write_tokens AS context_tokens,
				       LAG(input_tokens + cache_read_tokens + cache_write_tokens)
				         OVER (PARTITION BY session_file, agent_type, model ORDER BY timestamp) AS prev_context
				FROM messages
				WHERE timestamp >= $CUTOFF_MS AND purpose IS NULL
			), deltas AS (
				SELECT session_file, agent_type, model, context_tokens,
				       CASE WHEN prev_context > 0 THEN context_tokens - prev_context END AS context_delta
				FROM ordered
			)
			SELECT session_file, agent_type, COUNT(*), MAX(context_tokens),
			       MAX(CASE WHEN context_delta > 0 THEN context_delta ELSE 0 END),
			       COUNT(DISTINCT model)
			FROM deltas
			GROUP BY session_file, agent_type
			HAVING MAX(context_tokens) >= $CONTEXT_PEAK_TOKENS
			    OR MAX(CASE WHEN context_delta > 0 THEN context_delta ELSE 0 END) >= $CONTEXT_JUMP_TOKENS
			ORDER BY MAX(context_tokens) DESC
			LIMIT 8;
		" 2>/dev/null
	)"; then
		echo "- 取得不能（stats.db の照会に失敗）。"
	elif [ -n "$OMP_CONTEXT_GROWTH" ]; then
		printf '%s\n' "$OMP_CONTEXT_GROWTH"
	else
		echo "(該当なし)"
	fi

	echo
	echo "### Cache churn と tool error"
	echo
	OMP_CHURN="$(
		sqlite3 -noheader -separator $'\t' "$OMP_STATS" "
			SELECT COALESCE(SUM(cache_write_tokens), 0),
			       COALESCE(SUM(CASE WHEN cache_write_tokens > 50000 THEN cache_write_tokens ELSE 0 END), 0)
			FROM messages
			WHERE timestamp >= $CUTOFF_MS;
		" 2>/dev/null
	)"
	if [ -n "$OMP_CHURN" ]; then
		IFS=$'\t' read -r OMP_CACHE_WRITE OMP_LARGE_CACHE_WRITE <<<"$OMP_CHURN"
		if [ "$OMP_CACHE_WRITE" -gt 0 ]; then
			OMP_CHURN_RATE="$(( OMP_LARGE_CACHE_WRITE * 100 / OMP_CACHE_WRITE ))"
			echo "- cacheWrite >50k の応答: ${OMP_LARGE_CACHE_WRITE}/${OMP_CACHE_WRITE} tokens (${OMP_CHURN_RATE}%)。>50k 閾値で compaction 後の再キャッシュ候補を示す（週次通知 \`agent-usage-weekly\` もこの値を使う）。"
		else
			echo "- cacheWrite: 0 tokens（churn 判定不能ではなく、対象期間に記録なし）。"
		fi
	else
		echo "- cache churn: 取得不能（stats.db の照会に失敗）。"
	fi
	echo
echo 'tool	agent_type	raw_error_flags	calls'
OMP_TOOL_ERRORS="$(
	sqlite3 -noheader -separator $'\t' "$OMP_STATS" "
		SELECT tool_name, agent_type, SUM(CASE WHEN is_error THEN 1 ELSE 0 END), COUNT(*)
		FROM tool_calls
		WHERE timestamp >= $CUTOFF_MS
		GROUP BY tool_name, agent_type
		HAVING SUM(CASE WHEN is_error THEN 1 ELSE 0 END) > 0
		ORDER BY SUM(CASE WHEN is_error THEN 1 ELSE 0 END) DESC
		LIMIT 8;
	" 2>/dev/null
)"
if [ -n "$OMP_TOOL_ERRORS" ]; then
	printf '%s\n' "$OMP_TOOL_ERRORS"
else
	echo "(raw tool error flag 記録なし)"
fi
OMP_SCHEDULER_CANCELLED="$(omp_result_entry_ids 'Skipped due to pending parent steering message|Skipped due to queued user message')"
if [ -n "$OMP_SCHEDULER_CANCELLED" ]; then
	echo "- scheduler-cancelled tool results (confirmed JSONL result-entry IDs): $(printf '%s\n' "$OMP_SCHEDULER_CANCELLED" | wc -l | tr -d ' ')"
else
	echo "- scheduler-cancelled tool results (confirmed JSONL result-entry IDs): 0"
fi
OMP_PROBE_CANDIDATES="$(omp_result_entry_ids '(^|[^[:alnum:]])(PASS|ALL PASS|LOCK_BUSY|NOT_OWNER|cache miss|not running)([^[:alnum:]]|$)')"
if [ -n "$OMP_PROBE_CANDIDATES" ]; then
	echo "- probe/control-flow candidates (manual review; heuristic, not confirmed non-errors; unique JSONL result-entry IDs): $(printf '%s\n' "$OMP_PROBE_CANDIDATES" | wc -l | tr -d ' ')"
else
	echo "- probe/control-flow candidates (manual review; heuristic, not confirmed non-errors; unique JSONL result-entry IDs): 0"
fi
echo "- raw_error_flags includes both scheduler-cancelled results and probe/control-flow candidates; neither subset is subtracted from raw flags."

echo
echo "### Large tool results"
echo
echo "> 閾値: stats.db の result_chars >= ${LARGE_TOOL_RESULT_SIZE}。大きい結果が後続contextへ残ったかは該当 session のターン推移で確認する。"
echo
echo 'tool	agent_type	large_results	total_result_chars	max_result_chars'
OMP_LARGE_RESULTS="$(
	sqlite3 -noheader -separator $'\t' "$OMP_STATS" "
		SELECT tool_name, agent_type, COUNT(*), SUM(result_chars), MAX(result_chars)
		FROM tool_calls
		WHERE timestamp >= $CUTOFF_MS
		  AND result_chars >= $LARGE_TOOL_RESULT_SIZE
		GROUP BY tool_name, agent_type
		ORDER BY SUM(result_chars) DESC
		LIMIT 8;
	" 2>/dev/null
)"
if [ -n "$OMP_LARGE_RESULTS" ]; then
	printf '%s\n' "$OMP_LARGE_RESULTS"
else
	echo "(該当なし)"
fi


	echo
	echo "### prewalk とローカル tiny model"
	echo
	TINY_MODEL="$(sed -n 's/^[[:space:]]*tiny:[[:space:]]*//p' "$OMP_CONFIG" 2>/dev/null | sed -n '1p')"
	OMP_LOCAL_CALLS="$(
		sqlite3 -noheader "$OMP_STATS" "
			SELECT COUNT(*)
			FROM messages
			WHERE timestamp >= $CUTOFF_MS
			  AND (lower(model) LIKE '%lfm%' OR lower(provider) IN ('local', 'ollama'));
		" 2>/dev/null
	)"
	if [ -n "$TINY_MODEL" ] && [ -n "$OMP_LOCAL_CALLS" ]; then
		echo "- configured tiny model: \`$TINY_MODEL\`; 完了記録: $OMP_LOCAL_CALLS calls。判定用だけのローカル呼出は messages に残らない場合がある。"
	else
		echo "- local tiny model: 取得不能（\`$OMP_CONFIG\` または stats.db の記録がない）。"
	fi
fi

echo
echo "### Compaction / handoff / prewalk イベント"
echo
if [ -d "$OMP_SESSIONS" ]; then
	OMP_COMPACTIONS="$(omp_event_ids compaction | wc -l | tr -d ' ')"
	OMP_HANDOFFS="$(omp_event_ids handoff | wc -l | tr -d ' ')"
	OMP_PREWALKS="$(omp_event_ids prewalk | wc -l | tr -d ' ')"
	echo "- compaction: $OMP_COMPACTIONS / handoff: $OMP_HANDOFFS / prewalk continue: $OMP_PREWALKS"
	echo "- event source: \`~/.omp/agent/sessions\`（本文・prompt・session ID は出力しない）。"
else
	echo "- 取得不能: \`$OMP_SESSIONS\` がない。"
fi

echo
echo "### 既定外モデルで始まった main セッション"
echo
echo '> 最初の応答前に model_change がなく、応答モデルが現在の modelRoles.default の候補に含まれない main セッションを数える。開始当時の設定とは異なる場合がある。'
echo
OMP_DEFAULT_MODEL="$(sed -n 's/^[[:space:]]*default:[[:space:]]*//p' "$OMP_CONFIG" 2>/dev/null | sed -n '1p')"
if [ -d "$OMP_SESSIONS" ] && [ -n "$OMP_DEFAULT_MODEL" ]; then
	echo "- 既定: \`$OMP_DEFAULT_MODEL\`"
	echo
	echo 'model	sessions'
	OMP_OFF_DEFAULT="$(
		find "$OMP_SESSIONS" -mindepth 2 -maxdepth 2 -name '*.jsonl' -newermt "$CUTOFF" -print0 2>/dev/null |
			while IFS= read -r -d '' file; do
				# 最初の model_change か assistant 応答で止める（first）。前者なら選ばれたモデルなので数えない。
				jq -rn --argjson cutoff_epoch "$CUTOFF_EPOCH" --arg default "$OMP_DEFAULT_MODEL" '
					def epoch: sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601;
					first(inputs | select(.type == "model_change" or (.type == "message" and .message.role == "assistant")))
					| select(.type == "message" and (try (.timestamp | epoch) catch 0) >= $cutoff_epoch)
					| (.message.provider + "/" + .message.model) as $model
					| $default | split(",") | map(gsub("^[[:space:]]+|[[:space:]]+$"; ""))
					| select(index($model) == null) | $model
				' "$file" 2>/dev/null
			done | sort | uniq -c | sort -rn | awk '{ print $2 "\t" $1 }'
	)"
	if [ -n "$OMP_OFF_DEFAULT" ]; then
		printf '%s\n' "$OMP_OFF_DEFAULT"
	else
		echo "(該当なし)"
	fi
else
	echo "- 取得不能: \`$OMP_SESSIONS\` または \`$OMP_CONFIG\` の modelRoles.default がない。"
fi

# commit-msg-why の拒否文。数字で照合し、hook のソースを読んだだけの出力を数えない。
COMMIT_MSG_REJECT='commit-msg: subject-only message for a [0-9]+-line change'

# 1 行 = 1 件の失敗信号（class と集計キー用の session パス）。本文は出力しない。
omp_failure_records() {
	local rules="$REPO_ROOT/agents/command-rules.json"
	[ -d "$OMP_SESSIONS" ] && [ -f "$rules" ] || return
	find "$OMP_SESSIONS" -name '*.jsonl' -newermt "$CUTOFF" -print0 2>/dev/null |
		while IFS= read -r -d '' file; do
			jq -nr -L "$SCRIPT_DIR" --arg session "$file" --argjson cutoff_epoch "$CUTOFF_EPOCH" --arg commit_msg "$COMMIT_MSG_REJECT" --slurpfile table "$rules" '
				include "sandbox";
				# 拒否理由の先頭 50 字で照合し、文面の後半を直しても過去分を数え続ける
				($table[0].rules | map({id, prefix: ((.reasons.omp // .reason // "")[0:50])}) | map(select(.prefix != ""))) as $denials
				| failure_signals("OMP"; $cutoff_epoch;
				  select(.type == "message")
				| .message as $m
				| ($m.content | if type == "array" then map(.text? // "") | join(" ") else (. // "" | tostring) end) as $text
				| (
					if $m.role == "toolResult" and $m.toolName == "bash" then
						if ($text | startswith("Service mode does not accept")) then "bash-service-mode"
						elif ($text | test($commit_msg)) then "commit-msg-why"
						else ($denials[] | .prefix as $p | select($text | startswith($p)) | "deny:" + .id)
						end
					elif $m.role == "user" and ($text | startswith("[lint-on-edit] ")) then
						($text | capture("^\\[lint-on-edit\\] (?<linter>[^ ]+)").linter) as $linter
						| ("lint:" + $linter), ([$text | scan("\\[(SC[0-9]+)\\]")[0]] | unique[] | "lint:" + $linter + ":" + .)
					elif $m.role == "user" and ($text | startswith("[fail-fast]")) then "fail-fast"
					elif $m.role == "developer" and ($text | test("You stopped with [0-9]+ incomplete todo")) then "incomplete-todo"
					else empty
					end
				))
				| [., $session] | @tsv
			' "$file" 2>/dev/null || printf 'records-incomplete\t%s\n' "${file//$'\n'/ }"
		done
}

# Claude Code: tool_result のエラー。拒否 hook は "PreToolUse:Bash hook error: " の後ろに理由が続く。
claude_failure_records() {
	local rules="$REPO_ROOT/agents/command-rules.json"
	[ "${#CLAUDE_PROJECT_DIRS[@]}" -gt 0 ] && [ -f "$rules" ] || return
	find "${CLAUDE_PROJECT_DIRS[@]}" -name '*.jsonl' -newermt "$CUTOFF" -print0 2>/dev/null |
		while IFS= read -r -d '' file; do
			jq -nr -L "$SCRIPT_DIR" --arg session "$file" --argjson cutoff_epoch "$CUTOFF_EPOCH" --arg commit_msg "$COMMIT_MSG_REJECT" --slurpfile table "$rules" '
				include "sandbox";
				($table[0].rules | map({id, prefix: ((.reasons.claude // .reason // "")[0:50])}) | map(select(.prefix != ""))) as $denials
				| failure_signals("Claude"; $cutoff_epoch;
				  select(.type == "user")
				| .message.content | arrays | .[]
				| select(.type? == "tool_result" and .is_error == true)
				| (.content | if type == "array" then map(.text? // "") | join(" ") else (. // "" | tostring) end) as $text
				| (
					if ($text | test($commit_msg)) then "commit-msg-why"
					elif ($text | startswith("<tool_use_error>File has not been read yet")) then "edit-before-read"
					elif ($text | startswith("<tool_use_error>File has been modified since read")) then "stale-read"
					else first($denials[] | .prefix as $p | select($text | contains($p)) | "deny:" + .id) // empty
					end
				))
				| [., $session] | @tsv
			' "$file" 2>/dev/null || printf 'records-incomplete\t%s\n' "${file//$'\n'/ }"
		done
}

# Codex: PreToolUse の拒否は tool output の "Command blocked by PreToolUse hook: <reason>"、
# Stop hook の差し戻しは HookPrompt item として残る（2026-10-18 に codex exec で実測）。
codex_failure_records() {
	local rules="$REPO_ROOT/agents/command-rules.json"
	[ -d "$HOME/.codex/sessions" ] && [ -f "$rules" ] || return
	find "$HOME/.codex/sessions" -name '*.jsonl' -newermt "$CUTOFF" -print0 2>/dev/null |
		while IFS= read -r -d '' file; do
			jq -nr -L "$SCRIPT_DIR" --arg session "$file" --argjson cutoff_epoch "$CUTOFF_EPOCH" --arg commit_msg "$COMMIT_MSG_REJECT" --slurpfile table "$rules" '
				include "sandbox";
				($table[0].rules | map({id, prefix: ((.reasons.codex // .reason // "")[0:50])}) | map(select(.prefix != ""))) as $denials
				| failure_signals("Codex"; $cutoff_epoch;
				  .payload as $p
				| (
					if $p.type? == "item_completed" and $p.item.type? == "HookPrompt" then "stop-hook"
					elif $p.type? == "custom_tool_call_output" or $p.type? == "function_call_output" then
						($p.output | if type == "array" then map(.text? // "") elif type == "string" then [.] else [tostring] end) as $texts
						| if any($texts[]; test($commit_msg)) then "commit-msg-why"
						else
							first($texts[] | capture("^(Script error:\\n)?Command blocked by PreToolUse hook: (?<r>.*)"; "s").r) as $r
							| first($denials[] | .prefix as $pre | select($r | startswith($pre)) | "deny:" + .id) // "deny:other"
						end
					else empty
					end
				))
				| [., $session] | @tsv
			' "$file" 2>/dev/null || printf 'records-incomplete\t%s\n' "${file//$'\n'/ }"
		done
}

echo
echo "### 繰り返し失敗"
echo
echo '> OMP は拒否 hook（ルール id 別）、lint-on-edit（linter と shellcheck code 別）、fail-fast、bash の service mode 拒否、commit-msg の本文なし拒否、未完了 todo の差し戻し。Claude Code は tool_result のエラーのうち拒否 hook、commit-msg 拒否、Read 前の Edit（edit-before-read）、読込後の変更衝突（stale-read）。Codex は PreToolUse 拒否、commit-msg 拒否、Stop hook の差し戻し。指定期間全体で数え、7 日の期間で sessions が 2 以上の class は機械化の候補として扱う（docs/software-engineering.md「形式化のサイクルを回す」）。'
echo
echo '> sandbox:permission-error は権限エラーで失敗したシェル操作の候補。sandbox が原因とは限らない。同一セッションで10分未満に同じコマンドを再実行すると retry、成功はその内数（-ok）。Claude が明示的に sandbox 外を求めた場合は retry-outside、対応する失敗がなければ outside-unmatched。records-incomplete は読み取りに失敗した履歴。'
echo
echo 'client	class	events	sessions'
FAILURES="$(
	{
		omp_failure_records | sed 's/^/OMP\t/'
		claude_failure_records | sed 's/^/Claude\t/'
		codex_failure_records | sed 's/^/Codex\t/'
	} | awk -F '\t' '
		{ k = $1 FS $2; events[k]++; if (!seen[k SUBSEP $3]++) sessions[k]++ }
		END { for (k in events) printf "%s\t%d\t%d\n", k, events[k], sessions[k] }
	' | sort -t $'\t' -k4,4nr -k3,3nr -k1,2
)"
if [ -n "$FAILURES" ]; then
	printf '%s\n' "$FAILURES"
else
	echo "(none)"
fi

echo
echo
echo "### Always-loaded instruction footprint"
echo
echo '> canonical な常駐指示だけを測る。runtime で追加される project instructions、tool schema、plugin prompt は含まない。前回 snapshot / journal と比較して増加理由を確認する。'
echo
instruction_footprint() {
	local label="$1"
	local path="$2"
	if [ -f "$path" ]; then
		echo "- ${label}: $(wc -c <"$path" | tr -d ' ') bytes / $(wc -l <"$path" | tr -d ' ') lines"
	else
		echo "- ${label}: 取得不能（canonical file がない）"
	fi
}
instruction_footprint "global instructions" "$REPO_ROOT/agents/global-instructions.md"
instruction_footprint "OMP appended system" "$REPO_ROOT/omp/APPEND_SYSTEM.md"

echo
echo "### Persistent memory footprint"
echo
echo '> point-in-time の file/byte 数。前回 snapshot / journal と比較し、増加だけで削減せず、memory miss・retrieval miss・stale memory の実例と照合する。内容は出力しない。'
echo

memory_tree_stats() {
	local root="$1"
	local mode="${2:-all}"
	local files=0
	local bytes=0
	local file
	local size
	if [ ! -d "$root" ]; then
		printf '0\t0'
		return
	fi
	while IFS= read -r -d '' file; do
		size="$(wc -c <"$file" | tr -d ' ')"
		files="$((files + 1))"
		bytes="$((bytes + size))"
	done < <(
		if [ "$mode" = "claude-memory" ]; then
			find "$root" -type f -path '*/memory/*' -print0 2>/dev/null
		else
			find "$root" -type f -print0 2>/dev/null
		fi
	)
	printf '%s\t%s' "$files" "$bytes"
}

count_named_dirs() {
	local root="$1"
	local name="$2"
	local count=0
	local dir
	if [ -d "$root" ]; then
		while IFS= read -r -d '' dir; do
			: "$dir"
			count="$((count + 1))"
		done < <(find "$root" -type d -name "$name" -print0 2>/dev/null)
	fi
	printf '%s' "$count"
}

OMP_MEMORY_ROOT="$HOME/.omp/agent/memories"
CLAUDE_PROJECTS="$HOME/.claude/projects"
CODEX_MEMORY_ROOT="$HOME/.codex/memories"
CODEX_MEMORY_DB="$HOME/.codex/memories_1.sqlite"

IFS=$'\t' read -r OMP_MEMORY_FILES OMP_MEMORY_BYTES <<<"$(memory_tree_stats "$OMP_MEMORY_ROOT")"
IFS=$'\t' read -r CLAUDE_MEMORY_FILES CLAUDE_MEMORY_BYTES <<<"$(memory_tree_stats "$CLAUDE_PROJECTS" claude-memory)"
CLAUDE_MEMORY_SCOPES="$(count_named_dirs "$CLAUDE_PROJECTS" memory)"
IFS=$'\t' read -r CODEX_MEMORY_FILES CODEX_MEMORY_BYTES <<<"$(memory_tree_stats "$CODEX_MEMORY_ROOT")"

OMP_MEMORY_SCOPES=0
OMP_MEMORY_ROLLOUTS=0
OMP_MEMORY_SKILLS=0
if [ -d "$OMP_MEMORY_ROOT" ]; then
	while IFS= read -r -d '' scope; do
		OMP_MEMORY_SCOPES="$((OMP_MEMORY_SCOPES + 1))"
	done < <(find "$OMP_MEMORY_ROOT" -mindepth 1 -maxdepth 1 -type d -print0 2>/dev/null)
	OMP_MEMORY_ROLLOUTS="$(find "$OMP_MEMORY_ROOT" -type f -path '*/rollout_summaries/*' 2>/dev/null | wc -l | tr -d ' ')"
	OMP_MEMORY_SKILLS="$(find "$OMP_MEMORY_ROOT" -type f -path '*/skills/*' 2>/dev/null | wc -l | tr -d ' ')"
fi

echo 'store	scopes	files	bytes	records'
echo "OMP	$OMP_MEMORY_SCOPES	$OMP_MEMORY_FILES	$OMP_MEMORY_BYTES	rollouts=$OMP_MEMORY_ROLLOUTS skills=$OMP_MEMORY_SKILLS"
echo "Claude Code	$CLAUDE_MEMORY_SCOPES	$CLAUDE_MEMORY_FILES	$CLAUDE_MEMORY_BYTES	project memory files"
echo "Codex files	$([ -d "$CODEX_MEMORY_ROOT" ] && echo 1 || echo 0)	$CODEX_MEMORY_FILES	$CODEX_MEMORY_BYTES	memory files"

if [ -f "$CODEX_MEMORY_DB" ] && command -v sqlite3 >/dev/null 2>&1; then
	CODEX_MEMORY_DB_BYTES="$(wc -c <"$CODEX_MEMORY_DB" | tr -d ' ')"
	CODEX_MEMORY_TABLES="$(sqlite3 "$CODEX_MEMORY_DB" "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('jobs','stage1_outputs');" 2>/dev/null)"
	CODEX_MEMORY_JOBS="-"
	CODEX_MEMORY_STAGE1="-"
	if printf '%s\n' "$CODEX_MEMORY_TABLES" | grep -qx jobs; then
		CODEX_MEMORY_JOBS="$(sqlite3 "$CODEX_MEMORY_DB" 'SELECT COUNT(*) FROM jobs;' 2>/dev/null || echo '?')"
	fi
	if printf '%s\n' "$CODEX_MEMORY_TABLES" | grep -qx stage1_outputs; then
		CODEX_MEMORY_STAGE1="$(sqlite3 "$CODEX_MEMORY_DB" 'SELECT COUNT(*) FROM stage1_outputs;' 2>/dev/null || echo '?')"
	fi
	echo "Codex DB	1	1	$CODEX_MEMORY_DB_BYTES	jobs=$CODEX_MEMORY_JOBS stage1_outputs=$CODEX_MEMORY_STAGE1"
else
	echo "Codex DB	0	0	0	取得不能"
fi

if [ -d "$OMP_MEMORY_ROOT" ] && [ "$OMP_MEMORY_SCOPES" -gt 0 ]; then
	echo
	echo 'omp_scope	summary_bytes	index_bytes	raw_bytes	rollouts	skills'
	OMP_MEMORY_SHOWN=0
	while IFS= read -r -d '' scope; do
		if [ "$OMP_MEMORY_SHOWN" -lt 20 ]; then
			scope_name="$(basename "$scope")"
			summary_bytes="$([ -f "$scope/memory_summary.md" ] && wc -c <"$scope/memory_summary.md" | tr -d ' ' || echo 0)"
			index_bytes="$([ -f "$scope/MEMORY.md" ] && wc -c <"$scope/MEMORY.md" | tr -d ' ' || echo 0)"
			raw_bytes="$([ -f "$scope/raw_memories.md" ] && wc -c <"$scope/raw_memories.md" | tr -d ' ' || echo 0)"
			rollouts="$(find "$scope/rollout_summaries" -type f 2>/dev/null | wc -l | tr -d ' ')"
			skills="$(find "$scope/skills" -type f 2>/dev/null | wc -l | tr -d ' ')"
			echo "$scope_name	$summary_bytes	$index_bytes	$raw_bytes	$rollouts	$skills"
			OMP_MEMORY_SHOWN="$((OMP_MEMORY_SHOWN + 1))"
		fi
	done < <(find "$OMP_MEMORY_ROOT" -mindepth 1 -maxdepth 1 -type d -print0 2>/dev/null)
	if [ "$OMP_MEMORY_SCOPES" -gt "$OMP_MEMORY_SHOWN" ]; then
		echo "($((OMP_MEMORY_SCOPES - OMP_MEMORY_SHOWN)) scopes hidden; aggregate above includes all)"
	fi
fi

echo
echo "### OMP 起動ログの warn / error"
echo
# shellcheck disable=SC2016 # backticks are literal markdown code-span text, not expansion
echo '> `~/.omp/logs` の warn / error を message（MCP は path 付き）別に数える。processes は該当ログファイル数。毎回出る警告は古い設定、間欠的なものは MCP や外部依存の障害を疑う。上位15件。'
echo
OMP_LOGS="$HOME/.omp/logs"
if [ -d "$OMP_LOGS" ]; then
	echo "processes_in_window: $(find "$OMP_LOGS" -name 'omp.*.log' -newermt "$CUTOFF" | wc -l | tr -d ' ')"
	echo
	echo 'level	events	processes	message'
	# shellcheck disable=SC2016 # $cutoff is a jq variable, not shell expansion
	find "$OMP_LOGS" -name 'omp.*.log' -newermt "$CUTOFF" -print0 |
		xargs -0 jq -rR --arg cutoff "$CUTOFF" --arg home "$HOME" '
			# 認証情報・個人情報を snapshot に混ぜない: メール、URL の query、HOME、長い token 様の文字列を伏せる。
			def redact: split($home) | join("~")
				| gsub("[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]+"; "<email>")
				| gsub("\\?[^\\s\\]]*"; "?<query>")
				| gsub("[A-Za-z0-9_\\-]{24,}"; "<token>")
				| gsub("[\\t\\n]"; " ");
			fromjson? // empty
			| select((.level == "warn" or .level == "error") and ((.timestamp // "")[0:10]) >= $cutoff)
			| [input_filename, .level, (((.message // "") | tostring) + (if .path then " [\(.path)]" else "" end) | redact | .[0:120])]
			| @tsv' 2>/dev/null |
		awk -F '\t' '
			{ key = $2 "\t" $3; events[key]++; if (!seen[key SUBSEP $1]++) procs[key]++ }
			END { for (k in events) { split(k, f, "\t"); printf "%s\t%d\t%d\t%s\n", f[1], events[k], procs[k], f[2] } }
		' | sort -t $'\t' -k3,3nr -k2,2nr | awk 'NR <= 15'
else
	echo "(なし: $OMP_LOGS が存在しない)"
fi

echo
echo "### Plugin / config drift"
echo
if [ -f "$OMP_CONFIG" ] && [ -f "$CANONICAL_CONFIG" ]; then
	if cmp -s "$OMP_CONFIG" "$CANONICAL_CONFIG"; then
		echo "- config.yml: canonical と一致"
	else
		echo "- config.yml: **drift**（\`$OMP_CONFIG\` と \`$CANONICAL_CONFIG\` を比較して確認）"
	fi
else
	echo "- config.yml: 取得不能（local または canonical file がない）"
fi

# Codex's user layer overrides the system layer (codex/config.toml); /model and
# hand edits land there silently, so surface the keys that change cost.
CODEX_USER_CONFIG="$HOME/.codex/config.toml"
if [ -f "$CODEX_USER_CONFIG" ] && [ -f "$REPO_ROOT/codex/config.toml" ]; then
	for key in model model_reasoning_effort; do
		user_val="$(sed -n "s/^${key}[[:space:]]*=[[:space:]]*//p" "$CODEX_USER_CONFIG" | sed -n '1p')"
		canon_val="$(sed -n "s/^${key}[[:space:]]*=[[:space:]]*//p" "$REPO_ROOT/codex/config.toml" | sed -n '1p')"
		if [ -z "$user_val" ] || [ "$user_val" = "$canon_val" ]; then
			echo "- codex ${key}: canonical と一致（${canon_val}）"
		else
			echo "- codex ${key}: **drift**（user 層 ${user_val} が canonical ${canon_val} を上書き）"
		fi
	done
else
	echo "- codex config: 取得不能（user または canonical file がない）"
fi

if command -v omp >/dev/null 2>&1 && [ -r "$REPO_ROOT/omp/plugins.txt" ]; then
	# omp's `--json` stdout truncates when captured via `$(...)`/`<<<`
	# (see scripts/omp-plugins); route it through a temp file instead.
	OMP_PLUGINS_JSON="$(mktemp)"
	omp plugin list --json >"$OMP_PLUGINS_JSON" 2>/dev/null
	if [ -s "$OMP_PLUGINS_JSON" ] && jq -e '.npm | type == "array"' "$OMP_PLUGINS_JSON" >/dev/null 2>&1; then
		PLUGIN_DRIFT=""
		while read -r plugin expected || [[ -n $plugin ]]; do
			[[ -n $plugin ]] || continue
			installed="$(jq -r --arg plugin "$plugin" '.npm[] | select(.name == $plugin) | .version' "$OMP_PLUGINS_JSON")"
			if [ "$installed" != "$expected" ]; then
				PLUGIN_DRIFT="${PLUGIN_DRIFT}${PLUGIN_DRIFT:+, }${plugin} (expected ${expected}, installed ${installed:-(absent)})"
			fi
		done <"$REPO_ROOT/omp/plugins.txt"
		if [ -n "$PLUGIN_DRIFT" ]; then
			echo "- plugins: **drift** — $PLUGIN_DRIFT"
		else
			echo "- plugins: declared versions と一致"
		fi
	else
		echo "- plugins: 取得不能（\`omp plugin list --json\` が利用不可）"
	fi
	rm -f "$OMP_PLUGINS_JSON"
else
	echo "- plugins: 取得不能（omp または omp/plugins.txt がない）"
fi

echo
echo "### 固定タスク評価"
echo
# shellcheck disable=SC2016 # backticks are literal markdown code-span text, not expansion
echo '> `scripts/agent-eval` の記録を、課題・variant・実測の CLI と model と effort の組ごとに数える（docs/agent-eval.md）。集計期間は上記と同じ。少数の標本なので、本番の作業が速くなる根拠にはしない。comparison が comparable でない組の時間は比べない。プロンプト・出力本文・パスは出力しない。'
echo
# The XDG specification says a relative XDG_STATE_HOME must be ignored; agent-eval does the same.
case "${XDG_STATE_HOME:-}" in
/*) AGENT_EVAL_RUNS="$XDG_STATE_HOME/agent-eval/runs" ;;
*) AGENT_EVAL_RUNS="$HOME/.local/state/agent-eval/runs" ;;
esac
if [ ! -d "$AGENT_EVAL_RUNS" ]; then
	echo "(評価記録なし)"
elif ! command -v bun >/dev/null 2>&1; then
	echo "- 取得不能（bun がない）"
elif ! AGENT_EVAL_SUMMARY="$("$REPO_ROOT/scripts/agent-eval" summary --since-ms "$CUTOFF_MS" 2>/dev/null)"; then
	# shellcheck disable=SC2016 # backticks are literal markdown code-span text, not expansion
	echo '- 取得不能（`scripts/agent-eval summary` が失敗した）'
else
	printf '%s\n' "$AGENT_EVAL_SUMMARY"
fi

echo
if ! command -v uv >/dev/null 2>&1; then
	printf '### レビュー往復\n\n- 取得不能（uv がない）\n'
elif ! uv run --script "$SCRIPT_DIR/review-rounds.py" --days "$DAYS" 2>/dev/null; then
	printf '### レビュー往復\n\n- 取得不能（review-rounds.py が失敗した）\n'
fi

echo
if ! command -v uv >/dev/null 2>&1; then
	printf '### レビュー効果\n\n- 取得不能（uv がない）\n'
elif ! uv run --script "$SCRIPT_DIR/review-effectiveness.py" summary --since-ms "$CUTOFF_MS" 2>/dev/null; then
	printf '### レビュー効果\n\n- 取得不能（review-effectiveness.py が失敗した）\n'
fi

echo
echo "### 制約"
echo
# shellcheck disable=SC2016 # backticks are literal markdown code-span text, not expansion
echo '- `stats.db` は完了した model 呼出と tool 実行の索引であり、未完了・判定専用の local tiny 呼出は記録されないことがある。'
echo "- compaction / handoff / prewalk は JSONL の明示イベントのみを数える。イベントを出さない経路は取得不能で、0 と区別できない。"
echo "- skill activation は明示的な起動または読込シグナルであり、手順の完了や成功を保証しない。skill listing と会話内の言及は数えない。"
echo "- instruction footprint は canonical file の byte/line 数であり、実リクエストの token count ではない。増加だけで削減を提案せず、cache write と再利用頻度を照合する。"
echo "- persistent memory footprint は snapshot 時点の容量であり、期間内の増分や参照回数ではない。参照履歴がない store は利用 0 と判定しない。"
echo "- 固定タスク評価の malformed_records は期間に関係なく数える。壊れた記録からは実行時刻を信用できないため。"
echo "- この snapshot は計測と drift 検出だけを行い、設定・plugin・セッションを変更しない。"
