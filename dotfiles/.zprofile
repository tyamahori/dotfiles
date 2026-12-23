# Kiro CLI pre block. Keep at the top of this file.
[[ -f "${HOME}/Library/Application Support/kiro-cli/shell/zprofile.pre.zsh" ]] && builtin source "${HOME}/Library/Application Support/kiro-cli/shell/zprofile.pre.zsh"






# Run the installer's once-per-shell setup before ordering PATH. Otherwise
# /etc/zshrc can put an older ~/.nix-profile ahead of our tools.
[[ -r /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh ]] && source /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh
[ -x /opt/homebrew/bin/brew ] && eval "$(/opt/homebrew/bin/brew shellenv)"

# OrbStack をアンインストールしても ~/.orbstack/bin は壊れた symlink のまま残り、
# Docker Desktop の docker（/usr/local/bin）より先に解決されてしまう。
# orb の実体がある（-: symlink をたどる、*: 実行可能）ときだけ足す。
typeset -U path PATH
path=(
        $HOME/.npm-global/bin
        $PNPM_HOME/bin
        $HOME/go/bin
        $HOME/.local/bin
        $HOME/.orbstack/bin/orb(N-*:h)
        $HOME/.local/state/nix/profiles/dotfiles/bin
        $HOME/.bun/bin
        $HOME/.dotnet/tools
        /opt/homebrew/bin(N-/)
        $path
)


# Added by OrbStack: command-line tools and integration
# This won't be added again if you remove it.
[[ -x ~/.orbstack/bin/orb ]] && source ~/.orbstack/shell/init.zsh 2>/dev/null || :




# Kiro CLI post block. Keep at the bottom of this file.
[[ -f "${HOME}/Library/Application Support/kiro-cli/shell/zprofile.post.zsh" ]] && builtin source "${HOME}/Library/Application Support/kiro-cli/shell/zprofile.post.zsh"
