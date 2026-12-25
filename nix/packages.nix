inputs: system:
let
  p = inputs.nixpkgs.legacyPackages.${system};
  names = builtins.fromJSON (builtins.readFile ./packages.json);
  ci = builtins.fromJSON (builtins.readFile ./ci-pins.json);
  # Release downloads and the Biome schema must advance with their CI pins.
  package = name:
    if name == "aws2-wrap" then p.python3Packages.buildPythonApplication rec {
      pname = "aws2-wrap";
      version = "1.4.0";
      src = p.fetchPypi {
        inherit pname version;
        hash = "sha256-d2E64TQjpkB+eXYL3TWEPd0ShhJnKgrTqTTsredqp/w=";
      };
      pyproject = true;
      build-system = [ p.python3Packages.setuptools ];
      dependencies = [ p.python3Packages.psutil ];
      # Isolate this interpreter without changing PATH or PYTHONNOUSERSITE for --exec.
      dontWrapPythonPrograms = true;
      postFixup = ''
        buildPythonPath "$out ''${pythonPath[*]}"
        patchPythonScript "$out/bin/aws2-wrap"
        substituteInPlace "$out/bin/aws2-wrap" \
          --replace-fail "#!${p.python3.interpreter}" "#!${p.python3.interpreter} -I"
      '';
    }
    else if name == "_1password-cli" then (import inputs.nixpkgs {
      inherit system;
      config.allowUnfreePackages = [ "1password-cli" ];
    })._1password-cli
    else if name == "mas" then inputs.masPkgs.legacyPackages.${system}.mas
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
