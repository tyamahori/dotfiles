p: pins:
let
  linux = p.stdenv.hostPlatform.isLinux;
  archive =
    name:
    let
      pin = pins.${name};
    in
    p.fetchurl { inherit (pin) url hash; };
  native =
    name: installPhase:
    p.stdenvNoCC.mkDerivation {
      pname = name;
      inherit (pins.${name}) version;
      src = archive name;
      nativeBuildInputs =
        p.lib.optional linux p.autoPatchelfHook
        ++ p.lib.optional (name == "gh" && !linux) p.unzip
        ++ p.lib.optional (builtins.elem name [
          "pnpm"
          "gh"
          "copilot"
          "herdr"
        ]) p.makeWrapper;
      buildInputs = p.lib.optionals linux [
        p.stdenv.cc.cc.lib
        p.zlib
        p.openssl
      ];
      dontUnpack = name == "herdr" || name == "sentry";
      sourceRoot = ".";
      dontStrip = true;
      dontFixup = !linux;
      inherit installPhase;
    };
  binary = name: path: native name ''install -Dm755 ${path} "$out/bin/${name}"'';
  pyright =
    if pins.pyright ? url then
      p.stdenvNoCC.mkDerivation {
        pname = "pyright";
        inherit (pins.pyright) version;
        src = archive "pyright";
        nativeBuildInputs = [ p.makeWrapper ];
        installPhase = ''
          mkdir -p "$out/lib/pyright"
          cp -R dist *.js package.json "$out/lib/pyright/"
          makeWrapper ${p.nodejs}/bin/node "$out/bin/pyright" --add-flags "$out/lib/pyright/index.js"
          makeWrapper ${p.nodejs}/bin/node "$out/bin/pyright-langserver" --add-flags "$out/lib/pyright/langserver.index.js"
        '';
      }
    else if
      p.pyright.version == pins.pyright.version && p.pyright.src.outputHash == pins.pyright.hash
    then
      p.pyright
    else
      throw "Pyright bootstrap source changed";
in
{
  inherit pyright;
  ccusage = binary "ccusage" "package/bin/ccusage";
  copilot = native "copilot" ''
    install -Dm755 copilot "$out/bin/copilot"
    wrapProgram "$out/bin/copilot" --add-flags --no-auto-update
  '';
  gh = native "gh" ''
    install -Dm755 gh_*/bin/gh "$out/bin/gh"
    wrapProgram "$out/bin/gh" --set-default GH_TELEMETRY false
    cp -R gh_*/share "$out/"
  '';
  hunk = native "hunk" ''
    install -Dm755 hunkdiff-*/hunk "$out/bin/hunk"
    cp -R hunkdiff-*/skills "$out/"
    test -f "$out/skills/hunk-review/SKILL.md"
  '';
  jj = binary "jj" "jj";
  tsc = native "tsc" ''
    mkdir -p "$out/bin" "$out/lib"
    mv package/lib "$out/lib/typescript"
    chmod +x "$out/lib/typescript/tsc"
    ln -s ../lib/typescript/tsc "$out/bin/tsc"
  '';
  uv = native "uv" ''
    install -Dm755 uv-*/uv "$out/bin/uv"
    install -Dm755 uv-*/uvx "$out/bin/uvx"
  '';
  pnpm = native "pnpm" ''
    install -Dm755 pnpm "$out/libexec/pnpm"
    cp -R dist "$out/libexec/"
    mkdir -p "$out/bin"
    ln -s ../libexec/pnpm "$out/bin/pnpm"
    ln -s pnpm "$out/bin/pn"
    makeWrapper "$out/bin/pnpm" "$out/bin/pnpx" --add-flags dlx
    ln -s pnpx "$out/bin/pnx"
  '';
  dlv = native "dlv" ''
    install -Dm755 dlv "$out/bin/dlv"
    ln -s dlv "$out/bin/dlv-dap"
  '';
  zizmor = binary "zizmor" "zizmor";
  gitleaks = binary "gitleaks" "gitleaks";
}
// p.lib.optionalAttrs (pins ? gwscli) {
  inherit (import ../cli/cloud.nix p pins) gwscli;
}
// p.lib.optionalAttrs linux {
  portless = p.stdenvNoCC.mkDerivation {
    pname = "portless";
    inherit (pins.portless) version;
    src = archive "portless";
    nativeBuildInputs = [ p.makeWrapper ];
    installPhase = ''
      mkdir -p "$out/lib/portless"
      cp -R package.json dist "$out/lib/portless/"
      makeWrapper ${p.nodejs}/bin/node "$out/bin/portless" --add-flags "$out/lib/portless/dist/cli.js"
    '';
  };
  sentry = native "sentry" ''
    install -Dm755 "$src" "$out/bin/sentry"
    ln -s sentry "$out/bin/sentry-cli"
  '';
  herdr = native "herdr" ''
    install -Dm755 "$src" "$out/bin/herdr"
    wrapProgram "$out/bin/herdr" --suffix PATH : ${
      p.lib.makeBinPath [
        p.python3Minimal
        p.libnotify
      ]
    }
  '';
}
