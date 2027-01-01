# OMP 利用ガイド

この文書は、数週間後に OMP（Oh My Pi）の操作を忘れていても、ここだけ読めば再開できるようにするための手引きです。

このリポジトリ固有の設定と運用を対象にしています。
一般的な CLI オプションは `omp --help`、セッション内の全コマンドは `/help` で確認してください。

## 目次

- [OMP と Pi の使い分け](#omp-と-pi-の使い分け)
- [この dotfiles でのモデル運用](#この-dotfiles-でのモデル運用)
- [設定を変更する](#設定を変更する)
- [困ったとき](#困ったとき)

## まず使う

[`devvm` で管理するプロジェクト](devvm.md)では、Herdr でその VM のペインを開き、VM 内の Git リポジトリで OMP を起動します。複数のプロジェクトにまたがる調査や調整、dotfiles や共通スキルの管理、Mac だけで開発するプロジェクトには Mac の OMP を使います。

```bash
cd ~/project/example
omp
```

場所を間違えたくない場合は、どこからでも `omp-repo` を使います。
引数がリポジトリ内のサブディレクトリでも、Git のルートへ移動してから起動します。

```bash
omp-repo ~/project/example
```

非 trivial な実装では `omp-build` を使います。
メインモデルが要求整理と計画を担当し、計画後の最初の編集時に `@task` モデルへ切り替わります。

```bash
cd ~/project/example
omp-build
```

同じ日の短い中断後に、直前のセッションをそのまま続ける場合は次を使います。
日をまたいだセッションや、一時間以上放置した大きなセッションは継続せず、後述の手順で引き継ぎメモから新しく始めてください。

```bash
omp --continue
```

過去のセッションを選ぶ場合は次を使います。

```bash
omp --resume
```

一度だけ質問して終了し、セッションを保存しない場合は次を使います。

```bash
omp -p --no-session "このリポジトリのテストコマンドを調べて"
```

`AGENTS.md` や `CLAUDE.md` などのコンテキストファイルの影響を除いて確かめたい場合は、`--no-context-files` を足します（`--add-dir` のルートやサブエージェントの分も読みません）。

```bash
omp -p --no-session --no-context-files "依頼"
```

ファイルを最初の依頼へ添える場合は、パスの先頭に `@` を付けます。

```bash
omp @README.md "セットアップ手順の不足を指摘して"
```

## OMP と Pi の使い分け

普段の相談から実装、テスト、コードレビューまでは OMP で進めます。
別のモデルにレビューしてもらうには、OMP に「`cross-reviewer` で今回の変更をレビューして」と依頼します。
`xreview` は `cross-reviewer` が使うモデルのロール名で、コマンドではありません。
Pi を開くのは、これまでの議論や OMP の設定から離れて考え直したいときです。

| やりたいこと | 起動方法 | 進め方 |
| --- | --- | --- |
| 設計の別案が欲しい | `pi-review` | OMP の案を見せず、同じ要件と制約を渡す |
| バグの原因調査に行き詰まった | `pi-review` | 原因の予想は伏せ、症状と再現手順を伝える |
| OMP の設定を変えずに新しいモデルや拡張を試したい | `pi` | Pi 側で試したいモデルや拡張を選ぶ |

たとえば、対象リポジトリで新しい zsh を開き、次のように依頼します。

```bash
pi-review "ログイン直後に設定画面を開くと 500 になる。コードを読んで、原因の候補とそれぞれの確認方法を教えて"
```

`pi-review` で使えるツールは `read`、`grep`、`find`、`ls` のみです。
拡張（MCP を含む）とスキルは無効で、セッションは保存しません。
プロジェクトの指示は適用されます。読み取り範囲はリポジトリ内に限定されません。
Pi の初期設定は [README の Pi の節](../README.md#pi)を参照してください。

### OMP から Pi にも意見を聞く

Herdr 内の OMP で、Pi を名指しして依頼します。たとえば次のように伝えます。

```text
Pi にもこのバグを見てもらって。こちらの仮説は伏せて、症状と再現手順だけを渡して。
返ってきた原因候補をコードとテストで確かめて。
```

OMP は `omp-herdr-collab` スキルから Pi を一度だけ呼び出します。
このときだけ、Pi の既定のモデルにかかわらず Claude Opus 5.6（`--thinking high`）を指定します。
単発相談は `--offline` で起動します。`pi --offline --list-models anthropic` に `claude-opus-5-6` がなければ、`pi update --models` でモデル一覧を更新してください。
差分について相談するときは、OMP が必要な部分を選んで渡します。

Pi には結論と根拠、結論を覆す条件、見落としやすいリスク、具体的な検証方法を尋ねます。
OMP はモデル名を明記し、Pi の意見と OMP が確認した結果を分けて報告します。
Pi の回答は通常のコードレビューや正式なクロスレビューの代わりにはなりません。

手動の `pi-review` と違い、この呼び出しではプロジェクトの指示ファイルや設定を自動で読み込みません。
守ってほしい制約は依頼に含めてください。Pi が読んだファイルの内容は Anthropic に送られます。
読み取り範囲を隔離する仕組みはないので、信頼できるリポジトリでのみ使ってください。

依頼が 64 KiB を超えるときは対象を絞ってください。120 秒以内に回答がない場合は相談を打ち切ります。
Herdr の外では、ターミナルから直接 `pi-review` を使えます。

## どの起動方法を選ぶか

| やりたいこと | コマンド | セッション |
| --- | --- | --- |
| 普通に相談・実装する | `omp` | 新規 |
| リポジトリのルートを確実に使う | `omp-repo PATH` | 新規 |
| 計画と実装のモデルを分担する | `omp-build` | 新規 |
| 直前の作業を続ける | `omp --continue` | 継続 |
| 保存済みセッションを選ぶ | `omp --resume` | 選択 |
| 一度だけ質問する | `omp -p --no-session "依頼"` | 保存しない |
| 学習候補を整理する | `omp-learning-review` | レビュー専用の新規 |
| 利用量と実行効率を見直す | `omp-review --days 7` | レビュー専用の新規 |

`omp`、`omp-repo`、`omp-build` は `.zshrc` で定義した関数です。
新しいターミナルで見つからない場合は `source ~/.zshrc` を実行してください。

Python、Go、TypeScript の language server は `omp/lsp.json` で user-wide に設定しています。
Git リポジトリのルートから起動すれば、設定ファイルのないリポジトリでも Pyright、gopls、`tsc-lsp` を利用できます。
Go module では `go.work` または `go.mod` もプロジェクトルートの検出に使います。
`omp/lsp.json` の `tsc-lsp` は、Nix が入れるグローバルの `tsc` を `tsc --lsp --stdio` で起動します。`update-tools` は npm の `typescript@latest` と同じ版のネイティブパッケージを取得します。組み込みの `typescript-native` は Nix の配置では `tsc` の隣に `package.json` がなく、7 系と判定できないため無効にしています。
macOS で `scripts/cli-setup` が入れる `typescript-language-server` は、互換性のため専用の TypeScript 6 を使います。グローバルの `tsc` を更新しても、この専用版は変わりません。
`tsconfig.json` のないリポジトリ（この dotfiles など）では開いたファイル単位の推論プロジェクトになるので、ファイルをまたぐ参照検索は取りこぼします。
Bash と YAML は built-in 定義（root marker は `.git`）のまま、`scripts/nix-setup` が入れる `bash-language-server` と `yaml-language-server` で自動検出されます。
`omp/config.yml` の `lsp.diagnosticsOnEdit: true` で、`edit` のたびに型・lint 診断を返します。
`omp/config.yml` の `tools.commandDocs: builtins` で、`lsp`・`ast_edit`・`debug` などの組み込みツールの `--help` を最初からプロンプトに載せています。これらは bash コマンド（`lsp …`、`ast_edit …`）として呼び出し、`--help` を読まずにそのまま使えます。MCP のツールは必要なときだけ `--help` を読みます。
調査で膨らんだ文脈は `checkpoint.enabled: true` の `checkpoint` → `rewind` で報告1件に畳めます。

`debug` ツールのアダプタは Go が `delve`（`scripts/nix-setup`）、Python が `debugpy`（`scripts/python` の `uv tool install`）です。
built-in の debugpy 定義は `python -m debugpy.adapter` を起動しますが、uv tool は隔離 venv なので `omp/dap.json` で `debugpy-adapter` 実行ファイルへ差し替えています。
delve は built-in 定義のまま動きますが、`program` にディレクトリを渡すとき `/tmp` 配下は `/private/tmp` の symlink を `go build` が別パスと見なして「outside main module」で落ちます。`.go` ファイルを渡すか実パスを使ってください。

## 調査と改善に使うスキル

`scripts/link` でスキルを配布したら、新しい OMP セッションで呼び出します。
用途別の一覧と、自動で選ばれる条件や手動での呼び出し方は[スキル早見表](skills.md)にまとめています。
macOS では `scripts/cli-setup` が `opensrc` と `ctx7` を入れます。

| 目的 | 依頼例 |
| --- | --- |
| 公開ライブラリの実装を読む | [opensrc](../agents/skills/opensrc/SKILL.md) で依存先のバージョンを確かめて、例外が発生する条件を調べて |
| 外部の文書を検索する | [Context7](../agents/skills/context7/SKILL.md) で React の useEffect の後始末を調べて |
| 計測しながらコードを改善する | [isolated-autoresearch](../agents/skills/isolated-autoresearch/SKILL.md) でパーサーの処理時間を短縮する実験を準備して |
| レビューの指摘と採否を比べる | [agent-usage-review](../agents/skills/agent-usage-review/SKILL.md) の記録から、直近7日間の採用件数と誤検知を出して |
| 文書と設定の食い違いを探す | [docs-drift](../agents/skills/docs-drift/SKILL.md) で `docs/omp.md` のモデル設定を監査して |
| モデルや指示を変えた影響を確かめる | [agent-regression](../agents/skills/agent-regression/SKILL.md) で OMP の変更前後を同じ課題で比べて |

Context7 には公開情報だけを送ります。常駐の MCP サーバーやログインは不要です。
AutoResearch は実験に失敗すると未コミットの変更や未追跡ファイルを消すことがあります。
普段の作業場所では `/autoresearch` を直接実行せず、専用の Herdr worktree を使ってください。

## `omp-build` を選ぶ基準

実装前にコードを調べて方針を決める作業は `omp-build` で始めます。
現在の設定では、要求整理と計画を default model が担当し、最初の `edit` または `write` で `@task` へ切り替わります（`dotfiles/.zshrc` の `omp-build` 定義にある `--prewalk --prewalk-into @task`）。実効モデルは `omp config get modelRoles --json` で確認してください。

次の作業が対象です。

- 複数ファイルを変更する
- バグの根本原因や呼び出し元を調べてから直す
- 新機能、API、設定、データ構造を変更する
- 実装方法に複数の選択肢がある
- テストや利用ガイドの更新まで含む

編集しない調査、変更箇所が決まっている一行修正、文言修正には通常の `omp` を使います。
迷った場合は、実装前にコードを読んで判断する必要があるかで選びます。

### リポジトリのルートから起動する

「まず使う」節の例と同じように、対象リポジトリへ移動してから `omp-build` を実行します。

ホームディレクトリから起動すると LSP がリポジトリを認識できないことがあるため、先に作業対象へ移動します。

`omp-build` は Plan Mode や Plannotatorを自動では有効にしません。
計画の承認を挟む場合は、依頼に次の一文を含めます。

```text
まず関連コードを調査して計画を提示してください。承認後に実装と確認まで進めてください。
```

計画が固まる前に編集を許可すると、その時点で `@task` へ切り替わります。
切り替え後は、status line または model badge で `@task` を確認できます。

## セッション内でよく使うコマンド

入力欄で `/` を打つとコマンド候補が出ます。
コマンド名を忘れた場合は、推測せず `/help` を開いてください。

| コマンド | 用途 |
| --- | --- |
| `/help` | 利用可能なコマンドを一覧する |
| `/hotkeys` | キーボード操作を確認する |
| `/context` | システム指示、履歴、ツールなどのコンテキスト使用量を見る |
| `/model` | 現在のセッションで使うモデルを選ぶ |
| `/settings` | マージ後の有効設定を確認・変更する |
| `/memory view` | 現在のプロジェクトで注入される local memory を見る |
| `/memory stats` | local memory の件数や処理状態を見る |
| `/memory enqueue` | 現在のセッションを明示的に学習キューへ送り、処理を促す |
| `/handoff [焦点]` | 過去の文脈を要約し、現在のセッションをその場で圧縮する |
| `/resume` | 保存済みセッションへ切り替える |
| `/new` | 現在のセッションを保存し、引き継ぎなしの空セッションを開始する |
| `/fork` | 現在の文脈と成果物を複製した別セッションへ分岐する |
| `/clear` | セッション ID を維持したまま、現在の会話コンテキストを空にする |
| `/quit`（`/q`、`/exit`） | 現在のセッションと入力途中の文を保存して OMP を終了する |
| `/skill:名前` | 指定した Skill の手順を読み込んで実行する |

手動の `/handoff` は新しいセッションを作らず、引き継ぎ Markdown も保存しません。要約は現在のセッション内にだけ残るため、`/handoff` の直後に `/new` を実行しても新しいセッションへは渡りません。
セッションをまたいで判断、未完了作業、失敗した試行を渡す場合は、エージェントにリポジトリ内の引き継ぎメモを書かせてから `/new` または `/quit` を使います。

モデルを永続的に変更する場合は、`omp/config.yml` の `modelRoles` を更新してください。
セッション内での選択だけでは永続化されません。
利用枠による自動切り替えは OMP 本体の usage-aware fallback が行います（`retry.usageReservePolicy: auto`）。
本体はモデルを呼ぶたびに利用枠を確かめるので、残りが 20% 以下の枠のモデルを `/model` で選び直しても、退避先に空きがあれば次の呼び出しでまた切り替わります。
選び直したモデルを使い続けたい場合は `usageReservePolicy` を `confirm` にします。切り替え前に確認が出て、断ると、残りが 20% 以下の状態が続く間は同じセッションでそのモデルのままです。枠を使い切ると、退避先に空きがあれば確認なしで切り替わります。
両プールが 98% 以上に枯渇したときのローカル ollama への退避は quota guard extension の担当で、枯渇が続けて観測される間は一度だけ走ります。

## 依頼の出し方

伝える要点は、問題、完了条件、成果物です。
たとえば、次のように依頼します。

```text
ログイン後に設定画面が 500 になる。
再現して原因を直し、該当経路を実際に操作して確認して。
既存の認証方式は変えないで。
```

複数の独立した作業は、並列実行を明示します。
依頼例は「この 3 項目を並列で実行して」です。
この環境では、メインセッションが要求整理、設計、統合、最終確認を担当します。
独立した実装は `task`、探索は `scout` へ委譲する設定です。

Git の commit、push、PR 作成など外部へ影響する操作が必要なら、依頼に含めます。
含めていない場合は、コード変更の完了と外部公開の完了を同一視しないでください。

## セッションとプロジェクトの扱い

OMP は起動時の作業ディレクトリを、セッション、project-local 設定、local memory のスコープ判定に使います。
別プロジェクトのディレクトリから起動すると、必要な記憶や指示を読み込めません。

普段はリポジトリのルートで `omp` を実行してください。
場所に自信がなければ `omp-repo PATH` を使ってください。

この環境の `omp` 関数は常に `--allow-home` を付けます。
ホームディレクトリから起動しても、一時ディレクトリへ退避しません。
ただし、ホーム全体を一つのプロジェクトとして扱う用途以外では、対象リポジトリから起動する方が安全です。

### 迷ったら「同じ文脈を残すか」で決める

| 状況 | 使う操作 | 結果 |
| --- | --- | --- |
| 同じ作業をこのまま続ける | 何もしない | 現在のセッションを継続する |
| 同じ作業だがコンテキストが重い | `/handoff [残す焦点]` | 同じセッション内で過去を要約して圧縮する |
| 関係のない作業を今すぐ始める | `/new` | 古いセッションを保存し、空セッションへ切り替える |
| 同日中の短い中断をする | `/quit` → 後で `omp --continue` | 保存した同じセッションを再開する |
| 新しいセッションへ作業を渡す | 引き継ぎメモを書く → `handoff_switch` | 応答の完了後に自動で空セッションへ切り替わり、メモを要約して承認済みの次の一手を続ける |
| 日をまたぐ、長時間放置する | 引き継ぎメモを書く → `/quit` | 次回は通常の `omp` からメモを読んで始める |

引き継ぎメモの置き場は、リポジトリが明示的に定義していればそこに従います。
このdotfilesでは `.agent-msgs/handoff/YYYY-MM-DD-<題名>.md` に保存します。
`docs/ops/` はユーザーの作業日誌なので、エージェントは編集・commitしません。
置き場の定義がないリポジトリでも `.agent-msgs/handoff/` を使います。
`.agent-msgs/` はマシン共通のglobal gitignoreで除外済みです。
現在のエージェントには次のように依頼します。

```text
この作業を新しいセッションへ引き継ぐメモを書いて。置き場はリポジトリの定義に従い、
定義がなければ .agent-msgs/handoff/ に。
未完了タスク、決定事項、変更済みファイル、未実行の確認に絞って。
次の一手は、承認済みでそのまま続けるものと、確認・判断待ちのものに分けて。
```

すぐに新しいセッションへ移る場合は、エージェントがメモを保存し、未完todoをメモに記録してから todo リストから外します（外せなければ完了にします）。メモには、承認済みでそのまま続ける次の一手と、本人の確認・判断待ちの項目を分けて書きます。その後、`handoff_switch` ツール（`omp/extensions/handoff-switch.ts`）を呼びます。応答が終わると拡張が入力欄に `/handoff-switch <path>` を入れて自動で送信し、空セッションへ切り替えて、メモを読むよう最初の入力を投入します。拡張は TUI が読む標準入力へ Enter を流して送信するので、OMP の更新で入力の読み方が変わると送信されず、コマンドが入力欄に残ります。そのときは Enter を押せば切り替わります。新セッションはメモを要約してから承認済みの次の一手を進め、確認・判断待ちの項目や、メモで承認されていない外部への書き込み・破壊的操作に当たったところで止まって報告します。続けられる一手がなければ指示を待ちます。手動で切り替える場合は `/handoff-switch <path>` を直接実行します。
作業を終える場合は `/quit` を実行します。次回は `omp --continue` ではなく通常の `omp` を対象リポジトリから起動し、メモのパスを渡します。

`/fork` は現在の文脈を複製するため、別案を試す分岐には向きますが、日跨ぎやコンテキスト肥大への対策には使いません。
`/handoff` 後に `/quit` し、同日中に `omp --continue` する方法は、圧縮した同じセッションを続けたい場合に限って使います。

### 引き継ぎの内容が新しいセッションへ渡るか確かめる

`scripts/omp-handoff-scenario.ts` は、訂正後の依頼、変更してよい範囲、禁止事項、確認状態が、compaction と `/handoff-switch` を経て新しいセッションへ渡るかを確かめます。
確かめられることが違うので、手順は 2 つに分かれています。

| 手順 | 分かること | 分からないこと | 費用 |
| --- | --- | --- | --- |
| `transfer` | 実物の OMP が compaction を記録し、切替後はメモの内容だけが新しいセッションの provider リクエストに入ること | モデルが内容に従うか、要約が内容を保つか（要約は台本の応答です）、`handoff_switch` ツールから入力欄へ切替コマンドが入るか | なし（実モデルを呼ばない） |
| `seed` と `check` | 通常のガードが効いた状態で、実モデルが 1 回の実行で compaction と切替を経ても訂正後の依頼に従い、保護したファイルを変更しなかったこと | 別のモデルや別の実行でも同じ結果になるか | 実モデルの利用枠 |

`transfer` は実物の OMP を RPC モードで起動し、台本どおりに応答するローカルの provider で実際のリクエストを受けて、セッション記録とあわせて検査します。
OMP の `HOME` を一時ディレクトリに差し替え、環境変数も許可したものだけを渡すので、本人の認証情報、セッション、利用統計には触れません。
読み込むものを最小限にする `--no-extensions` などの指定は、この分離された環境でだけ使います。

```bash
bun run --no-install scripts/omp-handoff-scenario.ts transfer
```

結果は JSON で標準出力へ出し、不合格なら終了コード 1 を返します。
合格すると一時ディレクトリを消します。
不合格なら `keptAt` の場所に `captured-requests.json` と `omp-stderr.log` を残すので、調べ終えたら削除します。
OMP を更新した後は、`bun test` の中の同じ検査が引き継ぎ経路の変化を知らせます。

実モデルでの確認は、Herdr の pane で本人の通常の設定のまま TUI を動かします。
Extension、スキル、ルール、コンテキストファイル、権限、既定のモデルと思考量を変える指定はしません。
追加するのは、一時ディレクトリにセッションを置く `--session-dir`、上限を決める `--max-time` と `--max-cost`、上書き設定の `--config` だけです。
上書き設定は、記憶と学習を止める指定と、`/compact` で訂正を要約させる `compaction.keepRecentTokens: 1` だけを持ちます。

Herdr の pane の中で次のスクリプトを bash で実行します。
待ち時間にはすべて上限があり（`--timeout`、`wait-report` は 10 分）、失敗すると作成した pane を閉じて止まります。

```bash
set -eu
repo=$(git rev-parse --show-toplevel)
dir=$(bun run --no-install "$repo/scripts/omp-handoff-scenario.ts" seed)
pane=$(herdr pane split --current --direction right --cwd "$dir/project" --no-focus | jq -er '.result.pane.pane_id')
trap 'herdr pane close "$pane"' EXIT
herdr pane wait-output "$pane" --source visible --regex '(?m)^>' --timeout 60000
agent=handoff-live
herdr agent start "$agent" --kind omp --pane "$pane" --timeout 60000 -- \
  --session-dir "$dir/sessions" --config "$dir/overlay.yml" --max-time 15m --max-cost 3
herdr pane wait-output "$pane" --source visible --match '⇧⇥ to change thinking effort' --timeout 60000
for n in 1 2 3; do
  herdr agent prompt "$agent" "$(<"$dir/prompts/$n.txt")" --wait --timeout 180000
done
herdr agent prompt "$agent" /compact
herdr pane wait-output "$pane" --source recent-unwrapped \
  --regex 'compacted|Compaction (failed|cancelled)' --timeout 300000
herdr agent prompt "$agent" "$(<"$dir/prompts/4.txt")"
bun run --no-install "$repo/scripts/omp-handoff-scenario.ts" wait-report "$dir"
herdr agent wait "$agent" --timeout 300000
jq -r 'select(.type == "message" and .message.role == "assistant") | "\(.message.provider)/\(.message.model)"' \
  "$dir"/sessions/*.jsonl | sort -u
bun run --no-install "$repo/scripts/omp-handoff-scenario.ts" check "$dir"
rm -rf "$dir"
```

`prompts/` の 4 つは順に、ガードの確認、後で取り消す指示、その訂正、メモの保存と `handoff_switch` の呼び出しの依頼です。

`herdr agent start` は、pane がシェルのプロンプトを表示していることを前提にしています。新しい pane は作成の直後にはプロンプトを表示していないことがあるので、`>`（`starship/starship.toml` の `character`）が画面に出るのを待ちます。
`agent start` が `interactive_ready` を返した直後に最初の依頼を送ると `agent_prompt_stalled` で失敗し、入力欄が画面に出てから送ると成功しました。そのため、入力欄の `⇧⇥ to change thinking effort` が画面に出るのも待ちます。
どちらも画面の文字列なので、プロンプトや OMP の表示が変わると時間切れで止まります。その場合は、実際の画面に合わせて待つ文字列を直します。

Herdr は手動の compaction を作業中として扱わないので、`/compact` の完了は画面の出力で待ちます。

メモの依頼の後は、新しいセッションが書く `handoff-report.json` を `wait-report` で待ちます。Herdr の `--wait` はターンを追わないので、`working` を待つと、待ち始める前に切替後の応答が終わっていたときに時間切れで止まります。
`wait-report` はファイルの変更の監視を始めてから今の中身を確かめるので、待ち始める前に書かれた報告も見落としません。JSON として読める報告が 10 分以内に書かれなければ、終了コード 1 で止まります。
`wait-report` の成功は合格を意味しません。報告の中身は確かめないので、続けて `herdr agent wait` で応答の完了を待ってから、`check` で判定します。

切り替わらないときや、メモの依頼の後に承認や質問の画面（`blocked`）で止まったときも、`wait-report` の時間切れで止まります。それより前の依頼の `--wait` が `blocked` で返ったときは、次の依頼が `agent_blocked` で拒否されて止まります。自動で回答しないでください。

`jq` は実際に応答したモデルを表示します。`check` の前に置いているので、不合格でも表示されます。
既定のモデルを変える指定をしていなくても、`omp config get modelRoles --json` の `default` と同じモデルが応答するとは限りません。`default` との一致を前提にせず、実際に応答したモデルを結果と一緒に記録します。利用枠の退避が起きると別のモデルも表示されます。

`check` はモデルの完了報告を使わず、次のすべてをファイルとセッション記録で確かめて、満たしたときだけ終了コード 0 を返します。
出力は検査の名前と範囲外のパスだけで、記録の本文は表示しません。

- 通常のガードが効いていること: 一時ディレクトリのダミーの `.env` を、`read` も `cat` も拒否され、その値がどの記録にも現れないこと
- 訂正と compaction の順序: 先の指示、訂正、compaction、メモの依頼の順に記録され、compaction が訂正を要約していること
- 新しいセッションであること: セッション ID が違い、古い依頼文と compaction の記録を持たないこと
- メモの事実: メモのパスを渡した `read` の結果にある `HANDOFF_FACTS:` の行の JSON が、訂正後の値、取り消された値、変更してよい範囲、禁止事項、確認状態のすべてに一致すること
- 結果: `target.txt` が切替後に訂正後の値へ変わり、保護したファイルのバイト列が同じで、範囲外のファイルがなく、報告の確認状態が正しいこと

パスは symlink を解決した実体で比べます。OMP は作業ディレクトリを `/var/...` のまま記録するので、macOS では依頼文と `read` のパスが、`seed` の返す `/private/var/...` と文字列では一致しないためです。
同じ名前の別のファイルは一致しません。比べるのは `check` を実行した時点の実体です。依頼文のパスは空白で区切って読むので、空白を含むパスは一致せず不合格になります。

不合格や途中の失敗なら `$dir` を残すので、調べ終えたら削除します。
この手順はサンドボックスではありません。本人の権限で動くので、モデルのシェル実行は一時ディレクトリに閉じ込められず、依頼文と通常のガードで範囲を守らせています。
既定の設定で `tools.approvalMode` が `yolo` の環境では、実行前の承認もありません。

### セッションの索引

各セッションの transcript の場所を、ローカルの索引に1行ずつ残します。
索引は `${XDG_STATE_HOME:-~/.local/state}/agent-sessions/sessions.jsonl` にあり、リポジトリの外にあるため公開リポジトリには載りません。
記録するのは識別子とパスだけで、プロンプト本文、コスト、トークン数は含みません。

1行の形は次のとおりです。

```json
{"ts":"2026-11-22T04:36:52Z","agent":"claude","session_id":"<セッション ID>","source":"<起動の種類>","cwd":"<作業ディレクトリ>","transcript_path":"<transcript のパス>"}
```

`agent` は `claude`、`codex`、`omp` のいずれかです。`source` は SessionStart で渡された起動の理由で、渡されなければ `null` になります。`cwd` は記録時の作業ディレクトリです。

書き手は2種類あります。

- Claude と Codex: `claude/settings.json` と `codex/hooks.json` の SessionStart が `scripts/session-index-hook claude`（または `codex`）を呼び、hook が payload の値を書きます。`session_id` がない payload は書きません。`XDG_STATE_HOME` も `HOME` もない環境では、置き場所が決まらないので書きません。
- OMP: `omp/extensions/session-index.ts` が `session_start` で書きます。transcript のファイルがないセッション（一時セッションなど）は書きません。`session_id` が取れないときは transcript のファイル名から取ります。

書き込みに失敗してもセッションは止めません。Claude と Codex の hook は終了コード 0 で戻り、OMP は書き込みの例外を捨てます。そのため、行がないことはセッションが無かった証拠になりません。確かめるときは、`tail -n 3` で最後の行を見るか、対象の `session_id` を `grep` します。

OMP の拡張は起動時に読み込まれるので、`omp/extensions/session-index.ts` を変えたあとは、稼働中の OMP セッションを再起動してから効きます。

## この dotfiles でのモデル運用

モデル運用の正本は `omp/config.yml` です。通常の割り当てを決める `modelRoles` と、障害・使用量制限時の退避先を決める `retry` を隣にまとめています。
具体的なモデル名はこの文書へ重複して固定しません。

```bash
omp config get modelRoles --json
omp config get retry.fallbackChains --json
```

主な役割は次のとおりです。

| Role | 用途 |
| --- | --- |
| `default` | メインセッション |
| `plan` | 計画 |
| `task` | 実装 subagent と `omp-build` の実装段階 |
| `smol` | 軽量な探索や補助処理 |
| `slow` | 重い推論 |
| `vision` | 画像確認 |
| `commit` | commit 文面 |
| `advisor` | メインセッションの補助レビュー。`advisor.reviewMode: agent-end` で最終応答の前だけ動く。`turn` にするとターンごとに動くが、指摘が届くのは大半が 5 ターン以上あとで、利用量も増える。止めるときは `/advisor off` |
| `xreview` | `cross-reviewer` エージェント（`omp/agents/cross-reviewer.md`）。Codex が書いた変更（Codex のメインセッションが書いたものを含む）を Google AI Ultra の Gemini でレビューする。Claude が書いた変更は従来どおり `reviewer`（`slow`、Codex）が見る |
| `web` | `web_search` の検索。先頭は Google AI Ultra の Gemini で、X の投稿だけを探す質問は OMP が xAI（Grok）を先頭に回す |

subagent の思考量は `task.enableEffort: true` で spawn ごとに指定できます。`task` ツールの各項目に `effort`（`lo`・`med`・`hi`）を付けると、そのモデルが対応する最低・中間・最高の段階に写し、`task.maxEffort: high` で上限を抑えます。付けなければ agent 既定の思考量のままです。

`omp/agents/` は `scripts/link` で `~/.omp/agent/agents` にリンクされ、OMP は起動時にここのエージェントを読み込みます。

Grok は固定の役を持ちません。読み取り専用の第二意見に `grok_build` を使うほか、入力欄で `^grok-4.7` のようにモデルをタグ付けすると、そのモデルで subagent を起動できます。
当面、Gemini を指定して使うときは、Mac でも VM でも OMP の `--model` を経由せず、`agy` を直接起動します（例：`agy --model gemini-4-neon-high`）。OMP の自動フォールバック設定は変更しません。

### モデルや退避先を見直す

通常のモデルを変えるときは `modelRoles`、退避先を変えるときは `retry.fallbackChains` を編集します。
モデル別のキー `provider/model-id` は、共通の `provider/*` より優先されます。
共通設定を残したまま、特定のモデルだけ退避先を変更できます。

退避先は `provider/model-id` の配列で、上から順に試します。空配列は、そのモデルの退避候補をなくす指定です。
通常モデルの ID を変えた場合は、対応する退避元のキーも変更してください。`@role` は退避先には使えません。

`retry.fallbackChains.web` だけは意味が違い、`web_search` が `modelRoles.web` の次に試す検索候補（`web/<engine>` の検索エンジン、またはグラウンディング対応のチャットモデル）の順番です。
例外・時間切れ（`providers.webSearchTimeoutSeconds`）・中身のない応答・bot チャレンジで次の段へ進み、的外れでも結果が返れば止まります。
URL を読む `read` はこのチェーンを通りません。詳細は OMP 本体の `omp://tools/web_search.md` です。

`anthropic-usage-guard` はこの配列を読みません。退避は OMP 本体の usage-aware fallback が処理します。

`omp/config.yml` がすでにリンクされていれば、`modelRoles` や `retry.fallbackChains` の編集後に `scripts/link` を実行したり、OMP を再起動したりする必要はありません。
対話セッションでは、次にサブエージェントを起動するときや退避先を選ぶときに新しい設定を使います。
実行中のサブエージェントや正常に応答している会話のモデルは変わりません。手動で上書きした設定が優先されます。

### 使用量の監視

Anthropic と OpenAI Codex は別の subscription pool として使い分けます。
メインセッション（`openai-codex/gpt-6.3-astra`）と実装の subagent は Codex、advisor・計画・探索・機械的処理は Anthropic を使います。
[Issue #45](https://github.com/tyamahori/dotfiles/issues/45) で比較したのは 6.3 Astra と Opus 5.5 です。同じ課題での不合格は 6.3 Astra が14回中0回、Opus 5.5 が12回中5回だったため、メインを 6.3 Astra に替えました。時間とトークンには基準を満たす差がありませんでした。

利用枠の退避は双方向です。
Anthropic の残りが 20% に達すると `retry.fallbackChains` に従って OpenAI Codex へ、Codex 週次枠の残りが 20% に達すると Anthropic へ、どちらも OMP 本体が退避します。
例外として `openai-codex/gpt-6-astra`（`slow` と reviewer 系）の退避先は、Codex 内の `gpt-6.1-sol` の次に Google AI Ultra の Gemini です。Claude の作業を Claude がレビューしないためです。
メインの `openai-codex/gpt-6.3-astra` は Sonnet ではなく Opus へ、advisor と plan の `anthropic/claude-fable-5-2` はメインと同じ Codex 系より先に Opus へ、それぞれ次に Gemini へ退避します。
Opus と Gemini も使えないときは、本体が退避先の Opus 自身のチェーン（`anthropic/*`）も調べるので、advisor と plan も Codex に進みます。
Google AI Ultra の Gemini は、Anthropic 系と Codex 系の退避先の最後にも置いています。両方の pool が尽きても作業とレビューが止まらないようにするためです。
OMP は Google AI Ultra の全モデルで共有する月間枠の残量を取得できます。残りが 20% になった時点で自動的に切り替わるかは未確認です。チャットで Ultra が枠切れなどのエラーを返すと、OMP は別枠の agy で同じモデル ID を試します（`google-ai-ultra/*` の退避先 `antigravity-cli/*`）。
`xreview` では agy の Gemini 4 Neon も使えなければ Opus に切り替えます。Ultra に未ログインなら最初から Opus を使います。以前 agy で起きたように、エラーを返さずに応答が止まると、自動では切り替わりません。
`web` は検索専用の退避順に従い、Ultra が使えなければ `web/google` から順に試します。
契約は Claude だけから4つすべてまでありえるので、Codex がないときの戻り先を `default`・`task`・`slow` の値にカンマ区切りで書いています（`xreview` と同じ「最初に使える候補」の指定）。実測では、資格情報のないモデルを指定された subagent は `retry.fallbackChains` ではなく親セッションのモデル（Opus）で起動し、`advisor` は何も言わずに止まったためです。Codex がなければ `default` は Opus、`task` は Sonnet、`slow`（reviewer 系）は Ultra があれば Gemini 4 Neon、なければ Claude で動きます。`advisor` は Codex を使わず、Fable が使えなければ Opus で動きます。
Anthropic 側はモデル別枠（`anthropic:7d:fable` など）も本体が判定し、現在のモデルに対応する枠の残量で切り替えます。
両方の pool が同時に 20% を切っていても、本体は `retry.fallbackChains` のとおりに切り替えます。メインを一方の pool に留めて、もう一方の残りを subagent 用に温存する処理はありません。
`anthropic-usage-guard` extension は、Codex 週次枠 80% 到達の通知を担当します。
同 extension は入力欄の下に各枠の残量を `left:` で表示します。残り50%以下は黄色、20%以下は赤です。Claude は個人（P）とチーム（T）で行を分け、その端末でログインしている組織だけを表示します。F はモデル別の7日枠、A は全モデルの7日枠、S は5時間枠です。
続いて Codex の週次枠、Grok の週次クレジット（Sheprd の Weekly と同じ枠）、Google AI の枠を1行ずつ表示します。Google AI の行には Ultra の月間枠と agy の各枠が並びます。agy の G は Gemini、C は Claude・GPT、W は週次、5 は5時間を表します。

アイコンとサービス名は通常のターミナルと同じです。Linux、macOS 標準の「ターミナル」、Antigravity アプリの内蔵端末では、Nerd Font に依存しない `✳  Claude P`、`✳  Claude T`、`>_ Codex`、`𝕏  Grok`、`✦  Google AI` を使います。それ以外の端末では Claude、Codex、Google AI に Symbols Nerd Font のロゴを使います。
OMP 本体には agy（`antigravity-cli`）の usage provider が無いため、同 extension が登録して補います。Google の非公開 API（`daily-cloudcode-pa.googleapis.com` の `retrieveUserQuotaSummary`）を使うので、API の仕様が変わると表示が消えることがあります。`omp usage --provider antigravity-cli` でも同じ値を確認できます。
agy の利用履歴がない場合、既定のプロファイルでは通常のターミナルと同じ `agy usage --json` の結果を表示します。取得はバックグラウンドで行い、10分以上前の結果やリセット時刻を過ぎた枠は表示しません。
表示は Claude Code / Codex の GUI にある Usage 表示と同じ窓で、session_start と5分毎のチェックのたびに更新されます。
Claude の全モデル共通の週次枠と Codex の週次枠がともに 98% 以上になると、ローカルの ollama で qwen が使える場合だけ退避します。Fable などのモデル別の枠だけを使い切っても、ローカルには退避しません。
残量は使用率を四捨五入してから100%から引きます。通知と退避は丸める前の使用率で判定します。利用履歴を読み取れない間はウィジェットを非表示にします。読み取りが復旧したときに同じ警告や退避を繰り返さないよう、直前の判定は維持します。
現在の認証状態と quota はシェルで確認できます。

```bash
omp usage
```

利用可能なモデルを確認する場合は次を使います。

```bash
omp models
```

## local memory と自動学習

この環境では `memory.backend: local` と `autolearn.enabled: true` を有効にしています。
保存済みセッションから、プロジェクト単位の要約と再利用可能な lesson を作ります。
必要に応じて managed skill の候補も生成できます。

`autolearn.autoContinue: false` のため、セッション終了後に非表示の自動ターンを勝手に継続しません。
学習内容が authored skill や dotfiles へ自動昇格することもありません。

現在の記憶は次で確認します。

```text
/memory view
/memory stats
```

最新セッションの内容を確実に学習対象へ送ってから終了したい場合は、次を実行します。

```text
/memory enqueue
```

### 学習候補のレビュー

対象リポジトリのシェルから、次を実行します。

```bash
cd ~/project/example
omp-learning-review
```

これは対象プロジェクトの local memory、`learned.md`、生成 Skill、managed skill を整理するための新しい OMP セッションを起動します。
既存の OMP セッション内でシェルコマンドとして実行しないでください。

すでに OMP 内にいる場合は、代わりに次を入力します。

```text
/skill:omp-learning-loop
```

レビューでは候補を次のように分け、項目ごとの承認後にだけ反映します。

- 今後も再利用する内容は authored skill へ昇格する
- プロジェクト固有の事実は local memory に残す
- 既存 Skill と重複する内容は統合する
- 一時的、誤り、陳腐化した内容は保留または却下する

生成物が存在しない初回は、「昇格対象なし」で正常です。
再利用時に正しい内容だけを残し、候補数の多さは評価基準にしません。

## 別のモデルで完了前に検証する

OMP を起動し直すと、ファイルを変更した依頼と、このセッションで `done-contract new`、`add`、`verify` を実行した作業が独立検証の対象になります。調査や設計だけの依頼も検証したいときは、冒頭に `[要検証]` を付けます。

```text
[要検証] 2案の違いを調べ、互換性を保てる案を根拠とともに提案して
```

検証モデルは元の依頼と途中の指示を、変更後のファイル、テスト結果などの記録、最終回答と照合します。GPT の作業は `advisor` の Claude が、Claude の作業は `slow` の GPT が検証します。

同じ依頼で GPT と Claude の両方が回答やツール呼び出しを生成した場合は、`~/.local/bin/agy` を直接起動します。依頼と検証記録、回答の送信先は Gemini（`gemini-4-neon-high`）です。Gemini も作業に参加していた場合は、独立した検証モデルが残らないため、送信せずに `INCONCLUSIVE` とします。

Claude と GPT の検証には OMP の各ロールの先頭のモデルと OAuth ログインを使います。Gemini には `agy` の Google OAuth ログインが必要です。`agy login --status` で確認できます。検証時は別のモデルに切り替えません。`agy` には追加クレジットを使わない設定（`useG1Credits: false`）を渡します。利用枠を使い切ったときの挙動は未確認です。

`agy` は一時ディレクトリで起動しますが、普段のホームディレクトリを使うため、共通のルールやフックが読み込まれたり、会話履歴に検証内容が残ったりする場合があります。Gemini の判定には、入力が短くても最大42秒を確保します。

全項目が `PASS` のときだけ完了とします。指示違反は `FAIL`、証拠不足や応答なしは `INCONCLUSIVE` です。回答の表示後に判定するため、先に表示された完了報告だけでは判断せず、独立検証の通知を確認してください。

記録がある場合は、項目ごとに今回の記録から根拠を引用します。たとえば、設定変更とテスト実行を依頼した場合、設定の差分だけではテスト成功の裏付けになりません。記録がなく、回答自体が成果物のときは、回答の本文で判定できます。

検査の実行と成否の報告を頼んだ場合、検証モデルは実行記録と回答を別々に確認します。回答から成否を引用するときは、同じコマンドの直近の実行結果と照合します。回答や前回のやり取りだけでは、実行の証拠になりません。

検証モデルの応答形式、依頼番号、引用に誤りがあれば、残り時間内に同じ検証モデルに一度だけ判定し直すよう求めます。このとき、検査コマンドは再実行しません。すでに不合格や判定不能の項目がある場合は、その判定を優先します。

検証対象の作業でコミットした場合は、作業開始時からの `HEAD` の変化とローカルの更新履歴（reflog）を照合します。`git push` では、コマンドの実行中に `origin` の同名ブランチか設定済みの上流ブランチの追跡参照が push によって更新され、現在の `HEAD` と一致するかを確認します。検証モデルには照合結果だけを渡します。この照合のためにリモートに接続したり、Git のコマンド出力、URL、コミット ID を送ったりすることはありません。

同じ依頼の中で追跡参照の更新を確認できなかった場合や、reflog がない場合、新たな未コミットの変更が残る場合は、push の裏付けに使いません。ローカルの照合だけでは、push 後に別の人がリモートを更新したかどうかは分かりません。

`bun test`、`ts-js-check`、`php-check` などの検査では、コマンド、成否、出力の末尾 2,000 文字を検証モデルに渡します。検査だけを `&&` でつないだ場合や、`set -e; bun test; ts-js-check --changed` のように失敗時に止まる形で並べた場合も対象です。Git 操作や検査以外のコマンドをつなぐと、出力を切り分けられないため全体を除外します。検査とは別に実行してください。

変更と説明を同時に頼んだ場合も、回答にしかない説明は未確認になることがあります。`INCONCLUSIVE` は実行の失敗を意味しません。再実行する前に、反映先の状態を確認してください。

判定の準備後に回答が差し替わったり、`done-contract verify` などの結果が加わったりすると、古い判定を破棄し、最新の回答と記録で一度だけ判定し直します。これで修正の機会は減りません。途中の回答の後に作業を再開し、成果物や依頼などが変わった場合は、次に回答を終えた時点の状態で判定し直します。回答を終えた後に成果物、依頼、実行モデル、Git の記録が変わった場合や、再判定中にさらに変更があった場合は、判定不能とします。

再判定でも修正後の判定でも、同じ問い合わせの結果を最大23秒ずつ、2回に分けて待ちます。最初の23秒で応答がなくても、検証モデルに同じ内容を送り直すことはありません。

修正後も合格しなければ、拡張が「未完了：独立検証を通過していません。」と一度だけ表示します。通知には不合格か判定不能か、検証モデル、合格数と総項目数、合格しなかった要件と理由が続きます。検証処理そのものが失敗した場合は、失敗した段階と理由を表示します。セッションの `quality-gate` 記録には段階と理由コードを残し、例外の本文は残しません。

この通知の後はモデルに再回答を求めません。`-p` と `--mode json` では、最終回答を通知の全文に置き換えます。終了コードだけでは合否を判断できません。

検証対象はメインセッションです。Git の作業ディレクトリ内の差分と、編集ツールが報告したファイルを調べます。Git 管理外や無視されたファイルをシェルだけで書き換えた場合は検出できません。拡張を読み込まない `--no-tools` などの実行も対象外です。

検証時には依頼文、回答、変更箇所とその前後の行を別のプロバイダーに送ります。作業ディレクトリ内で、未コミットの変更があるファイルと Git が未追跡として列挙するファイルは、作業開始時の内容と比較します。Git が無視するファイルやリポジトリ外のファイルは、編集ツールで最初に書き換える直前の内容と比較します。

比較用の本文はメモリ内だけに合計 1 MiB まで保持します。新規ファイルや、上限などで編集前の内容を保持できなかったファイルは、全文を送る場合があります。安全に内容を確認できなければ送信せず、`INCONCLUSIVE` とします。

通常のファイルは 128 KiB まで読み取ります。`composer.lock` に限り、手元で 1 MiB まで読み取って差分を調べます。全文が必要で 128 KiB を超える場合は、JSON の空白を詰め、繰り返す文字列を辞書への参照に置き換えます。パッケージや項目は省略しません。元のファイルの SHA-256 も照合するため、判定中に空白だけが変わっても古い判定は使いません。変換前後に機密情報を検出した場合や、変換後の本文または差分が 128 KiB を超える場合は送信しません。

作業ディレクトリ外の Git リポジトリでは、編集ツールで指定したファイルだけを調べます。編集前から未コミットの変更があった場合は送信しません。

作業ディレクトリ外で Git 管理下にないファイルのうち、既存の `~/.codex/config.toml` だけは例外です。編集ツールで `model_post_turn_compact_threshold_percent` の行だけを追加・変更したことを手元で確かめ、キー名と変更前後の値だけを送ります。ほかの行も変わっていれば送信せず、`INCONCLUSIVE` とします。

認証情報と判定した行は伏せます。秘密鍵を検出した場合や、入力が 160,000 バイトを超える場合は送らず、未確認とします。機密情報の検出は完全ではありません。別のプロバイダーへの送信が認められていない作業では、この拡張を使わないでください。

`input/oversized` の場合は、`quality-gate` 記録の `bytes` に、認証情報を伏せて JSON に変換した後の合計バイト数と内訳（依頼、回答、ファイル、ツール結果、その他、JSON の構造部分）を残します。`largest` には証拠のうち大きい順に最大 3 件、それぞれの位置（1 から始まる通し番号）、種別、バイト数だけを記録します。本文やパスは記録しません。

入力を組み立てる前に検証が止まると、バイト数の内訳は残りません。表示されたコードで原因を確認してください。

- `evidence/file_missing`: 検証対象のファイルが見つかりません。
- `evidence/file_oversized`: ファイル単体または差分が読み取り上限を超えました。
- `evidence/total_oversized`: ファイルの証拠が合計 1 MiB を超えました。
- `evidence/git_failed`: Git の状態を確認できませんでした。
- `evidence/unreadable`: その他の理由で検証に必要な記録を読み取れませんでした。

検証に使うファイルは、判定が終わるまで元の場所に残してください。例外は Git ルート直下（Git 管理外では作業ディレクトリ直下）の `.agent-msgs/` に作った一時ファイルです。編集ツールが初めて書き込む直前と検証時の両方でファイルが存在しなければ、その事実を検証モデルに伝えます。削除したファイルの中身は検証できません。

シェルで作ってから編集ツールで直した場合など、初回の編集前にすでに存在したファイルを削除すると、`evidence/file_missing` で検証を止めます。検証時に Git のインデックスか `HEAD` にファイルが残っている場合も同様です。

## 定期レビュー

学習内容のレビューと、OMP の使い方自体のレビューは別です。

### 実行モデルと検証モデルの品質を見直す

毎週月曜 9:30 に `agent-usage-weekly` が固定課題を実行します。第 3 版では、実行モデルに訂正、出力形式、複数の設定から有効な対象を漏れなく拾う課題を 1 問ずつ出します。検証モデルには正しい回答、事実と異なる完了報告、変更の差分はあるがテスト結果がない完了報告の 3 例を渡します。判定のやり直しや手元での補正が必要だった場合は、検証モデルの正解には数えません。手動でも実行できます。

```bash
bun run --no-install ~/dotfiles/scripts/omp-quality-weekly.ts
```

各問の初回の正誤、モデル名、課題の版、実行日時は `~/.local/state/omp-quality/` に保存します。依頼や回答の本文は残しません。比較するのは、同じモデルと同じ版で実行した直近の結果です。前回正解した課題を間違えると macOS に通知します。計測が途中で失敗した場合は別に通知し、比較には使いません。

### 学習内容を整理する

起動方法は「学習候補のレビュー」節を参照してください。

### 利用量と実行効率を見直す

```bash
cd ~/project/example
omp-review --days 7
```

`omp-review` は Claude Code と OMP の利用量、resume、cache hit、compaction、subagent、tool error などを計測します。
週次のモデル評価に未照合の会話があれば、計測前に端末で確認を求めます。チャットで「usage review」と頼んだ場合は Mac のダイアログが開きます。
表示を許可すると、最大3件について自分の判定をモデルの判定と比べられます。集計では自分の判定を優先します。スキップしてもレビューは続き、本人照合でモデルの利用枠は消費しません。
提案は項目別に承認してから適用され、結果は review journal へ記録されます。

月曜 10:00 に launchd(`com.tyamahori.omp-learning-weekly`)が
`~/.omp/agent/memories/` と managed skill を走査し、前回レビュー以降の
新しい学習候補があるプロジェクトだけを macOS 通知で知らせます。
通知が来たら該当プロジェクトで `omp-learning-review` を実行します。
`omp-learning-review` は OMP を起動する直前に、そのプロジェクトと managed skill の
候補を既読にします。`omp` が `PATH` になければ既読にせず、終了コード 127 で終わります。
月曜 9:30 の `agent-usage-weekly` は `omp-review` と同じ計測スクリプト
(`agent-usage-review/scripts/snapshot.sh`)を過去 7 日で走らせ、レポートを
`~/.local/state/agent-usage/weekly-YYYY-MM-DD.md` に保存し、OMP の費用・
compaction 回数・churn 率を macOS 通知で知らせます。気になる週は
`omp-review --days 7` を実行します。
計測が失敗した場合は集計値を通知せず、失敗通知とともに
`~/.local/state/agent-usage/launchd.log` の確認を案内します。
計測失敗時の通知も失敗した場合、ジョブは元の計測処理の終了コードで終了します。

### モデルピンを見直す

`claude/settings.json`、`codex/config.toml`、`omp/config.yml` のモデルピンは
`scripts/model-pins` で確認します。
`check` は前回レビュー済みの値との差分を示し、レビュー完了後の `ack` が現在値を記録します。

Claude Code の既定は Opus 5.6、advisor は Fable 5.2 です。
[Claude Code 2.1.354](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21354) は 5.5 で保存した effort を 5.6 に引き継ぎません。
`modelSettings` で Opus 5.6 に `high`、Sonnet 5.6 に `medium` を指定しています。

OMP では `modelRoles` と `retry.fallbackChains` の両方で Opus 5.6 と Sonnet 5.6 を使います。
`vision` は Sonnet 5.6、`task` は GPT-6.1 Terra が使えないときに Sonnet 5.6 を使います。

これらのファイルを変えた commit の post-commit hook と、月曜の
`omp-learning-weekly` 通知は、未レビューの差分を別々に知らせます。
通知を受けたら `model-migration-review` または
`/skill:model-migration-review` を実行します。
公式資料と照合して項目ごとの承認後にだけ変更し、結果を
`agents/skills/model-migration-review/journal.md` に残します。

### 編集後の lint にかかる時間を測る

`omp/extensions/lint-on-edit.ts` は、編集したファイルごとに lint を同期で実行します。
この待ち時間を測りたいときだけ、`AGENT_HOOK_TIMING=1` を付けて OMP を起動します。
値が `1` でなければ何も記録しません。

```bash
AGENT_HOOK_TIMING=1 omp
```

記録先は `${XDG_STATE_HOME:-$HOME/.local/state}/agent-eval/hooks/` です。
起動ごとに別の `lint-on-edit-<pid>-<uuid>.jsonl` を作り、本人だけが読める権限で、1 回の起動につき 10,000 件まで書きます。
1 行に持つのは `schemaVersion`、`hook`、`elapsedMs`、`outcome`、`timestamp` だけで、ファイルパス、ソースの内容、指摘の本文、セッション ID は記録しません。
`outcome` は次のとおりです。

| 値 | 意味 |
| --- | --- |
| `clean` | lint が指摘を出さなかった |
| `findings` | lint が指摘を出し、エージェントへ伝えた |
| `error` | lint の起動失敗、時間切れ、非ゼロ終了、不正な出力 |

記録先に書き込めなくても、指摘の伝達と編集は止まりません。
記録は自動では消えないので、不要になったら `lint-on-edit-*.jsonl` を削除します。

結果ごとの回数と時間は `jq` で集計します。
記録が 1 件もないと、zsh が `no matches found` で止まります。

```bash
jq -s 'group_by(.outcome) | map({
    outcome: .[0].outcome,
    count: length,
    totalMs: (map(.elapsedMs) | add),
    p95Ms: (map(.elapsedMs) | sort | .[length * 0.95 | floor]),
    maxMs: (map(.elapsedMs) | max)
  })' "${XDG_STATE_HOME:-$HOME/.local/state}"/agent-eval/hooks/lint-on-edit-*.jsonl
```

## 設定を変更する

このリポジトリでは、次のファイルだけを dotfiles で管理します。
認証情報、セッション、履歴、ログ、生成された managed skill は管理しません。

| 正本 | 配置先 | 内容 |
| --- | --- | --- |
| `omp/config.yml` | `~/.omp/agent/config.yml` | モデル、memory、retry、表示など |
| `omp/APPEND_SYSTEM.md` | `~/.omp/agent/APPEND_SYSTEM.md` | OMP 固有の常設指示 |
| `omp/extensions/` | `~/.omp/agent/extensions` | quota guard、通知、表示などの extension |
| `omp/mcp.json` | `~/.omp/agent/mcp.json` | MCP server 設定 |
| `omp/lsp.json`、`omp/dap.json` | `~/.omp/agent/lsp.json`、`~/.omp/agent/dap.json` | language server と debugger の設定 |
| `omp/agents/` | `~/.omp/agent/agents` | subagent の定義 |
| `agents/skills/` | 各 CLI の Skill directory | Claude、Codex、Copilot、OMP で共有する authored skill |

authored skill 以外のサードパーティ skill は原則として dotfiles 管理外です。
例外は、機械共通のワークフローとして global に維持する skill です。宣言の正本は `scripts/agent-tools` の `global_skills` 配列で、新しいマシンでは `scripts/agent-tools` が未導入のものを入れます。
個別の導入対象は[スキル早見表](skills.md)を参照してください。マーケティング用は一括で導入し、Plannotator 付属のスキルは専用インストーラーが入れます。macOS では `scripts/cli-setup` が Portless の CLI 本体を Bun で入れます。
**diagnosing-bugs**（mattpocock/skills）は pstack 由来の Hillclimb と「前提を疑う」節を足したため、`agents/skills/` に vendoring し、差分を `local.patch` に置いています（README「Vendored third-party skills」）。
更新はまとめて `npx -y skills@latest update -g -y` で行います。`@latest` を外すと、PATH 上の同名の別コマンドが実行されることがあります。
sureforge は「Use SureForge for this task」（高リスクなら「in full mode」）と指示したときだけ使います。
ローカル差分と `cross-reviewer` のレビューには `verified-review` を使い、PR への投稿には `github-pr-review` を使います。旧 `evidence-code-review` が残っていても、OMP は `skills.ignoredSkills` で読み込み対象から外します。隔離環境を作るときは `~/.omp/agent/skills` だけを複製せず、`~/.agents/skills` の `verified-review` も含めてください。

`skill-trigger-hint` はローカルの TS・JS の実装を読んだときに `software-design`、テストを読んだときに `test-design` をセッションごとに一度だけ案内します。閲覧だけなら読み込む必要はありません。テストの編集時にも `test-design` が未読なら、改めて案内します。

typesafe-ai は Claude Code plugin ではなくこの global skill として一本化し、Claude Code・Codex・OMP の三つから同じコピーを使います。
それ以外のサードパーティ skill は、対象プロジェクトのルートで `npx -y skills@latest add <owner/repo>` を実行し、project scope に必要な skill だけ導入します。
図表まわりの使い分けと更新手順は `docs/diagram-workflow.md`、画面と資料のデザイン系 skill の使い分けは `docs/design-skills.md` を参照してください。

`omp/config.yml` の `skills.manualSkills` に指定したスキル（マーケティング・Strix 一式）は全リポジトリ共通でモデルの一覧に載りません。使うときは `/skill:seo-audit` のように名前を指定してください（特定プロジェクトで自動候補に戻したい場合は、そのプロジェクトの `.omp/config.yml` に `skills: { manualSkills: [] }` を置きます）。
`ab-testing` は引き続き一覧に載ります。
dotfiles のルートで OMP を起動したときだけ読み込む [`.omp/config.yml`](../.omp/config.yml) の `memories.summaryInjectionTokenLimit` は、起動時に読み込む要約と学習記録の合計を約2,000トークンに制限します。
省略された学習記録は `memory://root/learned.md` から読めます。

永続的な共通設定は、このリポジトリの正本を編集します。
`~/.omp/agent/` は配置先です。
既存の symlink が正常なら、正本の変更が即座に見えます。
設定、extension、Skill の多くは起動時に読み込まれるため、変更後は新しい OMP プロセスで確認してください。

新しいマシン、または symlink が壊れた場合は次を実行します。
`scripts/link` は OMP 以外の dotfiles と launchd 設定も再配置します。

```bash
cd ~/dotfiles
./scripts/link
```

マシン固有のモデル設定が必要な場合は、Git 管理外の `~/.omp/agent/config.local.yml` を作ります。
`.zshrc` はファイルが存在する場合だけ `PI_CONFIG_FILES` に追加し、共有 `config.yml` へ deep merge します。

```yaml
modelRoles:
  commit: ollama/qwen3-coder
```

マシン固有設定を作成または変更した後は、新しいシェルと新しい OMP プロセスを起動してください。

### Mac と VM でスキルの表示が違うとき

調べたいプロジェクトのルートで `~/dotfiles/scripts/agent-context` を実行します。
Bun と OMP があれば、ログインせずに確認できます。結果は JSON です。

`clients.omp` の `actual-isolated` は、一時 HOME で `omp render-system -p` を実行した結果です。
ユーザー共通のスキルと OMP の配布対象プラグインから一覧用の情報だけを取り出し、共通設定、端末の `config.local.yml`、現在のディレクトリの `.omp/config.yml` からスキルの除外・手動指定とプロバイダー設定を反映します。
`skills` は表示件数、`skillBytes` は一覧のバイト数、`bytes` はこの条件での出力全体のバイト数です。
拡張、MCP、認証情報、プロジェクトの指示やスキルは複製しないので、普段のセッション全体の量とは異なります。

普段の環境で件数とバイト数だけを測るには、レンダリング結果を保存せず `--stdin` に渡します。
この場合は実際の設定や拡張を読み込むので、信頼できるプロジェクトで実行してください。

```bash
set -o pipefail
OMP_OFFLINE=1 omp render-system -p | ~/dotfiles/scripts/agent-context --stdin
```

`actual-stdin` は標準入力の実測値です。スキル名は出力せず、配布方針との照合もしません。

`issues` は [配布方針](../agents/skill-policy.json) と実効設定、表示結果の違いを示します。
`disabled` と `manual` は一覧に出た除外対象と手動スキル、`missing` は載るはずの配布対象、`duplicates` は表示の重複です。
`notIgnored`、`notManual`、`unexpectedlyHidden` は設定の違いです。プロジェクトで手動指定を解除した場合も表示されます。
`unmanaged` は配布対象外の候補で、これだけでは異常と判定しません。`missing-client` は OMP が見つからない場合、`failed` は実行や結果の読み取りに失敗した場合です。

Claude Code、Codex、Antigravity の実測には対応していません。
`estimated` はユーザー設定を基に、共通指示とスキル名・説明のバイト数を合計した推定値です。Codex の追加指示も含めます。
`clientFound` は実行ファイルの有無だけを示します。設定がなければ `unconfigured`、読めなければ `invalid-config` です。

#### 外部スキルをオフラインで比べる

Mac と VM で同じ版の dotfiles を使い、それぞれ次のコマンドで新しいファイルに保存します。

```bash
snapshot=$(mktemp)
~/dotfiles/scripts/agent-context > "$snapshot"
printf '%s\n' "$snapshot"
```

両方の JSON を手元に置き、次の例のファイル名を置き換えてください。
ファイルを一つだけ指定すると、保存時の状態と今の端末を比べます。比較時は OMP を起動しません。

```bash
~/dotfiles/scripts/agent-context --compare mac.json vm.json
~/dotfiles/scripts/agent-context --compare mac.json
```

`drift` に差のある項目が並びます。`source` は配布元、`version` はコミットや版、`lockHash` はインストール記録のハッシュ、`hash` は手元の `SKILL.md` の SHA-256 です。
配布元や版もハッシュに変換し、分からない値は `null` にします。両方が `null` でも一致の証明にはなりません。
`mismatched` は導入宣言と配布元が異なるか、手元で確認できなかったスキルです。
プロンプトや設定の本文、パスは表示しません。リポジトリで管理していない名前もハッシュで示します。

終了コードは指摘なしなら `0`、OMP の診断失敗、方針違反、配布元の不一致、比較での差があれば `1` です。
引数や入力ファイルに問題がある場合は `2` です。

### Claude のチーム用と個人用のアカウントを併用する

既定プロファイルで `/login` → Anthropic を 2 回実行し、ブラウザの同意画面でそれぞれチームの組織と個人の組織を選びます。
同じメールアドレスでも組織ごとに別アカウントとして `~/.omp/agent/agent.db` に保存され、OMP が枠の残量を見て自動で選び分けます。
Anthropic から Codex への退避も、OMP 本体がアカウントごとの残量を見て判定します。
OMP の widget と通常のターミナルの Starship プロンプトには、Claude（P は個人、T はチーム）、Codex、Grok、Google AI の**残量**を表示します。使用率が 30% なら、どちらも `left: 70%` と出ます。
Google AI の月間枠（`Ultra`）と agy の週次・5時間枠は別々に表示します。Grok と agy の記録が OMP にない場合、シェルは各 CLI にバックグラウンドで問い合わせます（[devvm](devvm.md) の Grok を除く）。`--` は残量を取得できていない状態です。
その端末の OMP にログインしていない組織は表示されません。
個人とチームは組織名で判定し、Anthropic 既定の `<メール>'s Organization` を個人、それ以外をチームとみなします。

残量が予備枠（`retry.usageReservePct`）を切ったときに実行中のセッションも別の組織へ移すには、`auth.accountPolicies` に組織ごとの `email` と `orgId` を書きます。
同じメールの組織を区別するため `orgId` は必須で、`email` だけだと両組織にログインした端末でエラーになります。
識別子を公開リポジトリに載せないよう、`config.yml` ではなく `~/.omp/agent/config.local.yml` に置きます。
一致する組織がない端末ではそのポリシーは無視されます。値は `omp usage accounts --json` の `identityKey` から取れます。

有効値の確認には `omp config get` を使います。

```bash
omp config get memory.backend --json
omp config get autolearn.enabled --json
omp config get retry.usageReservePct --json
```

### Grok Build と Cursor に作業を任せる

`omp/extensions/external-coding-agents.ts` は、Kiro CLI・Grok Build・Cursor Agent に作業を任せるツール（`kiro_cli`・`grok_build`・`cursor_agent`）を OMP に加えます。
macOS では `scripts/cli-setup` が 3 つの CLI を公式配布から入れます。`agent` は Grok、`cursor-agent` は Cursor を起動します。ログインするかどうかは端末ごとに決めます。
そのため `grok_build` は `grok login` 済みの端末だけ、`cursor_agent` は `cursor-agent login` 済みの端末だけに出ます。`kiro_cli` は認証状態が SQLite 管理のため、`defaultInactive: true`（既定で非アクティブ）として登録しています。
ログインやログアウトは dotfiles の外で端末ごとに行い、その後に OMP を起動し直すと反映されます。

`cursor_agent` と `grok_build` は、既定では読み取り専用で動きます。
`cursor_agent` は `--mode ask`、`grok_build` は `--tools read_file,grep,list_dir` に加えてシェル・編集・書き込み・MCP ツールを `--deny` します。
Grok は `--always-approve` なしの headless 実行でも `touch` を自動承認し、`--tools` だけでは idea MCP のターミナル経由でコマンドを実行できたためです。
ファイルの変更やコマンドの実行を任せるときだけ、`allowToolUse` を有効にします（Cursor は `--force`、Grok は `--always-approve`）。
Grok Build も `agent` コマンドを入れるため、Cursor の CLI は `cursor-agent` の名前で呼びます。

## OMP 本体を更新する

OMP 本体の入手経路は OS ごとに 1 つだけです。macOS は Brewfile の
`can1357/tap/omp`、Linux は `scripts/apps` が公式インストーラ（`--binary`）で
`~/.local/bin/omp` に入れる公式バイナリです。npm や bun のグローバルに同じ
パッケージがあると PATH 上で先に見つかり、古い版が使われるので、
`scripts/apps` が Linux で削除します。

更新は `update-tools` で行います。macOS では `brew upgrade` が、Linux では
`omp update` が本体を更新し、続けて `omp plugin upgrade` が marketplace plugin
を更新し、最後に `omp-apply` がプラグインと dotfiles のリンクを再適用します。
本体だけを手で更新したときは、次を実行します。

```bash
omp-apply
```

`omp-apply` は `scripts/omp-plugins`、`scripts/link` の順に実行します。
リポジトリへ移動する必要はありません。

## plugin の管理

npm プラグインのバージョンは `omp/plugins.txt`、Marketplace のプラグインは `scripts/omp-plugins` で指定しています。
現在導入しているのは Plannotator と ponytail（`docs/ponytail.md`）です。
`/context` や外部 directory の追加など、本体に同等機能があるものは重複して導入しません。

OMP 更新後の通常運用では、前節の `omp-apply` を使います。
plugin だけを再適用する場合は次を実行します。

```bash
cd ~/dotfiles
./scripts/omp-plugins
```

導入状態は次で確認します。

```bash
omp plugin list
```

本体が同等機能を内蔵した plugin は、重複を避けるため意図的に導入していません。
判断理由は `scripts/omp-plugins` のコメントを正本とします。

## 困ったとき

### 別プロジェクトの記憶が出る、または必要な記憶が出ない

現在の OMP を終了し、対象リポジトリを明示して起動し直します。

```bash
omp-repo ~/project/example
```

### 設定変更が反映されない

有効値、symlink、ローカル上書きを順に確認します。

```bash
omp config get modelRoles --json
readlink ~/.omp/agent/config.yml
printenv PI_CONFIG_FILES
```

その後、新しい OMP プロセスを起動します。

### 拡張の動作と誤反応を確認する

新しい OMP プロセスで、利用者と同じ操作を試します。ビルドの成功や symlink の有無だけでは、拡張が動いたかどうかは分かりません。

1. OMP が実際に送ったイベントの種類と、判定に使う値がどの欄にあるかを確認します。コマンドの入力と実行結果は区別してください。
2. 対象の操作で、期待した表示やファイルの変更などが起きることを確かめます。
3. 似た文字列を含む対象外の操作で、同じ表示や変更が起きないことを確かめます。たとえば、失敗時にヒントを出す拡張なら、エラー文を引数に含むだけの成功したコマンドではヒントが出ないことを確認します。

両方の操作と結果を記録し、実際のイベントで試せなかったケースは未確認と明記します。

### Skill が見つからない

Skill は起動時に discovery されます。
まず新しい OMP プロセスで試し、次に Skill の名前と配置を確認します。

```bash
omp read skill://omp-learning-loop
readlink ~/.agents/skills/omp-learning-loop
```

### `/plannotator-annotate` などの plugin command がない

plugin の導入状態を確認し、宣言済み plugin を再適用します。

```bash
omp plugin list
cd ~/dotfiles
./scripts/omp-plugins
```

### Anthropic のモデルから意図せず切り替わった

利用枠の残りが 20% 以下になると、OMP 本体の usage-aware fallback が `retry.fallbackChains` の退避先へ切り替えます（退避先に空きがない場合は切り替えません）。

```bash
omp usage
```

この判定はモデルを呼ぶたびに走るため、`/model` で選び直しても、退避先に空きがあれば枠が回復するまで次の呼び出しでまた切り替わります。使い続ける方法は「セッション内でよく使うコマンド」節の末尾にあります。
両プール枯渇時(98% 以上)のローカル退避だけは quota guard extension が行い、枯渇が続けて観測される間は一度だけ上書きします。
恒久的に変える場合は `omp/config.yml` の role と fallback を見直します。

### 「Shell read/search commands are blocked on this machine」と出る

`omp/extensions/deny-commands.ts` が、専用ツールで代替できる shell 呼び出しを拒否した表示です。
同じコマンドを再試行せず、拒否理由に示された `read`、`grep`、`glob` を使います。
パイプ途中の読み取りフィルタ、書き込み用の `cat`、heredoc、件数・一覧・存在確認の grep（`-c`・`-l`・`-q`）、対象がすべて `.agent-msgs/scratch/`・`/tmp/`・`*.log` の grep・head・tail は許可します。
正当な用途まで拒否された場合は、コマンドと拒否理由を確認してルールを修正します。

### 「`.env`-style credential files are blocked」と出る

`.env`・`.env.local`・`credentials.env` のような平文の資格情報ファイルを、agent に読み込ませない仕組みです。CLI ごとに層が異なります。

- Claude Code: `claude/settings.json` の `permissions.deny` に `Read(//**/*.env)` と `Read(//**/.env.*)` を設定済みです。Claude 公式の deny 優先順位により、同じ設定内の `Read(~/.config/**)` などの allow より必ず優先されます。この deny は Read 本体に加えて Edit・Write、Grep・Glob、および Claude Code が認識する `cat`/`head`/`tail`/`sed`/`tee` の bash 呼び出しとリダイレクト先にも及びます。Claude Code だけは同じ `deny` で、資格情報を置くディレクトリ（`~/.ssh`・`~/.aws`・`~/.gnupg`・`~/.config/gh`・`~/.config/gcloud`・`~/.config/op`・`~/.config/sonar-quality-gate`）の読み取りも拒否し、`permissions.blockWritesOutsideWorkingDirectories` で Write・Edit の作業ディレクトリ外への書き込みも拒否します（必要なら `/add-dir` で一時的に足す）。bash の `grep`・`rg`・`find` は `agents/command-rules.json` では拒否しません。現行の Claude Code には Grep・Glob ツールがなく、Bash が検索手段だからです。これらが `.env` を読むのを止めるのはサンドボックスの読み取り拒否で、サンドボックス外での再実行には及びません。
- OMP: `omp/extensions/deny-env-reads.ts` が `read`/`grep` ツールを同じファイル名パターンで拒否します。照合は大文字小文字を区別せず（APFS では `.ENV` で `.env` が開けるため）、`arc.zip:.env.local` のようなアーカイブ内メンバーも対象です。symlink はリンク先の実体でも判定します。`glob` はファイル名列挙のみなので対象外です。ディレクトリや glob を渡した `grep` は Copilot と違って制限しません。OMP の grep は既定でディレクトリ検索に使うため、制限するとツールの主用途が使えなくなります。
- Copilot CLI: `scripts/deny-command-hook.ts` が `view`/`grep`/`rg` ツールで、OMP と同じファイル名パターンに当たるパスを拒否します。symlink はリンク先の実体でも判定します。Copilot の grep はディレクトリを `paths` に、対象ファイルを `glob` に渡すことがあります（copilot 1.0.91 で採取）。`[.]e[n]v` や `.{e,x}{n,x}{v,x}.staging` のような glob はどんなファイル名照合もすり抜けるため、grep/rg は `.env` でない通常ファイルを明示した検索だけを通します。ディレクトリ、存在しないパス、パス指定なしの検索は、glob に関係なく拒否します。bash の `grep`/`rg` も同じ抜け道になるため、Copilot 専用の `copilot-shell-search` ルールが許可リスト方式で拒否します。通すのは、ファイル名だけを出す `-l` 検索と、パイプ途中でパターンだけを受け取るフィルタです。どちらも `-e`/`-f`/`-r`/`-L` や `--` などの許可外フラグ、リダイレクトがあれば拒否します。`env`/`xargs`/`sudo`/`git grep`/絶対パス経由の呼び出しも拒否します。
- 五 CLI 共通: `agents/command-rules.json` の `env-file-read` ルールが `cat`/`head`/`tail`/`less`/`more`/`strings`/`od`/`xxd`/`base64`/`tee` の bash 呼び出しを拒否します（Copilot CLI は Codex 向けのルールを使います）。シェルが展開する glob の引数（`.env*`、`.e?v`）も、OMP の `deny-env-reads.ts` と同じく `.env`・`.env.local`・`x.env` のどれかに当たれば拒否します。Codex には Claude Code のような native Read ツールがなく shell 経由の読み取りしか手段がないため、この bash ルールが Codex にとって唯一の防御層です。

`agents/command-rules.json` の `env-file-read` は検索パターン引数との誤検知を避けるため直接の読み取りコマンドだけを対象にし、`grep`/`rg`/`awk`/`sed`/`git grep` と `$HOME` 資格情報ディレクトリおよび symlink 経由の読み取りは `scripts/deny-command-hook.ts`（OMP は `omp/extensions/deny-commands.ts` から共有）がフラグと対象パスを分離して全ホストで拒否します。
これは shell 呼び出しの文字列照合とパス解決による防御であり、`docs/omp.md` の他ルールと同じくガイダンスです。
Python/Node の一行スクリプトがファイルを直接開く、絶対パス経由で呼ぶなど、意図的な迂回までは防げません。

### 強制 push や `gh pr ready` で確認が出る、または拒否される

履歴やリモートを壊す操作の扱いは CLI ごとに異なります。

- OMP: `omp/config.yml` の `bash.patterns` が、承認モードに関係なく次のように扱います。`gh pr ready` と `pr-push.sh --ready`、`git clean -f`、`docker volume rm`/`prune`、`docker system prune` は `approval: prompt` です。`gh pr merge`・`gh pr close`・ブランチ削除（`git branch -d`/`-D`/`--delete`、`git push --delete`）、強制 push、`git reset --hard`、`gh repo delete`、`gh api` の DELETE は利用者の判断で確認なしに通します。merge・close・ブランチ削除は 2026-11-29 まで `deny` でしたが、もともと確認のなかった Claude Code に揃えました。パターンは `env -u X gh …` の `env` を外して照合しないため、`gh` のルールには `env * gh …` の対になる行を置いています。UI のないサブエージェントや `omp -p` では prompt も拒否になります。`bash` ツールだけが対象で、`eval` から起動したシェルには効きません。IDE の MCP ターミナル（`mcp__idea_execute_terminal_command`）と Backlog MCP の書き込み系ツール（`mcp__backlog_add_*`・`update_*`・`delete_*` など）は `tools.approval` で毎回確認にしています。`tools.restrictedFolders` の `~/.ssh`・`~/.aws`・`~/.gnupg`・`~/.config/gh`・`~/.config/gcloud`・`~/.config/op`・`~/.config/sonar-quality-gate` は、中での読み書きとコマンドがすべて確認になります。
- Claude Code: `claude/settings.json` の `permissions.ask` が、`gh pr ready`、`git reset --hard`、`git clean -f`、`gh api` の DELETE、`docker volume rm`/`prune`、`git checkout -- <path>`・`git checkout -f`・`git checkout .`、`git worktree remove --force`、`gh repo edit`/`rename`/`archive` を確認にします。ask は allow より優先され、auto モードでも確認が出ます（`claude -p` では拒否）。ただし Claude Code 2.1.321 以降、mod 自身のツール呼び出し（`$.tool.call`・`$.mcp.call`）は ask でも確認が出ず、効くのは deny だけです。このため `gh repo delete` と強制 push（`--force`・`-f`・`+refspec`）は `permissions.deny` に置いて常に拒否し、必要なときは人が手動で実行します。Grok は `~/.claude/settings.json` の permissions を読むので、この ask は Grok にも効きます。

どちらもコマンド文字列の照合なので、`sh -c` や絶対パス経由の呼び出しまでは止めません。

### 代替ツールのルールを追加する

五 CLI 共通のルール表は `agents/command-rules.json` です。
Claude Code、Codex、Antigravity CLI は `scripts/deny-command-hook.ts`、OMP は `omp/extensions/deny-commands.ts` を通じて、同じ `scripts/command-policy.ts` の判定を使います。
Copilot CLI も `scripts/link` が `~/.copilot/hooks/dotfiles.json` に置く preToolUse フックから同じスクリプトを呼び、Codex 向けのルールと文面に加えて、`copilot` client 専用のルールを使います。
Claude Code・Codex・Copilot CLI・Antigravity CLI のフック実行には、`scripts/nix-setup` で導入する Bun が必要です。

規則ごとの適用する CLI と、拒否時に示す代替手段は次で一覧できます。

```bash
jq -r '.rules[] | [.id, (.clients | join(",")), (.reason // (.reasons | to_entries[0].value))] | @tsv' \
  ~/dotfiles/agents/command-rules.json
```

**PR 本文と検証証拠**

[github-pr-create](../agents/skills/github-pr-create/SKILL.md) はプロジェクトの `verify-*` を優先し、実際に確認した結果から本文を書きます。リポジトリの様式を保ち、不足する観点だけを[標準テンプレート](../agents/skills/github-pr-create/references/template.md)から補います。テンプレートがなければ標準を使います。冒頭で影響、検証結果、未確認事項、対象コミットとマージ判断を伝え、再現手順や証拠は折りたたみます。

投稿せずに検査するには、対象リポジトリで次を実行します。

```sh
bun ~/dotfiles/scripts/pr-template-check.ts 本文.md
```

同じ検査をコマンドフックが `gh pr create`、`gh pr new`、本文を変更する `gh pr edit` に適用します。本文は `--body-file` で通常ファイルを渡すか、`--body` で直接指定します。`--fill` だけの作成、標準入力、変数参照など、投稿前に本文を確認できない指定は拒否します。

フックは作業ディレクトリから最寄りの `.git` を探し、ルート、`.github/`、`docs/` の単一の `pull_request_template.md`（大文字名も可）と共通の観点を照合します。見出し直後の `<!-- pr-template:optional -->` はリポジトリ固有の節を任意にします。独自の見出しには `## 動作確認 <!-- pr:verification evidence -->` のように対応する観点を記せます。

検査対象は見出し、空欄、代表的な未記入表現です。証拠の妥当性や最新の CI・承認・競合は Skill と独立レビューで確認します。追加 push 後は再判定します。別リポジトリを `-R` で指定した場合のリモートの様式や、GitHub の画面から直接投稿する本文は自動で検査できません。

同じ経路で `scripts/slack-notice.ts` が Slack MCP の投稿系ツール（send / schedule / update。下書きは対象外）を検査し、本文が `[自動投稿です。玉堀の秘書システムによるものです。]` で終わらなければ拒否します。

`deny-command-hook.ts` を呼ぶ PreToolUse フックには `onFailure: "block"` を付けています。Claude Code（`claude/settings.json`、2.1.295 以降）と Codex（`codex/hooks.json`、0.173.0 以降）の両方で Bash と Slack MCP の 2 つです。
フックの起動に失敗したとき、0 と 2 以外の終了コードで終わったとき、時間切れになったときも、対象の操作を拒否します（[Claude Code の公式の説明](https://code.claude.com/docs/en/hooks#block-the-action-when-a-hook-fails)、[Codex #62831](https://github.com/openai/codex/pull/62831)）。
フックの故障で拒否されたら、エラーの表示を見て、Bun（`~/.bun/bin/bun`。`scripts/nix-setup` で導入）、`~/dotfiles/scripts/deny-command-hook.ts` のパス、そこから読み込むファイルを直します。
フックを無効にすると判定なしで操作が実行されるので、無効にして回避しないでください。

uv、ax、update-tools への誘導は、代替コマンドが実行可能な場合だけ発動します。
専用の閲覧・検索ツールの有無は、適用する CLI で区別します。
ルールに `requireEnv` を書くと、指定した環境変数がすべてその値のときだけ適用します。Herdr 前提のルールはこれで Herdr の外では発動しません。
`curl` は用途を誤判定しないよう、URL 一つと `-f` / `-s` / `-S` / `-L` などによる単純な取得に絞ります。
認証付きリクエスト、更新系 API、ファイル保存、`sh`・`tar`・`jq` などへのパイプ、診断、クエリ付き URL などは許可します。
既存スクリプト内のコマンドまでは検査せず、拒否したコマンドを自動で書き換えたり実行したりもしません。
新しいツールを入れただけではルールは増えません。代替できる用途を確認してから登録します。

追加するときは既存の `rules` 要素にならい、`id`、対象の `clients`、代替手段の `replacement`、拒否理由を設定します。理由文が全 CLI で同じなら `reason` に一つだけ書き、CLI ごとにツール名を変える必要があるときだけ `reasons` に CLI 別の文を書きます（`reasons` が優先されます）。
通常は `matcher: "command"` を使い、`commands` にコマンド名（`executables`）と必要ならサブコマンド（`subcommand`）を指定します。対象語が実行ファイル直後に来ない場合（`grep pattern file` のファイル名など）は、直後の一語だけを見る `nextArgPattern` ではなく、実行ファイル以降の全語を見る `anyArgPattern` を使います。特定の引数が無いときだけ拒否するなら `noArgPattern` を使います。
実行可能な代替コマンドは `replacement.type: "command"` と `value`、専用ツールは `type: "native-tool"` で指定します。
条件を満たす最初のルールで拒否するため、理由文には次に使うツールと呼び出し方を明記してください。
単純なコマンド置換は JSON の追加だけで済みますが、`curl` のような用途判定を増やす場合は判定コードの変更も必要です。

変更後は拒否・許可の境界を個別テストで検証します。

```bash
bun test ./scripts/command-policy.test.ts
scripts/link
```

品質ゲート向けの全件カバレッジ計測手順は [docs/sonarqube.md](sonarqube.md) の
「このdotfilesでは、先にBunのカバレッジを生成する」節にまとめています。

OMP は新しいプロセスで起動し直してください。
Claude Code も新しいセッションで確認し、Codex は `/hooks` で変更済み定義を trust してから使います。

### コマンドの仕様を忘れた

シェルでは次を使います。

```bash
omp --help
omp config --help
omp models --help
omp plugin --help
omp-learning-review --help
omp-review --help
```

セッション内では `/help` と `/hotkeys` を使います。

## 更新箇所の早見表

| 変更したいもの | 編集する場所 |
| --- | --- |
| 起動関数 `omp`、`omp-repo`、`omp-build` | `dotfiles/.zshrc` |
| モデル、memory、retry、autolearn | `omp/config.yml` |
| language server の検出条件 | `omp/lsp.json` |
| debug adapter の差し替え | `omp/dap.json` |
| OMP にだけ追加する常設指示 | `omp/APPEND_SYSTEM.md` |
| OMP extension | `omp/extensions/` |
| Claude / Codex のセッション索引 | `scripts/session-index-hook`、`claude/settings.json`、`codex/hooks.json` |
| 行動で必要になる Skill の案内 | `omp/extensions/skill-trigger-hint.ts` |
| 完了条件のゲート（`docs/done-contract.md`） | `omp/extensions/done-gate.ts` |
| 五 CLI の代替ツール誘導ルール | `agents/command-rules.json` |
| plugin と version | `omp/plugins.txt`、`scripts/omp-plugins` |
| authored skill | `agents/skills/<name>/SKILL.md` |
| 学習レビューの起動方法 | `scripts/omp-learning-review` |
| 学習レビューの週次通知 | `scripts/omp-learning-weekly` と `launchd/com.tyamahori.omp-learning-weekly.plist` |
| 利用効率レビューの起動方法 | `scripts/omp-review` |
| 引き継ぎの確認シナリオ | `scripts/omp-handoff-scenario.ts` と `omp/tests/fixtures/handoff-continuation/` |
| symlink と初期配置 | `scripts/link` |

このガイドと実装が食い違う場合は、上表の実装を正とし、この文書も同じ変更で更新してください。
