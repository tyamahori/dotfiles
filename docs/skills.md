# dotfiles のスキル早見表

dotfiles で導入するスキルを、このリポジトリで OMP を起動した場合の選び方で分類しました。最初に次の3点を押さえたら、あとは目的の表だけ見てください。

1. **自動**なら、「この不具合を直して」のように、やりたいことを伝えるだけです。毎回必ず実行するという意味ではありません。
2. **依頼**なら、「設計の穴を突いて」のように、その作業やモードを言葉で指定します。スキル名は不要です。
3. **手動**なら、`/skill:名前` に対象を添えます。[手動専用](#手動専用)に入力例があります。自動・依頼のスキルも名前で選べます。

| 探したいもの | 参照先 |
| --- | --- |
| 普段の作業で使うもの | [設計と実装](#設計と実装)・[検証とレビュー](#検証とレビュー)・[調査と執筆](#調査と執筆)・[画面と資料](#画面と資料) |
| こちらから頼む作業 | [相談と振り返り](#相談と振り返り)・[エージェントの運用](#エージェントの運用) |
| 名前で呼ぶもの | [手動専用](#手動専用)・[マーケティング](#マーケティング)・[Strix](#strix) |
| 一覧と手元の表示が違うとき | [CLI ごとの違い](#cli-ごとの違い)・[導入元と確認方法](#導入元と確認方法)・[導入宣言外のスキル](#導入宣言外のスキル) |

## 新しく追加したスキル

| スキル | 選び方 | 配布元の説明 |
| --- | --- | --- |
| `mole` | 自動候補 | Drive the Mole CLI \(\`mo\`\) on macOS or Windows: find what uses disk space, preview and run cleanup, uninstall apps, and read system health and cleanup history. Use before running any \`mo\` command. Not for editing Mole source code. |
<!-- skill-catalog -->

## 設計と実装

名前にリンクがあるものは [agents/skills](../agents/skills/) に手順を収録しています。外部スキルの配布元は [scripts/agent-tools](../scripts/agent-tools) で確認できます。

| スキル | 選び方 | いつ何をするか |
| --- | --- | --- |
| `ponytail` | 常時 | 要件を満たす最小の変更にする。毎ターン適用するのは基本方針だけで、レビューや監査は別途依頼する。[既定は full](ponytail.md) |
| [skill-router](../agents/skills/skill-router/SKILL.md) | 自動 | 複数の専門分野にまたがる複雑な依頼で、目的に合うスキルと使う順番を決める。通常のバグ修正とテストには使わない |
| [task-briefing](../agents/skills/task-briefing/SKILL.md) | 自動 | 依頼が曖昧なとき、背景やゴール、対象外の作業、成果物を一緒に決める |
| `sureforge` | 依頼 | 「Use SureForge for this task」。複雑な作業で計画と検証方法を決め、独立レビューと証拠をそろえる。OMP の自動選択候補だが、[このリポジトリの運用](omp.md#設定を変更する)では依頼時のみ |
| [software-design](../agents/skills/software-design/SKILL.md) | 自動 | バグ修正や設計変更の前に、責務の境界、データの制約、エラー処理を確認する |
| [diagnosing-bugs](../agents/skills/diagnosing-bugs/SKILL.md) | 自動 | 不具合の原因を切り分ける。性能改善では測定結果から変更を残すか決める |
| [test-design](../agents/skills/test-design/SKILL.md) | 自動 | 実装や委譲の前に、変更で何が壊れうるかを考え、検証方法と自動化する範囲を決める |
| [structural-edit](../agents/skills/structural-edit/SKILL.md) | 自動 | テキスト置換で誤って書き換えそうなコードを構文単位で編集する |
| [efficient-python](../agents/skills/efficient-python/SKILL.md) | 自動 | Python を書く・動かす前に、`uv` の実行方法や依存の扱いを決める |
| [efficient-ts-js](../agents/skills/efficient-ts-js/SKILL.md) | 自動 | JS・TS のスクリプトや Eval セルに使うランタイムと標準 API を選ぶ |
| `blood` | 自動 | [Blood に付属するスキル](../README.md#blood)で、`.blood` ファイルの書き方やテストの実行方法を調べる |
| [blood-tools](../agents/skills/blood-tools/SKILL.md) | 自動 | Mac で検索や集計に使う Blood と Unix のコマンドを選ぶ。Apple Silicon で小さな JSON と CSV を一度だけ結合するときは Nushell を使う |
| [orbstack-dev](../agents/skills/orbstack-dev/SKILL.md) | 自動 | Docker、Compose、OrbStack の VM やコンテナ固有の問題を扱う |
| `portless` | 自動 | ローカル開発サーバーをポート番号の代わりに `.localhost` の名前で開く |
| `oauth` | 自動 | Portless を使う開発環境で OAuth のコールバック URL を設定・修正する |
| `typesafe-ai` | 自動 | Jev などを使って、文章や画像の判定を型と確率つきで受け取る |

## 検証とレビュー

| スキル | 選び方 | いつ何をするか |
| --- | --- | --- |
| [browser-verify](../agents/skills/browser-verify/SKILL.md) | 自動 | ブラウザの操作方法を選び、検証した手順と結果を動画とともに残す |
| `playwright-cli` | 自動 | Playwright でページ操作を自動化し、Web の振る舞いを検証する |
| [create-verification-skill](../agents/skills/create-verification-skill/SKILL.md) | 自動 | アプリを実際に動かす検証手順がないとき、プロジェクト専用のスキルにまとめる |
| [spec-hunting](../agents/skills/spec-hunting/SKILL.md) | 自動 | 要件定義やタスク分割の段階で、仕様の矛盾や考慮漏れを具体例で示し、受け入れ条件を提案する |
| [bug-hunting](../agents/skills/bug-hunting/SKILL.md) | 依頼 | 「予約処理の潜在バグを探して」。業務ルールを破る操作を探し、実装で再現した不具合と未確認の候補を分ける |
| [verified-review](../agents/skills/verified-review/SKILL.md) | 自動 | 差分や PR のレビューで、仕様と実行結果を照合して指摘を絞る |
| `ponytail-review` | 自動 | 変更の正しさ、過剰な実装、テストの不足をレビューする |
| `security-audit` | 自動 | 認証や外部入力を扱う変更などで安全性を確認する。全面監査は依頼時のみ |
| [copilot-preflight](../agents/skills/copilot-preflight/SKILL.md) | 自動 | Copilot にレビューを頼む前に、繰り返し指摘される問題を確認する |
| [github-pr-create](../agents/skills/github-pr-create/SKILL.md) | 自動 | PR を作る、本文を更新する、マージできるか判断する |
| [github-pr-review](../agents/skills/github-pr-review/SKILL.md) | 自動 | GitHub にレビューを投稿するとき、対象の版と既存スレッドを確認する |
| [github-pr-respond](../agents/skills/github-pr-respond/SKILL.md) | 自動 | 自分の PR の CI やコメントを追い、承認後に修正・返信する |
| `hunk-review` | 自動 | Hunk のレビュー中に差分を移動し、行や文字範囲にコメントを付ける |
| `plannotator` | 依頼 | 「Plannotator で計画を見たい」。ブラウザで計画や差分を確認し、注釈を返す |

## 調査と執筆

| スキル | 選び方 | いつ何をするか |
| --- | --- | --- |
| [opensrc](../agents/skills/opensrc/SKILL.md) | 自動 | 公開ライブラリの内部動作や互換性を、使用中のバージョンのソースで確かめる |
| [context7](../agents/skills/context7/SKILL.md) | 依頼 | 「Context7 で調べて」。公開ライブラリの使い方をバージョン別に検索する |
| `imozuru` | 自動 | 未知の分野を深く調べるとき、著者や引用をたどって原文を保存する。[精読する範囲の選び方](../agents/skills/skill-router/references/source-reading.md) |
| `imogui` | 自動 | `imozuru` が集めた原文や手元の一次資料を照らし合わせ、判断の根拠や複数のテーマに共通する原理をまとめる。[精読する範囲の選び方](../agents/skills/skill-router/references/source-reading.md) |
| [docs-drift](../agents/skills/docs-drift/SKILL.md) | 依頼 | 「設定と文書のずれを調べて」。実装や指示と突き合わせ、編集せずに報告する |
| [natural-japanese](../agents/skills/natural-japanese/SKILL.md) | 自動 | 日本語の議事録、メール、ガイド、PR 本文などを書く・直す。通常のチャットは対象外 |
| [japanese-tech-writing](../agents/skills/japanese-tech-writing/SKILL.md) | 自動 | 技術記事や書籍の章で、段落の組み立てと論拠を整える |
| [cognitive-rhythm-writing](../agents/skills/cognitive-rhythm-writing/SKILL.md) | 自動 | 通して読む記事や解説で、読者が考える箇所と読み進める箇所に緩急をつける |
| [tyamahori-style](../agents/skills/tyamahori-style/SKILL.md) | 依頼 | 「ぼくの文体で」。本人名義の投稿や記事を媒体に合わせて書く |
| [humanizer](../agents/skills/humanizer/SKILL.md) | 自動 | 英文の大げさな表現や定型句を、書き手の意図を保って直す |

## 画面と資料

| スキル | 選び方 | いつ何をするか |
| --- | --- | --- |
| `frontend-design` | 自動 | 新しい画面や手書き HTML の配色・書体・レイアウトを決める |
| `unslop` | 自動 | 既存アプリやランディングページの画一的な見た目を直す |
| [nondesigner-design](../agents/skills/nondesigner-design/SKILL.md) | 自動 | 資料やスライドを仕上げる前に、配置や情報のまとまりを点検する |
| [ja-html-typography](../agents/skills/ja-html-typography/SKILL.md) | 自動 | 日本語の HTML で数値と単位の分断や表の崩れを防ぐ |
| `archify` | 自動 | 構成や処理の流れを、単独で開ける図や HTML にする。Markdown 内の図は Mermaid |
| [claude-artifacts-ops](../agents/skills/claude-artifacts-ops/SKILL.md) | 依頼 | 「Claude Artifact にして」。OMP から Herdr 上の Claude Code に作成・取得を依頼する |

画面案を並べる場合は [手動専用の prototype](#手動専用) を使います。複数のスキルを併用するときは[デザインの使い分け](design-skills.md)を参照してください。

## 相談と振り返り

この表はすべて **依頼** です。スキル名を覚えなくても、右の例のように頼めます。
`grill-me` と `panel` は独立したスキルではありません。名前で指定するなら `/skill:task-briefing grill-me`（用語集と ADR 付きなら `grill-with-docs`）か `/skill:omp-herdr-collab review-mode panel` を使います。

| スキル | 頼み方と結果 |
| --- | --- |
| [task-briefing の grill-me](../agents/skills/task-briefing/references/grill-me.md) | 「設計の穴を突いて」。未決定の前提を順に質問する。「grill-with-docs」なら用語集と、条件を満たす決定の ADR も残す |
| [omp-herdr-collab の panel](../agents/skills/omp-herdr-collab/references/panel.md) | 「review-mode panel で」。Herdr で二人が独立してレビューし、指摘を照合する。指定がなければ一人でレビューする |
| [isolated-autoresearch](../agents/skills/isolated-autoresearch/SKILL.md) | 「AutoResearch で処理時間を改善したい」。専用の作業場所で時間と回数を限って実験する |
| [omp-reflect](../agents/skills/omp-reflect/SKILL.md) | 「振り返って」。直前のやり取りから判断やツールの使い方、見落としを点検する |
| [omp-learning-loop](../agents/skills/omp-learning-loop/SKILL.md) | 「OMP の学習をレビューして」。記憶や自動生成したスキルを確認し、承認後に整理する |
| [agent-usage-review](../agents/skills/agent-usage-review/SKILL.md) | 「トークン利用量をチェックして」。各 CLI の週次利用量と無駄を調べる |
| [codex-insights](../agents/skills/codex-insights/SKILL.md) | 「Codex の利用傾向を HTML にして」。履歴から作業分野や改善点をまとめる |
| [model-migration-review](../agents/skills/model-migration-review/SKILL.md) | 「モデル移行レビュー」。新モデルの公式資料と指示文やスキルを照合する |
| [agent-regression](../agents/skills/agent-regression/SKILL.md) | 「モデル変更前後を同じ課題で比べて」。固定した5課題で OMP の振る舞いを比べる |
| `ponytail-audit` | 「リポジトリ全体を監査して」。不具合や不要な実装を優先順に報告する |
| `ponytail-debt` | 「ショートカットの一覧を出して」。コード中に記録した技術的負債をまとめる |
| `ponytail-gain` | 「ponytail の効果を見せて」。ベンチマークで測った削減量を表示する |
| `ponytail-help` | 「ponytail の使い方は？」。モードとコマンドを表示する |

## エージェントの運用

| スキル | 選び方 | いつ何をするか |
| --- | --- | --- |
| [omp-herdr-collab](../agents/skills/omp-herdr-collab/SKILL.md) | 自動 | 別のモデルに意見を求めたり、Herdr で他の CLI に作業を渡したりする |
| [show-me-your-work](../agents/skills/show-me-your-work/SKILL.md) | 自動 | 長時間の作業を任せたとき、判断の記録を残して終了時に照合する |
| `herdr` | 依頼 | 「Herdr で別のペインを開いて」。Herdr を指定したときに端末を操作する |
| `find-skills` | 自動 | 「これに使えるスキルはある？」と聞くと、導入候補を探す |
| `sentry-cli` | 自動 | [macOS で導入](../README.md#sentry-cli-macos)すると Sentry のエラーやイベントを調べられる。[公式の依頼例](https://cli.sentry.dev/agentic-usage/#how-it-works) |
| `gwscli` | 自動 | [Google Workspace CLI](https://developers.google.com/workspace/guides/workspace-cli?hl=ja) の認証手順や、コマンドを実行する前の確認事項を調べる |

## 手動専用

次のスキルは配布元が `disable-model-invocation: true` を指定しています。OMP では表の名前の前に `/skill:` を付けます。プラグインの版によって付属するスキルは変わります。

| スキル | 使い道 |
| --- | --- |
| `prototype` | 同じ UI の異なる案を作って切り替えながら比べる。例：`/skill:prototype 検索結果をカードと表で比べたい` |
| `plannotator-review` | 作業中の差分や PR をレビュー画面で開く |
| `plannotator-annotate` | ファイルやページに注釈を付ける |
| `plannotator-last` | 直前の回答に注釈を付けて修正を依頼する |
| `plannotator-inbox` | 確認待ちの質問やレビューを一覧で開く |
| `diagram` | Plannotator 用の `.diagram.json` を編集し、SVG にする |
| `ponytail-task-to-pr` | 実装から PR 作成、レビュー対応までを扱う。push や投稿の承認は別途必要 |

## マーケティング

[marketingskills](https://github.com/coreyhaines31/marketingskills) は一括導入です。OMP では「自動」と書いたものを除き、以下はすべて共通設定（`omp/config.yml`）で **手動** です（特定リポジトリで自動候補に戻す場合はそのリポジトリの `.omp/config.yml` に `skills: { manualSkills: [] }` を置きます）。

| 調査と計画 | 使い道 |
| --- | --- |
| `ab-testing` | **自動**。実験を設計し、結果を判定する |
| `product-marketing` | 顧客像や製品の位置づけをほかの施策でも使える形にまとめる |
| `customer-research` | 顧客インタビューやレビューを分析する |
| `competitor-profiling` | 競合の価格や機能を調査日つきで記録する |
| `marketing-plan` | 市場投入や集客の計画を立てる |
| `marketing-ideas` | 製品に合う販促案を出す |
| `marketing-council` | 複数の専門家の視点で施策を検討する |
| `marketing-psychology` | 購入を決める心理から訴求を考える |
| `marketing-loops` | 繰り返し行う施策をエージェントに任せる手順を設計する |
| `analytics` | 計測イベントや指標の定義を点検する |
| `attribution` | どの集客経路が売上に寄与したかを調べる |

| サイトと検索 | 使い道 |
| --- | --- |
| `site-architecture` | ページ構成とナビゲーションを設計する |
| `seo-audit` | 検索順位や流入が落ちた原因を調べる。例：`/skill:seo-audit 検索流入が減った理由を調べて` |
| `programmatic-seo` | データとテンプレートから多数の検索向けページを設計する |
| `ai-seo` | AI の回答に引用・推薦されるための改善点を探す |
| `schema` | JSON-LD などの構造化データを検証する |
| `aso` | アプリストアの掲載内容を改善する |
| `competitors` | 競合比較や代替製品の紹介ページを作る |
| `content-strategy` | 書くテーマと優先順位を決める |
| `copywriting` | 製品ページや料金ページの文案を作る |
| `copy-editing` | 既存の文案を推敲する |
| `image` | 販促画像を作る・編集する |
| `video` | 動画の制作方法を選んで作る |

| 集客と告知 | 使い道 |
| --- | --- |
| `launch` | 製品や新機能の公開を計画する |
| `ads` | 有料広告の配信と予算を計画する |
| `ad-creative` | 広告の切り口や文案を作って比べる |
| `social` | SNS の投稿を企画する |
| `community-marketing` | オンラインコミュニティを育てる |
| `co-marketing` | 他社との共同キャンペーンを企画する |
| `influencer-marketing` | クリエイターとの提携を検討する |
| `events` | イベントの開催・協賛・登壇を計画する |
| `public-relations` | 報道機関への提案や取材対応を準備する |
| `directory-submissions` | 製品を掲載するディレクトリを選ぶ |
| `referrals` | 紹介やアフィリエイトの仕組みを作る |
| `free-tools` | 集客に使う無料ツールを企画する |
| `lead-magnets` | 連絡先の登録と引き換えに提供する資料などを考える |

| 登録から継続利用まで | 使い道 |
| --- | --- |
| `cro` | ページやフォームで申し込みを妨げる要因を探す |
| `popups` | ポップアップやバナーの内容と表示条件を見直す |
| `signup` | 登録やトライアル開始の手順を改善する |
| `onboarding` | 初回利用者が製品を使い始めるまでの手順を改善する |
| `pricing` | 価格とプラン構成を決める |
| `offers` | 商品や特典の組み合わせを見直す |
| `paywalls` | アプリ内で有料プランを提案する場面を設計する |
| `churn-prevention` | 解約理由を調べて継続策を考える |
| `emails` | 一連の自動配信メールを設計する |
| `sms` | SMS や WhatsApp の配信を計画する |
| `prospecting` | 営業先の候補を探して絞る |
| `cold-email` | 初めて連絡する企業向けに営業メールを書く |
| `sales-enablement` | 商談や社内提案に使う営業資料を作る |
| `revops` | 見込み客を営業に引き継ぐ条件や業務手順を決める |

## Strix

[Strix](https://github.com/usestrix/strix) のスキルは、OMP の共通設定で **手動** です。通常の変更レビューは[検証とレビュー](#検証とレビュー)を参照してください。スキルの指定だけで外部への検査や課金を許可したことにはなりません。

| スキル | 対象・用途 |
| --- | --- |
| `application-security-testing` | 製品全体のセキュリティ検査計画 |
| `api-security-testing` | API のセキュリティ検査 |
| `web-app-penetration-testing` | Web アプリの検査 |
| `owasp-top-10-testing` | OWASP Top 10 に沿った評価 |
| `penetration-testing-with-strix` | 許可を得た対象の侵入テスト |
| `managed-pentesting-with-strix` | クラウド管理型の検査 |
| `find-security-vulnerabilities-in-code` | ソースコードのセキュリティ点検 |
| `fix-security-vulnerabilities-with-strix` | 検査で判明した問題の修正 |
| `ci-security-scanning-with-strix` | CI へのセキュリティ検査の組み込み |

## CLI ごとの違い

5 ホスト（OMP / Pi / Codex / Claude Code / Antigravity）は `~/.agents/skills` を共通のプールとして使います。無効化・手動パック・特定ホスト専用スキルの分類は [agents/skill-policy.json](../agents/skill-policy.json) を正本にし、`scripts/skill-policy.test.ts` で各ホスト設定との同期を検証します。

| 設定 | 何が変わるか |
| --- | --- |
| [OMP 共通](../omp/config.yml) | `manualSkills` は名前指定（`/skill:名前`）を残したままモデルの自動候補から外し、`ignoredSkills` は読み込み自体を対象外にします。`claude/plannotator` のように配布元を指定した行はそのコピーだけを除外します |
| [dotfiles の OMP](../.omp/config.yml) | このリポジトリ専用の要約・学習メモリ上限（`memories.summaryInjectionTokenLimit`）を設定します |
| [Claude Code](../claude/settings.json) | `name-only` は名前だけをモデルに見せます。マーケティング全体、Strix、下記の API・MCP 用が対象です。OMP・Codex 専用スキルは `scripts/link` が `~/.claude/skills` への配置から外します |
| [Codex](../scripts/link) | `/skills` で一覧を開き、`$名前` で指定します。`scripts/link` が `agents/skill-policy.json` の無効・廃止・手動パック・OMP 専用スキルと重複パスを `~/.codex/config.toml` で無効化します |
| [Antigravity (agy)](../antigravity/skills.json) | `exclude` で無効・廃止済み・手動パック・OMP/Codex 専用スキルを候補から外します（`name-only` 相当はなく完全非表示）。組み込みの `/grill-me` と区別して、`task-briefing` には「設計の穴を突いて」「grillして」と頼みます |
| Pi | `~/.agents/skills` を直接読み込み、`SKILL.md` の `disable-model-invocation: true` のみ非表示にします。`pi-review` は `--no-skills` でスキルなしで起動します |

次のスキルは OMP 共通設定で除外するか、Claude Code のプラグインとして導入します。表の「自動」は Claude Code での選択候補です。

| スキル | Claude Code | 使い道 |
| --- | --- | --- |
| `claude-api` | 名前のみ | Claude API と SDK の使い方を調べる。OMP では除外、Codex では共通コピーを無効化 |
| `mcp-builder` | 名前のみ | MCP サーバーを作る。OMP では除外、Codex では共通コピーを無効化 |
| `php-project-guide` | 自動 | PHP プロジェクトの構成や開発環境を把握する。OMP では除外 |
| `php-code-review` | 自動 | PhpStorm の検査を使って PHP をレビューする。OMP では除外 |
| `upgrade-php` | 自動 | PHP の更新に伴う非推奨機能や互換性を確認する。OMP では除外 |
| `claude-md-improver` | 自動 | Claude Code のリポジトリ指示を点検・改善する |
| `plan-preview` | 自動 | 計画を提示する前に一時 HTML で確認する |
| `reviewable-design-doc` | 自動 | 要求や設計の選択肢、未決事項をレビュー用の HTML にする |
| `visual-html-renderer` | 自動 | 資料を HTML に変換し、検証・プレビューする |

## 導入元と確認方法

- **何を入れるか**：[scripts/link](../scripts/link) がリポジトリ内のスキルと Herdr・Hunk の付属スキルを配布します。[scripts/agent-tools](../scripts/agent-tools) が外部スキル、マーケティング一式、Playwright、Plannotator を扱います。macOS では Sentry CLI と Google Workspace CLI の付属スキルも更新します。ponytail の導入方法は [CLI 別の手順](ponytail.md)を参照してください。
- **Blood**：Apple Silicon 搭載の Mac では、[scripts/blood-setup](../scripts/blood-setup) がコンパイラと付属スキルを一緒に導入します。
- **何が自動で選ばれるか**：[共有指示](../agents/global-instructions.md)と各 `SKILL.md` の `description` に条件があります。OMP の [skill-trigger-hint](../omp/extensions/skill-trigger-hint.ts) は操作に応じて未読のスキルを案内するだけです。
- **見つからないとき**：新しいセッションで `/skill:` の候補を確認してください。導入先の `~/.agents/skills/<名前>/SKILL.md` と CLI の除外設定も確認します。外部パックの内訳は更新で変わります。OMP が学習で作ったスキルは対象外です。

### スキルの追加・削除・改名

`scripts/link`、`scripts/agent-tools`、`scripts/omp-plugins`、`scripts/update-tools` を実行すると、追加・削除・改名が表に反映されます。早見表だけ更新するには [scripts/skill-catalog](../scripts/skill-catalog) を実行します。

対象は `agents/skills`、`scripts/agent-tools` で配布元を指定した外部スキルと一括導入パック、OMP・Claude Code の設定で指定したプラグインのスキルです。個別に入れたものや、ツールが独自に配置する付属スキルは自動では追記しません。

- **追加**：冒頭の表に `SKILL.md` の説明を原文で載せます。「自動候補」は設定上モデルが選べるという意味です。依頼が必要かどうかは説明で確認してください。用途別の表へ移して説明を書き直しても、次回の更新で上書きしません。
- **削除**：リポジトリ内の `SKILL.md` や外部スキルの導入宣言を削除すると、該当する行が消えます。一括導入パックとプラグインは、手元で内訳を確認できるときに照合します。
- **改名**：同じ配布元で、消えた名前と新しい名前が同じ説明で一対一に対応するときは、表の位置と手書きの説明を残します。説明も変わった場合や候補が複数ある場合は、旧名を削除し、新しい名前で追記します。

末尾の HTML コメントは前回の照合記録です。表を編集するときは残してください。端末ごとの照合結果は Git 管理外の `.agent-msgs/skill-catalog.json` に保存します。別の端末でパックやプラグインの内訳が変わった場合は、手元の内容が早見表と一致するまで、その配布元の更新を保留します。

## 導入宣言外のスキル

`omp render-system -p` の `<skills>` には、ほかのツールが配置したスキルも載ります。次は名前を指定しなくても候補に出る例です。dotfiles のセットアップで必ず入るものには数えていません。

| スキル | 関連ツール | 使い道 |
| --- | --- | --- |
| `context-search` | [jbcontext](new-machine.md#5-jbcontextを入れている場合) | 実装の場所が分からないとき、意味でコードを検索する |
| `rex` | Rex | セッションやタブ、ペインを操作する |
| `terminal-browser` | Terminal Browser | ターミナル内で Web ページを開いて操作する |
| `herdr-gpui-browser` | Sheprd / Herdr | ブラウザタブやプレビュー、ワークスペースを操作する |
| `herdr-automations` | Sheprd / Herdr | 定期実行や手動実行の自動化スクリプトを書く |
| `herdr-mods` | Sheprd / Herdr | サイドバーやステータスバーなどの画面を拡張する |
| `sheprd-review-services` | Sheprd | PR の指摘を表示するレビューサービスを作る |

<!-- skill-catalog-index
ab-testing pack/coreyhaines31/marketingskills:1815982751283015
ad-creative pack/coreyhaines31/marketingskills:a6e46953936288de
ads pack/coreyhaines31/marketingskills:3b0662d32144a523
agent-regression repo:75c1a890f046b603
agent-usage-review repo:b3371caa93a3161d
ai-seo pack/coreyhaines31/marketingskills:2955b0755c3094a7
analytics pack/coreyhaines31/marketingskills:14d9f7ab84cb3713
api-security-testing global/usestrix/strix:7db45ddcf6da5153
application-security-testing global/usestrix/strix:d9dfa262d58bf77a
archify global/tt-a1i/archify:f88449cd0f3ea3d0
aso pack/coreyhaines31/marketingskills:5212b6d4aba84400
attribution pack/coreyhaines31/marketingskills:680dc3d47c0cbe05
blood-tools repo:76d0f4e9f02d9114
browser-verify repo:a95331580b8d4592
bug-hunting repo:d67aa5bd53ae4eb5
churn-prevention pack/coreyhaines31/marketingskills:c18f11aeeb3bec34
ci-security-scanning-with-strix global/usestrix/strix:30a2c6ef6a8ff38e
claude-api global/anthropics/skills:0d341d01284701f7
claude-artifacts-ops repo:9ebd4718669639d1
claude-md-improver plugin/claude-md-management@claude-plugins-official:983b0daec178f0ee
co-marketing pack/coreyhaines31/marketingskills:fdcbca40317173ee
codex-insights repo:5c2545bf67735bb2
cognitive-rhythm-writing repo:47d1c8978ee55844
cold-email pack/coreyhaines31/marketingskills:fb1d5e6c63219fd6
community-marketing pack/coreyhaines31/marketingskills:4aaef2e4da92fdcc
competitor-profiling pack/coreyhaines31/marketingskills:1f4a3bcdabc4eada
competitors pack/coreyhaines31/marketingskills:ef1420d063cbd42c
content-strategy pack/coreyhaines31/marketingskills:065d925ca061dcb2
context7 repo:92395383f66b4eb5
copilot-preflight repo:3d73bc54f53a0f2f
copy-editing pack/coreyhaines31/marketingskills:b2e631b4ebb89058
copywriting pack/coreyhaines31/marketingskills:4574039ef0bb5c94
create-verification-skill repo:f9a15a0f1dd4b90c
cro pack/coreyhaines31/marketingskills:79e41e5d5ae26f06
customer-research pack/coreyhaines31/marketingskills:5aea107b7ac4af98
diagnosing-bugs repo:34f9314218c6a5df
directory-submissions pack/coreyhaines31/marketingskills:e4b30ffc572a70ae
docs-drift repo:24a06f78b1995fdd
efficient-python repo:c30cf9fa29dbf3c5
efficient-ts-js repo:c5fa8d122975f988
emails pack/coreyhaines31/marketingskills:573f6165bcb50513
events pack/coreyhaines31/marketingskills:ed29987b2c18c8ae
find-security-vulnerabilities-in-code global/usestrix/strix:81262ab67b6510d3
find-skills global/vercel-labs/skills:5e594086dd0c69f8
fix-security-vulnerabilities-with-strix global/usestrix/strix:d486432b113335f6
free-tools pack/coreyhaines31/marketingskills:8bd35bf874505654
frontend-design global/anthropics/skills:f6aca329665c9761
github-pr-create repo:c6879bb754cc9a26
github-pr-respond repo:cb977debd83fcbff
github-pr-review repo:7726327a70791b73
humanizer repo:621cb772d655b786
image pack/coreyhaines31/marketingskills:af533836fa80f52b
imogui global/MaryCache/imozuru:5ebf81431cb3cd66
imozuru global/MaryCache/imozuru:1c2e5905f78c0555
influencer-marketing pack/coreyhaines31/marketingskills:96e7de7687ba769d
isolated-autoresearch repo:8601e1fd6f68e2d7
ja-html-typography repo:9b43abb458dd1d5c
japanese-tech-writing repo:adf9688a6f606bba
launch pack/coreyhaines31/marketingskills:c975ca2c6ca3f34d
lead-magnets pack/coreyhaines31/marketingskills:354d0d7fe4341f67
managed-pentesting-with-strix global/usestrix/strix:1ad76dbf322e5d57
marketing-council pack/coreyhaines31/marketingskills:6568a3938b7e2227
marketing-ideas pack/coreyhaines31/marketingskills:ba1063cc78774c54
marketing-loops pack/coreyhaines31/marketingskills:317ee29e49ae6409
marketing-plan pack/coreyhaines31/marketingskills:7ca189e2df14f776
marketing-psychology pack/coreyhaines31/marketingskills:b3ad4d96190a0c43
mcp-builder global/anthropics/skills:aedc394b83ca8b27
model-migration-review repo:cb5f2db43c29fa9c
mole global/tw93/Mole:418f084a8c519210
natural-japanese repo:6edbf5816c522fce
nondesigner-design repo:e45baf520dd077f4
oauth global/vercel-labs/portless:b1fd7e3f4383e7d9
offers pack/coreyhaines31/marketingskills:45c4a0133a4116e8
omp-herdr-collab repo:8c29fce46dbf586d
omp-learning-loop repo:e60803acd240c933
omp-reflect repo:2a11fbd3c6a83d56
onboarding pack/coreyhaines31/marketingskills:b109abac325dcf82
opensrc repo:89a8682fbcab467c
orbstack-dev repo:430fd8efd50c7fb2
owasp-top-10-testing global/usestrix/strix:f89626b4a3d187d6
paywalls pack/coreyhaines31/marketingskills:62d9d05e028c26b9
penetration-testing-with-strix global/usestrix/strix:5c88190f73a05b50
php-code-review plugin/phpstorm-plugin@phpstorm-marketplace:ccb74d96a884d2a7
php-project-guide plugin/phpstorm-plugin@phpstorm-marketplace:76d2d59f87ecdf8a
plan-preview plugin/reviewable-html-workbench@reviewable-html-workbench-local:16573c21cbba0d29
ponytail plugin/ponytail@ponytail:793a7e764a5e1e39
ponytail-audit plugin/ponytail@ponytail:8f77ee4a693d97da
ponytail-debt plugin/ponytail@ponytail:60077e8cd3634e04
ponytail-gain plugin/ponytail@ponytail:ea9da5b5e4d1d30c
ponytail-help plugin/ponytail@ponytail:eb61b1dfe5dc3fea
ponytail-review plugin/ponytail@ponytail:0cfc3691a350f438
ponytail-task-to-pr plugin/ponytail@ponytail:b2463d70885db4a8
popups pack/coreyhaines31/marketingskills:55934f1a65e52eaf
portless global/vercel-labs/portless:725c462a7c4180ba
pricing pack/coreyhaines31/marketingskills:2032ed29a5499a19
product-marketing pack/coreyhaines31/marketingskills:b1fcc587de27d4ca
programmatic-seo pack/coreyhaines31/marketingskills:05e422e30d1e189b
prospecting pack/coreyhaines31/marketingskills:7a58bdcab9d65fa0
prototype global/emilkowalski/skills:7a88e89f520ac6f4
public-relations pack/coreyhaines31/marketingskills:7f1581a74152beef
referrals pack/coreyhaines31/marketingskills:31f81c1cf76e55a2
reviewable-design-doc plugin/reviewable-html-workbench@reviewable-html-workbench-local:ef081c78907fea7b
revops pack/coreyhaines31/marketingskills:96cbb888b741e25e
sales-enablement pack/coreyhaines31/marketingskills:9c5a64e4f7e23596
schema pack/coreyhaines31/marketingskills:2d7dca3bcc1bfc9c
security-audit global/cloudflare/security-audit-skill:28865efaaaea7d56
seo-audit pack/coreyhaines31/marketingskills:bc26aa95b7dfcfe5
show-me-your-work repo:7e6ed650815658b8
signup pack/coreyhaines31/marketingskills:0e03fcc8c2699da1
site-architecture pack/coreyhaines31/marketingskills:140885bddc1460d7
skill-router repo:a4a098f9a8a5faa4
sms pack/coreyhaines31/marketingskills:c4fcd6f1f9f174b2
social pack/coreyhaines31/marketingskills:65bed1c80735ec12
software-design repo:56ea2fbc55702cdf
spec-hunting repo:3a067d232a579a74
structural-edit repo:a15ee14adc9831db
sureforge global/Da7-Tech/SureForge:4058cc771db64088
task-briefing repo:d6f9537920f6e02c
test-design repo:7e568d3aff99c9d5
tyamahori-style repo:dbddf134fb383067
typesafe-ai global/typesafe-ai/skills:1d8c9d6e76e3579d
unslop global/heydamir/unslop:4c78f95195d2e59f
upgrade-php plugin/phpstorm-plugin@phpstorm-marketplace:9ecf559bb6ee86b6
verified-review repo:0ada7ba8113c9a9a
video pack/coreyhaines31/marketingskills:c883fb973ee6fb0d
visual-html-renderer plugin/reviewable-html-workbench@reviewable-html-workbench-local:3ea7268e58568e71
web-app-penetration-testing global/usestrix/strix:c0c2173a8b39f853
-->
