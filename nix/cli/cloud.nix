pkgs: pins:
let
  mac = pkgs.stdenv.hostPlatform.isDarwin;
  aws = pins.session-manager-plugin;
  gwsPlatform =
    if mac then
      "macos_silicon"
    else if pkgs.stdenv.hostPlatform.isAarch64 then
      "linux_arm64"
    else
      "linux";
  gwsSrc = pkgs.fetchurl {
    url = "https://dl.google.com/workspace-cli/${gwsPlatform}/gwscli";
    inherit (pins.gwscli) hash;
  };
  awsSrc = pkgs.fetchurl {
    url =
      if mac then
        "https://session-manager-downloads.s3.amazonaws.com/plugin/${aws.version}/mac_arm64/session-manager-plugin.pkg"
      else
        "https://s3.amazonaws.com/session-manager-downloads/plugin/${aws.version}/ubuntu_arm64/session-manager-plugin.deb";
    inherit (aws) hash;
  };
in
{
  gwscli = pkgs.runCommand "gwscli-${pins.gwscli.version}" { } ''
    mkdir -p $out/bin
    cp ${gwsSrc} $out/bin/gwscli
    chmod +x $out/bin/gwscli
  '';
  session-manager-plugin =
    pkgs.runCommand "session-manager-plugin-${aws.version}"
      { nativeBuildInputs = pkgs.lib.optionals (!mac) [ pkgs.dpkg ]; }
      ''
        mkdir -p $out/bin
        ${
          if mac then
            ''
              /usr/sbin/pkgutil --expand-full ${awsSrc} unpacked
              cp unpacked/Payload/usr/local/sessionmanagerplugin/bin/session-manager-plugin $out/bin/
            ''
          else
            ''
              dpkg-deb -x ${awsSrc} unpacked
              cp unpacked/usr/local/sessionmanagerplugin/bin/session-manager-plugin $out/bin/
            ''
        }
        chmod +x $out/bin/session-manager-plugin
      '';
}
