p: pin:
let
  ff = p.ffmpeg.override {
    inherit (pin) version;
    withVmaf = true;
    source = p.fetchurl {
      url = "https://ffmpeg.org/releases/ffmpeg-${pin.version}.tar.xz";
      inherit (pin) hash;
    };
  };
  # FFmpeg 9.1 includes the OpenAPV fix that nixpkgs backports to 9.0.2.
  fixed = ff.overrideAttrs (old: {
    configureFlags = builtins.filter (opt: opt != "--disable-opengl") old.configureFlags;
    patches = builtins.filter (
      patch: !(p.lib.hasSuffix "openapv-1.1-compat.patch" (toString patch))
    ) old.patches;
  });
in
fixed.bin
