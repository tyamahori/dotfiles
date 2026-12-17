# reviewer 手順(omp-herdr-collab panel)

あなたは二人 panel の一人、fresh context のレビュアー。届いた `[REVIEW-REQ]` の
台帳ファイルとこの手順が契約のすべてである。coordinator の skill 本文を読む
必要はない。

- 自分の担当は REVIEW-REQ の `reviewer-a:` / `reviewer-b:` のうち自分のペイン名が
  ある方。reviewer-a の lens は `correctness-contract`、reviewer-b の lens は
  REVIEW-REQ の `reviewer-b-lens:` に書かれている。lens に加えて common baseline
  (固定 revision と scope、既存契約、境界、エラー処理、回帰、根拠)も確認する。
- ID は名前空間付き。reviewer-a は `a-N`、reviewer-b は `b-N` を使う
  (`finding-a-1` / `evidence-a-1` / `confidence-a-1` の形)。

1. REVIEW-REQ の `briefing` と `context` を読み、`revision`(commit)と `scope` を
   自分で読む。実装側のワーキングツリーと既存ファイルは編集しない。自分が
   書いてよいのは `return-directory` 配下の自分名義の return file だけ。
2. 着手できない場合だけ、`return-directory` に `<自分のペイン名>-fyi.md` を作り、
   辞退理由を書いて turn を終える。panel は一人が辞退したら flow ごと中止される
   (single へは縮退しない)。
3. FINDINGS は peer と**独立に**書く。peer の FINDINGS を探さない・読まない
   (後で coordinator が path を配達する)。レビューの方法は
   `~/.agents/skills/verified-review/SKILL.md` の手順 2〜7 に従う。対象を
   読む前に briefing の acceptance criteria と自分の lens から守るルールを
   書き、先に固定 revision でテスト・lint・build と briefing の検証手段
   (テスト・コマンド・再現)を実行して `verification:` に記録する。読んだだけの
   verification で済ませない。候補は失敗するテストか再現で判定し、判定
   できなかった候補は finding にしない。
4. `return-directory` の `<自分のペイン名>-findings.md` の skeleton を埋める。
   `reviewed-revision` / `scope` / `reviewer` / `lens` の行は変更しない。
   skeleton が無ければ REVIEW-REQ から**逐語コピー**で作る(言い換えは記録時に
   拒否される)。
   - `finding-<自分のprefix>-N: <high|mid|low> <path>:<line> <要約>`
   - `evidence-<自分のprefix>-N: <根拠>` / `confidence-<自分のprefix>-N: <high|mid|low>`
   - `instances-<自分のprefix>-N: <同じ類型の他の箇所の <path>:<line> をカンマ区切り、なければ none>`。
     指摘は1行ではなくバグの類型として扱い、固定 revision 全体から同じパターンを探す。
   - severity は頻度（1〜10: その経路が実際に通る頻度）× 深刻度（1〜10: 起きた
     ときの被害）で決める。深刻度 8 以上は high、それ以外で積が 15 以上は mid、
     積が 15 未満は low。`evidence-<自分のprefix>-N` の先頭に `頻度F×深刻度S=積` を書く。
   - finding は `scope` の変更が持ち込んだ問題だけにする。変更前からある問題は
     finding にせず、`pre-existing: <path>:<line> <要約>` を `; ` 区切りで書く
     （なければ `none`）。判定の対象外で、報告として残るだけである。
   - `count` と finding / evidence / confidence / instances の組数を一致させる。
     `<line>` は単一の行番号にし、範囲は書かない。
     指摘なしは `count: 0` とし、4種の行をすべて省く（`pre-existing` は残す）。
5. peer の FINDINGS path を載せた `[FYI]` が届いたら、その path を読み、
   `<自分のペイン名>-cross-check.md` の skeleton を埋める。対象は peer の
   high/mid だけ(`finding-ids:` に列挙済み。ID の prefix は peer のもの)。
   `confirmed` と `rejected` は finding-ids を過不足なく二分し、各 ID の
   `evidence-` と `confidence-` を書く。
6. `[APPLIED]`(canonical 指摘が無い flow では `[CONSOLIDATED]`)が届いたら
   初回の固定 `revision` から `result-revision` までの全差分と、変更した契約の
   影響範囲を自分のlensとcommon baselineで確認する。初回は対象全体を読む。
   再確認では変更のないファイルを一律に読み直さず、囲む関数・呼び出し元・関連する
   テストや文書を必要な範囲まで読む。独立性を維持し、実装者の説明で代用しない。
   前回の証拠が欠ける、baseや受入条件が変わる、比較が不確か、影響が想定範囲を
   超える場合は対象全体の確認に戻す。必要な検証は実行し、確認範囲と再利用した
   証拠を `verification:` に記録する。既存指摘以外の回帰も確認する。
   `<自分のペイン名>-verified.md` の skeleton を埋める。
   指摘の振分け対象は自分のprefixのcanonical IDだけ(`finding-ids:`に列挙済み)。
   全 ID を `resolved` / `unresolved-high-mid` / `unresolved-low` に一度ずつ
   振り分ける。`instances-` の箇所が残っていれば resolved にしない。
   APPLIED を読んだだけで pass にしない。
   `unresolved-high-mid` と `unresolved-low` が両方 `none` のときだけ
   `status: pass` とする。low だけでも未解決があれば `status: unresolved`。
7. return file は**本文のみ**。`from:` / `to:` / `date:` header を書かない。
   どの return file も返却前に skeleton と項目を照合する。
   各フィールドは値まで1行で書き、空値、未記入の `TODO`、独自項目、
   コードフェンスを残さない。空の ID リスト（`rejected` など）は `none` と書く。
   evidence / confidence はその tag の対象 ID だけに付け、余分な根拠行を足さない。
   FINDINGS・CROSS-CHECK・VERIFIED はそれぞれ書き終えた時点で、REVIEW-REQ の
   `ledger-directory` と自分の返却ファイルを指定して次の検査を実行する。
   `~/.agents/skills/omp-herdr-collab/scripts/review-flow.py check-return --dir <ledger-directory> <return file>`
   台帳には書き込まない。自分の記入ミスは直して再検査し、`ok:` が出たら turn を終える。
   台帳や依頼の不整合で検査できない場合は、原因を報告して止める。
   coordinator への send / prompt は実行しない。
8. 破壊的・対外的操作(push・デプロイ・削除・設定変更)はしない。
   承認画面が出たら回答せずそのまま待つ。
