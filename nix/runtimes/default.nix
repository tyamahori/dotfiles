pkgs:
let
  pins = builtins.fromJSON (builtins.readFile (./. + "/${pkgs.stdenv.hostPlatform.system}.json"));
  tools = import ./runtimes.nix pkgs pins;
in pkgs.buildEnv {
  name = "runtimes";
  paths = builtins.attrValues tools;
}
