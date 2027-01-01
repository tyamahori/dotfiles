p: pins:
let
  linux = p.stdenv.hostPlatform.isLinux;
  mk =
    name: tag: asset: pextra:
    p.stdenvNoCC.mkDerivation {
      pname = name;
      inherit (pins.${name}) version;
      src = p.fetchurl {
        url = "https://github.com/${name}/${name}/releases/download/${tag}/${asset}";
        inherit (pins.${name}) hash;
      };
      nativeBuildInputs = pextra ++ p.lib.optional linux p.autoPatchelfHook;
      buildInputs = p.lib.optional linux p.stdenv.cc.cc.lib;
      sourceRoot = ".";
      dontStrip = true;
      dontFixup = !linux;
      installPhase = ''install -Dm755 ${name} "$out/bin/${name}"'';
    };
in
{
  duckdb = mk "duckdb" "v${pins.duckdb.version}" "duckdb-cli-${
    if linux then "linux" else "osx"
  }-arm64.tar.gz" [ ];
  ast-grep = mk "ast-grep" pins.ast-grep.version "app-aarch64-${
    if linux then "unknown-linux-gnu" else "apple-darwin"
  }.zip" [ p.unzip ];
}
