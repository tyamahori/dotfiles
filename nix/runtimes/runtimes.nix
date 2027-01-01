pkgs: pins:
let
  inherit (pkgs.lib.versions) majorMinor;
  goSeries = builtins.replaceStrings [ "." ] [ "_" ] (majorMinor pins.go.version);
  goBase = pkgs."go_${goSeries}" or pkgs.go;
  phpSeries = builtins.replaceStrings [ "." ] [ "" ] (majorMinor pins.php.version);
  phpBase = pkgs."php${phpSeries}" or pkgs.php;

  # Nixpkgs may encode the same SHA-256 in hex or SRI.
  checked =
    pin: hash: package:
    if
      builtins.convertHash {
        inherit hash;
        hashAlgo = "sha256";
        toHashFormat = "sri";
      } == pin.hash
    then
      package
    else
      throw "Unexpected nixpkgs source digest for ${package.name}";

  zsh =
    if pkgs.zsh.version == pins.zsh.version then
      checked pins.zsh pkgs.zsh.src.outputHash pkgs.zsh
    else
      pkgs.zsh.overrideAttrs (_: {
        inherit (pins.zsh) version;
        src = pkgs.fetchurl {
          urls = map (dir: "https://www.zsh.org/pub/${dir}zsh-${pins.zsh.version}.tar.xz") [
            ""
            "old/"
          ];
          inherit (pins.zsh) hash;
        };
      });

  go =
    if goBase.version == pins.go.version then
      checked pins.go goBase.src.outputHash goBase
    else
      goBase.overrideAttrs (_: {
        inherit (pins.go) version;
        src = pkgs.fetchurl {
          url = "https://go.dev/dl/go${pins.go.version}.src.tar.gz";
          inherit (pins.go) hash;
        };
      });

  php =
    if phpBase.version == pins.php.version then
      checked pins.php phpBase.unwrapped.src.outputHash phpBase
    else
      phpBase.buildEnv {
        inherit (pins.php) version hash;
      };
  composer =
    if
      phpBase.version == pins.php.version && php.packages.composer.version == pins.composer.version
    then
      checked pins.composer php.packages.composer.pharHash php.packages.composer
    else
      pkgs.callPackage (pkgs.path + "/pkgs/build-support/php/pkgs/composer-phar.nix") {
        inherit php;
        inherit (pins.composer) version;
        pharHash = pins.composer.hash;
      };
in
{
  inherit
    zsh
    go
    php
    composer
    ;
  # The native completion module compiles against Zsh's source tree.
  zsh-fzf-tab = pkgs.zsh-fzf-tab.override { inherit zsh; };
  gopls = import ./gopls.nix pkgs go pins.gopls;
}
