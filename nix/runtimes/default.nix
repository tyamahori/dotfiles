pkgs:
let
  pins = builtins.fromJSON (builtins.readFile (./. + "/${pkgs.stdenv.hostPlatform.system}.json"));
  tools = import ./runtimes.nix pkgs pins;
in
pkgs.buildEnv {
  name = "runtimes";
  # The distro shell can use fzf-tab's pure Zsh fallback but not Nix glibc.
  paths =
    builtins.attrValues tools
    ++ pkgs.lib.optional pkgs.stdenv.hostPlatform.isLinux (
      pkgs.runCommand "fzf-tab-pure" { } ''
        dest=$out/share/fzf-tab-pure
        mkdir -p "$dest"
        cp ${tools.zsh-fzf-tab}/share/fzf-tab/fzf-tab.zsh "$dest/"
        ln -s ${tools.zsh-fzf-tab}/share/fzf-tab/lib "$dest/lib"
      ''
    );
}
