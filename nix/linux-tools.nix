p:
let
  arm = p.stdenv.hostPlatform.isAarch64;
  arch = if arm then "arm64" else "x64";
  # Both CLIs ship their own patched Electron (Pixel), including native addons.
  pixel =
    name: version: base: hashes:
    p.stdenvNoCC.mkDerivation {
      pname = name;
      inherit version;
      src = p.fetchurl {
        url = "${base}/dl/stable/v${version}/${name}-linux-${arch}.tar.gz";
        hash = hashes.${arch};
      };
      nativeBuildInputs = [ p.autoPatchelfHook ];
      buildInputs = with p; [
        stdenv.cc.cc.lib
        alsa-lib
        at-spi2-core
        cairo
        cups
        dbus
        expat
        glib
        gtk3
        libdrm
        libgbm
        libX11
        libXcomposite
        libXdamage
        libXext
        libXfixes
        libXrandr
        libxcb
        libxkbcommon
        nspr
        nss
        pango
        systemd
        zlib
      ];
      dontStrip = true;
      installPhase = ''
        mkdir -p "$out/libexec/${name}" "$out/bin"
        cp -R . "$out/libexec/${name}/"
        ln -s "../libexec/${name}/bin/${name}" "$out/bin/${name}"
      ''
      + p.lib.optionalString (name == "tode") ''
        substituteInPlace "$out/libexec/tode/bin/tode" \
          --replace-fail '$HOME/.local/lib/tode' "$out/libexec/tode"
      '';
    };
in
[
  # Private reverse-forward listener only; don't replace the distro SSH client.
  (p.linkFarm "devvm-ssh" {
    "bin/devvm-sshd" = "${p.openssh}/bin/sshd";
    "bin/devvm-nc" = "${p.netcat-openbsd}/bin/nc";
  })
  # Keep the unversioned python and python3 commands under uv's control.
  (p.linkFarm "python314-cli" {
    "bin/python3.14" = "${p.python314}/bin/python3.14";
  })
  (
    (p.buildDotnetGlobalTool {
      pname = "intent-cli";
      nugetName = "JTechJapan.IntentSystem.Cli";
      version = "0.32.1";
      nugetHash = "sha512-OKMlNmXuhhbG5gah1v+/iuZtXqJXKwIQqpOfJIDlCkSVLVOPpB0fyN4jfaIXJlc9Z8ySSCstra8cHpkaJIONQQ==";
      dotnet-sdk = p.dotnetCorePackages.sdk_10_0-bin;
      dotnet-runtime = p.dotnetCorePackages.runtime_10_0-bin;
    }).overrideAttrs
      {
        # The profile's newer SDK does not include the .NET 10 runtime.
        useDotnetFromEnv = false;
      }
  )
  (p.stdenvNoCC.mkDerivation {
    pname = "code-tunnel";
    version = "1.151.1";
    src = p.fetchurl {
      url = "https://vscode.download.prss.microsoft.com/dbazure/download/stable/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/vscode_cli_alpine_${arch}_cli.tar.gz";
      hash =
        if arm then
          "sha256-qUBNy1hrVFlNfiF9Gsvp+O77NAulp4BYhI3IRYu92Jo="
        else
          "sha256-gbBWbpo7ACagyvyLcGcllbp4l6P6BkvyoafnDdxiMRo=";
    };
    sourceRoot = ".";
    installPhase = ''install -Dm755 code "$out/bin/code-tunnel"'';
  })
  (p.stdenvNoCC.mkDerivation rec {
    pname = "jbcontext";
    version = "0.9.29.2276";
    src = p.fetchurl {
      url = "https://download.jetbrains.com/jetbrains-context/builds/v${version}/context-native-linux-${arch}-${version}";
      hash =
        if arm then
          "sha256-wf28FpFYfmNiMFHmtRUvAlhjO8h7n2nZnzIoLwgp9fk="
        else
          "sha256-o5S2hgH4gyOyss7HLOIzIQ8k1lCk61Rcjfi4QTIactE=";
    };
    nativeBuildInputs = [ p.autoPatchelfHook ];
    buildInputs = [
      p.stdenv.cc.cc.lib
      p.zlib
    ];
    dontUnpack = true;
    dontStrip = true;
    installPhase = ''install -Dm755 "$src" "$out/bin/jbcontext"'';
  })
  (pixel "terminal-browser" "0.19.0" "https://terminal-browser.sh/install" {
    arm64 = "sha256-N4jRXAyAydsl4KzEUyp/JQsMaSB5qMmqpRfEvy0tZE8=";
    x64 = "sha256-kkRmG3kFxS3x1Up7HoZHsxasgeMXPIspcbZXl3LR2ns=";
  })
  (pixel "tode" "0.4.7" "https://tode-releases.zenbu-labs.workers.dev" {
    arm64 = "sha256-a9rQiO0i+b6Q4TDX4TjiZu//gFrOIVHbK5VmKXXbxNk=";
    x64 = "sha256-gh0S1R3NtZUzNJDF/7YbK8o4vSqDiBJV6hI4p6Td2GU=";
  })
]
