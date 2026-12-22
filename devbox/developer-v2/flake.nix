{
  description = "Developer CLIs from pinned upstream releases";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs = { nixpkgs, ... }: {
    packages = nixpkgs.lib.genAttrs [ "aarch64-darwin" "aarch64-linux" "x86_64-linux" ] (system: let
      pkgs = nixpkgs.legacyPackages.${system};
      pins = builtins.fromJSON (builtins.readFile (./. + "/${system}.json"));
      tools = import ./tools.nix pkgs pins;
    in tools // {
      developer = pkgs.buildEnv {
        name = "developer";
        paths = builtins.attrValues tools;
        pathsToLink = [ "/bin" "/share" "/skills" ];
      };
    });
  };
}
