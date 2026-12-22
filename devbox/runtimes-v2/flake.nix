{
  description = "Stable Go and gopls, Node.js LTS, PHP and Composer";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs = { nixpkgs, ... }: {
    packages = nixpkgs.lib.genAttrs [ "aarch64-darwin" "aarch64-linux" "x86_64-linux" ] (system: let
      pkgs = nixpkgs.legacyPackages.${system};
      pins = builtins.fromJSON (builtins.readFile (./. + "/${system}.json"));
      tools = import ./runtimes.nix pkgs pins;
    in tools // {
      runtimes = pkgs.buildEnv {
        name = "runtimes";
        paths = builtins.attrValues tools;
      };
    });
  };
}
