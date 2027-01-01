# 完了条件をハーネスが確かめる（done-contract）

エージェントは着手の前に、何ができたら終わりかをコマンドとして宣言します。ターンを終えようとすると、Claude Code、Codex、Antigravity CLI では Stop hook が、OMP では extension がその宣言を読み、検証が通っていなければ終了を差し戻します。完了を決めるのはエージェントの自己申告ではなく、宣言した検証コマンドの終了コードです。

## 文章の規則では終了の瞬間を守れなかった

共有指示には「成果は実物で確かめる。build が通ったことや自己申告で代えない」という規則があります。この規則が効くかどうかは、作業の最後にエージェントがそれを思い出すかに懸かっていました。検証したあとでもう一度編集して確かめ直さないまま報告する、頼まれていないファイルまで直す、といったずれは、規則を読んでいても起こります。

`docs/software-engineering.md` の「形式化のサイクルを回す」は、繰り返す判断を hook で実行時に止める形へ落とすよう求めています。コマンドの拒否と編集後の lint はすでにそうなっていますが、「終わったと言ってよいか」の判断だけが文章のまま残っていました。done-contract はこの判断を Stop hook に移します。

## 流れ

```mermaid
flowchart TD
    A[依頼を受ける] --> B["done-contract new<br/>goal・check・scope を宣言"]
    B --> C[実装する]
    C --> D[done-contract verify]
    D --> E{ターンを終えようとする}
    E -->|全 check が今の内容で pass<br/>変更は scope 内| F[終了]
    E -->|未実行・失敗・検証後に編集・scope 外| G[差し戻し。理由と次のコマンドを返す]
    G --> C
    E -->|park 済み| H[一度だけ通す。ユーザーに質問]
```

## 使い方

エージェントが自分で呼びます。人が呼ぶのは、状態を見たいときの `done-contract status` くらいです。

```bash
done-contract new --goal "CSV 取り込みが重複行を弾く" \
  --check "bun test ./src/import.test.ts" \
  --scope "src/import*"
```

```bash
done-contract verify
```

| コマンド | すること |
| --- | --- |
| `new --goal … --check '<cmd>'… [--evidence <path>]… [--scope '<glob>']…` | 契約を開く。`--check` は振る舞いが成り立つときだけ 0 で終わるコマンドで、開いた時点で一度実行される。`--evidence` は作業が生むべきファイル（スクリーンショットなど）、`--scope` は触ってよいパス。`--guard` は、振る舞いを変えない変更であることの宣言 |
| `verify [--timeout <秒>]` | リポジトリのルートで各 check を実行し、一つ終わるごとに worktree の状態を記録する。成否にかかわらず契約 ID を表示する。既定の制限時間は check ごとに 600 秒 |
| `status` | ゴール、check の状態、契約の変更履歴、未達の項目を表示する |
| `add … --why "<理由>"` / `drop <id> --why "<理由>"` | 契約を変える。理由つきで履歴に残り、最終報告に載せる対象になる |
| `park --why "<質問>"` | 次の終了を一度だけ通す。ユーザーにしか決められないことを聞くために使う |
| `close [--abandon --why "<理由>"]` | 契約を閉じて `.agent-msgs/done-contracts/` に移す |

契約は `<git toplevel>/.agent-msgs/done-contract.json` に置かれ、worktree ごとに一つです。`.agent-msgs/` はグローバルに ignore されているので commit には入りません。

## 着手前に失敗している check が要る

`new` は、宣言された check をその場で一度実行します。どれも最初から通る契約は、あとで通っても何も証明しないので拒否します。少なくとも一つは、いま失敗していて、ゴールを満たしたときに通る check が必要です。新しく書くテストや、追加する振る舞いを確かめる `grep` がこれに当たります。`--evidence` のファイルは作業の前には存在しないので、失敗している check と同じに数えます。

リファクタリングやファイルの移動のように、振る舞いを変えないことが目的の変更では、`--guard` を付けて開きます。この契約は「何も壊していない」ことだけを示すものとして記録され、`status` にもそう表示されます。

`status` は check ごとに、着手前に失敗していたか（red before the work）、最初から通っていたか（already green before the work）を示します。

## 終了を差し戻す条件

次のどれかが残っていると、ターンは終わりません。

- 実行していない check、または失敗した check がある。
- check が通ったあとでファイルが変わった。通過は、そのときの変更内容のハッシュと一緒に記録されます。内容が同じなら commit しても通過のままで、一文字でも変えると検証し直しになります。
- `--evidence` のファイルがない、空である、または契約より古い。
- `--scope` を指定していて、その外のファイルが変わっている。契約を開く前から変更されていたファイルはユーザーの作業物として数えません。

たとえば、テストが通ったあとに次の check がコードを整形すると、整形後のコードはまだテストを通っていません。両方の終了コードが 0 でも、`verify` は未達として終了コード 1 を返します。整形後にもう一度 `verify` を実行してください。

差し戻しの文面には、未達の項目と次に打つコマンドが入ります。エージェントはそのまま作業を続けるので、人が「テストは回した？」と聞き返す往復がなくなります。

## 止まり続けないための逃げ道

差し戻しが無限に続くと、利用枠だけが減ります。そこで出口を二つ用意しています。

worktree の内容が変わらないまま2回差し戻したら、3回目は終了を通し、未達の項目をユーザーへの警告として表示します。進展がないまま同じことを繰り返させないための上限で、`agents/measured-notes.md` の fail-fast と同じ考え方です。

もう一つは `park` です。仕様の解釈のように、どの実験でも決まらない点に当たったら、エージェントは質問を添えて `park` し、一度だけ終了してユーザーに聞きます。返事をもらって作業を再開すると、ゲートはまた有効になります。

`park` でターンを終えても、未達の項目が残っている間は `done-contract close` で契約を完了扱いにできません。

OMP で回答の独立検証を求めた場合は、別の品質ゲートも働きます。たとえば検証モデルを呼び出せないと、品質ゲートは `INCONCLUSIVE`（判定不能）を記録し、未検証の回答を差し戻します。`done-contract verify` が成功しても、回答の独立検証は別に必要です。

## 同じ checkout を使う別のセッションは止めない

Claude Code、Codex、Antigravity CLI の Stop hook は、そのセッションの transcript に契約の ID（`dc-` で始まる8桁）が現れるときだけ働きます。`new` や `verify` の出力に ID が入るので、契約を開いたセッションと、それを検証したセッションが対象になります。OMP は、そのセッションが bash で `done-contract new`・`add`・`verify` を呼んだかどうかで判定します。再起動や `/resume` のあとは、`verify` を一度呼べばゲートが戻ります。

未達の契約が残っている worktree で別の契約を開こうとすると拒否されます。別のセッションの契約かもしれないからで、置き換えるなら `--replace` を付けます。

## 守る範囲と限界

done-contract が防ぐのは、検証の忘れ、検証後の編集、スコープの逸脱の三つです。次のことは防ぎません。

- check が的を外している場合。着手前に失敗し、完了後に通る check であっても、頼まれた振る舞いを確かめているとは限りません。宣言はターンの冒頭で人の目に触れるので、そこで気づけるようにしています。check の質は `test-design` の振る舞いリストが受け持ちます。
- 契約ファイルの直接編集。エージェントは書き換えられます。これは lint hook と同じ種類の歯止めで、セキュリティ境界ではありません。
- 契約を開かなかった作業。開くかどうかはエージェントの判断で、開かなければゲートは働きません。開くよう求めているのは `show-me-your-work` と `task-briefing` の skill（任された作業と無人の作業）で、常時注入の指示からは 2026-12 に外しました。
- subagent。subagent 自身の終了には掛かりません。成果を受け取った主セッションの契約で確かめます。

check のコマンドは `scripts/command-policy.ts` の共有ルールを通します。素の `python3` や `curl` による取得のように、ほかの場面で拒否されるコマンドは check にも書けません。Codex では、`done-contract` を `codex/rules/default.rules` の allow に入れていません。allow にするとサンドボックスの外で動き、check に書いたコマンドが審査を通らずに実行されるからです。

## 効いているかを確かめる

判定ロジックの変更時には、リポジトリのルートで `bun test scripts/done-contract.test.ts scripts/gate-mutation.test.ts` を実行します。完了判定のテストでは、検証後の編集、別の check の成否や未実行、証拠ファイルの状態、変更範囲を組み合わせて、未達の理由がすべて報告されるかを確かめます。

`gate-mutation.test.ts` は一時コピーで対象のテストが成功することを確認してから、コマンドの拒否条件と完了条件をそれぞれ一か所ずつ変えます。一方は `.env` に一致する glob を見逃す変更で、もう一方は編集前の検証結果を有効とする変更です。それぞれのテストが想定した理由で失敗すれば、変更を検出できたと分かります。

この仕組みは、検証漏れが繰り返し起きているという記録から作ったものではなく、仮説として入れています。確かめる材料は、閉じた契約の記録に残ります。

```bash
jq -s 'map({goal, blockedStops: (.blockedStops // 0), amendments: (.amendments | length)})' .agent-msgs/done-contracts/*.json
```

`blockedStops` は、ゲートが終了を差し戻した回数です。これが 0 の契約ばかりなら、エージェントはもともと検証してから終えており、ゲートは宣言の手間を増やしただけになります。1 以上の契約が続くなら、その回数だけ未検証の完了報告を止めたことになります。`amendments` が多い作業は、着手時の枠組みが曖昧だったことを示します。数週間使って 0 が続く場合は、skill の記述と hook の配線を外してください。

## 配線

| ホスト | 配線 |
| --- | --- |
| Claude Code / Grok | `claude/settings.json` の `Stop` hook が `scripts/done-contract.ts stop claude` を呼ぶ |
| Codex | `codex/hooks.json` の `Stop` hook が `scripts/done-contract.ts stop codex` を呼ぶ |
| Antigravity CLI | `antigravity/plugins/dotfiles/hooks.json` の `Stop` hook が `scripts/done-contract.ts stop agy` を呼ぶ |
| OMP | `omp/extensions/done-gate.ts`。extension は起動時に読み込まれるので、追加や変更のあとは稼働中のセッションを再起動する |
| CLI | `scripts/link` が `~/.local/bin/done-contract` を張る |

外すときは、三つの `Stop` hook の項目と `omp/extensions/done-gate.ts` を消し、`show-me-your-work` と `task-briefing` の該当行を削ります。
