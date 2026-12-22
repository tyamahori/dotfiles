p: let
  linux = p.stdenv.isLinux;
  mk = name: version: tag: asset: sha256: pextra:
    p.stdenvNoCC.mkDerivation {
      pname = name;
      inherit version;
      src = p.fetchurl { url = "https://github.com/${name}/${name}/releases/download/${tag}/${asset}"; inherit sha256; };
      nativeBuildInputs = pextra ++ p.lib.optional linux p.autoPatchelfHook;
      buildInputs = p.lib.optional linux p.stdenv.cc.cc.lib;
      sourceRoot = ".";
      dontStrip = true;
      dontFixup = !linux;
      installPhase = ''install -Dm755 ${name} "$out/bin/${name}"'';
    };
in {
  duckdb = mk "duckdb" "2.0.1" "v2.0.1" "duckdb-cli-${if linux then "linux" else "osx"}-arm64.tar.gz"
    (if linux then "84e37891fcc45c887e30220f51a4914995cd8174139e87f8efd311ac83c956a7" else "7809dc1ea9215db53f76bdd539e38186c2310b6a3b5800581bf65876048556aa") [];
  ast-grep = mk "ast-grep" "0.51.4" "0.51.4" "app-aarch64-${if linux then "unknown-linux-gnu" else "apple-darwin"}.zip"
    (if linux then "f69f77886e2facaf1ef953566f2dc50cbdc8a6ee0f491d77bbb213443fc7113b" else "84f40ecf1732d4c3adf62a1a5e4b4d02f825f05cf82acdfcd71a85e7100fea2c") [ p.unzip ];
}
