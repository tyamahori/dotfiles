---
name: agent-usage-review
description: 「トークン利用量をチェックして」「usage review」「利用量レビュー」「omp-review」と言われたときに使う。Claude Code・Codex・OMP の利用量と実行経路を週次で計測して非効率を診断し、承認後に適用して journal に記録する。
---

# agent-usage-review

Claude Code、Codex、OMP の利用を、原則週 1 回の「計測 → 診断 → 提案 → 承認 → 適用 → 検証 → 記録」で改善する。

OMP では人間が任意の cwd から `omp-review [--days N]` を実行する。

`omp-review` は新しい人間向け TUI を起動し、指定された過去 $N$ 日（正の整数、指定がなければ 7 日）の review をこの skill に渡す。

修正の着地先はこのマシンの規範ファイル（`~/dotfiles` の CLAUDE.md、config、hooks、OMP 設定、plugins）なので、適用には必ずユーザー承認を挟む。

自動適用はしない。

## 0. 前回の記録を読む

このサイクルは開始前に `~/dotfiles/agents/skills/agent-usage-review/journal.md` を読む。

同じ指摘を繰り返さず、前回適用した修正が今回の計測期間で効いたかを検証するためである。

journal がなければ、このマシンでの初回として空から始める。

journal はローカル専用である。

セッション ID、費用実測、プロジェクト名などを含みうるため、public な dotfiles リポジトリへ載せない。

## 1. 計測

チャットで本人から直接レビューを頼まれた場合だけ、計測前に次を一度実行する。`omp-review` は起動前に端末で本人照合を案内するので、起動側で扱うと指定された場合や無人実行では行わない。

```bash
uv run --script ~/dotfiles/agents/skills/agent-usage-review/scripts/model-feedback.py --offer dialog
```

未照合の会話があれば Mac 上で表示の許可を求める。照合コマンドのタイムアウトは 720 秒に設定し、終了を待ってから計測する。スキップや失敗でも計測を続ける。エージェントから `--compare`、`--offer terminal`、`--evaluate` を実行しない。会話本文をツール出力やチャット、journal に出さない。

指定された日数（省略時は 7 日）で snapshot を作る。

```bash
bash ~/dotfiles/agents/skills/agent-usage-review/scripts/snapshot.sh --days N
```

snapshot は Markdown 一枚を stdout に出す。

snapshot に会話本文や認証情報を混ぜない。
ローカル診断では session ID、費用、ローカルパスを扱い、必要なら journal に記録する。
これらの固有値は public なコミット、共有物、会話への貼り付けから除く。

固定タスク評価の節の読み方は `docs/agent-eval.md` にある。

### レビュー効果を記録する

`verified-review` の報告後、判定が確定したときだけ以下を実行する。自動推測やモデル呼出は行わない。

```bash
uv run --script ~/dotfiles/agents/skills/agent-usage-review/scripts/review-effectiveness.py record <<'JSON'
{"review_id":"review-001","target_id":"target-001","reviewer_id":"reviewer-001","completed_at":"2026-01-01T12:00:00Z","route":"omp/task","model":"provider/model","findings":[{"id":"finding-001","verdict":"confirmed","adopted":true},{"id":"finding-002","verdict":"false_positive","adopted":false},{"id":"finding-003","verdict":"unverified","adopted":null}],"elapsed_seconds":120,"tokens":null}
JSON
```

値は例であり、実際の判定で置き換える。`route` と `model` は設定上の希望ではなく実行された経路とモデルを指定し、不明なら記録しない。`completed_at` はタイムゾーン付きの完了時刻、時間は秒、tokens は実測の合計であり、未取得は `null` とする。`findings` は候補ごとに一件、候補なしなら `[]`。`verdict` は確認済みの真の指摘 `confirmed`、誤検知 `false_positive`、未判定 `unverified` のいずれか。`adopted` は実際に採用されたかの真偽値、不明なら `null`。採用できるのは確認済みの指摘だけである。

ID は本文やパスでなくランダムな識別子を使い、同じ対象の同じバグにはレビューアー間で同じ finding ID を割り当てる。`target_id` は固定 revision のレビュー対象、`reviewer_id` は比較する独立レビューアーを識別する。記録は `~/.local/state/agent-usage-review/review-effectiveness.sqlite3` に保存し、ID はハッシュ化するがローカル専用として扱う。対象ごとに同一レビューアーの記録は一つ。`review_id` と内容が同一の再実行は無視し、異なる内容や重複レビューは拒否する。後から判定が変わる場合は確定まで記録を待つ。

snapshot は指定期間の完了記録を実際の経路・モデル別に集計し、指摘総数、確認済み、採用、採用判定済み、誤検知を示す。独自確認は同じ対象の別レビューアーの確認済み指摘と ID を照合し、別レビューアーがいないレビューを分母から除く。比較相手は期間外の記録も含む。時間とトークンは取得済みの合計と件数を示し、未取得を 0 としない。採用率などは十分な標本と判定済み件数を確認して解釈する。本文、ID、対象名は snapshot に出さない。

合計は [ccusage](https://github.com/ryoppippi/ccusage)（Claude、Codex、Grok、Qwen 対応）、警告フラグは raw JSONL、OMP 固有指標は `~/.omp/stats.db` と session event の集計で得る。

データソース:

- Claude: `~/.claude/projects/**/*.jsonl` の assistant メッセージにある `.message.usage`。
  `cache_creation_input_tokens` はコンテキスト書き直し量であり、churn の代理指標となる。
- Codex: `~/.codex/sessions/YYYY/MM/DD/*.jsonl` の `token_count` イベントにある `last_token_usage`。
  `total_token_usage` はセッション内累積値なので、合計すると過大計上になる。
- OMP: `~/.omp/stats.db` の正規化済み message / tool call と、session event、設定、plugin。
  fresh input、cache read/write、価格表換算、ターン別 context、tool result size を分けて扱う。
  OMP 固有の数値がない項目は、実動経路と設定の照合で評価する。
- 外部記憶: OMP の namespace、Claude Code の project memory、Codex の memory file / DB。
  file / byte / record 数は期間集計ではなく snapshot 時点の値であり、本文は出力しない。

Claude の assistant レコードは 1 つの API message が content block ごとに複数行へ分割されるため、usage は `.message.id` で重複排除してから集計する。

期間判定もファイルの mtime や task notification ではなく、期間内の実イベントに限定する。

スキル発火シグナルの集計対象は CLI ごとに異なる。Claude Code は Skill ツールの成功記録、Codex はツールの引数にある `skills/名前/SKILL.md` と `skill://`、OMP は明示的な起動と `skill://` の読込を数える。
Claude Code と OMP でファイルパスを指定して `SKILL.md` を読んでも集計に入らない。
skill listing、会話内の名前への言及、tool result に含まれる skill 本文は数えない。
出力するのは agent、skill 名、発火回数、該当セッション数、シグナル種別だけとし、会話本文、tool 引数、ファイルパス、session ID は出力しない。
Codex と OMP の `skill_file_read` だけでは、読込の成功や手順の完了は分からない。

「繰り返し失敗」は client（OMP・Claude・Codex）と class ごとに数える。OMP は拒否 hook のルール id、lint-on-edit の linter と shellcheck code、fail-fast、bash の service mode 拒否、commit-msg の本文なし拒否、未完了 todo の差し戻し。Claude Code は tool_result のエラーのうち拒否 hook、commit-msg 拒否、Read 前の Edit、読込後の変更衝突。Codex は PreToolUse 拒否、commit-msg 拒否、Stop hook の差し戻し。
数は指定期間全体の合計である。7 日の期間で 2 セッション以上に出た class は、規則の文面を足す前に機械化（自動補正、除外、ルールの範囲変更）を検討する。手順は `docs/software-engineering.md` の「形式化のサイクルを回す」に従う。

「繰り返し失敗」の `sandbox:` は、Claude Code と OMP の Bash、Codex の `CommandExecution` が対象。
`permission-error` は権限エラーを伴う失敗で、sandbox が原因とは限らない。
同じ履歴で失敗から10分未満に同一コマンドを再実行すると `retry`、そのうち成功したものを `retry-ok` に数える。Codex は作業ディレクトリも照合し、完了時刻で比べる。
Claude Code が明示的に sandbox 外での実行を求めた場合は、通常の再試行とは別に `retry-outside` と `retry-outside-ok` に数える。対応する失敗がない要求は `outside-unmatched` で、無駄な再試行には含めない。
バックグラウンドでの起動や実行中の応答は成功に含めない。コマンドを変更した再試行や暗黙の除外は判別できない。`records-incomplete` が出た期間は集計漏れがある。

## 診断の読込経路

週次の全体レビューでは以下の全分野を確認する。対象を限定した診断では概要と関連分野だけを読む。
同条件の既存 snapshot と journal を再利用し、不足する根拠だけ補う。

- [2. 診断](references/diagnosis-overview.md)
- [コストと品質](references/diagnosis-1.md)
- [実行効率](references/diagnosis-2.md)
- [Claude Code と Codex](references/diagnosis-3.md)
- [Context payload](references/diagnosis-4.md)
- [スキル利用](references/diagnosis-5.md)（毎週、使う機会と呼び出し漏れを調べる）
- [OMP](references/diagnosis-7.md)
- [外部記憶](references/diagnosis-8.md)
- [外部追随](references/diagnosis-9.md)

## 改革サイクル（4週間に一度）

journal に残っている前回の改革から4週間以上経っているとき、または「改革サイクルを回して」「ゼロベースで見直して」と言われたときは、診断のあとに[改革サイクル](references/reform.md)を続ける。
改革では `agent-reform` の台帳と週次の記録から、効果を確かめる skill を選ぶ。
モデル変更時も、影響する skill を同じ[評価ケース](references/skill-cases.md)で比べる。

## 提案から記録まで

[承認・適用・検証・記録](references/approval-and-recording.md)を提案前に読む。
規範・設定・plugin の変更は項目別承認後だけ行い、実動確認とローカル journal への記録で閉じる。
