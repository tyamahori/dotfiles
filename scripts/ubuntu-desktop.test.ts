import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "ubuntu-desktop-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const policyHash = createHash("sha256").update("policy").digest("hex");

test.skipIf(process.platform !== "linux" || process.arch !== "x64")("Sheprd package updates and recovery", () => {
  const result = Bun.spawnSync(["bash", join(import.meta.dir, "sheprd-linux.test.sh")]);
  expect(result.exitCode, result.stderr.toString()).toBe(0);
});

function desktop() {
  const home = mkdtempSync(join(root, "host-"));
  const file = (name: string) => join(home, name);
  for (const path of ["etc/apt/sources.list.d", "usr/share/keyrings", ".nix-profile/bin"]) {
    mkdirSync(file(path), { recursive: true });
  }
  writeFileSync(file("etc/os-release"), "ID=ubuntu\n");
  const script = readFileSync(join(import.meta.dir, "ubuntu-desktop"), "utf8")
    .replaceAll("/etc/", `${home}/etc/`)
    .replaceAll("/usr/share/", `${home}/usr/share/`)
    .replace("c0c148807d8dc588750a9cc512c7243ed10a9cfd5519a5a6f0a038ad66a19c39", policyHash);
  writeFileSync(file("desktop"), script);
  const stubs = {
    "sheprd-linux": 'echo "$1" >"$HOME/sheprd-mode"; if [[ $FAIL == sheprd ]]; then exit 7; fi',
    dpkg: "echo amd64",
    ...(process.platform === "darwin" ? { sha256sum: 'exec shasum -a 256 "$@"' } : {}),
    "dpkg-query": '[[ $3 != "$MISSING" ]] && echo installed',
    curl: 'while [[ $1 != -o ]]; do shift || exit 1; done; printf policy >"$2"',
    gpg: `case "$*" in
  *--export*) echo "\${!#}" ;;
  *--show-keys*) printf 'pub::::::::::\nfpr:::::::::%s:\n' "$(<"\${!#}")" ;;
esac`,
    sudo: `echo "$*" >>"$HOME/log"
case $1 in
  apt-get) [[ $2 != "$FAIL" ]] ;;
  install) mkdir -p "$(dirname "\${!#}")"; cp "\${@: -2}" ;;
  sed) sed "$3" "$4" >"$4.new" && mv "$4.new" "$4" ;;
  snap) [[ $FAIL != snap ]] || exit 6 ;;
  *) exit 99 ;;
esac`,
    snap: 'printf "firefox 1\\nchromium 1\\n"; if [[ $MISSING != discord ]]; then echo "discord 1"; fi',
    flatpak: `if [[ $1 == update ]]; then
  echo "flatpak $*" >>"$HOME/log"
  [[ $FAIL != flatpak ]] || exit 5
else
  echo com.google.Chrome
fi`,
    nix: 'echo "nix $*" >>"$HOME/log"',
  };
  for (const [name, command] of Object.entries(stubs)) {
    writeFileSync(file(name), `#!/bin/bash\n${command}\n`, { mode: 0o755 });
  }
  const run = (mode: string, extra: Record<string, string> = {}) => {
    writeFileSync(file("log"), "");
    const r = Bun.spawnSync(["/bin/bash", file("desktop"), mode], {
      env: { PATH: `${home}:${process.env.PATH}`, HOME: home, ...extra },
    });
    return { code: r.exitCode, err: r.stderr.toString(), calls: readFileSync(file("log"), "utf8") };
  };
  const source = file("etc/apt/sources.list.d/1password.sources");
  return { run, file, source };
}

test("only setup enables the official 1Password source; checks are read-only and report retained apps", () => {
  const { run, source, file } = desktop();
  const first = run("install", { MISSING: "discord" });
  expect(first.code, first.err).toBe(0);
  expect(readFileSync(file("sheprd-mode"), "utf8")).toBe("install\n");
  expect(readFileSync(file("usr/share/keyrings/google-chrome.gpg"), "utf8").trim()).toBe(
    "EB4C1BFD4F042F6DDDCCEC917721F63BD38B4796",
  );
  expect(readFileSync(file("usr/share/keyrings/1password-archive-keyring.gpg"), "utf8").trim()).toBe(
    "3FEF9748469ADBE15DA7CA80AC2D62742012EA22",
  );
  expect(first.calls).toContain("apt-get install --no-remove ");
  expect(first.calls).not.toContain("--assume-yes");
  expect(first.calls).toContain("snap install discord");
  writeFileSync(source, "Enabled: no\n", { flag: "a" });
  for (const mode of ["check", "update"]) {
    expect(run(mode)).toMatchObject({ code: 1, calls: "" });
  }
  const repair = run("install");
  expect(repair.code, repair.err).toBe(0);
  expect(readFileSync(source, "utf8")).toContain("Enabled: yes");
  expect(repair.calls).not.toContain("snap install");
  const check = run("check");
  expect(check).toMatchObject({ code: 0, calls: "" });
  expect(readFileSync(file("sheprd-mode"), "utf8")).toBe("check\n");
  expect(check.err).toContain("Chrome also installed via Flatpak");
  expect(run("update", { FAIL: "update" })).toMatchObject({ code: 1, calls: "apt-get update --error-on=any\n" });
  const refused = run("update", { FAIL: "install" });
  expect(refused.code).toBe(1);
  expect(refused.calls).toContain("apt-get install --no-remove --assume-yes ");
  expect(refused.calls).not.toContain("snap refresh");
  expect(run("update", { FAIL: "sheprd" }).code).toBe(7);
  const updated = run("update");
  expect(updated.code, updated.err).toBe(0);
  expect(readFileSync(file("sheprd-mode"), "utf8")).toBe("update\n");
  expect(updated.calls).toBe(
    "apt-get update --error-on=any\napt-get install --no-remove --assume-yes google-chrome-stable 1password claude-desktop ghostty ibus-mozc gnome-shell-extension-manager gnome-sushi desktop-file-utils libwebkit2gtk-4.1-0 libvulkan1 wl-clipboard xclip\nsnap refresh firefox chromium discord\nflatpak update --assumeyes --noninteractive\n",
  );
});

test("desktop updates refresh an existing Mac layout and report Snap and Flatpak failures", () => {
  const { run, file } = desktop();
  const setup = run("install");
  expect(setup.code, setup.err).toBe(0);
  expect(setup.calls).not.toMatch(/snap refresh|flatpak update|nix build/);
  mkdirSync(file(".local/state/nix/profiles/ubuntu-mac"), { recursive: true });
  expect(run("check")).toMatchObject({ code: 0, calls: "" });
  const marker = file("apt-refreshed");
  const update = (FAIL: string) => run("update", { FAIL, UPDATE_TOOLS_DIR: file(".") });
  expect(update("update").code).toBe(1);
  expect(existsSync(marker)).toBe(false);
  const snap = update("snap");
  expect(snap.code).toBe(6);
  expect(existsSync(marker)).toBe(true);
  expect(snap.calls).toContain(`nix build --profile ${file(".local/state/nix/profiles/ubuntu-mac")} `);
  expect(snap.calls).toContain("flatpak update");
  rmSync(marker);
  expect(update("flatpak").code).toBe(5);
  expect(existsSync(marker)).toBe(true);
});

test("Claude Desktop respects an existing repository opt-out and checks the app and signing key", () => {
  const { run, file } = desktop();
  const defaults = file("etc/default/claude-desktop");
  mkdirSync(file("etc/default"));
  writeFileSync(defaults, 'CLAUDE_DESKTOP_ADD_REPO="false"\n');
  const refused = run("install");
  expect(refused.code).toBe(1);
  expect(refused.calls).not.toContain("apt-get");
  expect(existsSync(file("etc/apt/sources.list.d/claude-desktop.sources"))).toBe(false);
  expect(readFileSync(defaults, "utf8")).toBe('CLAUDE_DESKTOP_ADD_REPO="false"\n');

  rmSync(defaults);
  const setup = run("install");
  expect(setup.code, setup.err).toBe(0);
  expect(setup.calls).toContain(" claude-desktop ");
  expect(run("check", { MISSING: "claude-desktop" })).toMatchObject({ code: 1, calls: "" });
  const key = file("usr/share/keyrings/claude-desktop.gpg");
  expect(readFileSync(key, "utf8").trim()).toBe("31DDDE24DDFAB679F42D7BD2BAA929FF1A7ECACE");
  writeFileSync(key, "other");
  expect(run("update")).toMatchObject({ code: 1, calls: "" });
});

test("ChatGPT updates require an installed app and its vendor-managed source and key", () => {
  const { run, file } = desktop();
  const source = file("etc/apt/sources.list.d/chatgpt.sources");
  const key = file("usr/share/keyrings/chatgpt-archive-keyring.gpg");
  const setup = run("install", { MISSING: "chatgpt" });
  expect(setup.code, setup.err).toBe(0);
  expect(setup.calls).not.toContain("chatgpt");
  const optedOut = run("update");
  expect(optedOut.code, optedOut.err).toBe(0);
  expect(optedOut.calls).not.toContain("chatgpt");
  expect(existsSync(source)).toBe(false);

  writeFileSync(
    source,
    `# Managed by the package
X-Repolib-Name: ChatGPT
Types: deb
URIs: https://persistent.oaistatic.com/codex-app-prod/linux/deb
Suites: stable
Components: main
Architectures: amd64
Signed-By: ${key}
`,
  );
  expect(run("install")).toMatchObject({ code: 1, calls: "" });
  const chatgptFingerprint = "3BFA0E4AE8B8CC16A2D9BA684A3B4A566C4660E4";
  writeFileSync(key, chatgptFingerprint);
  expect(run("check")).toMatchObject({ code: 0, calls: "" });
  const update = run("update");
  expect(update.code, update.err).toBe(0);
  expect(update.calls).toMatch(/^apt-get install .* chatgpt\b/m);
  const removed = run("update", { MISSING: "chatgpt" });
  expect(removed.code, removed.err).toBe(0);
  expect(removed.calls).not.toContain("chatgpt");

  writeFileSync(key, "other");
  expect(run("update")).toMatchObject({ code: 1, calls: "" });
});

test("foreign signing keys and customized repositories stop setup before sudo", () => {
  const { run, source, file } = desktop();
  expect(run("install").code).toBe(0);
  const key = file("usr/share/keyrings/1password-archive-keyring.gpg");
  const original = readFileSync(key);
  writeFileSync(key, "other");
  expect(run("install")).toMatchObject({ code: 1, calls: "" });
  writeFileSync(key, original);
  writeFileSync(source, "URIs: https://example.invalid/\nEnabled: no\n", { flag: "a" });
  expect(run("install")).toMatchObject({ code: 1, calls: "" });
  expect(readFileSync(source, "utf8")).toContain("Enabled: no");
});

test("a non-Ubuntu host cannot install or update Ubuntu desktop packages", () => {
  const { run, file } = desktop();
  writeFileSync(file("etc/os-release"), "ID=darwin\n");
  for (const mode of ["install", "update"]) {
    expect(run(mode)).toMatchObject({ code: 1, calls: "" });
  }
});

test("a headless guest cannot bootstrap desktop packages", () => {
  const { run, source } = desktop();
  expect(run("install", { MISSING: "gnome-shell" })).toMatchObject({ code: 1, calls: "" });
  expect(existsSync(source)).toBe(false);
});
