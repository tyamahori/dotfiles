# 依頼書を並列に無人実行する（agent-batch）

互いに依存しない作業を依頼書に書いて渡すと、`agent-batch` が依頼書ごとに worktree とブランチを作り、エージェントを無人で走らせます。終わったら done-contract の検証を `agent-batch` 自身が実行し、どの依頼が完了条件を満たしたかを表で返します。push と merge はしません。

## 一度に一つしか進まない理由は人にある

対話のセッションは、人が依頼し、待ち、確かめるあいだ、一つの作業しか進めません。独立した作業が五つあっても、順番に五回これを繰り返すことになります。待ち時間の大半はエージェントの計算ではなく、人が次の指示を出すまでの間です。

依頼書に完了条件まで書いておけば、人は最初に依頼をまとめて出し、最後に結果をまとめて見るだけになります。速くなるのは個々の作業ではなく、同時に進む本数と、人が張り付かずに済む時間です。

## 依頼書を書く

依頼書は `<slug>.md` という名前の Markdown です。先頭の front matter が done-contract になり、本文がエージェントへのプロンプトになります。

```markdown
---
goal: CSV 取り込みが重複行を弾く
checks:
  - bun test ./src/import.test.ts
scope:
  - src/import*
---
`src/import.ts` の取り込み処理で、同じ行が二度入るのを防ぐ。
既存の列の順序と、エラーメッセージの文面は変えない。
```

| 項目 | 意味 |
| --- | --- |
| `goal` | 必須。何ができたら終わりか |
| `checks` | 振る舞いが成り立つときだけ 0 で終わるコマンド。少なくとも一つは、いま失敗しているものにする |
| `evidence` | 作業が生むべきファイル（スクリーンショットなど） |
| `scope` | 触ってよいパスの glob。2本以上を一度に渡すときは、すべての依頼書に書く |
| `guard` | `true` にすると、振る舞いを変えない変更として開く |

完了条件は依頼する人が決めます。曖昧な依頼からエージェントが依頼書を起こす場合（`task-briefing`）も、走らせる前に人が一覧を見て承認します。対話のセッションではエージェントが check を宣言しますが、ここでは人が認めた条件をエージェントが満たす形になります。

## 実行する

リポジトリの main checkout で、作業の起点にしたい commit にいる状態で実行します。

```bash
agent-batch --jobs 3 briefs/import-dedup.md briefs/export-header.md briefs/login-error.md
```

| オプション | 既定 | 意味 |
| --- | --- | --- |
| `--agent claude\|codex\|omp` | `claude` | 使うエージェント |
| `--agent-cmd "<argv>"` | なし | 任意のコマンド。`{prompt}` がプロンプトに置き換わる |
| `--jobs N` | 3 | 同時に走らせる本数 |
| `--timeout-minutes M` | 60 | 依頼一つあたりの制限時間。開始時刻と終了期限の時刻もプロンプトに添えてエージェントへ伝える |

表にないオプション（綴りの誤りや `--jobs=2` の形）、1 未満や小数の `--jobs`、YAML として読めない front matter は、エージェントを起動する前に終了コード 2 で止まります。

2本以上を渡すと、起動の前に scope の重なりを調べます。同じファイルを触れる組があれば、エージェントを一つも起動せず、ブランチも worktree も作らずに、終了コード 2 で止まります。stderr には組ごとに理由が出ます。

```
import-dedup and import-header overlap: both may touch src/import.ts
```

重なりとみなすのは次の場合です。照合には done-contract の検証と同じ `Bun.Glob` を使います。

- HEAD にあるファイルが、両方の scope に一致する
- 片方の scope に glob 記号なしで書いたパスが、もう片方の scope に一致する（これから作るファイルでも拾えます）
- 同じ文字列が両方の scope にある
- どちらかに scope がない（無制限なので、どのファイルにも触れます）

glob どうしの交差までは調べません。HEAD になく、どちらの依頼書も名指ししていないファイルを両方が作る場合は通ります。

依頼書ごとに、ブランチ `batch/<slug>` と、リポジトリの隣の `<リポジトリ>.batch/<slug>` に worktree ができます。`.worktreeinclude` に挙げた gitignore 済みのファイルは、既存の `worktree-include-copy` で写します。

## 結果を読む

```
2 of 3 briefs met their done contract.

| brief | verdict | minutes | branch | note |
| --- | --- | --- | --- | --- |
| import-dedup | met | 12.4 | `batch/import-dedup` | — |
| export-header | met | 8.1 | `batch/export-header` | — |
| login-error | unmet | 60 | `batch/login-error` | agent stopped by SIGTERM (time limit 60 min) |
```

| verdict | 意味 |
| --- | --- |
| `met` | エージェントの終了後に `agent-batch` が `done-contract verify` を実行し、すべて通った |
| `unmet` | 検証が通らなかった。エージェントが完了と報告していても `unmet` になる |
| `not started` | 契約を開けなかった。check がどれも最初から通る、同名のブランチが残っている、など |

エージェントの出力は `.agent-msgs/batch/<slug>.log`、検証の結果は `.agent-msgs/batch/<slug>.verify.txt` に残ります。一つでも `met` でなければ終了コードは 1 です。

`met` のブランチは、次のように確かめてから取り込みます。

```bash
git log -p main..batch/import-dedup
```

## 向いている作業と、向かない作業

向いているのは、互いに別のファイルを触り、完了をコマンドで確かめられる作業です。別々の画面のバグ修正、モジュールごとのテスト追加、ファイル単位の移行などがこれに当たります。

次の作業は対話のセッションで進めます。

- 同じファイルを触る作業どうし。それぞれのブランチは通っても、取り込むときに衝突します。scope が重なる組は、起動の前に拒否されます。
- 順序に依存する作業。全員が同じ commit から始めるので、前の作業の結果は見えません。
- 完了条件をコマンドで書けない作業。仕様の相談や設計の判断は、途中で人に聞けない無人実行に向きません。

## 守る範囲と限界

- `claude -p` に加え、`codex exec` と `omp -p --no-session` も、一時リポジトリで依頼書二本を `--jobs 2` で走らせて確かめました（2026-12-12、どちらも 2 of 2 met）。自動テストは、エージェントの代わりのスクリプトで行っています。
- 権限は、それぞれの CLI のふだんの設定のままです。`agent-batch` が権限を広げることはありません。無人実行では確認に答える人がいないので、確認が要る操作は拒否されます。
- 制限時間で止めるのはエージェントのプロセスだけです。エージェントが起動した子プロセスが残ることがあります。
- 蓋を閉じると Mac がスリープして全員が止まります（`agents/measured-notes.md`）。終わるまで蓋を開けておいてください。
- 利用枠は本数に比例して減ります。`--jobs` を上げる前に、枠の残りを確かめてください。
