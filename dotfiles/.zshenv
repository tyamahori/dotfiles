# Sourced by every zsh (interactive, `zsh -c`, scripts) — keep this minimal.

# Hand off the system shell to the Nix Zsh built for fzf-tab before login hooks run.
# Leave scripts, -c commands and recovery shells (/bin/zsh -f) alone.
# Let terminal integrations that source this file finish their own startup.
if [[ -o interactive && -t 0 && $EUID != 0 &&
      $ZSH_EVAL_CONTEXT == file && ! -v ZSH_EXECUTION_STRING && ! -v ZSH_SCRIPT &&
      ( $OSTYPE == darwin* && $module_path[1] == /usr/lib/zsh/* ||
        $OSTYPE == linux* && $module_path[1] == /usr/lib/*-linux-gnu/zsh/* ) &&
      -x $HOME/.local/state/nix/profiles/dotfiles/bin/zsh ]]; then
  if [[ -o login ]]; then
    exec "$HOME/.local/state/nix/profiles/dotfiles/bin/zsh" -l
  else
    exec "$HOME/.local/state/nix/profiles/dotfiles/bin/zsh"
  fi
fi

# Kiro's qterm wrapper would become the pane's foreground process as
# "zsh (kiro-cli-term)", and `herdr agent start` then rejects the pane with
# agent_pane_busy. Must run before the Kiro pre block in .zprofile.
[[ $TERM_PROGRAM == herdr ]] && export Q_TERM_DISABLED=1

# Only direct `php -S` launches on macOS and in managed guests, including `zsh -lc`.
if (( EUID != 0 )) && [[ $OSTYPE == darwin* || ( -d /run/orbstack && -f $HOME/.local/state/devvm/applied ) ]]; then
  php() {
    if [[ ${1-} != -S ]]; then
      command php "$@"
      return
    fi
    shift
    # Bind port zero directly: reserving and releasing a port first would race.
    if (( $# == 0 )) || [[ $1 == -* ]]; then
      set -- 127.0.0.1:0 "$@"
    fi
    PHP_CLI_SERVER_WORKERS=${PHP_CLI_SERVER_WORKERS:-4} \
      command php -c "$HOME/dotfiles/tools/php/devvm-server.ini" -S "$@"
  }
fi

# Standalone apphosts cannot discover the SDK in the Nix store via PATH.
if [[ -z $DOTNET_ROOT && -x $HOME/.local/state/nix/profiles/dotfiles/share/dotnet/dotnet ]]; then
  export DOTNET_ROOT="$HOME/.local/state/nix/profiles/dotfiles/share/dotnet"
fi

# Keep the system defaults and inherited desktop data directories available.
typeset -U xdg_data_dirs
xdg_data_dirs=("$HOME/.local/state/nix/profiles/dotfiles/share" "${(@s.:.)${XDG_DATA_DIRS:-/usr/local/share:/usr/share}}")
export XDG_DATA_DIRS="${(j.:.)xdg_data_dirs}"
unset xdg_data_dirs

# Keep sandbox writes out of the host's uv cache.
if [[ ( $CODEX_SANDBOX == seatbelt || $SANDBOX_RUNTIME == 1 ) &&
      -z $UV_CACHE_DIR && $TMPDIR == /* && -O $TMPDIR && -w $TMPDIR ]]; then
  if [[ $CODEX_SANDBOX == seatbelt ]]; then
    export UV_CACHE_DIR="${TMPDIR%/}/codex-uv-${${CODEX_THREAD_ID:-sandbox}:t}"
  elif [[ $OSTYPE == darwin* && $CLAUDECODE == 1 && $SANDBOX_RUNTIME == 1 && -n $CLAUDE_CODE_SESSION_ID ]]; then
    export UV_CACHE_DIR="${TMPDIR%/}/claude-uv-${CLAUDE_CODE_SESSION_ID:t}"
  fi
fi

# pnpm's project-aware node shim lives in its platform-specific global bin.
if [[ $OSTYPE == darwin* ]]; then
  export PNPM_HOME=${PNPM_HOME:-$HOME/Library/pnpm}
else
  export PNPM_HOME=${PNPM_HOME:-${XDG_DATA_HOME:-$HOME/.local/share}/pnpm}
fi

# Non-login `zsh -c` launched by GUI apps (Antigravity.app, IDEs) inherits
# launchd's bare PATH (/usr/bin:/bin:/usr/sbin:/sbin) and skips .zprofile.
# Insert existing user toolchain directories ahead of /usr/bin without
# spawning subprocesses, overriding caller-prepended entries, or touching
# hermetic test PATHs that omit /usr/bin.
if [[ ! -o login ]] && (( ${path[(I)/usr/bin]} )); then
  typeset -U path PATH
  () {
    local idx=${path[(i)/usr/bin]}
    local -a prefix=()
    (( idx > 1 )) && prefix=("${(@)path[1,idx-1]}")
    path=(
      "${prefix[@]}"
      $HOME/.npm-global/bin(N-/)
      $PNPM_HOME/bin(N-/)
      $HOME/go/bin(N-/)
      $HOME/.local/bin(N-/)
      $HOME/.orbstack/bin/orb(N-*:h)
      $HOME/.local/state/nix/profiles/dotfiles/bin(N-/)
      /nix/var/nix/profiles/default/bin(N-/)
      $HOME/.bun/bin(N-/)
      $HOME/.dotnet/tools(N-/)
      /opt/homebrew/bin(N-/)
      /usr/local/bin(N-/)
      "${(@)path[idx,-1]}"
    )
  }
fi
