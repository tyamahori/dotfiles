import { afterAll, expect, test } from "bun:test";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const temp = mkdtempSync(join(tmpdir(), "devbox-update-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const before = { version: "5.4.2", hash: `sha256-${Buffer.alloc(32).toString("base64")}` };
const config = JSON.stringify({ packages: { "path:./cli-v1#cli": {} } });
const text = (path: string) => readFileSync(path, "utf8");

function fixture() {
  const home = mkdtempSync(join(temp, "fixture-"));
  const root = join(home, "devbox");
  const global = join(home, "global");
  const scripts = join(home, "scripts");
  const profile = join(global, ".devbox/nix/profile/default/bin");
  const flake = join(root, "cli-v1");
  for (const dir of [flake, profile, scripts, join(home, "candidate/bin")]) mkdirSync(dir, { recursive: true });
  const stub = (file: string, script: string) =>
    writeFileSync(file, `#!/bin/sh\nset -eu\n${script}\n`, { mode: 0o755 });
  copyFileSync(join(import.meta.dir, "devbox-flakes"), join(scripts, "devbox-flakes"));
  writeFileSync(join(root, "devbox.json"), config);
  writeFileSync(join(root, "devbox.lock"), "initial");
  for (const name of ["devbox.json", "devbox.lock"]) symlinkSync(join(root, name), join(global, name));
  for (const file of ["flake.nix", "flake.lock"]) writeFileSync(join(flake, file), "{}");
  writeFileSync(join(flake, "linux.json"), JSON.stringify({ gawk: before }));
  writeFileSync(join(flake, "darwin.json"), "untouched");
  const link = join(profile, "gawk");
  symlinkSync(join(root, "devbox.lock"), link);
  stub(join(home, "candidate/bin/gawk"), 'echo "GNU Awk 5.4.20"');
  stub(
    join(scripts, "nix"),
    `touch "$HOME/build"
[ "$FAIL" != build ] || exit 2
echo "$HOME/candidate"`,
  );
  stub(
    join(scripts, "devbox"),
    `echo "$*" >> "$HOME/actions"
if ! grep -q cli-v2 devbox.json; then ln -sfn "$HOME/devbox/devbox.lock" "${link}"; exit 0; fi
[ -f cli-v2/linux.json ] || exit 3
echo changed > devbox.lock
if [ "$2" = install ] && [ "$FAIL" != stale ]; then ln -sfn "$HOME/candidate/bin/gawk" "${link}"; fi
[ "$FAIL" != activation ]`,
  );
  const runner = join(home, "run.ts");
  writeFileSync(
    runner,
    `import {updateReleases} from ${JSON.stringify(join(import.meta.dir, "devbox-releases.ts"))};
    const version = process.env.VERSION;
    globalThis.fetch = async () => Response.json({versions:{stable:version},urls:{stable:{url:'https://ftp.gnu.org/gnu/gawk/gawk-'+version+'.tar.xz',checksum:process.env.HEX.repeat(64)}}});
    await updateReleases({root:process.cwd()+'/devbox', global:process.cwd()+'/global',platform:'linux',arch:'arm64',snapshot:process.env.SNAPSHOT});`,
  );
  const run = (version: string, fail = "", hex = "1") => {
    const env = { HOME: home, PATH: `${scripts}:/bin:/usr/bin`, FAIL: fail, VERSION: version, HEX: hex };
    const snapshot = join(home, "snapshot");
    if (existsSync(snapshot)) Object.assign(env, { SNAPSHOT: snapshot });
    const copy = Bun.spawnSync([join(scripts, "devbox-flakes"), global], { cwd: home, env });
    expect(copy.exitCode).toBe(0);
    return Bun.spawnSync([process.execPath, runner], { cwd: home, env });
  };
  return { home, root, link, run };
}

test("a numeric upgrade uses a new flake path and keeps the other platform, then converges", () => {
  const { home, root, link, run } = fixture();
  const snapshot = join(home, "snapshot");
  cpSync(root, snapshot, { recursive: true });
  writeFileSync(join(root, "cli-v1/untracked"), "private");
  const result = run("5.4.20");
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(text(join(root, "devbox.json"))).toContain("path:./cli-v2#cli");
  expect(text(join(root, "cli-v2/darwin.json"))).toBe("untouched");
  expect(JSON.parse(text(join(root, "cli-v2/linux.json"))).gawk.version).toBe("5.4.20");
  expect(text(join(snapshot, "devbox.json"))).toBe(text(join(root, "devbox.json")));
  expect(text(join(snapshot, "cli-v2/linux.json"))).toBe(text(join(root, "cli-v2/linux.json")));
  expect(existsSync(join(snapshot, "cli-v2/untracked"))).toBe(false);
  expect(realpathSync(link)).toBe(realpathSync(join(home, "candidate/bin/gawk")));
  rmSync(join(home, "build"));
  copyFileSync(join(root, "devbox.lock"), join(snapshot, "devbox.lock"));
  expect(run("5.4.20").exitCode).toBe(0);
  expect(existsSync(join(home, "build"))).toBe(false);
});

test.each(["cli-v1/linux.json", "devbox.lock"])("a concurrent edit to %s stops activation", (file: string) => {
  const { home, root, run } = fixture();
  const snapshot = join(home, "snapshot");
  cpSync(root, snapshot, { recursive: true });
  const original = text(join(root, file));
  writeFileSync(join(root, file), `${original}\n`);
  const result = run("5.4.20");
  expect(result.exitCode).not.toBe(0);
  expect(existsSync(join(home, "actions"))).toBe(false);
  expect(text(join(root, file))).toBe(`${original}\n`);
  expect(text(join(snapshot, file))).toBe(original);
});

test.each(["build", "activation", "stale", "wrong version", "checksum drift", "prerelease"])(
  "%s leaves the last good release active",
  (failure) => {
    const { home, root, link, run } = fixture();
    const candidate: Record<string, string> = {
      "wrong version": "5.4.3",
      "checksum drift": "5.4.2",
      prerelease: "5.4.21-rc1",
    };
    const result = run(candidate[failure] ?? "5.4.20", failure);
    expect(result.exitCode).not.toBe(0);
    const installs: Record<string, number> = { activation: 1, stale: 2 };
    expect(text(join(home, "actions"))).toBe(`global update\n${"global install\n".repeat(installs[failure] ?? 0)}`);
    expect(text(join(root, "devbox.json"))).toBe(config);
    expect(JSON.parse(text(join(root, "cli-v1/linux.json"))).gawk).toEqual(before);
    expect(text(link)).toBe("initial");
    expect(existsSync(join(root, "cli-v2"))).toBe(false);
  },
);

test.each(["wrong PHP", "stale"])("runtime upgrade keeps the old recipe and pins on %s", (failure) => {
  const { home, root, run } = fixture();
  const flake = join(root, "runtimes-v1");
  mkdirSync(flake);
  const initial = JSON.stringify({ packages: { "path:./runtimes-v1#runtimes": "" } });
  const pins = JSON.stringify({ php: before, composer: before, gopls: { ...before, vendorHash: before.hash } });
  const lock = '{"nodes":{"nixpkgs":{"locked":{"lastModified":1}}}}';
  writeFileSync(join(root, "devbox.json"), initial);
  writeFileSync(join(flake, "flake.nix"), "{}");
  writeFileSync(join(flake, "flake.lock"), lock);
  writeFileSync(join(flake, "x86_64-linux.json"), pins);
  writeFileSync(
    join(home, "scripts/nix"),
    `#!/bin/sh
if [ "$1" = flake ]; then echo '${lock.replace(":1", ":2")}' > "\${5#path:}/flake.lock"; else echo "$HOME/candidate"; fi
`,
  );
  const bin = join(home, "candidate/bin");
  writeFileSync(join(bin, "php"), '#!/bin/sh\necho "PHP 5.4.20"\n', { mode: 0o755 });
  writeFileSync(join(bin, "gopls"), '#!/bin/sh\necho "golang.org/x/tools/gopls v5.4.2"\n', { mode: 0o755 });
  writeFileSync(
    join(bin, "composer"),
    `#!/bin/sh
echo "Composer version 5.4.20"
echo "PHP version ${failure === "wrong PHP" ? "5.4.2" : "5.4.20"}"
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(home, "run.ts"),
    `import {updateReleases} from ${JSON.stringify(join(import.meta.dir, "devbox-releases.ts"))};
    const version = process.env.VERSION;
    const sha256 = process.env.HEX.repeat(64);
    globalThis.fetch = async url => {
      if (url.includes("proxy.golang.org")) return Response.json({Version:"v5.4.2"});
      if (url.endsWith("sha256sum")) return new Response(sha256+"  composer.phar");
      if (url.endsWith("versions")) return Response.json({stable:[{version}]});
      return Response.json({5:{version,source:[{filename:"php-"+version+".tar.bz2",sha256}]}});
    };
    await updateReleases({root:process.cwd()+'/devbox', global:process.cwd()+'/global',platform:'linux',arch:'x64'});`,
  );
  const result = run("5.4.20", failure);
  expect(result.exitCode).not.toBe(0);
  if (failure === "wrong PHP") expect(result.stderr.toString()).toContain("Composer does not use PHP");
  else expect(text(join(home, "actions"))).toBe("global update\nglobal install\nglobal install\n");
  expect(text(join(root, "devbox.json"))).toBe(initial);
  expect(text(join(flake, "flake.lock"))).toBe(lock);
  expect(text(join(flake, "x86_64-linux.json"))).toBe(pins);
  expect(existsSync(join(root, "runtimes-v2"))).toBe(false);
});

test("a Linux x64 developer upgrade preserves the other host and pins the verified archive", () => {
  const { home, root, run } = fixture();
  const dir = join(root, "developer-v1");
  mkdirSync(dir);
  writeFileSync(join(root, "devbox.json"), JSON.stringify({ packages: { "path:./developer-v1#developer": {} } }));
  writeFileSync(join(dir, "x86_64-linux.json"), JSON.stringify({ gh: before }));
  writeFileSync(join(dir, "aarch64-linux.json"), "unchanged");
  for (const file of ["flake.nix", "flake.lock"]) writeFileSync(join(dir, file), "{}");
  const exe = join(home, "candidate/bin/gh");
  writeFileSync(exe, '#!/bin/sh\necho "gh version 5.4.20"\n', { mode: 0o755 });
  symlinkSync(exe, join(home, "global/.devbox/nix/profile/default/bin/gh"));
  writeFileSync(
    join(home, "run.ts"),
    `
    import {updateReleases} from ${JSON.stringify(join(import.meta.dir, "devbox-releases.ts"))};
    globalThis.fetch = async () => Response.json({tag_name:"v5.4.20",draft:false,prerelease:false,assets:[{name:"gh_5.4.20_linux_amd64.tar.gz",digest:"sha256:"+"11".repeat(32)}]});
    await updateReleases({root:process.cwd()+'/devbox',global:process.cwd()+'/global',platform:"linux",arch:"x64"});
  `,
  );
  const result = run("5.4.20");
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  const next = join(root, "developer-v2");
  const pins = JSON.parse(text(join(next, "x86_64-linux.json")));
  expect(pins.gh.url).toBe("https://github.com/cli/cli/releases/download/v5.4.20/gh_5.4.20_linux_amd64.tar.gz");
  expect(pins.gh.hash).toBe(`sha256-${Buffer.alloc(32, 0x11).toString("base64")}`);
  expect(text(join(next, "aarch64-linux.json"))).toBe("unchanged");
  expect(text(join(root, "devbox.json"))).toContain("path:./developer-v2#developer");
});

test("older metadata never downgrades the pin or skips regular global updates", () => {
  const { home, root, run } = fixture();
  expect(run("5.3.9").exitCode).toBe(0);
  expect(text(join(home, "actions"))).toBe("global update\n");
  expect(text(join(root, "devbox.json"))).toBe(config);
  expect(existsSync(join(home, "build"))).toBe(false);
});
