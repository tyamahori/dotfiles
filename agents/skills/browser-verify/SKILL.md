---
name: browser-verify
description: 「ブラウザで確認して」「操作を録画して」「検証の証拠を残して」「スクショを撮って」「ログインした状態で操作して」と言われたときや Web UI の変更を検証するとき、最初のブラウザ操作の前に読む。確認方法を選び、実際の操作と結果を関係者に示す。
---

# browser-verify

人が実行を見る必要があるかで経路を選ぶ。通常のコーディング作業では、Claude Code・
Codex・Antigravity (`agy`)・Pi は公式 Playwright CLI の skill 経由で操作し、OMP は
native `browser` を既定にする。ページ構造を保った長い探索や、明示的に MCP を求められた
仕事だけ Playwright MCP を使う（Antigravity では `dotfiles` プラグイン経由で
`dotfiles_playwright` として公開される）。

| 状況 | OMP | Claude Code / Codex / Agy / Pi |
|---|---|---|
| エージェントだけが見る（検証・調査・スクショ証拠） | native `browser` の headless | `playwright-cli` の headless |
| UI 変更や依頼で操作を録画する | `playwright-cli` の headless（下記「操作の証拠を残す」） | 同左 |
| 人が動きを見たい | 下記の CLI `--headed` で別窓 Chrome | 同左 |
| ログイン済みセッションが必要 | 明示同意後に relay | 明示同意後に既存 Chrome 連携 |
| 持続的なツールネイティブ探索 | 必要なら Playwright MCP | 必要なら Playwright MCP（Agy は `dotfiles_playwright`） |
| ターミナルペインの横に並べて見せて、と明示 | terminal-browser | terminal-browser |

terminal-browser は実ブラウザのフレームをターミナルセルへ再描画するので構造的に一番遅い
（30fps / scale 1 に制限済み）。明示された時以外は使わない。

## 共通ルール

- コマンドは対象プロジェクトのルートで実行する。録画・スクショ・認証状態は
  `<git toplevel>/.agent-msgs/` 配下に置き、commit しない。
- フロントエンドの画面や操作を変更するときは、変更前に「操作の証拠を残す」の手順で録画する。
  変更後も画面サイズ・データ・操作をそろえて録画し、短い GIF か動画を「変更前」「変更後」と明記して並べる。
  新規画面や現状確認だけなら、その時点の録画だけでよい。
- Web の見た目を変更したら、`$HOME/dotfiles/docs/design-skills.md` の「仕上がりの確認」と Impeccable の検査も行う。閲覧や動作確認だけなら不要。
- 画面の動きを伴わない調査は accessibility snapshot や抽出結果を優先し、見た目の確認にはスクショを使う。
  MCP で `filename` を指定するときも `.agent-msgs/screenshots/` からのパスを渡す。
  相対ファイル名だけを渡すと、`--output-dir` の外に保存される場合がある。
  撮影した版を記録し、変更前の映像や画像を変更後の証拠に使わない。対象の版が不明なら未検証として扱う。
- 既存のログイン済み Chrome、relay、Chrome 連携、Playwright Extension は明示的な同意が
  あるときだけ使う。Extension を自動導入・接続しない。通常の CLI は個人プロファイルを
  使わない。
- 終わったら、その作業のセッションやタブだけを閉じる。

## 操作の証拠を残す

1. 操作と期待結果を先に決める。対象の版（コミットやビルド番号）、環境、ブラウザ、検証日時を控える。
   テスト用データを使い、ログインや機密情報の入力は録画に含めない。デモは動画と報告の両方に明記する。
2. 下記の CLI 手順で専用セッションを開く。操作前から結果が読めるまで録画する。
   操作の説明が画面を隠すときは `--position` を変える。注釈で成功を演出しない。
3. 録画中に実際の結果を期待値と照合する。例えば保存なら、完了通知に加えて再読み込み後の値も確かめる。
   自動で判定できる項目は Playwright で照合し、見た目は映像で確認する。失敗しても録画を止めてからセッションを閉じる。
4. 動画を再生し、操作と結果が読み取れ、個人情報や認証情報が映っていないことを確かめる。
   録画できなかった場合は理由と代わりの証拠を残す。失敗や未確認の項目は合格に含めない。

以下は変更後の録画例。`checkout-01` は実行ごとに未使用の名前に、例の URL は検証対象に置き換える。
保存先を作れなければ停止する。変更前は `before.webm` にする。
シェルが毎回変わっても保存先が変わらないよう、各コマンドにパスを直接指定する。

```sh
mkdir -p .agent-msgs/evidence
mkdir -m 700 .agent-msgs/evidence/checkout-01 && mkdir .agent-msgs/evidence/checkout-01/private .agent-msgs/evidence/checkout-01/share
PLAYWRIGHT_MCP_OUTPUT_DIR="$PWD/.agent-msgs/evidence/checkout-01/private" playwright-cli -s=checkout-01 open https://demo.playwright.dev/todomvc/
PLAYWRIGHT_MCP_OUTPUT_DIR="$PWD/.agent-msgs/evidence/checkout-01/private" playwright-cli -s=checkout-01 video-start .agent-msgs/evidence/checkout-01/share/after.webm
PLAYWRIGHT_MCP_OUTPUT_DIR="$PWD/.agent-msgs/evidence/checkout-01/private" playwright-cli -s=checkout-01 video-show-actions --duration=900 --position=bottom-right
# 操作と照合にも同じ出力先とセッション名を指定する
PLAYWRIGHT_MCP_OUTPUT_DIR="$PWD/.agent-msgs/evidence/checkout-01/private" playwright-cli -s=checkout-01 video-stop
PLAYWRIGHT_MCP_OUTPUT_DIR="$PWD/.agent-msgs/evidence/checkout-01/private" playwright-cli -s=checkout-01 close
```

`PLAYWRIGHT_MCP_OUTPUT_DIR` は `open` の前から設定する。通信や画面の状態を後で調べる必要があれば、
テストデータだけのセッションで操作を `tracing-start` と `tracing-stop` で挟む。
Trace には通信内容が含まれるのでローカルに保管し、共有物に含めない。
画面サイズを変えた場合は、録画開始前に表示が安定したことを確かめる。
再読み込みで余白が変わる場合は、画面と `video-start --size` の縦横比をそろえて撮り直す。

関係者向けには動画と同じ場所に `verification.md` を残す。冒頭で確認できたことと未確認の範囲を伝え、
対象の版・環境・ブラウザ・検証日時を添える。操作ごとに「期待結果／実際の結果／判定／該当する動画と再生位置」を示す。
PR やチケットへの掲載は依頼された範囲で行い、ローカルパスだけで済ませず、添付した動画を再生できるか確かめる。

## fetch がブロックされたとき

`read` や `ax` の取得が、認証の確認・bot 判定・登録の案内で本文を返さないときは、
次の順で試す。どの段でも、ログイン・登録・cookie の承認・challenge の解決は代行しない。

1. 同じ URL を headless（OMP は native `browser`、Claude Code / Codex / Agy / Pi は
   `playwright-cli`）で開き、描画後の DOM を読む。
2. headless でも止められたら、確認を挟まずに別窓 Chrome（下記 CLI の `--headed`）で開き直す。
   headless だけを止めるサイトがある。
3. それでも本文が出なければ、試した経路と表示された内容を報告して止める。ログイン済みの
   セッションが要るなら、relay などは明示的な同意を得てから使う。

## Playwright CLI を使う

公式の `playwright-cli` skill を読み、必要な操作の引数だけ
`playwright-cli <command> --help` で確認する。
コマンドがなければ `~/dotfiles/scripts/playwright-setup` で導入する。
実行時の `npx @latest` やグローバルインストールで代用しない。

CLI は既定で headless かつメモリ内プロファイルを使う。人が見る必要があるときだけ
`open --browser=chrome --headed` にして、同じく一時的な named session を使う。
`--persistent`、`--profile`、既存 Chrome への attach は、明示同意なしには使わない。

基本の流れは open → snapshot → 操作 → 必要なら screenshot → close。
出力先は各コマンドでプロジェクトのルート配下に固定する。
`e12` は例なので、直前の snapshot にある対象要素の参照へ置き換える。

```sh
PLAYWRIGHT_MCP_OUTPUT_DIR="$PWD/.agent-msgs/screenshots/playwright-cli" playwright-cli -s=checkout open http://localhost:3000
PLAYWRIGHT_MCP_OUTPUT_DIR="$PWD/.agent-msgs/screenshots/playwright-cli" playwright-cli -s=checkout snapshot
PLAYWRIGHT_MCP_OUTPUT_DIR="$PWD/.agent-msgs/screenshots/playwright-cli" playwright-cli -s=checkout click e12
PLAYWRIGHT_MCP_OUTPUT_DIR="$PWD/.agent-msgs/screenshots/playwright-cli" playwright-cli -s=checkout screenshot --filename=.agent-msgs/screenshots/playwright-cli/checkout.png
PLAYWRIGHT_MCP_OUTPUT_DIR="$PWD/.agent-msgs/screenshots/playwright-cli" playwright-cli -s=checkout close
```

人が見るときは open に `--headed` を加える。以後の操作にも同じセッション名を使う。

```sh
PLAYWRIGHT_MCP_OUTPUT_DIR="$PWD/.agent-msgs/screenshots/playwright-cli" playwright-cli -s=watch open https://example.com --browser=chrome --headed
```

MCP はページ構造を繰り返し調べる作業や、MCP での操作を指定されたときに使う。
CLI と MCP を同じ作業で併用しない。公式仕様は
[Playwright CLI](https://github.com/microsoft/playwright-cli) と
[Playwright MCP](https://github.com/microsoft/playwright-mcp) を参照する。

## OMP

OMP では録画など上表の例外を除いて native `browser` を優先する。JS Eval cell を書く前には
`efficient-ts-js` skill を読む。headless の基本操作は `browser.open` → `observe` → `close`。

```js
const tab = await browser.open({
  name: "verification",
  url: "https://example.com",
});
const snapshot = await tab.observe();
await tab.close();
```

### 人が見る

上記の CLI 手順を `--headed` で実行する。個人の Chrome プロファイルを使わず、
専用の別窓で操作を見せられる。

### ログイン済み

relay で自分の Chrome に入るのは明示同意後だけにする。トップレベルの `target` でタブを選ぶ。
無指定では見えているタブを乗っ取り、`url` 付き `open` はそのタブを遷移させる。
`app` は文字列で渡す。relay を選ぶ値は `browser` ツールの説明で確かめる。

```js
const tab = await browser.open({
  name: "existing-chrome",
  app: "<relay を選ぶ値>",
  target: "github.com",
});
```

Claude Code のログイン済み操作は `claude-in-chrome`、Codex は既存の Chrome plugin を使う。
Playwright MCP の `--extension` も選択肢だが、拡張の導入と接続にはユーザーの同意が必要。
既定の headless・isolated 設定をログイン済みブラウザ向けに書き換えない。

## terminal-browser（明示時のみ）

```sh
terminal-browser open <url> --split right --size 0.4
terminal-browser action -- snapshot
terminal-browser action -- click @e14
terminal-browser shutdown
```

コマンド全体は terminal-browser skill を参照。
