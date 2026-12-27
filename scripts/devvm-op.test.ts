import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const devvm = join(import.meta.dir, "devvm");
const policy = "read DB_PASSWORD op://Dev/Database/password\nrun API_TOKEN op://Dev/Test API/credential\n";

function fixture(home: string) {
  const cwd = join(home, "example");
  const bin = join(home, ".local/bin");
  const guest = join(home, "vm");
  const file = join(home, ".config/devvm/secrets/example");
  for (const dir of [cwd, bin, guest, join(home, ".config/devvm/secrets")]) mkdirSync(dir, { recursive: true });
  const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin`, DOTFILES_ROOT: join(import.meta.dir, "..") };
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd, env }).exitCode).toBe(0);
  const python = Bun.spawnSync(["uv", "python", "find", "--offline", "--no-project", ">=3.10"]);
  expect(python.exitCode).toBe(0);
  symlinkSync(python.stdout.toString().trim(), join(bin, "python3"));
  for (const cmd of ["uv", "jq"]) {
    const path = Bun.which(cmd);
    if (!path) throw new Error(`missing ${cmd}`);
    symlinkSync(path, join(bin, cmd));
  }
  const stub = (cmd: string, body: string) =>
    writeFileSync(join(bin, cmd), `#!/bin/bash\nset -eu\n${body}\n`, { mode: 0o700 });
  stub(
    "orb",
    `if [[ $1 == list ]]; then
  isolated=true; [[ ! -e $HOME/unsafe ]] || isolated=false
  echo '[{"name":"example","state":"running","config":{"isolated":true,"isolate_network":'"$isolated"'}}]'
  exit
fi
[[ "$1 $2 $3 $4" == 'run -m example -p=false' ]]
shift 4
echo "$PPID" > "$HOME/broker"
export HOME="$HOME/vm"
exec "$@"`,
  );
  stub(
    "osascript",
    `[[ $3 == 'VM: example'* ]]
printf '%s\\n' "$3" >> "$HOME/prompts"
[[ ! -e $HOME/deny ]] && echo allowed`,
  );
  stub(
    "op",
    `[[ $1 == read && $2 == --no-newline ]]
echo "$3" >> "$HOME/log"
if [[ -e $HOME/error ]]; then echo dummy-sensitive-error >&2; exit 1; fi
case $3 in
  'op://Dev/Database/password') printf 'manual-value' ;;
  'op://Dev/Test API/credential') printf 'auto value\\nline2\\n' ;;
  *) exit 1 ;;
esac`,
  );
  const host = () => Bun.spawnSync([devvm, "secrets"], { cwd, env, timeout: 4000 });
  const client = (...args: string[]) =>
    Bun.spawnSync([join(guest, ".local/bin/devvm-secret"), ...args], {
      cwd: guest,
      env: { HOME: guest, PATH: env.PATH, VIRTUAL_ENV: join(guest, "project") },
      timeout: 3000,
    });
  return { cwd, env, file, host, client };
}

test("sharing requires an isolated project and an unambiguous private Mac policy", () => {
  const home = mkdtempSync("/tmp/devvm-secret-");
  try {
    const { file, host } = fixture(home);
    expect(host().stderr.toString()).toContain("configure");
    writeFileSync(file, policy, { mode: 0o600 });
    writeFileSync(join(home, "unsafe"), "");
    expect(host().stderr.toString()).toContain("not isolated");
    rmSync(join(home, "unsafe"));
    for (const line of ["read API_TOKEN op://Dev/Other/field", "run BAD op://Dev/Database/password", "run X --help"]) {
      writeFileSync(file, policy + line);
      expect(host().exitCode).toBe(1);
    }
    expect(existsSync(join(home, "broker"))).toBe(false);
    expect(existsSync(join(home, "log"))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("refusing startup or failing to load an automatic field grants nothing and hides provider output", () => {
  const home = mkdtempSync("/tmp/devvm-secret-");
  try {
    const { file, host } = fixture(home);
    writeFileSync(file, policy, { mode: 0o600 });
    writeFileSync(join(home, "deny"), "");
    expect(host().stderr.toString()).toContain("session denied");
    expect(existsSync(join(home, "log"))).toBe(false);
    rmSync(join(home, "deny"));
    writeFileSync(join(home, "error"), "");
    const failed = host();
    expect(failed.exitCode).toBe(1);
    expect(failed.stderr.toString()).toContain("cannot read API_TOKEN");
    expect(failed.stdout.toString() + failed.stderr.toString()).not.toContain("dummy-sensitive-error");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("each manual read needs approval; only the requested child receives the cached automatic value", async () => {
  const home = mkdtempSync("/tmp/devvm-secret-");
  const { cwd, env, file, client } = fixture(home);
  writeFileSync(file, policy, { mode: 0o600 });
  const host = Bun.spawn([devvm, "secrets"], { cwd, env, stdout: "pipe", stderr: "pipe", timeout: 8000 });
  try {
    const ready = await host.stdout.getReader().read();
    if (!ready.value) throw Error(await new Response(host.stderr).text());
    expect(Buffer.from(ready.value).toString()).toContain("example ready");
    const run = (...args: string[]) => client("run", ...args);
    expect(client("read", "DB_PASSWORD").stdout.toString()).toBe("manual-value\n");
    writeFileSync(join(home, "deny"), "");
    for (const denied of [
      client("read", "DB_PASSWORD"),
      client("read", "API_TOKEN"),
      client("read", "OTHER"),
      client("read", "OTHER\nrun API_TOKEN"),
      run("DB_PASSWORD", "--", "echo", "ran"),
      run("API_TOKEN"),
    ]) {
      expect(denied.exitCode).toBe(1);
      expect(denied.stdout.toString()).toBe("");
    }
    const child = run(
      "API_TOKEN",
      "--",
      "/bin/bash",
      "-c",
      `[[ $API_TOKEN == $'auto value\\nline2\\n' && -z \${DB_PASSWORD+x} && $1 == 'a; b' ]] || exit 2; exit 42`,
      "_",
      "a; b",
    );
    expect(child.exitCode).toBe(42);
    expect(child.stdout.toString() + child.stderr.toString()).toBe("");
    writeFileSync(
      join(home, ".local/bin/python"),
      `#!/bin/bash
[[ $VIRTUAL_ENV == "$HOME/project" && -n $API_TOKEN ]] || exit 2
kill -PIPE "$$"
echo 'SIGPIPE ignored'`,
      { mode: 0o700 },
    );
    const project = run("API_TOKEN", "--", "python");
    expect(project.exitCode === 141 || project.signalCode === "SIGPIPE").toBe(true);
    expect(project.stdout.toString()).toBe("");
    expect(readFileSync(join(home, "log"), "utf8")).toBe("op://Dev/Test API/credential\nop://Dev/Database/password\n");
    const prompts = readFileSync(join(home, "prompts"), "utf8");
    expect(prompts).toContain("API_TOKEN: op://Dev/Test API/credential");
    expect(prompts.match(/DB_PASSWORD: op:\/\/Dev\/Database\/password/g)).toHaveLength(2);
    process.kill(Number(readFileSync(join(home, "broker"), "utf8")), "SIGINT");
    expect(await host.exited).toBe(0);
    expect(run("API_TOKEN", "--", "/usr/bin/true").exitCode).toBe(1);
  } finally {
    host.kill();
    await host.exited;
    rmSync(home, { recursive: true, force: true });
  }
}, 10000);
