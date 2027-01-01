{
  description = "Global command-line tools";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    lintPkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    hadolintPkgs.url = "github:NixOS/nixpkgs/619c39f6eac5d1ed6b8f073a9414baf7034b2356";
    masPkgs.url = "github:NixOS/nixpkgs/72a34294124e3cd4456561593ca31c92dfe2faa2";
    gitPkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    runtimesPkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    developerPkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    semgrepPkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    cliPkgs.url = "github:NixOS/nixpkgs/1e69be93f90631933f1b6cb823bc985c152d2575";
    macPkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
  };

  outputs =
    inputs:
    let
      inherit (inputs.nixpkgs) lib;
      systems = [
        "aarch64-darwin"
        "aarch64-linux"
        "x86_64-linux"
      ];
    in
    {
      packages = lib.genAttrs systems (
        system:
        let
          pkgs = input: input.legacyPackages.${system};
          transport = import ./git (pkgs inputs.gitPkgs);
          groups = {
            inherit (transport) git;
            developer = import ./developer (pkgs inputs.developerPkgs);
            runtimes = import ./runtimes (pkgs inputs.runtimesPkgs);
          }
          // lib.optionalAttrs (system != "x86_64-linux") {
            cli = import ./cli (pkgs inputs.cliPkgs);
          }
          // lib.optionalAttrs (system == "aarch64-darwin") {
            tools = import ./mac-tools (pkgs inputs.macPkgs);
            # On Linux scripts/python installs the wheel instead.
            semgrep = import ./semgrep (pkgs inputs.semgrepPkgs);
          };
        in
        transport
        // groups
        // lib.optionalAttrs (system == "x86_64-linux") {
          ubuntu-mac = (pkgs inputs.nixpkgs).buildEnv {
            name = "ubuntu-mac";
            paths = with pkgs inputs.nixpkgs; [
              vicinae
              whitesur-icon-theme
              whitesur-cursors
            ];
          };
        }
        // {
          default = (pkgs inputs.nixpkgs).buildEnv {
            name = "dotfiles";
            paths = (import ./packages.nix inputs system) ++ builtins.attrValues groups;
          };
        }
      );
    };
}
