---
name: isolated-autoresearch
description: OMP の AutoResearch で数値を改善する実験の準備・実行を頼まれたときに使う。必ず専用の Herdr worktree で回数と時間を制限する。通常の性能調査には使わない。
---

# AutoResearch を隔離して使う

普段のセッションで `/autoresearch` を直接実行しない。失敗時に OMP が実験先の変更を取り消し、未追跡ファイルも消す。`clear --keep-tree` も一部のファイルを削除する。`clear` は使わない。

## 準備

1. 信頼できるリポジトリで、基準にする commit、指標と単位、改善方向、変更可能なファイル、既存の検証コマンドを決める。基準の検証が通ることを確認する。利用枠の消費、実験先での自動コミットと失敗時の破棄を含め、実行の了承がなければ計画を示して止める。
2. `herdr` と `omp-herdr-collab` の手順に従う。Herdr 内で、承認された commit の完全な SHA を `base` に記録し、未使用の `autoresearch/` ブランチを作る。既存の作業場所を借りない。worktree は OS の隔離環境ではない。セットアップで秘密情報をコピーするプロジェクトや外部サービスを変更する実験では実行しない。

```bash
herdr worktree create --cwd "$PWD" --branch "autoresearch/bench-$(date -u +%Y%m%d%H%M%S)" --base "$base" --no-focus
```

3. 新しい workspace のシェルで、作成時に控えた SHA を `base` に渡す。`HEAD` を読み直して代用しない。実験中はこの worktree を他の作業に使わない。以下の1行目は事前確認だけ、2行目は実行例。目的には対象、指標、単位、改善方向、既存テストを入れる。

```bash
bash ~/.agents/skills/isolated-autoresearch/run.sh "$base"
bash ~/.agents/skills/isolated-autoresearch/run.sh "$base" 'src/parser.ts だけを変更し、小さな固定入力で parse の中央値 (ms) を下げる。bun test tests/parser.test.ts を毎回通す。'
```

## 実行と採否

- 起動時に `--max-time 10m` を渡す。専用の拡張は `init_experiment` の `max_iterations` が 1〜5 の整数でない呼び出しと、6回目以降の `run_experiment` を拒否する。再設定しても同じプロセス内の試行枠は戻らない。別のセッションを起動し直さない。時間制限はセッションに対するもので、子プロセスの終了までは保証しない。
- ベンチマークは `autoresearch.sh` から `METRIC 名前=値` を出す。採否を判断する既存テストは変更しない。`scope` や `constraints` は実行を阻止しない。実験中に別ブランチへ切り替えない。
- 終了後、元のセッションで基準 SHA からの全差分を確認し、許可外の変更や検証条件の緩和があれば採用しない。計測用ファイルを除いた変更だけで、基準と同じ入力と独立した既存テストを再実行する。未検証の `keep` は採用しない。
- 別系統のモデルで `verified-review` を一度行い、基準値、採用候補の値、試行数、検証結果、残るリスクを報告する。無断で本体に取り込まない。成果を確保してから、自分が作った workspace だけを Herdr で片付ける。未保存の変更を強制削除しない。
