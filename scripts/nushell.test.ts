import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const profile = join(process.env.HOME!, ".local/state/nix/profiles/dotfiles");
const nu = Bun.which(join(profile, "bin/nu"));

test.skipIf(!nu)(
  "Nu drops the previous project's environment and resolves both Bash updaters after a blocked entry",
  () => {
    const home = mkdtempSync(join(tmpdir(), "nu home-"));
    try {
      const bin = join(home, ".local/bin");
      const profiles = join(home, ".local/state/nix/profiles");
      mkdirSync(bin, { recursive: true });
      mkdirSync(profiles, { recursive: true });
      symlinkSync(profile, join(profiles, "dotfiles"));
      symlinkSync(root, join(home, "dotfiles"));
      for (const cmd of ["update-tools", "update-my-dotfiles"]) symlinkSync(join(root, "scripts", cmd), join(bin, cmd));
      for (const project of ["allowed", "blocked"]) {
        mkdirSync(join(home, project, "bin"), { recursive: true });
        writeFileSync(join(home, project, ".envrc"), `export NU_PROJECT=${project}\nPATH_add bin\n`);
      }
      const env = { HOME: home, PATH: `${bin}:${profile}/bin:/usr/bin:/bin`, XDG_CONFIG_HOME: join(home, "config") };
      const run = (cmd: string[]) => {
        const result = Bun.spawnSync(cmd, { cwd: home, env });
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        return result.stdout.toString().trim();
      };
      run(["direnv", "allow", "allowed"]);
      run(["/bin/bash", join(root, "nushell/link")]);
      const result = run([
        nu!,
        "-n",
        "-c",
        `source ~/config/nushell/autoload/dotfiles.nu
       let hook = $env.config.hooks.pre_prompt | last
       cd allowed
       do --env $hook
       print $env.NU_PROJECT
       print ($env.PATH | first | path dirname | path basename)
       cd ../blocked
       do --env $hook
       print ('NU_PROJECT' in $env)
       print (which update-tools update-my-dotfiles | get path | to json -r)
       print ($env.PATH | first)`,
      ]);
      expect(result.split("\n")).toEqual([
        "allowed",
        "allowed",
        "false",
        JSON.stringify([join(bin, "update-tools"), join(bin, "update-my-dotfiles")]),
        bin,
      ]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);
