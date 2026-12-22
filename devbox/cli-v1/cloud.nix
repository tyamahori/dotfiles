pkgs: let system = pkgs.stdenv.hostPlatform.system;
  mac = system == "aarch64-darwin";
  gwsSrc = pkgs.fetchurl (if mac then {
    url = "https://dl.google.com/workspace-cli/macos_silicon/gwscli";
    hash = "sha256-opM0HOKm5L3n3eA6uff5TkoZgbdXjpASOGTqniLOcRc=";
  } else {
    url = "https://dl.google.com/workspace-cli/linux_arm64/gwscli";
    hash = "sha256-700lZci+ZOGKx9BWAdlqzhIHXfKBrPalXlW0jlSJ+84=";
  });
  awsSrc = pkgs.fetchurl (if mac then {
    url = "https://session-manager-downloads.s3.amazonaws.com/plugin/1.2.936.0/mac_arm64/session-manager-plugin.pkg";
    hash = "sha256-ylK6HRSJcwAczxeMmGrQ048KSaawyBuACMI+GFYpWQg=";
  } else {
    url = "https://s3.amazonaws.com/session-manager-downloads/plugin/1.2.936.0/ubuntu_arm64/session-manager-plugin.deb";
    hash = "sha256-SHtEgPTxWFXy/pLINojnJ62r2OuhO4m36RkxjLPGyjU=";
  });
in {
  gwscli = pkgs.runCommand "gwscli-1.0.24.1047115588" {} ''
    mkdir -p $out/bin
    cp ${gwsSrc} $out/bin/gwscli
    chmod +x $out/bin/gwscli
  '';
  session-manager-plugin = pkgs.runCommand "session-manager-plugin-1.2.936.0" { nativeBuildInputs = pkgs.lib.optionals (!mac) [ pkgs.dpkg ]; } ''
    mkdir -p $out/bin
    ${if mac then ''
      /usr/sbin/pkgutil --expand-full ${awsSrc} unpacked
      cp unpacked/Payload/usr/local/sessionmanagerplugin/bin/session-manager-plugin $out/bin/
    '' else ''
      dpkg-deb -x ${awsSrc} unpacked
      cp unpacked/usr/local/sessionmanagerplugin/bin/session-manager-plugin $out/bin/
    ''}
    chmod +x $out/bin/session-manager-plugin
  '';
}
