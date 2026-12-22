pkgs: let src = pkgs.path;
  rid = if pkgs.stdenv.hostPlatform.isDarwin then "osx-arm64" else "linux-arm64";
  builder = import (src + "/pkgs/development/compilers/dotnet/binary/build-dotnet.nix") {
    type = "sdk";
    version = "11.0.101";
    srcs = {
      osx-arm64 = {
        url = "https://builds.dotnet.microsoft.com/dotnet/Sdk/11.0.101/dotnet-sdk-11.0.101-osx-arm64.tar.gz";
        hash = "sha512-FxV/VjB98GiPbJ/A0e95BCiLfGG2GgXHzQRgVqoiumQhq0svjdmtW6unpCkugPSpLg8CjGxXti1oU9KFtf370Q==";
      };
      linux-arm64 = {
        url = "https://builds.dotnet.microsoft.com/dotnet/Sdk/11.0.101/dotnet-sdk-11.0.101-linux-arm64.tar.gz";
        hash = "sha512-y40jUs1yns/b933w9PzTUwSRO/SmrURsB6g7iBkKUeyVpkM3LeylHl1a4kp+U580fa77f4s6INr3yE19aEfefg==";
      };
    };
    commonPackages = [];
    hostPackages.${rid} = [];
    targetPackages.${rid} = [];
    runtime = true;
    aspnetcore = true;
  };
in pkgs.dotnetCorePackages.callPackage builder {}
