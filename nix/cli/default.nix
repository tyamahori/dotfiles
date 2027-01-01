pkgs:
let
  pins = builtins.fromJSON (
    builtins.readFile (if pkgs.stdenv.hostPlatform.isDarwin then ./darwin.json else ./linux.json)
  );
  binary = import ./binary.nix pkgs pins;
  source = import ./source.nix pkgs pins;
  cloud = import ./cloud.nix pkgs pins;
  # 15.2.0 fails the CoreText shaping tests on macOS.
  harfbuzz = if pkgs.stdenv.hostPlatform.isDarwin then pkgs.harfbuzz else source.harfbuzz;
in
pkgs.buildEnv {
  name = "upstream-cli-v1";
  pathsToLink = [
    "/bin"
    "/share/dotnet"
  ];
  paths = [
    binary.duckdb
    binary.ast-grep
    cloud.gwscli
    cloud.session-manager-plugin
    (import ./sdk.nix pkgs pins.dotnet)
    (import ./media.nix pkgs pins.ffmpeg)
    (harfbuzz.override {
      withCairo = true;
      withRaster = true;
      withVector = true;
    }).dev
    source.poppler-utils
    # Keep the system awk and Linux sg commands intact.
    (pkgs.linkFarm "cli-aliases" (
      {
        "bin/gawk" = "${source.gawk}/bin/gawk";
      }
      // pkgs.lib.optionalAttrs pkgs.stdenv.hostPlatform.isDarwin {
        "bin/sg" = "${binary.ast-grep}/bin/ast-grep";
      }
    ))
  ];
}
