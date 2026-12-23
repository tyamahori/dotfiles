{
  description = "Git with independently pinned HTTPS dependencies";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs = { nixpkgs, ... }: {
    packages = nixpkgs.lib.genAttrs [ "aarch64-darwin" "aarch64-linux" "x86_64-linux" ] (system:
      let
        p = nixpkgs.legacyPackages.${system};
        pins = builtins.fromJSON (builtins.readFile ./pins.json);
        source = package: pin: url:
          if package.version != pin.version then package.overrideAttrs {
            inherit (pin) version;
            src = p.fetchurl { inherit url; inherit (pin) hash; };
          } else if builtins.convertHash {
            hash = package.src.outputHash;
            hashAlgo = "sha256";
            toHashFormat = "sri";
          } == pin.hash then package
          else throw "${package.name}: nixpkgs source differs from upstream";
        cacert = p.fetchurl {
          url = "https://curl.se/ca/cacert-${builtins.replaceStrings [ "." ] [ "-" ] pins.cacert.version}.pem";
          inherit (pins.cacert) hash;
        };
        openssl = source p.openssl_3_5 pins.openssl
          "https://github.com/openssl/openssl/releases/download/openssl-${pins.openssl.version}/openssl-${pins.openssl.version}.tar.gz";
        withSSL = package: package.override { inherit openssl; };
        curlBase = p.curl.override {
          curlMinimal = p.curlMinimal.override {
            inherit openssl;
            libssh2 = withSSL p.libssh2;
            ngtcp2 = withSSL p.ngtcp2;
            libkrb5 = withSSL p.libkrb5;
          };
        };
        curl = (source curlBase pins.curl "https://curl.se/download/curl-${pins.curl.version}.tar.xz").overrideAttrs (old: {
          configureFlags = builtins.filter (f: !builtins.elem f [ "--with-ca-fallback" "--without-ca-bundle" ]) old.configureFlags
            ++ [ "--with-ca-bundle=${cacert}" ];
        });
        gitBase = p.git.override {
          inherit openssl curl;
          python3 = withSSL p.python3;
          perlPackages = p.perlPackages.override { pkgs = p // { inherit openssl; }; };
        };
      in {
        git = source gitBase pins.git "https://www.kernel.org/pub/software/scm/git/git-${pins.git.version}.tar.xz";
        inherit curl;
        inherit (p) gnupg xz;
      });
  };
}
