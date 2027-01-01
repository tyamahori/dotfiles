import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import denyCommands from "../extensions/deny-commands.ts";
import { isEnvPath } from "../extensions/deny-env-reads.ts";

test("OMP bash and read guards block secret file and restricted-$HOME reads across searchers, symlinks, dir-symlink traversal, and wrappers", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omp-deny-"));
  const fakeHome = mkdtempSync(join(tmpdir(), "omp-home-"));
  const origHome = process.env.HOME;
  process.env.HOME = fakeHome;
  try {
    mkdirSync(join(fakeHome, ".ssh"), { recursive: true });
    mkdirSync(join(dir, "nested/deep"), { recursive: true });
    mkdirSync(join(dir, "nested/sub"), { recursive: true });
    writeFileSync(join(fakeHome, ".ssh/id_ed25519"), "FAKE_KEY\n");
    writeFileSync(join(dir, ".env.staging"), "FAKE=1\n");
    writeFileSync(join(dir, "app.log"), "ok\n");
    symlinkSync(join(dir, ".env.staging"), join(dir, "secret.log"));
    symlinkSync(join(fakeHome, ".ssh/id_ed25519"), join(dir, "ssh.log"));
    symlinkSync(join(dir, "nested/deep"), join(dir, "hop"));
    symlinkSync(join(dir, ".env.staging"), join(dir, "nested/sub/cfg"));

    expect(isEnvPath("hop/../sub/cfg", dir)).toBe(true);
    expect(isEnvPath("app.log", dir)).toBe(false);

    let handler:
      | ((
          event: { toolName: string; input?: { command?: unknown } },
          ctx?: { cwd?: string },
        ) => Promise<{ block: true; reason: string } | undefined>)
      | undefined;
    denyCommands({
      on(_event, fn) {
        handler = fn;
      },
    });
    expect(handler).toBeDefined();

    const bash = (command: string) => handler!({ toolName: "bash", input: { command } }, { cwd: dir });
    expect((await bash("biome format --write nested"))?.block).toBe(true);
    expect(await bash("biome format --write app.log")).toBeUndefined();
    expect((await bash("head -n 20 secret.log"))?.block).toBe(true);
    expect((await bash("head -n 20 ssh.log"))?.block).toBe(true);
    expect((await bash("grep -c SECRET .env.staging"))?.block).toBe(true);
    expect((await bash('grep -c KEY "$HOME/.ssh/id_ed25519"'))?.block).toBe(true);
    expect((await bash("env op item list"))?.block).toBe(true);
    expect((await bash('env -u GH_TOKEN gh pr create --draft --title t --body "no template"'))?.block).toBe(true);
    // Allowed controls: bounded log read and wrapped stdin-fed CLI.
    expect(await bash("head -n 20 app.log")).toBeUndefined();
    expect(await bash('timeout 120 codex exec -s read-only "review" </dev/null')).toBeUndefined();
    // User policy in omp/config.yml keeps gh repo delete allowed in OMP.
    expect(await bash("gh repo delete owner/repo")).toBeUndefined();
  } finally {
    if (origHome === undefined) delete process.env.HOME;
    else process.env.HOME = origHome;
    rmSync(dir, { recursive: true, force: true });
    rmSync(fakeHome, { recursive: true, force: true });
  }
});
