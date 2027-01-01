pkgs: pin:
let
  src = pkgs.path;
  rid = if pkgs.stdenv.hostPlatform.isDarwin then "osx-arm64" else "linux-arm64";
  builder = import (src + "/pkgs/development/compilers/dotnet/binary/build-dotnet.nix") {
    type = "sdk";
    inherit (pin) version;
    srcs.${rid} = {
      url = "https://builds.dotnet.microsoft.com/dotnet/Sdk/${pin.version}/dotnet-sdk-${pin.version}-${rid}.tar.gz";
      inherit (pin) hash;
    };
    commonPackages = [ ];
    hostPackages.${rid} = [ ];
    targetPackages.${rid} = [ ];
    runtime = true;
    aspnetcore = true;
  };
in
pkgs.dotnetCorePackages.callPackage builder { }
