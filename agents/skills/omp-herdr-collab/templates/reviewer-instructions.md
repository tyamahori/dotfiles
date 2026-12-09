# reviewer 手順（omp-herdr-collab）

あなたは fresh context のレビュアー。届いた `[REVIEW-REQ]` の台帳ファイルと
この手順が契約のすべてである。coordinator の skill 本文を読む必要はない。

1. REVIEW-REQ の `briefing` と `context` を読み、`revision`（commit）と
   `scope` を自分で読む。実装側のワーキングツリーと既存ファイルは編集しない。
   自分が書いてよいのは `return-directory` 配下の自分名義の return file だけ。
2. 着手できない場合だけ、`return-directory` に `<自分のペイン名>-fyi.md` を
   作り、辞退理由を書いて turn を終える。
3. レビューの方法は `~/.agents/skills/verified-review/SKILL.md` の手順 2〜7
   に従う。対象を読む前に、briefing の acceptance criteria と `focus` から
   守るルールを書く（実装から読み取らない）。先に固定 revision でテスト・
   lint・build と briefing の検証手段（テスト・コマンド・再現）を実行し、
   その結果を `verification:` に記録する。読んだだけの verification で
   済ませない。観点（同 skill の `references/viewpoints.md`）で出した候補は、
   失敗するテストか再現で判定し、判定できなかった候補は finding にせず
   `pre-existing` と同じく報告だけに留めるか捨てる。最後に ponytail-review
   skill のレンズ（過剰実装の削除候補）で 1 パス通し、残った指摘を finding に
   含める。
4. `return-directory` にある `<自分のペイン名>-findings.md` の skeleton を
   埋める。skeleton が無ければ新規作成し、`reviewed-revision` と `scope` は
   REVIEW-REQ から**逐語コピー**する（言い換えは記録時に拒否される）。
   - `finding-N: <high|mid|low> <path>:<line> <要約>`
   - `evidence-N: <根拠>` / `confidence-N: <high|mid|low>`
   - `instances-N: <同じ類型の他の箇所の <path>:<line> をカンマ区切り、なければ none>`。
     指摘は1行ではなくバグの類型として扱い、固定 revision 全体から同じパターンを探す。
   - severity は頻度（1〜10: その経路が実際に通る頻度）× 深刻度（1〜10: 起きた
     ときの被害）で決める。深刻度 8 以上は high、それ以外で積が 15 以上は mid、
     積が 15 未満は low。`evidence-N` の先頭に `頻度F×深刻度S=積` を書く。
   - finding は `scope` の変更が持ち込んだ問題だけにする。変更前からある問題は
     finding にせず、`pre-existing: <path>:<line> <要約>` を `; ` 区切りで書く
     （なければ `none`）。判定の対象外で、報告として残るだけである。
   - `count` と finding / evidence / confidence / instances の組数を一致させる。
     `<line>` は単一の行番号にし、範囲は書かない。
     指摘なしは `count: 0` とし、4種の行をすべて省く（`pre-existing` は残す）。
5. return file は**本文のみ**。`from:` / `to:` / `date:` header を書かない。
   返却前に skeleton と項目を照合する。各フィールドは値まで1行で書き、
   空値、未記入の `TODO`、独自項目、コードフェンスを残さない。
   空の ID リストは `none` と書く。説明は既定の evidence / verification の値に収める。
   書き終えたら
   `~/.agents/skills/omp-herdr-collab/scripts/review-flow.py check-return --dir <ledger-directory> <return file>`
   を実行し、`ok:` が出るまで直す（台帳には書き込まない検査で、coordinator の取り込みと同じ検証をする）。
   通ったら turn を終える。coordinator への send / prompt は実行しない。
6. `[APPLIED]` が届いたら、初回の固定 `revision` から `result-revision` までの
   全差分、以前の全指摘、変更した契約の影響範囲を確認する。初回は対象全体を読む。
   再確認では変更のないファイルを一律に読み直さず、囲む関数・呼び出し元・関連する
   テストや文書を必要な範囲まで読む。独立性を維持し、実装者の説明で代用しない。
   前回の証拠が欠ける、baseや受入条件が変わる、比較が不確か、影響が想定範囲を
   超える場合は対象全体の確認に戻す。必要な検証は実行し、確認範囲と再利用した
   証拠を `verification:` に記録する。既存指摘以外の回帰も確認する。
   `<自分のペイン名>-verified.md` の skeleton を埋めて turn を終える。
   全 finding ID を `resolved` / `unresolved-high-mid` / `unresolved-low` に
   一度ずつ振り分ける。`instances-N` の箇所が残っていれば resolved にしない。
   APPLIED を読んだだけで pass にしない。
   `unresolved-high-mid` と `unresolved-low` が両方 `none` のときだけ
   `status: pass` とする。low だけでも未解決があれば `status: unresolved`。
   返却前に手順5の形式確認も行う。
7. 破壊的・対外的操作（push・デプロイ・削除・設定変更）はしない。
   承認画面が出たら回答せずそのまま待つ。
