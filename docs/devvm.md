# OrbStack でプロジェクト専用の VM を使う

`devvm` で管理するプロジェクトでは、専用の Ubuntu VM で OMP を起動します。例では Mac のリポジトリを `~/project/example`、VM 名を `example` とします。

## まず覚えること

1. `devvm` は Mac で実行します。プロジェクトを指定するときは、その Git リポジトリに移動します。
2. ログインするのはプロジェクト VM だけです。複製元の `dev-base` に認証情報を残すと、以後の複製にも引き継がれます。
3. 開発には VM 内の `~/project/example` を使います。Mac と VM の作業ツリーは別で、未コミットの変更は同期されません。同じ作業を両方で並行して進めないでください。
4. 複数のプロジェクトにまたがる調査や方針決めは Mac の OMP で行い、実装は各プロジェクトの VM で進めます。

初回は「プロジェクト VM の OMP を使う」まで順に進めます。設定済みなら「普段の開発」から、ツールを更新するときは「既存 VM の更新」から読んでください。

## 複製元の作成（Mac で一度だけ）

[Mac のセットアップ](new-machine.md)を済ませ、OrbStack を起動します。LAN へのポートとドメインの公開は無効のままにします。

1. Mac で `devvm base` を実行します。`dev-base ready` が出るまで待ちます。すでに `dev-base` がある場合は作り直しません。
2. 最小構成の Ubuntu では `orb -m dev-base` で VM に入り、次のコマンドを実行します。Codex の設定ファイルがすでにある場合は、最後の `ln` を実行せずに内容を確認します。

   ```bash
   (cd ~/dotfiles/tools/playwright && ./node_modules/.bin/playwright install-deps chromium)
   sudo mkdir -p /etc/codex
   sudo ln -s "$(realpath ~/dotfiles/codex/config.toml)" /etc/codex/config.toml
   ```
3. `exit` で Mac に戻り、`devvm doctor --base` を実行します。認証・Herdr・SonarQube は検査対象外です。
4. `FAIL` がなければ `orb stop dev-base` で停止します。

## プロジェクト VM の作成（Mac）

Mac で `cd ~/project/example` を実行し、`git remote get-url origin` で複製元を確認します。`.worktreeinclude` があれば、VM に渡すファイルも確認します。`devvm up` は初回に `origin` からクローンし、指定された Git 管理外のファイルを取り込みます。既存ファイルは上書きしません。

**信頼できるプロジェクトにだけ使ってください。** SSH エージェントを転送します。VM 側の GitHub CLI が未認証で、Mac 側でトークンを取得できる場合は、`devvm up` がそのトークンを VM に渡します。VM 内のエージェントもこれらの権限を使えます。

```bash
devvm up
```

最後に表示される VM 名とリポジトリの場所を確認します。VM 名は Mac のディレクトリ名を小文字にし、英数字とハイフン以外をハイフンに置き換えたものです。

### VM で 1Password の項目を使う

`devvm up` だけでは 1Password の項目を取得できません。信頼できる VM で、作業中だけ必要な項目を共有します。

1. Mac で [1Password アプリと CLI の連携](https://developer.1password.com/docs/cli/app-integration/)を有効にします。Touch ID を使う場合はアプリ側でも有効にします。
2. Mac で `mkdir -p ~/.config/devvm/secrets` を実行します。VM 名が `example` なら `~/.config/devvm/secrets/example` に次の形式で記入し、`chmod 600 ~/.config/devvm/secrets/example` を実行します。書くのは値ではなく、1Password からコピーした参照先です。

   ```text
   read DB_PASSWORD op://Development/Database/password
   run API_TOKEN op://Development/Test API/credential
   ```

3. Mac のプロジェクトで `devvm secrets` を実行し、VM 名と自動取得を許可する項目を確認して承認します。1Password が認証を求めたら Mac で認証します。作業中はこの端末を開いておきます。
4. VM では用途に応じて次のコマンドを実行します。`read` は要求のたびに Mac で承認すると、値を端末に表示します。自分が要求していない場合は拒否してください。`run` は開始時に取得した値を、指定したコマンドの環境変数に設定します。

   ```bash
   devvm-secret read DB_PASSWORD
   devvm-secret run API_TOKEN -- npm test
   ```

5. Mac で `Ctrl+C` を押すと、新たな取得を停止します。設定や `run` の値を更新したときは、いったん停止してから `devvm secrets` を再実行します。

**`run` の項目は VM 内の全エージェントに許可したものとして扱ってください。** 実行するコマンドは値を表示、保存、送信できます。`read` で渡した値も VM 内のほかのプロセスから見える可能性があります。共有を停止しても、すでに渡した値は回収できません。

### PHP の開発サーバーを起動する

Mac と devvm では、zsh から同じ設定で PHP の開発サーバーを起動できます。プロジェクトのディレクトリで `php -S -t public` を実行すると、`127.0.0.1` の空きポートで起動します。端末に表示された URL は、起動した側のブラウザで開いてください。Mac と VM の `127.0.0.1` は別です。停止は `Ctrl+C` です。

- ポートを固定するには `php -S 127.0.0.1:8080 -t public` と指定します。`-t` を省くと、現在のディレクトリが公開対象になります。
- ワーカー数の既定値は `4` です。起動時に `PHP_CLI_SERVER_WORKERS=2 PHP_MEMORY_LIMIT=128M php -S -t public` のように変更できます。
- [サーバー共通の ini](../tools/php/devvm-server.ini) は PHP 8.3 以上が対象です。PHP のエラーはレスポンスに含めず、非推奨の警告も端末に記録します。
- この設定は `php` の最初の引数が `-S` のときだけ使います。通常の CLI や Composer には適用しません。PHP 本来の設定で起動するには `command php -S 127.0.0.1:0 -t public` を使います。

[PHP の本番用設定例](https://github.com/php/php-src/blob/php-8.6.1/php.ini-production) に合わせて、リクエストの処理、出力バッファ、セッション Cookie の扱いを設定しています。開発中の変更をすぐに反映するため、OPcache はリクエストごとに更新を確認します。キャッシュ容量は PHP の既定値を使います。ローカルの HTTP 接続では Cookie の `Secure` 属性を強制しません。

### Playwright Dashboard を開く

`devvm up` が表示した URL（例：`https://dashboard.example.orb.local/`）を Mac のブラウザで開きます。VM 内で Playwright のセッションを開始すると、Dashboard に表示されます。プロジェクトのアプリやデータベースは別途起動してください。

日本語を入力するときは、対象のタブを選び、鍵のボタン（`Enable interactive mode`）を押します。画面内の入力欄をクリックし、Mac の日本語入力で変換・確定してください。変換中の文字はクリックした位置の近くに表示され、確定した文字だけが VM に届きます。

Mac でコピーしたテキストを貼り付けるには、同じ操作モードで画面内の入力欄をクリックし、`⌘V` を押します。貼り付けたときだけ、書式を除いたテキストが VM に届きます。画像やファイルは送れません。

VM 内の `playwright-cli` で新しく開く Chromium は、既定の画面サイズ（1280×720）を変えずに、ライブ映像を 3840×2160（4K）で配信します。起動済みのブラウザには反映されません。

`devvm up` は VM の `~/.playwright/cli.config.json` があれば上書きしません。既存の VM で 4K にするには、`browser.launchOptions.args` の `--force-device-scale-factor=2` を `--force-device-scale-factor=3` に変更してください。倍率の指定がなければ追加します。

この起動引数は CLI の全ブラウザに適用されます。Firefox や WebKit で使わない場合は、`browser.launchOptions.args` を空配列にした設定ファイルを `--config` で指定してください。

Mac では OrbStack の Docker と自動 HTTPS を有効にし、ドメインの LAN 共有は無効にします。初回は中継コンテナ用の nginx イメージをダウンロードする場合があります。`devvm down` と削除を承認した `devvm rm` は、SSH トンネルを閉じて中継コンテナを削除します。

Dashboard の起動に失敗しても VM は使えます。`devvm doctor` で接続を確認し、設定を直してから `devvm up` を再実行してください。同名のコンテナを手動で作成していた場合、`devvm` はそのコンテナを変更しません。

### VM を作り直しても同じページを開く

Mac の `~/dotfiles/tools/playwright` に `devvm.local` ディレクトリを作り、VM 名と同じ名前のファイルに起動先の URL を保存します。たとえば VM 名が `example` の場合、プロジェクトのディレクトリで次のように設定します。

```bash
(cd ~/dotfiles/tools/playwright && mkdir -p devvm.local && echo 'http://localhost:3000/' > devvm.local/example)
devvm up
```

VM 内でアプリを起動したあと、Mac で `orb -m example example-auto` を実行します。画面の広さは 1080×720 のまま、映像は 3240×2160 で届きます。同名のセッションが開いていれば、そのまま使えます。

`devvm up` は既存のコマンドや URL を上書きしません。作成後に起動先を変えるときは、VM 内の `~/.config/devvm/browser-url` と、次回の VM 作成に使う Mac 側のファイルの両方を変更してください。Mac 側のファイルは Git 管理外なので、別の Mac では設定し直してください。

## 既存 VM の更新（Mac）

- 起動中の VM に公開済みの変更を適用するには `devvm update` を実行します。対象は稼働中の `dev-base` と Herdr に登録した管理対象の VM です。プロジェクトを一つだけ指定する操作ではありません。
- Mac の `update-tools` は、Mac 側の更新と Nix の公開確認が成功すると `devvm update` を実行します。各 VM では、dotfiles に更新がない場合も `~/.local/bin/omp update` で OMP 本体を更新します。
- `devvm up` は VM にネイティブ版の Claude Code がなければインストールします。`devvm update` は dotfiles に変更がなくても、署名と SHA-256 を照合して Claude Code を更新します。旧環境では VM 内で `~/.local/bin/claude --version` を確認してから、[README](../README.md) の手順で APT 版を削除してください。
- VM の `~/dotfiles` に未コミットの変更がある場合は、変更を残して OMP 本体だけを更新します。OMP の更新に成功しても、dotfiles を同期できなかったため、Mac 側には `FAILED` と表示されます。VM 側の変更を退避してから、Mac で `devvm update` を再実行してください。
- `devvm up` と `devvm update` は、dotfiles の同期に成功すると、公開済みの `omp/plugins.txt` にある npm プラグインを指定のバージョンにそろえます。未導入かバージョンが違うものだけをインストールします。Marketplace のプラグインは対象外です。起動中の OMP には再起動後に反映されます。
- プラグインの同期に失敗しても、`devvm up` は警告を出して起動を続けます。`devvm update` は該当の VM に `FAILED` と表示します。どちらも再実行すると同期をやり直します。
- 停止中のプロジェクト VM には、次の `devvm up` で dotfiles を適用します。OMP 本体も更新するには、起動後に Mac で `devvm update` を実行します。停止中の複製元は `orb start dev-base` の後に `devvm update` を実行します。
- dotfiles の更新元は Mac の `origin/main` です。未公開の変更は反映されません。プロジェクトのソースコードも更新しません。OMP 本体は各 VM で設定した配信チャンネルに従います。
- `scripts/agy-linux` を追加・変更した版を適用すると、未導入の VM に Antigravity CLI（`agy`）が入ります。配布ファイルの SHA-512 を照合し、既存の `agy` は置き換えません。
- `scripts/grok-linux` を追加・変更した版を適用すると、未導入の VM に Grok CLI（`grok`）が入ります。配布ファイルの SHA-256 を照合し、既存の `grok` は置き換えません。

## 本人ログイン（プロジェクト VM）

Antigravity には、Herdr でプロジェクト VM のターミナルを開いてログインします。ほかの CLI には、Mac で `orb -m example` を実行して VM に入ってからログインします。ブラウザでの承認は Mac で行い、認証コードは本人が元の CLI にだけ入力します。

| CLI | 状態の確認 | 未認証の場合 |
|---|---|---|
| Claude Code | `claude auth status` | `claude auth login` |
| Codex | `codex login status` | `codex login --device-auth` |
| Grok CLI | `grok whoami` | `grok login --device-auth` |
| Antigravity | `env -u SSH_CONNECTION agy login --status` | Herdr で `agy login --no-browser` を実行し、表示された URL を Mac で開いて認証コードを VM に入力 |
| GitHub CLI | `gh auth status --active --hostname github.com` | `gh auth login --hostname github.com` |

`orb` で VM に入った場合は `exit` で Mac に戻ります。`devvm doctor` は OMP のログイン状態を確認しません。

## 診断（Mac）

```bash
cd ~/project/example
devvm doctor
```

`FAIL` がなく終了コードが `0` なら診断は成功です。`doctor` は停止中の VM を起動せず、修復やログインもしません。AI にプロンプトは送りません。

Antigravity は `agy --version`、実行前フックの設定、Playwright の設定、ログイン状態を個別に確認します。ブラウザの動作確認では、共通の Playwright MCP サーバーで `about:blank` を開きます。各 AI からの呼び出しは試しません。

## プロジェクト VM の OMP を使う

Mac の OMP で Codex と Anthropic にログインし、プロジェクトで `devvm up` を実行します。`OMP Gateway: connected` と表示されたら、VM で `omp models` と `omp usage` を確認してください。Claude Code、Codex CLI、Grok CLI には、プロジェクト VM ごとに別途ログインします。

`devvm up` はマシンとネットワークの隔離を両方とも維持し、専用の SSH トンネルで Mac の Gateway に接続します。VM に渡すのは、許可したクラウドモデルだけを使える一時キーです。プロバイダーの認証情報は Mac に残ります。VM 内のエージェントも Mac の利用枠を消費できるため、信頼できるプロジェクトだけで使ってください。

許可するモデルは、接続のたびに Mac の `~/dotfiles/omp/config.yml` にある `modelRoles` と `retry.fallbackChains` から決まります。対象は `openai-codex`、`anthropic`、`google-ai-ultra`、`xai-oauth` のうち、モデル ID まで書かれたものだけです。`provider/*` という指定で許可が増えることはありません。VM やプロジェクトの設定を変えても、許可するモデルは増えません。

Mac でログインしていないプロバイダーのモデルは使えません。Mac の OMP で Google AI Ultra にログインした後は、Mac の対象リポジトリで `devvm down`、`devvm up` の順に実行すると、VM でも Gateway から使えます。

Antigravity は Mac と共有しません。Mac の `agy` は使わず、VM ごとにログインします。`agy` コマンドには VM の Herdr で `agy login --no-browser` を実行します。OMP の退避先 `antigravity-cli/*` は `agy` とは別のログインを使うため、VM の OMP で `/login antigravity-cli` を実行します。

モデルは `provider/model` の形で書きます。`:high` のような接尾辞やプロバイダー名のない指定があると、`devvm up` は `failed at cloud model list in omp/config.yml` と表示し、Gateway に接続しません。

設定の変更は、接続中の VM には反映されません。その VM で `devvm down` を実行してから `devvm up` を実行してください。`scripts/devvm-omp*` を更新したときは、Mac で動いている接続用のプロセスも入れ替える必要があります。Gateway に接続中の VM すべてで `devvm down` を実行し、10秒ほど待ってから `devvm up` を実行してください。1台でも接続が残っていると、更新前の処理が使われ続けます。

Mac は起動時と約2分ごとに使用率とリセット時刻を送ります。VM の OMP は通常の入力を送る前に、Astra の残量が20%以下で Opus の残量が20%を超えていれば Opus に切り替えます。使用率が欠けているときや、取得から5分以上経ったときは切り替えません。モデルを固定する場合は起動時に `--model` で指定します。

VM の `𝕏` の行には、Grok の週間クレジットとリセットまでの時間が出ます。OMP の入力欄の下では使用率を、シェルのプロンプトでは残量を表示します。VM の OMP で xAI にログイン済みなら、そのアカウントの値を使います。未ログインの場合は Mac の値を使い、取得から5分以上経った値は次の更新で消します。OMP は5分ごとに、シェルは前回の更新から1分以上経った後の最初のプロンプトで更新します。

`Grok usage only` と表示された場合は、VM の Codex・Anthropic のログインを維持し、Mac から Grok の使用率とリセット時刻だけを受け取ります。Gateway には接続しないため、Mac の権限でモデルを使うことはできません。

`keeping VM settings` と表示された場合、VM の既存のモデル設定か、Codex または Anthropic の OMP ログインを優先しています。どちらも上書きしません。それ以外のプロバイダーに VM の OMP でログインしている場合は、そのプロバイダーだけ VM のログインを使い、残りは Mac の Gateway を使います。Gateway で使えるプロバイダーのすべてに VM でログインしている場合は、Gateway に接続せず、同じ表示になります。

`devvm down` と削除を承認した `devvm rm` は対象の接続を閉じます。Mac の再起動や通信切断の後は `devvm up` を再実行し、VM の OMP を開き直してください。

## 普段の開発（プロジェクト VM）

Mac の Herdr で `example` のペインを開き、VM 内で次のコマンドを実行します。Mac 側で OMP を起動する必要はありません。

```bash
cd ~/project/example
omp
```

- **VM の OMP** で設計、実装、プロジェクト固有のスキルの編集、ビルド、テスト、レビュー、コミット、PR 作成を行います。Docker やデータベースも VM 内で使います。
- **Mac の OMP** で dotfiles、共通スキル、CLI、VM を管理します。Mac の GUI や IDE、ブラウザでの認証、キーチェーン、Apple 向けのネイティブ開発など、macOS が必要な作業も Mac で行います。
- **Mac で SonarQube を実行するとき**は、VM でコミットした変更を Git で受け渡し、Mac 側の作業ツリーに変更がなく、コミットの SHA が VM と一致することを確認します。`devvm update` が更新するのは dotfiles とツールで、プロジェクトのコードは同期しません。

## Mac から別のエージェントを起動する（任意）

1. Herdr で `example` の空いているペインを開き、VM 側で `cd ~/project/example` を実行します。
2. Mac で `herdr --machine example pane list` を実行し、そのペインの ID を確認します。
3. 次の例の `w1:p1` を実際の ID に置き換えます。Claude Code なら `--kind claude`、Codex なら `--kind codex` を指定します。

```bash
herdr --machine example agent start worker --kind agy --pane w1:p1
herdr --machine example agent list
```

VM の対話用 zsh で `claude`、`codex`、`agy` を起動すると、ツールの実行を自動で承認します。Codex のサンドボックスも無効になります。VM に渡した GitHub 認証や SSH エージェントも確認なしで使えます。

通常の承認設定で起動するには、VM のペインで `command claude`、`command codex`、`command agy` を実行します。権限を明示した場合や、スクリプトや Mac から直接起動した場合の設定は変わりません。

Claude Code で `ask` に指定した操作など、個別に確認が必要な場合があります。進捗や承認要求は起動したペインで確認します。別のエージェントを同時に使う場合は、別の空きペインと別の名前を指定します。

## 日常の操作（Mac）

| 目的 | 操作 |
|---|---|
| VM 内の変更を確認する | `orb -m example zsh -lc 'cd ~/project/example && git status -sb'` |
| コンテナの状態を確認する | `orb -m example zsh -lc 'cd ~/project/example && docker compose ps'` |
| SonarQube で解析する | Mac で VM と同じコミットをチェックアウトし、未コミットの変更がない状態で [sonar-quality-gate](sonarqube.md) を実行 |
| 作業を止める | 作業中の処理を終えてから Mac の対象リポジトリで `devvm down`。再開は `devvm up` |

`devvm rm` は未コミットの変更を含む VM 全体を削除します。停止には使いません。

## 困ったとき

| 症状 | 確認すること |
|---|---|
| `OMP Gateway unavailable` | Mac の `omp models` と `omp usage`、VM の隔離設定、VM 内の `127.0.0.1` のポート 41875 と 41876 が空いているかを確認し、`devvm up` を再実行します。 |
| `FAIL grok executable` | VM で `command -v grok` と `grok --version` を確認します。`~/dotfiles/scripts/grok-linux` がなければ、Mac で `devvm update` を実行します。スクリプトがあり、`grok` が未導入なら、VM で `~/dotfiles/scripts/grok-linux` を実行します。 |
| `FAIL Grok login` | プロジェクト VM で `grok whoami` を実行し、未認証なら `grok login --device-auth` でログインします。 |
| `FAIL agy executable` | VM で `command -v agy` と `agy --version` を確認します。導入済みの版が消えた場合は、対応版の VM 内で `~/dotfiles/scripts/agy-linux` を実行します。 |
| `FAIL Antigravity login` | `orb` 経由では `agy` 1.6.4 が Herdr でのログインを認識しないことがあります。プロジェクト VM で `env -u SSH_CONNECTION agy login --status` を実行し、未認証なら Herdr で同じ VM にログインします。 |
| `FAIL Antigravity PreToolUse hook config` または `FAIL Antigravity Playwright config` | VM の `~/.gemini/config/plugins/dotfiles` が `~/dotfiles/antigravity/plugins/dotfiles` を指すか確認します。独自の設定があれば削除せず、差分を確認します。 |
| Claude・Codex の承認後に Mac のブラウザで `localhost` に接続できない | Mac と VM の `localhost` は別です。VM で開始した OMP のログインを中止し、Mac で `--via=example@orb` を付けてログインします。 |
| `OAuth callback port ... is in use`（`EADDRINUSE`） | Mac で `lsof -nP -iTCP:54545 -sTCP:LISTEN`、VM で `ss -lntp 'sport = :54545'` を実行します。Codex の場合は両方のコマンドで Claude のポート番号 `54545` を `1455` に置き換えます。前の OMP が認証待ちなら、そのログインを中止してから Mac でやり直します。 |
| `Herdr: registered but API socket missing` | VM で `systemctl --user status herdr.service` を確認します。 |
| `FAIL SonarQube (Mac)` | [Mac 側の起動手順](sonarqube.md)を確認します。VM の隔離を解除する必要はありません。 |
| 更新が途中で止まった | VM の `~/dotfiles` で `git status -sb` を確認します。変更を保全して `main` をクリーンに戻し、エラーの原因を解消してから Mac で同じ操作を再実行します。 |

解決しない場合は [devvm の仕様](../README.md#one-vm-per-project-devvm)と照合し、管理者に実行場所と `FAIL` の行を伝えます。認証用の URL やコード、トークンは共有しません。
