# 新しいMacのセットアップ手順

新しいMacにこの環境をクリーンセットアップで再現する手順。
移行アシスタントやTime Machineからの復元は使わない前提で書いている。
1〜6節を上から順に実行し、7節の一覧で漏れを確認して、8節の検証で仕上げる。
日常運用（パッケージの層分け、OMPの使い方、レビュー運用）はREADMEと `docs/omp.md` にあり、この文書は移行のときにだけ読む。

未検証：フレッシュなmacOSでの通し実行はまだ経ていない（現行マシンの状態調査から起こした手順）。
次回の移行で詰まった箇所は、その場でこの文書に追記する。

## 1. 旧マシンでの持ち出し確認

- dotfilesの変更をstageして`./scripts/sync`でpushする（stage済みのdocs/opsがあると停止する。詳しくはREADMEの「Maintenance」節）。
- 7節の一覧を見て、リポジトリ外の機械ローカル状態のうち引き継ぐものを確認する。
  秘密情報は1Passwordが正本なので、ファイルとして持ち出すものは原則ない。
- 他リポジトリの未pushコミットと未コミットの作業ツリーを掃く。

## 2. 新マシンで最初にやる2つ

- `.Brewfile` の `mas` 行はコメントアウトしてある。App Storeのアプリも入れたい場合は、App Storeにサインインしてからコメントを外す。
- コマンドラインツールを入れる：`xcode-select --install`。
  クローンに使うgitがこれで動くようになる。

## 3. クローンして ./scripts/setup を実行する

```bash
git clone https://github.com/tyamahori/dotfiles.git ~/project/dotfiles
cd ~/project/dotfiles
./scripts/setup
```

- SSH鍵はまだ使えないのでHTTPSでクローンする（公開リポジトリなので認証も不要）。
- 実行中にsudoパスワードを何度か求められる（Homebrew、Nixインストーラ）。
- setupが呼ぶスクリプトは冪等なので、途中で失敗しても原因を直して `./scripts/setup` を再実行すればよい（4節以降の手作業は対象外）。
- 版はdevboxのパッケージ（`devbox/devbox.lock`）と、`scripts/omp-plugins` の `plugins` 配列に版を書いたnpm版OMP pluginだけを固定する。marketplace plugin（ponytail）・Brewfile・npm・各インストーラは最新を入れる（READMEの「Versions」）。
- 実行内容と順序はREADMEの「Setup」節のとおり。
- 対象はApple Silicon Macのみ。Spotlightの索引を止めたい場合は、setup後に `./scripts/disable-spotlight` を別途実行する（戻すときは `sudo mdutil -a -i on`）。
- sudo（update-tools 中の cask インストールなど）を指紋認証にしたい場合は `./scripts/touchid-sudo` を実行する（戻すときは `sudo rm /etc/pam.d/sudo_local`）。

## 4. 認証を復元する

上から順に進める。後の項目が前の項目に依存する。

### 1PasswordとSSH

1. 1Passwordにサインインし、設定 > 開発者 で「SSHエージェントを使用」を有効にする。
2. `~/.ssh/config` を作り、次を書く（このファイルは機械ローカルで、リポジトリ管理外）：

```
Host *
	IdentityAgent "~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock"
```

以後、SSHリモートへの `git push` は1PasswordのGUI承認を伴う。
1Passwordがロック中のpushは `communication with agent failed` で失敗する。
これはネットワークや認証設定の問題ではないので、リモートやSSH設定をいじらず1Passwordを解錠する。
OrbStack用のInclude行は、OrbStackの初回起動時にOrbStack自身が追記する。

### GitHub CLI

```bash
gh auth login
```

`.gitconfig` のcredential helperはgh経由なので、HTTPSリモートはこれで通るようになる。

### エージェントCLI

- Claude Code：`claude` を起動してログインする。
- Codex：`codex` を起動してログインし、`/hooks` を開いてリンク済みフック定義と ponytail / plannotator のライフサイクルフックを trust する（README の「Japanese prose review」節、`docs/ponytail.md`、`docs/diagram-workflow.md`）。
- OMP：`omp` を起動して各プロバイダにログインする。資格情報は `~/.omp/agent/agent.db` に入る（機械ローカル）。
- Antigravity CLI：`agy` を起動してログインする。共有指示・ガードフック・MCP 設定は `scripts/link` が `~/.gemini/config/plugins/dotfiles` へリンクし、コマンドとサンドボックスの許可・拒否ルール（`antigravity/permissions.json`）も `~/.gemini/antigravity-cli/settings.json` へ統合する。
- Grok Build：`grok login` でログインする。共有指示とフックは `~/.claude/` を互換設定として読む。

ponytail は 6節までのスクリプトで自動導入される（OMP は `scripts/omp-plugins`、Codex は `scripts/agent-tools`、Claude Code は `claude/settings.json` の宣言）。図表/レビュー系では、plannotator も `scripts/agent-tools` でバイナリと共通 skills、Claude Code は `claude/settings.json` で plugin、OMP は `scripts/omp-plugins` で pi-extension を再現する。archify と frontend-design・unslop などのデザイン系 skill は `scripts/agent-tools` が global skill として補完する。Codex の hook trust だけ手動。詳細は `docs/ponytail.md`、`docs/diagram-workflow.md`、`docs/design-skills.md`。

Playwright CLI/MCP の導入、再起動後の検出、ブラウザ操作の使い分けは README の
「Playwright CLI and MCP」節に従う。ここでは個別の導入手順を重複して管理しない。

`scripts/link` の実行後に Claude Code、Codex、OMP を再起動してから同節の確認を行う。
既存のログイン済み Chrome や Extension をこの移行手順で接続・導入しない。


### GUI常駐アプリ

Karabiner-Elements、Raycast、SoundSourceなどは初回起動時にアクセシビリティや入力監視の許可を求める。
OrbStack、Superwhisper、Slackなどは各自サインインする。

### IntelliJ IDEAのMCP Server

Settings | Tools | MCP Server で Enable MCP Server を有効にし、Clients Auto-Configuration で Claude Code と Codex を設定する（ポートは IDE が決めるので dotfiles に直書きしない）。
Brave mode（Run shell commands or run configurations without confirmation）は無効のままにする。有効にするとシェルと run configuration が確認なしで IDE 内で動き、OMP の bash フックや `restrictedFolders` を通らない。

## 5. jbcontextを入れている場合

セマンティック検索のjbcontextは、2026-11にエージェント連携（共通指示の節、MCP登録、インデックスと reminder のフック）から外した。新しいマシンには入れなくてよい。

残っている環境では、自動更新がリポジトリ管理ファイルを書き換えないように `jbcontext config get skip-agents-on-upgrade` が `true` を返すことを確認する（`~/.jbcontext/config.json`、dotfiles管理外）。
`jbcontext setup-agent` は実行しない。実行すると `agents/global-instructions.md`・`claude/settings.json`・`codex/hooks.json` が書き換わり、MCP登録とフックも戻る。
書き換えは `scripts/jbcontext-clobber-check`（Claude / Codex / Antigravityの SessionStart フック）と `omp/extensions/jbcontext-clobber-guard.ts` がセッション開始時に警告する。警告が出たら `git -C ~/dotfiles diff` で差分を確かめて戻し、`~/.jbcontext/logs/jbcontext.log` のAutoUpdater行と突き合わせる。

## 6. launchdジョブの有効と無効を選ぶ

`scripts/link` はlaunchdジョブを描画してロードするが、明示的なdisable状態は尊重する。
現行マシンでは `com.tyamahori.ollama` を無効にしている（ollamaは必要なときに `ollama serve` で起動する運用）。
同じ状態にするには次の2つを実行する。

```bash
launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/com.tyamahori.ollama.plist
launchctl disable gui/$(id -u)/com.tyamahori.ollama
```

## 7. リポジトリが持たない機械ローカル状態

移行のたびにここを見て、引き継ぐものと作り直すものを判断する。

| パス | 中身 | 新マシンでの復元 |
|---|---|---|
| `~/.ssh/config` | 1Password IdentityAgentとOrbStackのInclude | 4節で手書き |
| `~/.claude/settings.local.json` | jbcontextのClaudeフック | 5節のsetup-agentが生成 |
| `~/.jbcontext/` | 本体、config.json、JetBrains AIトークン | 5節 |
| `~/.omp/agent/agent.db` ほか | OMPの資格情報とセッション履歴 | 再ログイン（履歴は持ち越さない） |
| `~/.codex/auth.json` など各CLIの資格情報 | エージェントCLIのログイン状態 | 再ログイン |
| `~/.openhack/` | OpenHack の設定、APIキー、スキャン/ペンテスト履歴 | 初回起動時のプロバイダ設定で再作成 |
| `git/sensitive-patterns.local` | pre-commitガードの追加パターン | 必要になったら再作成 |
| `~/.wakeup` | 別プロジェクトのsleepwatcherフック | そのプロジェクト側の手順で再リンク |
| launchdのdisable状態 | ジョブごとの有効と無効の選択 | 6節 |
| Composeプロジェクト`sonarqube`のDocker volumes | ローカル解析履歴と設定 | `sonar-quality-gate`の初回実行で再作成 |
| macOS Keychainの`dotfiles-sonarqube-*` | ローカルServerのadminパスワードと解析token | `sonar-quality-gate`の初回実行で再生成 |

sleepwatcher本体はBrewfileで入るが、サービスの起動は手動：`brew services start sleepwatcher`。
`~/.wakeup` を使うプロジェクトを再構築するときだけでよい。

## 8. 検証

| 確認 | コマンド | 期待する結果 |
|---|---|---|
| python | `zsh -lc 'which python'` | `~/.local/bin/python` |
| devbox層 | `zsh -lc 'which go uv'` | devboxプロファイル配下のパス |
| Bun公式配布版 | `zsh -lc 'which bun'` | `~/.bun/bin/bun` |
| brew bundle | `brew bundle check --file dotfiles/.Brewfile` | 依存が満たされている |
| リンク | `ls -l ~/dotfiles ~/.claude/CLAUDE.md` | 本リポジトリを指すsymlink |
| SSH | `ssh -T git@github.com` | 1Password承認の後に認証成功 |
| skills | `ls ~/.claude/skills` | authored skillsのsymlinkと `archify` / `frontend-design` / `unslop` / `plannotator-*` が見える |
| Claudeプロファイル | `ls -l ~/.claude-team ~/.claude-personal` | `settings.json`・`CLAUDE.md` が本リポジトリを、`settings.local.json`・`agents`・`commands`・`skills` が `~/.claude` の同名を指す（`claude-team` / `claude-personal` aliasの `CLAUDE_CONFIG_DIR`。ログイン・履歴・pluginはプロファイルごと） |
| plannotator | `plannotator --version` | バージョンが表示される |
| openhack | `openhack --version` | バージョンが表示される |
| archify | `node ~/.agents/skills/archify/bin/archify.mjs doctor` | `Archify is ready.` |
| Claude plugin | `claude plugin list` | `plannotator@plannotator` が enabled |
| OMP | `omp plugin list` | `@plannotator/pi-extension` が入っている |
| ponytail | 各CLIで「ponytailのルールは注入されているか」と質問 | `PONYTAIL MODE ACTIVE — level: full` を引用して回答（`docs/ponytail.md`） |
| Playwright | README の「Playwright CLI and MCP」節 | CLI/MCP の導入と検出を同節の手順で確認する |
| jbcontext | リポジトリ内で `jbcontext search "..."` | 検索結果が返る |
| launchd | `launchctl list \| grep tyamahori` | 6節で選んだジョブだけが載る |
| SonarQube | dotfiles内で`sonar-quality-gate` | ローカルServerが起動し、Quality Gateが返る |

最終更新：2026-08-29（クリーンセットアップでの通し実行は未経験）。
