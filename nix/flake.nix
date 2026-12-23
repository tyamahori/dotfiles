{
  description = "Global command-line tools and project shells";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    lintPkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    hadolintPkgs.url = "github:NixOS/nixpkgs/619c39f6eac5d1ed6b8f073a9414baf7034b2356";
    masPkgs.url = "github:NixOS/nixpkgs/72a34294124e3cd4456561593ca31c92dfe2faa2";
    gitPkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    runtimesPkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    # Pin flyctl 0.5.5: 0.5.28's Darwin tests require a nested sandbox.
    flyPkgs.url = "github:NixOS/nixpkgs/619c39f6eac5d1ed6b8f073a9414baf7034b2356";
    # Keep npm 10 and its interpreter aligned with Node 22.23.4.
    npmPkgs.url = "github:NixOS/nixpkgs/9397dcb09c9598a33509fbc0cce699bd4e6c84d5";
    developerPkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    semgrepPkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    cliPkgs.url = "github:NixOS/nixpkgs/1e69be93f90631933f1b6cb823bc985c152d2575";
    macPkgs.url = "github:NixOS/nixpkgs/1e69be93f90631933f1b6cb823bc985c152d2575";
  };

  outputs = inputs:
    let
      inherit (inputs.nixpkgs) lib;
      systems = [ "aarch64-darwin" "aarch64-linux" "x86_64-linux" ];
    in {
      devShells = lib.genAttrs systems (system:
        let
          p = inputs.runtimesPkgs.legacyPackages.${system};
          # The packaged Redis 6.3 and Xdebug 3.5 cannot build against PHP 8.6.
          php86 = p.php86.buildEnv {
            extraConfig = "memory_limit = -1";
            extensions = { enabled, all }: enabled ++ [
              (p.php86.buildPecl {
                pname = "redis";
                version = "6.4.0RC1";
                src = p.fetchFromGitHub {
                  owner = "phpredis";
                  repo = "phpredis";
                  tag = "6.4.0RC1";
                  hash = "sha256-ZkeUTaCZFsJBdXByu7ijgozlzxyZzTXBHg2QFlpmbBQ=";
                };
                internalDeps = [ all.session ];
              })
              (p.php86.buildPecl {
                pname = "xdebug";
                version = "3.6.0alpha1";
                src = p.fetchFromGitHub {
                  owner = "xdebug";
                  repo = "xdebug";
                  tag = "3.6.0alpha1";
                  hash = "sha256-M7JXk4c8H6YVKK8dV+3B48uGSoXsXaGw9nsDXKENY1M=";
                };
                zendExtension = true;
              })
            ];
          };
          composer86 = p.callPackage (p.path + "/pkgs/build-support/php/pkgs/composer-phar.nix") {
            php = php86;
            version = "2.11.3";
            pharHash = "sha256-BPiwA9pOOiRZBWWR+/69ArTcPlresVhha5DPVaZRE+w=";
          };
        in {
          php85 = p.mkShellNoCC { packages = [ p.php85 p.php85.packages.composer ]; };
          php86 = p.mkShellNoCC {
            packages = [ php86 composer86 p.go-task inputs.flyPkgs.legacyPackages.${system}.flyctl ];
          };
          python314 = p.mkShellNoCC { packages = [ p.python314 ]; };
          npm10 = p.mkShellNoCC { packages = [ inputs.npmPkgs.legacyPackages.${system}.nodejs-slim_22.npm ]; };
        });

      packages = lib.genAttrs systems (system:
        let
          pkgs = input: input.legacyPackages.${system};
          transport = import ./git (pkgs inputs.gitPkgs);
          groups = {
            inherit (transport) git;
            developer = import ./developer (pkgs inputs.developerPkgs);
            runtimes = import ./runtimes (pkgs inputs.runtimesPkgs);
          } // lib.optionalAttrs (system != "x86_64-linux") {
            cli = import ./cli (pkgs inputs.cliPkgs);
          } // lib.optionalAttrs (system == "aarch64-darwin") {
            tools = import ./mac-tools (pkgs inputs.macPkgs);
          } // lib.optionalAttrs (system != "aarch64-linux") {
            # On Linux ARM64 scripts/python installs the wheel instead.
            semgrep = import ./semgrep (pkgs inputs.semgrepPkgs);
          };
        in transport // groups // {
          default = (pkgs inputs.nixpkgs).buildEnv {
            name = "dotfiles";
            paths = (import ./packages.nix inputs system) ++ builtins.attrValues groups;
          };
        });
    };
}
