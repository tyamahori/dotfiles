{
  description = "Apple Silicon CLI tools for the Devbox global profile";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/1e69be93f90631933f1b6cb823bc985c152d2575";

  outputs = { nixpkgs, ... }: let
    pkgs = nixpkgs.legacyPackages.aarch64-darwin;
    pins = builtins.fromJSON (builtins.readFile ./darwin.json);
    ax = pkgs.fetchurl {
      url = "https://github.com/yusukebe/ax/releases/download/v${pins.ax.version}/ax-darwin-arm64";
      inherit (pins.ax) hash;
    };
    sentry = pkgs.fetchurl {
      url = "https://github.com/getsentry/toolkit/releases/download/cli@${pins.sentry.version}/sentry-darwin-arm64.gz";
      inherit (pins.sentry) hash;
    };
    sonar = pkgs.fetchurl {
      url = "https://binaries.sonarsource.com/Distribution/sonarqube-cli/${pins.sonar.version}/macos/sonarqube-cli-${pins.sonar.version}-macos-arm64.bin";
      inherit (pins.sonar) hash;
    };
  in {
    packages.aarch64-darwin.tools = pkgs.runCommand "mac-tools-v1" {
      nativeBuildInputs = [ pkgs.installShellFiles ];
    } ''
      mkdir -p "$out/bin"
      # Keep Homebrew's command names without shadowing the BSD utilities.
      ln -s ${pkgs.coreutils-prefixed}/bin/g* "$out/bin/"
      for name in b2sum base32 basenc factor hostid nproc numfmt pinky ptx shred shuf tac timeout; do
        ln -s "g$name" "$out/bin/$name"
      done
      ln -s ${pkgs.gnused}/bin/sed "$out/bin/gsed"
      mkdir -p "$out/share/man/man1"
      ln -s ${pkgs.gnused}/share/man/man1/sed.1.gz "$out/share/man/man1/gsed.1.gz"
      # nixpkgs omits this completion to avoid a collision with tmuxp.
      installShellCompletion --cmd tmuxp --zsh ${pkgs.zsh-completions.src}/src/_tmuxp
      install -m755 ${ax} "$out/bin/ax"
      install -m755 ${sonar} "$out/bin/sonar"
      gzip -dc ${sentry} > "$out/bin/sentry"
      chmod +x "$out/bin/sentry"
      ln -s sentry "$out/bin/sentry-cli"
      export HOME="$TMPDIR"
      for shell in bash zsh fish; do
        "$out/bin/sentry" cli completion "$shell" > "sentry.$shell"
        installShellCompletion --cmd sentry "--$shell" "sentry.$shell"
      done
    '';
  };
}
