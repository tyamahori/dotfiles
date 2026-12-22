{
  description = "Apple Silicon CLI tools for the Devbox global profile";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/1e69be93f90631933f1b6cb823bc985c152d2575";

  outputs = { nixpkgs, ... }: let
    pkgs = nixpkgs.legacyPackages.aarch64-darwin;
    ax = pkgs.fetchurl {
      url = "https://github.com/yusukebe/ax/releases/download/v0.1.25/ax-darwin-arm64";
      sha256 = "94633f9d61c743cffcf51e5338289d974c21428efb70bd2995e6c6ec13e062c1";
    };
    sentry = pkgs.fetchurl {
      url = "https://github.com/getsentry/toolkit/releases/download/cli@4.9.0/sentry-darwin-arm64.gz";
      sha256 = "bd497f96dae91de54e0693d3c5ac7f42a56100a75efddc35872b80a5cec8debc";
    };
    sonar = pkgs.fetchurl {
      url = "https://binaries.sonarsource.com/Distribution/sonarqube-cli/1.15.0.19232/macos/sonarqube-cli-1.15.0.19232-macos-arm64.bin";
      sha256 = "3cf43359725533fa4691f3af853db96206348253b1db488f03bdc2e7a7da4fa2";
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
