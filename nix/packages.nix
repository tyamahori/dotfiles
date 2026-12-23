inputs: system:
let
  p = inputs.nixpkgs.legacyPackages.${system};
  names = builtins.fromJSON (builtins.readFile ./packages.json);
  ci = builtins.fromJSON (builtins.readFile ./ci-pins.json);
  # Release downloads and the Biome schema must advance with their CI pins.
  package = name:
    if name == "mas" then inputs.masPkgs.legacyPackages.${system}.mas
    else if name == "jdk27" then p.linkFarm "jdk27-profile" {
      bin = "${p.jdk27.home}/bin";
      "libexec/jdk" = p.jdk27.home;
    }
    else if name == "nss_latest" then p.nss_latest.tools
    else if ci ? ${name} then
      let
        source = if name == "hadolint" then inputs.hadolintPkgs else inputs.lintPkgs;
        tool = source.legacyPackages.${system}.${name};
      in if tool.version == ci.${name} then tool
         else throw "${name} ${tool.version} differs from CI ${ci.${name}}"
    else p.${name};
  os = if p.stdenv.hostPlatform.isDarwin then names.darwin else names.linux;
in map package (names.common ++ os ++ (names.${system} or []))
