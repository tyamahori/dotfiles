# デザイン系 skill の使い分け

1. 下の表で依頼に合う skill を選び、構成を決める前に読みます。
2. まず `PRODUCT.md`、`DESIGN.md` があれば読み、既存の部品と[画面全体の基準](#画面全体で使う基準を一つに絞る)を確認します。部分修正では構成を保ち、新規制作と全面改修では[題材から構成を決めます](#題材から構成を決める)。
3. 仕上げに[実物を確認します](#仕上がりの確認)。Web の見た目を変えたら、[Impeccable の検査](#impeccable-で-web-を検査する)も実行します。

図表の作成と共有は [`diagram-workflow.md`](diagram-workflow.md)、設定や更新は末尾の「導入と更新」を参照してください。

## どの依頼にどれを使うか

| 依頼 | 使う skill | 補足 |
| --- | --- | --- |
| 新しい画面・ページ・手書き HTML を作る | `frontend-design` | 配色・書体・レイアウトの初期案を決める |
| 既存のアプリ画面・ダッシュボード・ランディングページが AI っぽいので手直しする | `unslop` | 機能・内容・節の順は変えず、余白、色、アイコン、文言、書体、レイアウト、細部、画像、動きの順に直す |
| スライドを作る、直す（HTML も PPTX も） | `nondesigner-design` の `references/slides.md` | 骨格を決める前に読む。文章は `natural-japanese` の `slide.md` で筋を確かめる |
| 読ませる資料（Artifact、報告書、一枚もの）を仕上げる、配置を直す、AI っぽさを直す | `nondesigner-design` | 4 原則とテンプレっぽさで監査する。`unslop` は当てない |
| 日本語の HTML | `ja-html-typography` | 用途別の skill と併用し、和文の改行・字間ではこちらを優先する |
| 構成案を並べて選ぶ | `prototype` | 明示的に呼び出したときだけ動く |
| 構造が主役の図 | `archify` | `docs/diagram-workflow.md` の流れに従う |
| チャット・PR・Markdown の設計資料に埋め込む図 | なし（Mermaid を直書き） | 構造・数値比較・前後差分を説明するときは必須（`agents/global-instructions.md` の「Working style」）。PR は投稿後に描画を確かめる |
| 文書が主役の HTML、レビュー用の設計資料 | `visual-html-renderer`、`reviewable-design-doc` | 固定テンプレートなので、どのデザイン skill でも見た目を変えない。直したいなら手書きに切り替える |
| 画面の確認 | `browser-verify` | `unslop` の付属スクリプトは使わない |

文章だけが「AI っぽい」と言われたら `natural-japanese`（英文は `humanizer`）を使います。

## 題材から構成を決める

依頼文、手元の素材、既存画面を見て、誰が何を判断するのか、最初に何を見せると判断できるのかを一文で決めます。
指定された意匠や既存の部品を優先し、規約と実装が食い違うときは、どこが違うかを伝えます。
次回にも残したい判断は、根拠になった画面や部品と一緒にプロジェクトの規約へ追記する案を出します。依頼なしにファイルは増やしません。

構成が自由なら、同じ内容で、何を主役にするかが違う二案を手短に比べます。
色、角丸、書体を変えただけなら同じ案です。主な操作や読み取りがしやすい方を選び、その理由を一文で説明できるようにします。
案を実装して並べるのは依頼されたときだけです。

| 対象 | 構成を選ぶ例 |
| --- | --- |
| 業務画面 | 出荷遅れに対応する人には、集計カードを並べるより、期限順の注文一覧に担当者と次の操作を示す。推移を見る人には、期間をそろえたグラフを先に見せる |
| LP | 製品の使い方で選ぶ人には、抽象的な見出しと特徴三つより、実際の入出力を見せる。手仕事の違いを伝えるなら、素材や工程の写真を大きく扱う |
| 資料・スライド | 判断を求める箇所は選択肢の差が読める表に、手順の説明は実際の画面と操作箇所に紙面を使う。全ページを同じ見出しとカードで埋めない |

同じ役割の項目は比較しやすいようにそろえます。変化を付けるためだけに配置を崩しません。
素材がなければ、架空の実績、推薦文、ロゴや飾りのグラフで補わず、手元にある事実で構成します。

### 画面全体で使う基準を一つに絞る

「高級感」「かっこよく」といった要望は、実装前に具体的なルールに置き換えます。
既存の画面なら、共通部品とテーマから、余白の段階、見出しと本文の差、色の役割、操作部品の状態、幅が狭いときの並び方を読み取ります。部分修正も同じ基準に合わせます。

新規で基準がなければ、開発機の OS ではなく、使う人の端末や用途に合わせて公式ガイドを一つ選び、必要な項目だけ読みます。
たとえば Apple 製品向けなら [HIG](https://developer.apple.com/design/human-interface-guidelines/)、画面幅に応じた配置なら [Material](https://m3.material.io/)、業務画面なら [Carbon](https://carbondesignsystem.com/) を参照できます。
[Fluent](https://fluent2.microsoft.design/)、[Atlassian](https://atlassian.design/)、[Ant Design](https://ant.design/) を採用している場合はそれぞれの規約に従います。参照のためにライブラリを追加しません。

採用した値と使い分けを短く決め、全画面で共通の部品や変数を使います。
たとえば「注文の金額と通貨は 4 px、注文同士は 16 px 離す。狭い画面では補足を次の行に送り、金額は右端にそろえる」のように、間隔と情報の関係を明確にします。

## 仕上がりの確認

- 製品名やロゴを隠しても、この用途を見分けられるかを確かめます。別の製品にもそのまま使えるなら、配色を変える前に、見せる内容と順序を見直します。既存画面の修正範囲を超える変更は提案にとどめます。
- Web は `browser-verify` で実際の画面を広い幅と狭い幅で見ます。主な操作を最後まで試し、長い日本語、データがない場合、キーボード操作で崩れないかを確認します。資料は実際の閲覧幅、スライドは一覧と各ページで確認します。
- 関連する画面を並べ、同じ役割の文字や余白、ボタンの位置と状態が選んだ基準に沿うかを見ます。文字のコントラスト、フォーカスの見え方、タップ領域も確認します。
- 修正後は同じ条件で再確認します。最後に、何を見せるためにどの構成を選んだか、実物で確認した範囲、残った問題を短く伝えます。

## Impeccable で Web を検査する

手書き HTML、LP、アプリの変更箇所を対象にします。PPTX、生成済みの図、固定テンプレートは対象外です。
対象プロジェクトのルートで、例のパスと URL を実際のものに置き換え、各コマンドの終了コードを個別に確認します。

```sh
impeccable="$HOME/dotfiles/node_modules/.bin/impeccable"
"$impeccable" detect ./src/Orders.tsx
if [ -x /usr/bin/google-chrome ]; then
  export IMPECCABLE_BROWSER="${IMPECCABLE_BROWSER:-/usr/bin/google-chrome}"
fi
"$impeccable" detect --viewport 1280x800 http://127.0.0.1:5173/orders
"$impeccable" detect --viewport 390x844 http://127.0.0.1:5173/orders
```

ソースだけでは描画後の文字のはみ出しやコントラストを判定できません。
Ubuntu では自動検出したキャッシュ内のブラウザが `No usable sandbox` で起動しない場合があるため、上の例ではシステムの Chrome を優先します。サンドボックスを無効にしないでください。
URL 検査には自分で起動したローカルの開発サーバーを使います。ログインが必要な画面や単体ファイルなど、URL で同じ内容を表示できないときはソースを検査し、実際の表示は `browser-verify` で確認します。ログイン画面の検査を本来の画面の結果に数えません。

| 終了コード | 対応 |
| --- | --- |
| 0 | 主な指摘なし。参考情報が残ることもあるので、上の目視確認は省かない |
| 2 | 指摘箇所を実物と照合する。読みづらさや意図しない装飾は直して再検査し、ブランド指定や和文組版を優先した箇所は理由を残す |
| 1、その他の異常終了 | 検査できなかった対象と理由を伝える。指摘なしとは扱わない |

[検査仕様](https://impeccable.style/docs/detector)にあるルールの一括無効化や、指摘を消すためだけのデザイン変更はしません。

## 技術の選び方と、手を入れないもの

読ませる HTML 資料（Artifact、報告書、スライド）は、コンポーネントライブラリを使わず素の HTML と CSS で書きます。ライブラリで作り直しても読みやすさは上がらず、同じ組版の規則を当て直す手間と依存だけが増えたためです（`agents/measured-notes.md` の「Reading documents」）。
操作する画面は既存の技術と部品を使い、新規で指定がなければ React と shadcn/ui を使います。どちらも、役割で名付けた CSS カスタムプロパティを共有します。

[Astryx](https://github.com/meta/astryx) も、資料とスライドには使いません。同じ中身を 3 つのテーマで組んでも、色と角丸が変わるだけで骨格は同じでした（同じ節に記録）。アプリの画面で shadcn/ui の代わりにするかは、まだ比べていません。

読ませる資料は、仕上げる前と配置に指摘が出たときに `nondesigner-design` で点検し、`unslop` は使いません。単体の図は `archify` で作り、型付きの JSON IR を正本にして HTML は生成物として扱います。Markdown の中の図は Mermaid です。`visual-html-renderer` の出力と archify の図には、見た目の手直しを入れません。

## 値がぶつかったとき

小さなラベルにモノスペースや広い字間を既定で当てません。
`frontend-design` はモノスペースの小さなデータラベルをテンプレートの癖に数え、`unslop` は大文字で字間を広げたラベルを直す対象にし、16px 未満の字間を 0〜0.01em にしています。
`nondesigner-design` のラベル族も、同じ役割は同じ型にするという反復の原則だけを残し、書体と字間の固定値を外しました。

配色と書体の初期値は `frontend-design` の計画で決めます。
`unslop` の `references/tokens.md` には、ほぼ黒の地に差し色を一色置く案や、クリーム地にセリフ体の見出しを置く案があり、`frontend-design` が避けるよう言う AI の既定の組み合わせに近いものが含まれます。
`unslop` を使うときも、方向性は対象の製品から決め、tokens は値の幅を知るための参考にとどめます。

`unslop` の `references/cjk.md` も参照し、文頭だけ大文字にするなどの英文向けの規則は和文に当てません。
日本語の画面では、組版は `ja-html-typography`、文言は `natural-japanese` を優先します。

## unslop を使うときの約束

`unslop` は監査の結果と方向性 5 行をユーザーに見せ、返事を待ってから編集に入ります。
画像生成ツールがあればヒーロー画像を作る手順もありますが、生成は費用がかかるので、プロンプト・モデル・サイズを見せて毎回先に確認します（`references/visuals.md`）。
どちらも上流の規則で、省かずに守ります。

付属の `scripts/snapshot.mjs`（公開中のページを HTML とスクリーンショットに保存する）と `scripts/story.mjs`（手直しの過程を動画にする）は使いません。
どちらも対象のプロジェクトに Playwright を入れる必要があり、表示の確認は `browser-verify` の経路で足ります。
また `story.mjs` が立てるローカルサーバー（127.0.0.1）は、配信するファイルの範囲を文字列の前方一致で判定し、symlink もたどるため、story ディレクトリの外のファイルを返せます（`97daa3e` の 387〜388 行）。
動画が必要になったら、この点を確かめてから使うかどうかを決めます。

ライセンスは CC BY 4.0 です。内容を写したり改変したりするときは、作者のクレジットを残します。

`docs/software-engineering.md` に出てくる `unslop` は pstack の文章向け skill で、この UI 向けの `unslop`（heydamir/unslop）とは別物です。

## 導入と更新

[Impeccable](https://github.com/pbakaus/impeccable) は macOS と Ubuntu の両方で、dotfiles 直下の `package.json` と `bun.lock` に固定した CLI を使います。
`scripts/nix-setup` が導入し、Git の post-merge フックがこの二つのどちらかの変更を取り込んだときに更新します。
見つからないときは dotfiles 直下で `bun install --frozen-lockfile --ignore-scripts` を実行し、`bash scripts/design-check.test.sh` で確かめます。
既存の skill と役割が重なるため `impeccable install` は実行しません。検査はホスト別の自動フックに頼らず、上の手順で呼び出します。

`frontend-design`（anthropics/skills）、`unslop`（heydamir/unslop）、`prototype`（emilkowalski/skills）、`archify` はサードパーティの global skill で、`scripts/agent-tools` の `global_skills` 配列で宣言しています。
未導入のものは `scripts/agent-tools` が入れ、更新は他の global skill とまとめて `npx -y skills@latest update -g -y` で行います。
`--agent '*'` は付けません。50 個近い他ツールの dot ディレクトリに symlink を撒くためです。
`prototype` は上流の `disable-model-invocation: true` を維持しており、OMP では `/skill:prototype` に対象と比べたい点を添えて呼び出します。
比較中も元の事実と数値は固定し、架空のデータで埋めず、静止画や PDF でも意味が伝わる構成を保ちます。
本来は UI 部品向けの skill で、説明資料を読みやすくする効果はまだ確かめていません。

`nondesigner-design` と `ja-html-typography` は authored skill で、`agents/skills/` に置いています。
変えたら `scripts/link` を実行し、新しいセッションで確かめます。
