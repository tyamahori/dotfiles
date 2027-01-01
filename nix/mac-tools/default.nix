pkgs:
let
  pins = builtins.fromJSON (builtins.readFile ./darwin.json);
  ax = pkgs.fetchurl {
    url = "https://github.com/yusukebe/ax/releases/download/v${pins.ax.version}/ax-darwin-arm64";
    inherit (pins.ax) hash;
  };
  nuDir = "nu-${pins.nu.version}-aarch64-apple-darwin";
  nu = pkgs.fetchurl {
    url = "https://github.com/nushell/nushell/releases/download/${pins.nu.version}/${nuDir}.tar.gz";
    inherit (pins.nu) hash;
  };
  sentry = pkgs.fetchurl {
    url = "https://github.com/getsentry/toolkit/releases/download/cli@${pins.sentry.version}/sentry-darwin-arm64.gz";
    inherit (pins.sentry) hash;
  };
  sonar = pkgs.fetchurl {
    url = "https://binaries.sonarsource.com/Distribution/sonarqube-cli/${pins.sonar.version}/macos/sonarqube-cli-${pins.sonar.version}-macos-arm64.bin";
    inherit (pins.sonar) hash;
  };
in
pkgs.runCommand "mac-tools-v1"
  {
    nativeBuildInputs = [ pkgs.installShellFiles ];
  }
  ''
    mkdir -p "$out/bin"
    # Keep Homebrew's command names without shadowing the BSD utilities.
    ln -s ${pkgs.coreutils-prefixed}/bin/g* "$out/bin/"
    for name in b2sum base32 basenc factor hostid nproc numfmt pinky ptx shred shuf tac timeout; do
      ln -s "g$name" "$out/bin/$name"
    done
    ln -s ${pkgs.gnused}/bin/sed "$out/bin/gsed"
    ln -s ${pkgs.diffutils}/bin/diff "$out/bin/gdiff"
    printf 'a \n' > spaced
    printf 'a\n' > plain
    "$out/bin/gdiff" -Z spaced plain
    "$out/bin/gsed" -z 's/ //g' spaced | "$out/bin/gdiff" - plain
    test "$("$out/bin/gdate" -u -d @0 +%F)" = 1970-01-01
    mkdir -p "$out/share/man/man1"
    ln -s ${pkgs.gnused}/share/man/man1/sed.1.gz "$out/share/man/man1/gsed.1.gz"
    # nixpkgs omits this completion to avoid a collision with tmuxp.
    installShellCompletion --cmd tmuxp --zsh ${pkgs.zsh-completions.src}/src/_tmuxp
    install -m755 ${ax} "$out/bin/ax"
    tar -xzf ${nu} ${nuDir}/nu
    install -m755 ${nuDir}/nu "$out/bin/nu"
    install -m755 ${sonar} "$out/bin/sonar"
    gzip -dc ${sentry} > "$out/bin/sentry"
    chmod +x "$out/bin/sentry"
    ln -s sentry "$out/bin/sentry-cli"
    export HOME="$TMPDIR"
    test "$("$out/bin/nu" --version)" = "${pins.nu.version}"
    for shell in bash zsh fish; do
      "$out/bin/sentry" cli completion "$shell" > "sentry.$shell"
      installShellCompletion --cmd sentry "--$shell" "sentry.$shell"
    done
  ''
