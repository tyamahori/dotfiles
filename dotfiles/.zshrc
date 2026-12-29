# Kiro CLI pre block. Keep at the top of this file.
[[ -f "${HOME}/Library/Application Support/kiro-cli/shell/zshrc.pre.zsh" ]] && builtin source "${HOME}/Library/Application Support/kiro-cli/shell/zshrc.pre.zsh"



# 履歴。既定は macOS /etc/zshrc の SAVEHIST=1000 で、実際に溢れて古い
# 履歴が消えていた。zsh-autosuggestions の提案品質も履歴量に依存する。
# SHARE_HISTORY は herdr の複数ペイン間で履歴を即時共有する。
HISTSIZE=100000
SAVEHIST=100000
setopt EXTENDED_HISTORY      # 実行時刻・所要時間も記録
setopt SHARE_HISTORY         # セッション/ペイン間で即時共有
setopt HIST_IGNORE_ALL_DUPS  # 重複は最新だけ残す
setopt HIST_IGNORE_SPACE     # 先頭スペースの行は残さない（秘匿用）
setopt HIST_REDUCE_BLANKS

# よく行くリポジトリへどこからでも `cd funabashidev/bot` などで移動。
# AUTO_CD はディレクトリ名だけの入力を cd 扱いにする。
setopt AUTO_CD
cdpath=("$HOME" "$HOME/project")

# Non-login interactive shells also run the Nix installer's global zshrc.
if [[ ! -o login ]] && (( ${path[(I)$HOME/.nix-profile/bin]} )); then
  typeset -U path PATH
  path=(${path:#$HOME/.nix-profile/bin} $HOME/.nix-profile/bin)
fi

# 補完。fpath は前にある方が優先。Nix profile 内の補完も明示する。
#
# CLI 補完のキャッシュ。毎起動の eval はツールの起動コスト（omp は ~1秒）が
# 乗るため、バイナリが更新されたときだけ再生成して fpath に載せる。
# 更新は実体パスの変化か mtime で見る。nix store の実体は mtime が 1970 固定で、
# 更新するとパスだけが変わる。パスは compinit が読まない .<cmd>.src に置く。
# omp の補完本体は実行時に `omp __complete` を呼ぶ薄いラッパなので陳腐化しない。
_comp_cache_dir="$HOME/.zsh/completions"
_cache_completion() {
  local cmd=$1; shift
  # $commands は外部コマンドの実体だけを返す。command -v は後で定義する
  # omp() 関数の名前を返し、reload のたびに cwd 相対のパスを記録していた。
  local bin="${commands[$cmd]:A}" prev=
  [[ -n "$bin" ]] || return 0
  local out="$_comp_cache_dir/_$cmd" src="$_comp_cache_dir/.$cmd.src"
  [[ -f "$src" ]] && prev="$(<"$src")"
  if [[ ! -f "$out" || "$prev" != "$bin" || "$bin" -nt "$out" ]]; then
    mkdir -p "$_comp_cache_dir"
    if command "$@" > "$out" 2>/dev/null; then
      print -r -- "$bin" > "$src"
    else
      rm -f "$out"
    fi
  fi
}
_cache_completion omp omp completions zsh
_cache_completion herdr herdr completion zsh
_cache_completion jj jj util completion zsh
unfunction _cache_completion

_plugin_share="$HOME/.local/state/nix/profiles/dotfiles/share"
_fzf_tab="$_plugin_share/fzf-tab/fzf-tab.zsh"
if [[ $OSTYPE == linux* && $module_path[1] != /nix/store/* ]]; then
  _fzf_tab="$_plugin_share/fzf-tab-pure/fzf-tab.zsh"
fi

typeset -U fpath FPATH
fpath=(
  "$_comp_cache_dir"
  "$HOME"/.grok/completions/zsh(N-/)
  "$HOME"/.docker/completions(N-/)
  "$_plugin_share"/zsh/site-functions(N-/)
  "${HOMEBREW_PREFIX:-/opt/homebrew}"/share/zsh/site-functions(N-/)
  $fpath
)

# compinit は dump が古いか fpath のファイル数が変わると再生成（~600ms）、
# それ以外でも compaudit 込みで ~60ms かかる。dump が24時間以内なら -C で
# 読み込みだけ（~20ms）。新しい補完を即反映したいときは `rm ~/.zcompdump; reload`。
# reload 前の fzf-tab フックを外し、compinit で上書きした関数を再ラップしない。
(( $+functions[disable-fzf-tab] )) && disable-fzf-tab
autoload -Uz compinit
if [[ -n ~/.zcompdump(#qN.mh-24) ]]; then compinit -C; else compinit; fi
# 古い dump に _jj がなくても最初の Tab から使えるよう、起動時は登録だけ行う。
[[ -r "$_comp_cache_dir/_jj" ]] && compdef -a _jj jj
unset _comp_cache_dir
# bun completions
[ -s "$HOME/.bun/_bun" ] && source "$HOME/.bun/_bun"

zstyle ':completion:*' menu select                                  # 候補を矢印キーで選ぶ
zstyle ':completion:*' matcher-list 'm:{a-zA-Z}={A-Za-z}' 'r:|[._-]=* r:|=*'  # 大小無視、区切り文字の途中一致
zstyle ':completion:*' group-name ''                                # 種別ごとに見出しを付けて分ける
zstyle ':completion:*:descriptions' format '%F{yellow}%d%f'
zstyle ':completion:*' list-colors ${(s.:.)LS_COLORS}
zstyle ':completion:*' use-cache yes                                # brew/gh など重い候補列挙を保存
zstyle ':completion:*' cache-path "$HOME/.zsh/cache"
setopt COMPLETE_IN_WORD                                             # カーソルが単語の途中でも補完
# fzf の Ctrl-T / Alt-C 候補は fd（.gitignore を尊重）で出し、Ctrl-T は bat でプレビューする。
if (( $+commands[fd] )); then
  export FZF_DEFAULT_COMMAND='fd --type f --hidden --exclude .git'
  export FZF_CTRL_T_COMMAND="$FZF_DEFAULT_COMMAND"
  export FZF_ALT_C_COMMAND='fd --type d --hidden --exclude .git'
fi
if (( $+commands[bat] )); then
  export FZF_CTRL_T_OPTS="--preview 'bat --color=always --style=numbers --decorations=always --line-range=:200 {}'"
  export MANPAGER="sh -c 'col -bx | bat -l man -p'"
fi
# tty の無い `zsh -i -c` では、fzf が options を戻す eval で "can't change option: zle" を出す。
(( $+commands[fzf] )) && [[ -t 0 ]] && source <(fzf --zsh)

# Tab の所有者を fzf-tab にし、autosuggestions が widget を包む前に読み込む。
if (( $+commands[fzf] )) && [[ -r "$_fzf_tab" ]]; then
  zstyle ':completion:*' menu no
  zstyle ':completion:*:descriptions' format '[%d]'
  source "$_fzf_tab"
fi
unset _fzf_tab

[ -r "$_plugin_share/zsh-autosuggestions/zsh-autosuggestions.zsh" ] && \
  source "$_plugin_share/zsh-autosuggestions/zsh-autosuggestions.zsh"

(( $+commands[carapace] )) && source <(carapace _carapace)

# OMP の使用率を残量に変換して Starship に渡す。Grok と agy は OMP の
# 記録がない場合だけ公式 CLI を使い、プロンプトではローカルの値だけ読む。
autoload -Uz add-zsh-hook

typeset -gi _agent_usage_refreshed_at=-60
typeset -ga _agent_usage_waiting=()
_agent_usage_refresh() {
  local db="$HOME/.omp/agent/agent.db"
  local weekly="$HOME/.omp/agent/devvm-grok.json"
  local -i devvm=0
  [[ -f $HOME/.local/state/devvm/applied ]] && devvm=1
  local cache=$HOME/.cache/agent-quota reader=$HOME/dotfiles/scripts/prompt-quota.zsh
  local -a personal team agy parts cached_agy recent
  local acct key pct age reset_mins tok reset codex grok cached_grok ultra cli
  local claude_icon='' codex_icon=' ' agy_icon=''
  # OMP と同じく、Nerd Font のロゴが表示できない端末では標準文字を使う。
  if [[ $OSTYPE == linux* || ${TERM_PROGRAM:-} == Apple_Terminal ||
        ( ${AGY_REQUIRE_AUTHENTICATED_UI_BOOTSTRAP:-} == 1 && -z ${TERM_PROGRAM:-} ) ]]; then
    claude_icon='✳'
    codex_icon='>_'
    agy_icon='✦'
  fi
  _agent_usage_waiting=()
  if [[ -f $weekly || -r $db || -d $cache || -f $reader ]]; then
    while read -r acct key pct age reset_mins; do
      tok="$(( 100 - pct ))%%"
      (( age > 60 )) && tok+="*"
      if (( reset_mins < 0 )); then
        reset="-"  # 未使用の枠: リセット予定なし
      elif (( reset_mins < 120 )); then
        reset="${reset_mins}m"
      elif (( reset_mins < 2880 )); then
        reset="$(( (reset_mins + 30) / 60 ))h"
      else
        reset="$(( (reset_mins + 720) / 1440 ))d"
      fi
      if (( pct >= 80 )); then
        tok="%F{red}${tok}%f"
      elif (( pct >= 50 )); then
        tok="%F{yellow}${tok}%f"
      fi
      tok+="%F{245}(${reset})%f"
      case $acct in
        personal) personal+=("${key}:${tok}") ;;
        team) team+=("${key}:${tok}") ;;
        codex) codex=$tok ;;
        grok) grok=$tok ;;
        mac-grok) [[ -n $grok ]] || grok=$tok ;;
        agy) agy+=("${key}:${tok}") ;;
        ultra) ultra="Ultra:${tok}" ;;
        cli-grok) cached_grok=$tok ;;
        cli-agy) cached_agy+=("${key}:${tok}") ;;
      esac
    done < <(
      [[ -r $db && -n $commands[sqlite3] ]] && sqlite3 -separator ' ' "file:$db?mode=ro" "
      SELECT CASE lower(u.provider) WHEN 'openai-codex' THEN 'codex' WHEN 'xai-oauth' THEN 'grok'
             WHEN 'antigravity-cli' THEN 'agy'
             WHEN 'google-ai-ultra' THEN 'ultra'
             WHEN 'anthropic' THEN COALESCE((
               -- ponytail: 個人組織は Anthropic 既定名 \"<email>'s Organization\" で判定。
               -- 個人組織を改名したら OMP 認証情報に組織種別が載るまで誤判定する。
               SELECT CASE WHEN json_extract(c.data, '\$.orgName') LIKE '%''s Organization'
                           THEN 'personal' ELSE 'team' END
               FROM auth_credentials c
               WHERE c.provider = 'anthropic'
                 AND json_extract(c.data, '\$.orgId')
                     = substr(u.account_key, instr(u.account_key, '|org:') + 5)
               LIMIT 1), 'gone') END AS acct,
             CASE lower(u.limit_id)
               WHEN 'anthropic:7d:fable' THEN 'F'
               WHEN 'anthropic:7d' THEN 'A'
               WHEN 'anthropic:5h' THEN 'S'
               WHEN 'antigravity-cli:gemini-weekly' THEN 'GW'
               WHEN 'antigravity-cli:gemini-5h' THEN 'G5'
               WHEN 'antigravity-cli:3p-weekly' THEN 'CW'
               WHEN 'antigravity-cli:3p-5h' THEN 'C5'
               ELSE 'C' END AS key,
             CAST(MAX(u.used_fraction)*100+0.5 AS INTEGER),
             CAST((strftime('%s','now')*1000 - MAX(u.recorded_at))/60000 AS INTEGER),
             COALESCE(CAST((MAX(u.resets_at) - strftime('%s','now')*1000)/60000 AS INTEGER), -1)
      FROM usage_history u
      -- 枠ごとの最新時刻は1回の走査で求める。行ごとの相関サブクエリは lower() で
      -- 索引が効かず、履歴の行数に比例して遅くなる（1.2万行で約0.3秒）。
      JOIN (SELECT lower(provider) AS p, account_key AS a, lower(limit_id) AS l,
                   MAX(recorded_at) AS r
            FROM usage_history GROUP BY p, a, l) m
        ON lower(u.provider)=m.p AND u.account_key=m.a
       AND lower(u.limit_id)=m.l AND u.recorded_at=m.r
      WHERE u.used_fraction BETWEEN 0 AND 1
        AND (u.resets_at > strftime('%s','now')*1000 OR
             (u.resets_at IS NULL AND u.recorded_at > (strftime('%s','now')-3600)*1000))
        AND ($devvm = 0 OR lower(u.provider) <> 'xai-oauth' OR EXISTS (
          SELECT 1 FROM auth_credentials WHERE provider = 'xai-oauth' AND disabled_cause IS NULL))
        AND (lower(u.provider) = 'google-ai-ultra' OR lower(u.limit_id) IN
            ('anthropic:7d:fable','anthropic:7d','anthropic:5h','openai-codex:primary',
             'xai-oauth:credits:1w','antigravity-cli:gemini-weekly','antigravity-cli:gemini-5h',
             'antigravity-cli:3p-weekly','antigravity-cli:3p-5h'))
      GROUP BY acct, key
      ORDER BY CASE key WHEN 'F' THEN 0 WHEN 'A' THEN 1 WHEN 'S' THEN 2
                        WHEN 'GW' THEN 3 WHEN 'G5' THEN 4 WHEN 'CW' THEN 5 WHEN 'C5' THEN 6
                        ELSE 7 END;" 2>/dev/null
      if [[ -f $weekly ]]; then
        jq -r '
          (now*1000) as $now | .[] | select(.provider == "xai-oauth") |
          select(.fetchedAt | numbers | . <= $now and . > $now-300000) |
          .limits[] | select(.id == "xai-oauth:credits:1w") |
          (.amount.usedFraction | numbers) as $used | .window.resetsAt as $reset |
          select($used >= 0 and $used <= 1) |
          select(($reset == null and $used == 0) or ($reset | numbers | . > $now)) |
          "mac-grok C \(($used*100)|round) 0 \(if $reset == null then -1 else (($reset-$now)/60000|floor) end)"
        ' "$weekly" 2>/dev/null
      fi
      zmodload zsh/datetime
      local file at
      for file in "$cache"/(grok|agy)(N.ms-600); do
        [[ $devvm == 1 && ${file:t} == grok ]] && continue
        while read -r key pct at; do
          [[ $key == (C|GW|G5|CW|C5) && $pct == <0-100> && $at == <-> ]] || continue
          (( at == 0 || at > EPOCHSECONDS )) || continue
          print -r -- "cli-${file:t} $key $pct 0 $(( at ? (at - EPOCHSECONDS) / 60 : -1 ))"
        done < "$file"
      done
    )
    setopt localoptions nomonitor
    for cli in grok agy; do
      [[ $cli == grok && ( -n $grok || $devvm == 1 ) ]] && continue
      [[ $cli == agy && $#agy != 0 ]] && continue
      [[ -x $HOME/.local/bin/$cli && -f $reader ]] || continue
      [[ -f $cache/$cli ]] || _agent_usage_waiting+=("$cache/$cli")
      recent=( "$cache/$cli.checked"(N.ms-300) )
      (( $#recent )) && continue
      "$HOME/.local/state/nix/profiles/dotfiles/bin/zsh" -f "$reader" "$cli" </dev/null &>/dev/null &!
    done
    (( $#agy )) || agy=("${cached_agy[@]}")
    [[ -z $ultra ]] || agy=("$ultra" "${agy[@]}")
    local unknown='%F{245}--%f'
    (( $#personal )) && parts+=("%F{208}${claude_icon}  Claude P %f  left: ${(j: :)personal}")
    (( $#team )) && parts+=("%F{208}${claude_icon}  Claude T %f  left: ${(j: :)team}")
    (( $#personal + $#team )) || parts+=("%F{208}${claude_icon}  Claude   %f  left: $unknown")
    parts+=("%F{cyan}${codex_icon} Codex    %f  left: ${codex:-$unknown}")
    parts+=("%F{magenta}𝕏  Grok     %f  left: ${grok:-${cached_grok:-$unknown}}")
    parts+=("%F{blue}${agy_icon}  Google AI%f  left: ${(j: :)agy:-$unknown}")
  fi
  export STARSHIP_AGENT_USAGE="$(print -P -- "${(pj:\n:)parts}")"
}
_agent_usage_precmd() {
  # 初回だけは CLI の結果が届いた次のプロンプトで反映する。
  local file
  for file in "${_agent_usage_waiting[@]}"; do
    [[ -f $file ]] && _agent_usage_refreshed_at=-60
  done
  if (( SECONDS - _agent_usage_refreshed_at >= 60 )); then
    _agent_usage_refresh
    _agent_usage_refreshed_at=$SECONDS
  fi
  return 0
}

unset STARSHIP_HOST STARSHIP_VM
if [[ -d /run/orbstack ]] && (( EUID != 0 )); then
  export STARSHIP_VM="${(%):-%m}"
elif [[ "$OSTYPE" == linux* || -n "$SSH_CONNECTION" ]] || (( EUID == 0 )); then
  export STARSHIP_HOST="${(%):-%n@%m }"
fi

# Only interactive launches in a managed guest. Leave explicit policies and automation alone.
if [[ -n $STARSHIP_VM && -f $HOME/.local/state/devvm/applied && -o interactive ]]; then
  _devvm_agent() {
    local cli=$1 arg
    shift
    if [[ -t 0 && -t 1 ]]; then
      for arg in "$@"; do
        case "$cli:$arg" in
          *:--model|*:--model=*|*:--effort|*:--effort=*|*:--add-dir|*:--add-dir=*|\
          claude:-c|claude:--continue|claude:-r|claude:--resume|\
          codex:-m|codex:--last|codex:--no-alt-screen|codex:--search|codex:-C|codex:--cd|\
          agy:-c|agy:--continue|agy:-r|agy:--conversation|agy:--resume|agy:-i|agy:--prompt-interactive) ;;
          claude:-*|codex:-*|agy:-*|*:login|*:logout|*:mcp|*:plugin|*:update|*:doctor|*:help|*:remote-control|\
          codex:exec|codex:e|codex:review|codex:app-server|codex:exec-server|codex:sandbox|codex:debug|\
          claude:auth|claude:agents|claude:rc|agy:acp|agy:server|agy:usage|agy:models)
            command "$cli" "$@"
            return ;;
        esac
      done
      case $cli in
        # Accepting the first-run dialog would write to the linked user settings.
        claude) set -- --dangerously-skip-permissions --settings '{"skipDangerousModePermissionPrompt":true}' "$@" ;;
        codex) set -- --dangerously-bypass-approvals-and-sandbox "$@" ;;
        agy) set -- --dangerously-skip-permissions "$@" ;;
      esac
    fi
    command "$cli" "$@"
  }
  claude() { _devvm_agent claude "$@" }
  codex() { _devvm_agent codex "$@" }
  agy() { _devvm_agent agy "$@" }
fi

# Treat review prompts as text, never as options that could enable more tools.
pi-review() {
  command pi --tools read,grep,find,ls --no-extensions --no-skills --no-session -- "$@"
}

# omp: ~ で起動しても temp ディレクトリへ自動退避せずカレントで開く。
# quota退避はOMP本体のusage-aware fallbackが全起動経路で処理する。
omp() {
  command omp --allow-home "$@"
}
# omp-repo: 指定した repository root から起動し、local memory を repository 単位に分離する。
omp-repo() {
  if (( $# == 0 )); then
    print -u2 'usage: omp-repo <repository-path> [omp-args...]'
    return 2
  fi
  local target="$1"
  shift
  if [[ ! -d "$target" ]]; then
    print -u2 "omp-repo: directory not found: $target"
    return 2
  fi
  local repo_root
  repo_root="$(command git -C "$target" rev-parse --show-toplevel 2>/dev/null)" || {
    print -u2 "omp-repo: not a git repository: $target"
    return 2
  }
  (
    builtin cd "$repo_root" || return 1
    command omp "$@"
  )
}
# omp-build: 非trivial実装を計画後にtask roleへ切り替えて実行する。
omp-build() {
  command omp --allow-home --prewalk --prewalk-into @task "$@"
}
# omp: マシンローカルのモデル設定オーバーレイ。ローカル LLM(ollama 等)を
# 入れたマシンだけ ~/.omp/agent/config.local.yml を置くと、共有 config.yml に
# deep-merge される(modelRoles の部分上書きが可能)。ファイルが無いのに
# PI_CONFIG_FILES を設定すると omp が起動エラーになるため、存在ガード必須。
# このファイルは dotfiles 管理外(マシン固有なので symlink しない)。
[[ -f "$HOME/.omp/agent/config.local.yml" ]] && export PI_CONFIG_FILES="$HOME/.omp/agent/config.local.yml"
# terminal-browser: デフォルトは display リフレッシュ(ProMotion=120fps) × Retina 2x で
# フレームを kitty graphics として herdr server → Ghostty に流すため、スクロール中に
# Ghostty のレンダラと herdr server が飽和してターミナル全体が重くなる
# (実測: 30fps+1x でも ghostty ~113% / herdr server ~61%)。観察・プレビュー用途には
# 30fps + 非Retina描画で十分。
export TERMINAL_BROWSER_FPS=30
export TERMINAL_BROWSER_RENDER_SCALE=1
alias ll='ls -la'
alias reload='source ~/.zshrc'
nix-curl() {
  local nix_bin="${commands[nix]:-/nix/var/nix/profiles/default/bin/nix}"
  local flake_dir="$HOME/dotfiles/nix"
  "$nix_bin" run --no-update-lock-file "path:${flake_dir:A}#curl" -- "$@"
}
alias claude-team='CLAUDE_CONFIG_DIR=~/.claude-team claude'
alias claude-personal='CLAUDE_CONFIG_DIR=~/.claude-personal claude'
alias openhack-team='CLAUDE_CONFIG_DIR="$HOME/.claude-team" OPENHACK_HOME="$HOME/.openhack-team" openhack'
alias openhack-personal='CLAUDE_CONFIG_DIR="$HOME/.claude-personal" OPENHACK_HOME="$HOME/.openhack-personal" openhack'

# JetBrains Context CLI (existing machines only; see docs/new-machine.md)
[[ -d "${HOME}/.jbcontext/bin" ]] && path+=("${HOME}/.jbcontext/bin")

# cd 自体を zoxide にする（通常のパスは従来どおり、それ以外は訪問履歴から飛ぶ）。
(( $+commands[zoxide] )) && eval "$(zoxide init zsh --cmd cd)"

# precmd/chpwd フックは環境変数と違い子シェルへ継承されないので、対話シェルごとに
# ここで張る。.zprofile には置かない: direnv 2.38 の hook は非対話シェルでは何もせず
# （`zsh -lc 'cd x && …'` で .envrc は読まれない）、login 対話シェルで二重起動になる。
(( $+commands[direnv] )) && eval "$(direnv hook zsh)"

# reload 時に ZLE widget のラッパーを重ねず、終了状態の取得を残量更新より先に行う。
add-zsh-hook -d precmd _agent_usage_precmd
(( $+functions[prompt_starship_precmd] )) || { (( $+commands[starship] )) && eval "$(starship init zsh)"; }
add-zsh-hook precmd _agent_usage_precmd

# zsh-syntax-highlighting はウィジェットをラップするため、Kiro post block を除き最後に読み込む。
[ -r "$_plugin_share/zsh-syntax-highlighting/zsh-syntax-highlighting.zsh" ] && \
  source "$_plugin_share/zsh-syntax-highlighting/zsh-syntax-highlighting.zsh"
unset _plugin_share
# Kiro CLI post block. Keep at the bottom of this file.
[[ -f "${HOME}/Library/Application Support/kiro-cli/shell/zshrc.post.zsh" ]] && builtin source "${HOME}/Library/Application Support/kiro-cli/shell/zshrc.post.zsh"
