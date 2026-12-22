pkgs: let
  source = url: sha256: pkgs.fetchurl { inherit url sha256; };
in {
  gawk = pkgs.gawk.overrideAttrs (_: {
    version = "5.4.2";
    src = source "https://ftp.gnu.org/gnu/gawk/gawk-5.4.2.tar.xz" "0slfnwnzdmmpnpjs4b7hgmynxxyxnfrkjmaydf69hprvac4ljpmr";
    # The 5.4.1 no-GMP/MPFR regression patch is included in 5.4.2.
    patches = [];
  });
  harfbuzz = pkgs.harfbuzz.overrideAttrs (_: {
    version = "15.2.0";
    src = source "https://github.com/harfbuzz/harfbuzz/releases/download/15.2.0/harfbuzz-15.2.0.tar.xz" "1jqjbxcblip53whw93dyjxma1yxaxlf8r06zwzdkqf240w4lkv72";
  });
  poppler-utils = pkgs.poppler-utils.overrideAttrs (_: {
    version = "26.12.0";
    src = source "https://poppler.freedesktop.org/poppler-26.12.0.tar.xz" "09707c4fsz15glvyl80qf144v2h6zf7djcjd7jy303krrssg658w";
  });
}
