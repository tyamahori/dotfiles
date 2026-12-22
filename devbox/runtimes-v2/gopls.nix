p: go: pin:
(p.buildGoModule.override { inherit go; }) {
  pname = "gopls";
  inherit (pin) version vendorHash;
  src = p.fetchurl {
    url = "https://proxy.golang.org/golang.org/x/tools/gopls/@v/v${pin.version}.zip";
    inherit (pin) hash;
  };
  nativeBuildInputs = [ p.unzip ];
  sourceRoot = "golang.org/x/tools/gopls@v${pin.version}";
  ldflags = [ "-X=main.version=v${pin.version}" ];
  subPackages = [ "." ];
  nativeInstallCheckInputs = [ p.versionCheckHook ];
  versionCheckProgramArg = "version";
  doInstallCheck = true;
}
