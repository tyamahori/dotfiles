pkgs:
let
  pins = builtins.fromJSON (builtins.readFile (./. + "/${pkgs.stdenv.hostPlatform.system}.json"));
  tools = import ./tools.nix pkgs pins;
in
pkgs.buildEnv {
  name = "developer";
  paths = builtins.attrValues tools;
  pathsToLink = [
    "/bin"
    "/share"
    "/skills"
  ];
}
