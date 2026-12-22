{
  description = "Pinned ARM64 command-line tools for the Devbox global profile";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/1e69be93f90631933f1b6cb823bc985c152d2575";

  outputs = { nixpkgs, ... }: {
    packages = nixpkgs.lib.genAttrs [ "aarch64-darwin" "aarch64-linux" ] (system: let
      pkgs = nixpkgs.legacyPackages.${system};
      binary = import ./binary.nix pkgs;
      source = import ./source.nix pkgs;
      cloud = import ./cloud.nix pkgs;
      # 15.2.0 fails the CoreText shaping tests on macOS.
      harfbuzz = if pkgs.stdenv.hostPlatform.isDarwin then pkgs.harfbuzz else source.harfbuzz;
    in {
      cli = pkgs.buildEnv {
        name = "upstream-cli-v1";
        pathsToLink = [ "/bin" "/share/dotnet" ];
        paths = [
          binary.duckdb
          binary.ast-grep
          cloud.gwscli
          cloud.session-manager-plugin
          (import ./sdk.nix pkgs)
          (import ./media.nix pkgs)
          harfbuzz.dev
          source.poppler-utils
          # Keep the system awk and Linux sg commands intact.
          (pkgs.linkFarm "cli-aliases" ({
            "bin/gawk" = "${source.gawk}/bin/gawk";
          } // pkgs.lib.optionalAttrs pkgs.stdenv.hostPlatform.isDarwin {
            "bin/sg" = "${binary.ast-grep}/bin/ast-grep";
          }))
        ];
      };
    });
  };
}
