inputs: system:
let
  p = inputs.nixpkgs.legacyPackages.${system};
  names = builtins.fromJSON (builtins.readFile ./packages.json);
  ci = builtins.fromJSON (builtins.readFile ./ci-pins.json);
  unfree = {
    _1password-cli = "1password-cli";
    cursor-cli = "cursor-cli";
    intelephense = "intelephense";
    sonarqube-cli = "sonarqube-cli";
  };
  licensed = import inputs.nixpkgs {
    inherit system;
    config.allowUnfreePackages = builtins.attrValues unfree;
  };
  # Release downloads and the Biome schema must advance with their CI pins.
  package =
    name:
    if name == "aws2-wrap" then
      p.python3Packages.buildPythonApplication rec {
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
    # Keep Ubuntu's cc, cpp and ld as the defaults for native builds.
    else if name == "clang" then
      p.linkFarm "clang-cli" {
        "bin/clang" = "${p.clang}/bin/clang";
      }
    # Cursor's own updater would replace Grok's agent command.
    else if name == "cursor-cli" then
      p.writeShellScriptBin "cursor-agent" ''
        exec ${licensed.cursor-cli}/bin/cursor-agent --disable-auto-update "$@"
      ''
    else if name == "gawk" then
      p.linkFarm "gawk-cli" {
        "bin/gawk" = "${p.gawk}/bin/gawk";
      }
    else if name == "harfbuzz" then
      (p.harfbuzz.override {
        withCairo = true;
        withRaster = true;
        withVector = true;
      }).dev
    else if unfree ? ${name} then
      licensed.${name}
    else if name == "gnupg_25_experimental" && p.stdenv.hostPlatform.isLinux then
      p.gnupg_25_experimental.overrideAttrs (old: {
        configureFlags = old.configureFlags ++ [ "--with-pinentry-pgm=${p.pinentry-curses}/bin/pinentry" ];
      })
    else if name == "trafilatura" then
      p.python3Packages.toPythonApplication p.python3Packages.trafilatura
    else if name == "mas" then
      inputs.masPkgs.legacyPackages.${system}.mas
    else if name == "jdk27" then
      p.linkFarm "jdk27-profile" {
        bin = "${p.jdk27.home}/bin";
        "libexec/jdk" = p.jdk27.home;
      }
    else if name == "nss_latest" then
      p.nss_latest.tools
    else if ci ? ${name} then
      let
        source = if name == "hadolint" then inputs.hadolintPkgs else inputs.lintPkgs;
        tool = source.legacyPackages.${system}.${name};
      in
      if tool.version == ci.${name} then
        tool
      else
        throw "${name} ${tool.version} differs from CI ${ci.${name}}"
    else
      p.${name};
  os = if p.stdenv.hostPlatform.isDarwin then names.darwin else names.linux;
in
map package (names.common ++ os ++ (names.${system} or [ ]))
++ p.lib.optionals p.stdenv.hostPlatform.isLinux (import ./linux-tools.nix p)
