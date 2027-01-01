pkgs: pins:
let
  source =
    pin: url:
    pkgs.fetchurl {
      inherit url;
      inherit (pin) hash;
    };
in
{
  gawk = pkgs.gawk.overrideAttrs (_: {
    inherit (pins.gawk) version;
    src = source pins.gawk "https://ftp.gnu.org/gnu/gawk/gawk-${pins.gawk.version}.tar.xz";
    # The 5.4.1 no-GMP/MPFR regression patch is included in 5.4.2.
    patches = [ ];
  });
  harfbuzz = pkgs.harfbuzz.overrideAttrs (_: {
    inherit (pins.harfbuzz) version;
    src = source pins.harfbuzz "https://github.com/harfbuzz/harfbuzz/releases/download/${pins.harfbuzz.version}/harfbuzz-${pins.harfbuzz.version}.tar.xz";
  });
  poppler-utils = pkgs.poppler-utils.overrideAttrs (_: {
    inherit (pins.poppler) version;
    src = source pins.poppler "https://poppler.freedesktop.org/poppler-${pins.poppler.version}.tar.xz";
  });
}
