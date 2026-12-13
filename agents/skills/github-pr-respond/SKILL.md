---
name: github-pr-respond
description: 自分の PR のウォッチ、コメント対応、CI 失敗の調査に使う。CI と Copilot を待ち、承認後に修正・返信・resolve する。
---

# github-pr-respond

レビュアー側の手順は github-pr-review。こちらは作者側 — 受けた指摘を仕訳し、
全スレッドに応答して閉じるまでが対応。黙って resolve しない、黙って放置しない。

## 全体フロー

ウォッチ → 未解決スレッド・会話コメント・CI 失敗の収集 → 仕訳を提示 →
**ユーザー承認** → 実行（修正か理由返信 → resolve）→ ウォッチに戻る。
PR が merged / closed になるか、ユーザーが止めたら終了する。

CI が SUCCESS、依頼したレビュー（Copilot を含む）が届いている、未解決スレッドが
ゼロ、の3つがそろったら「レビュー待ち完了」としてユーザーに報告し、ウォッチを
続けるか尋ねる。
「レビュー待ち完了」だけではマージ可否は決まらない。`github-pr-create` に従い、
最新の head、必須承認、競合、残るリスクを確認する。

PR 作成後と追加 push 後は、最新 head の CI を完了まで追う。失敗を含む CI の結果や
追加の動作確認の結果が分かったら、レビュー完了を待たずに同じ PR の本文を更新する。
PR 作成・本文更新の承認範囲内ではこれを既定とし、未承認または読み取り専用なら
更新案の提示にとどめる。

追記・再検証でも `github-pr-create` に従い、更新直前に最新の本文と head SHA を
取得する。head が変わっていれば検証し直す。以前の結果と他の人の追記を残し、
最新 head の結果を要約して、機密情報などを除いた実行記録の抜粋か、その SHA の
CI ジョブへの直接リンクを添える。

指摘への対応は毎回仕訳を提示し、修正・push・返信・resolve の前に承認を得る。

## 1. ウォッチと収集

初回はまず既存の未解決スレッドと CI 失敗を全部処理してからウォッチに入る。

ウォッチは `sleep` と `gh` をターンごとに繰り返さない。変化がなくても毎回
context 全体を読み直すターンになるためである。代わりに
`scripts/await-pr-change.sh <owner> <repo> <N> [間隔秒=300]` をバックグラウンドで
1 本張る（OMP は `bash` の `async: true`。`await-*.sh` は拡張
`await-script-timeout.ts` がタイムアウトを外す。Claude Code は `run_in_background`）。
スクリプトは指定間隔で PR の状態・最新コミットの CI 結論（SUCCESS / FAILURE /
ERROR、実行中は `-`）・レビュー数・会話コメント数・未解決スレッドを照合し、
変化したとき、または PR が OPEN でないときだけ終了する。終了時の出力が変化後の
状態なので、`ci=FAILURE` なら下の CI 節、レビューやスレッドの変化なら収集に
進む。処理後に張り直す。

未解決スレッドと PR の状態は GraphQL でまとめて取る:

```sh
gh api graphql -f owner='<owner>' -f name='<repo>' -F number=<N> -f query='
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      state
      reviewThreads(first: 100) {
        nodes {
          id
          isResolved
          isOutdated
          path
          comments(first: 50) {
            nodes { databaseId author { login } body createdAt }
          }
        }
      }
    }
  }
}'
```

`state` が MERGED / CLOSED ならウォッチを終了。`isResolved: false` のスレッド
だけが対応対象。並行セッションが処理済みのことがあるので、前回見たスレッドも
resolved になっていないか毎回確認する。

Copilot レビューは指摘ゼロだとスレッドが増えず、レビュー本体だけが届く。
到着と未到着は `gh pr view <N> --json reviews,reviewRequests` で確かめる
（`reviewRequests` に残っていればまだ実行中）。

### CI が落ちたとき

`gh pr checks <N>` で落ちたジョブを特定し、`gh run view <run-id> --log-failed`
で原因を読む。原因と修正方針を仕訳一覧に「CI」として載せ、スレッドと同じく
承認を待つ。flaky の疑いで再実行（`gh run rerun <run-id> --failed`）するときも、
根拠を添えて承認をもらう。再実行は一度だけにし、同じ失敗が再現したら flaky
ではなく実際の失敗として扱う。PR が触れていないコードで落ちているなら、先に
base が古くないかを確かめる。修正後は push してウォッチに戻る。

## 2. 仕訳

未解決スレッドごとに次のいずれかに仕訳し、**一覧で提示して承認を待つ**:

- **対応する** — 指摘が妥当。修正方針を1行添える。指摘は仮説なので、妥当か
  どうかは再現コマンドか修正前に失敗するテストで確かめてから仕訳し、読んだ
  だけで決めない。指摘を消すことだけを目的にコードを変えない
- **対応しない** — 見送る理由（設計意図、別タスク送り、誤読の指摘など）を1行添える
- **回答のみ** — 質問への返答で完結し、コード変更なし
- **判断保留** — 設計判断が割れる・影響が大きい。ユーザーの判断材料を添える

指摘の採否はレビューを受ける側の判断がすべてではない。反論する場合も理由を
返信で残し、感謝や定型句で水増ししない。

## 3. 実行

承認された仕訳に従って実行する。

**対応する場合**: 修正 → テスト → commit（論理単位・リポジトリの規約に従う）。
承認された修正をすべて commit してから1回だけ push し（CI の再実行を1回で
済ませる）、スレッドごとに何をどう直したかをコミット SHA 付きで日本語返信 → resolve。

指摘の修正が既存 commit の範囲に収まり、リポジトリが論理 commit の積み上げを
求めていて force push が許されるなら、追加 commit の代わりに
`git absorb --and-rebase` で修正を元の commit へ吸収し、`git push --force-with-lease`
する。返信の SHA は書き換え後の commit を指す。吸収先が見つからない変更は
absorb が残すので、通常どおり commit する。ただし、この PR を base にした別の
PR（積み重ね PR の子）が開いているなら、履歴を書き換えずに追加 commit で直す。
親を書き換えると子が古い commit を抱えたままになるので、子の付け替えが必要なら
ユーザーに伝えて判断を待つ。

**対応しない / 回答のみの場合**: 理由・回答を日本語で返信 → resolve。

返信はスレッド先頭コメントの `databaseId` に対して REST で行う。日本語本文は
シェル引用が壊れやすいので `--input -` で渡す:

```sh
gh api repos/<owner>/<repo>/pulls/<N>/comments/<databaseId>/replies --input - <<'JSON'
{ "body": "<返信（日本語）>" }
JSON
```

resolve はスレッドの node ID（GraphQL の `id`）に対して mutation で行う:

```sh
gh api graphql -F threadId='<id>' -f query='
mutation($threadId: ID!) {
  resolveReviewThread(input: { threadId: $threadId }) {
    thread { isResolved }
  }
}'
```

返信 → resolve の順を守る。resolve だけしてコメントを返さないのは、指摘を
黙殺したのと同じに見える。

## 注意

- スレッド外の PR 会話コメント（issue comment）には resolve の概念がない。
  返信だけして仕訳一覧に「会話コメント」として載せる。
- `isOutdated` のスレッドも中身は生きていることがある。指摘が後続コミットで
  解消済みなら、その旨を返信して resolve する。
- push が `communication with agent failed` で失敗したら 1Password のロック
  （`scripts/push-agent-hint` フックが同じヒントを出す）。リモート設定をいじらない。
