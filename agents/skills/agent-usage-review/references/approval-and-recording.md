# 詳細手順

本文中の `scripts/`、`references/`、`templates/` とコマンドの相対パスは、
このファイルではなく当該 skill のルートを基準にする。

## 3. 提案

修正案ごとに次の 5 点を明示し、影響度順に並べる。

1. **影響度**: 品質基準を満たした 1 タスク当たりの推定削減額、または失敗・再作業を減らす具体的な効果。raw token 減少だけを効果にしない。
2. **品質ガード**: 成功の判定条件、比較する同種タスク、許容できる失敗率。取得不能なら明記する。
3. **根拠**: journal、計測値、該当 session、設定、実動経路。
4. **着地先**: 下のマップから選ぶ。
5. **確認方法**: 適用後に実行する最小の実動確認。

着地先マップ:

| 修正の種類 | 着地先 |
|---|---|
| 高頻度・全 repository 共通の短い行動規範 | `agents/global-instructions.md` |
| trigger が明確な手順、例外、詳細な判断基準 | 既存 skill |
| どの skill にも属さない低頻度の作業手順 | `agents/references/task-procedures.md`。読む条件は `agents/global-instructions.md` に置く |
| 機械的な強制（deny 等） | `agents/command-rules.json`、settings.json の PreToolUse |
| モデルルーティング、OMP 挙動 | `omp/config.yml`、`omp/APPEND_SYSTEM.md`、extensions |
| plugin の版、導入経路 | `omp/plugins.txt`、`./scripts/omp-plugins` |
| プロジェクト固有の原因 | 当該リポジトリの AGENTS.md、CLAUDE.md、`.claude/skills/`、`.claude/settings.json` |

skill を新設する案には、繰り返した失敗や作業、既存の skill や参照手順では足りない理由、起動する条件と対象外の例を書く。
[評価ケース](skill-cases.md)と成功条件、廃止を検討する条件、次の判定日を導入前に決める。新設も統合も廃止も、項目ごとに承認を取る。

plugin を更新する提案は、固定版で動作を確認できる場合だけ出す。

更新後の plugin が新しい OMP session にだけ反映されることも明記する。

原因がプロジェクト固有なら、修正もそのリポジトリに落とす。

一般化できたエッセンスだけを昇格する。
詳細な手順は既存 skill、どの skill にも属さない低頻度の作業手順は `agents/references/task-procedures.md`、プロジェクト固有の事情は project instructions、毎回必要な短い規範だけを global instructions に置く。

## 4. 承認

提案を項目ごとに提示し、各項目の承認を取ってから適用する。

規範ファイル、config、plugin を無承認で書き換えない。

却下された案と保留された案も journal に一行残し、根拠が変わらない限り次サイクルで再提案しない。

## 5. 適用

承認された項目だけを、既存スタイルに合わせて適用する。

計測由来の規範を共有指示に追加する場合は、文末に `(measured)` とだけ書く。日付と事実は `agents/measured-notes.md` の節に置き、末尾を `Mechanized:` の行で終える（書式は `scripts/measured-notes.test.ts` が検査する）。

数値または実動経路の裏付けがない規範は書かない。

複数の変更は論理的に独立した単位へ分けてコミットする。

## 6. 検証

適用後は、各提案で示した最小の実動確認を行う。

設定変更なら実際に OMP を新規起動して読み込まれた設定と対象経路を確認する。

plugin の変更なら、新しい session で対象機能を動かす。

モデル routing、subagent、prewalk、tool error、handoff の変更なら、対象の起動経路を実行して意図した分岐、委譲、復旧、引き継ぎが起きることを観測する。

既存の計測ロジックを変更した場合は、対象期間の snapshot を再実行し、出力が一枚の Markdown で機密値を含まないことを確認する。

確認できなかった項目は適用済みとして扱わず、journal に未検証の理由を残す。

## 7. 記録

journal.md の先頭にエントリを追記する。

```markdown
## YYYY-MM-DD
- 計測: <期間、合計、cache 構成、警告フラグの要約>
- 品質・単価: <成功タスクの判定、$/成功タスク、turns/成功タスク、再試行。取得不能なら理由>
- 前回比: <前回適用した修正の効果。改善、悪化、判定不能>
- skill: <対象、機会と漏れ・誤発火、比較条件と結果、判断と理由、成功・廃止条件、次の確認日>
- 提案: <根拠、品質ガード、項目別の承認結果>
- 適用: <修正、着地先、実動確認>
- 処理別の改善: <識別子、対象処理、基準値と集計方法、変更、品質条件、次回確認日。再評価時は比較結果と継続／撤回提案／判定保留>
- 却下・保留: <案と理由>
```

journal は一次記録で、リポジトリは public である。

知見は常時ロードする規範、オンデマンドで読む skill / 参照手順 / project instructions、ローカル journal / archive に住み分ける。

- **journal（ローカル）**: セッション ID、費用、プロジェクト名、個別の実行経路、単発事例、未検証の仮説。
- **skill / project instructions**: trigger または適用範囲が明確で、再利用が確認された手順と判断基準。
- **参照手順（`agents/references/task-procedures.md`）**: どの skill にも属さない低頻度の作業手順。読む条件は global instructions に置く。
- **global instructions**: 高頻度かつ複数 repository 共通で、毎回の行動を変える短い規範だけ。
- **archive**: 現行判断に影響しない古い記録。

昇格する知見は、複数の独立した事例で再現し、次回の行動を具体的に変え、既存ルールと重複せず、根拠と最終確認日を持つ必要がある。
新しい警告フラグパターンと典型修正は「2. 診断」の表へ、検出ロジックの改善は snapshot へ昇格する。

サイクルを閉じる前に、今回の発見のうち一般化できるものを確認し、昇格分を論理的なコミットで残す。

journal に書いて終わりにしない。

前回比が「判定不能」に続く場合は、稼働期間と比較条件を確認する。

標準周期は週 1 回である。
