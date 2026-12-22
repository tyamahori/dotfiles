p: let
  ff = p.ffmpeg.override {
    version = "9.1";
    withVmaf = true;
    source = p.fetchurl {
      url = "https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz";
      hash = "sha256-Gk05SuY9GQpSbNBS60QVwVa1xeLfN++rQafeC4/eJDM=";
    };
  };
  # FFmpeg 9.1 includes the OpenAPV fix that nixpkgs backports to 9.0.2.
  fixed = ff.overrideAttrs (old: {
    configureFlags = builtins.filter (opt: opt != "--disable-opengl") old.configureFlags;
    patches = builtins.filter (patch: !(p.lib.hasSuffix "openapv-1.1-compat.patch" (toString patch))) old.patches;
  });
in fixed.bin
