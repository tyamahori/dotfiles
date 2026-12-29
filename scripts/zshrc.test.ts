import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { stripVTControlCharacters } from "node:util";

const zsh = Bun.which("zsh");
const sqlite3 = Bun.which("sqlite3");
const zshrc = resolve(import.meta.dir, "../dotfiles/.zshrc");
const dir = mkdtempSync(join(tmpdir(), "zshrc-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test.skipIf(!zsh)("a completion cache follows a nix store update (new path, mtime 1970)", () => {
  const fn = /^_cache_completion\(\) \{\n[\s\S]*?^\}\n/m.exec(readFileSync(zshrc, "utf8"))![0];
  const bin = join(dir, "bin");
  mkdirSync(bin);
  for (const version of ["1", "2"]) {
    const store = join(dir, `store-${version}`);
    writeFileSync(store, `#!/bin/sh\necho "#compdef tool v${version}"\n`, { mode: 0o755 });
    utimesSync(store, 1, 1);
  }
  const run = (version: string) => {
    rmSync(join(bin, "tool"), { force: true });
    symlinkSync(join(dir, `store-${version}`), join(bin, "tool"));
    const r = Bun.spawnSync([zsh!, "-f", "-c", `_comp_cache_dir=${dir}/cache\n${fn}_cache_completion tool tool`], {
      env: { PATH: `${bin}:/usr/bin:/bin` },
    });
    expect(r.exitCode).toBe(0);
    return readFileSync(join(dir, "cache/_tool"), "utf8");
  };
  expect(run("1")).toBe("#compdef tool v1\n");
  expect(run("2")).toBe("#compdef tool v2\n");
});

test.skipIf(!zsh)(
  "only interactive devvm agents default to full access, preserving explicit policies",
  async () => {
    const home = join(dir, "guest");
    const state = join(home, ".local/state/devvm");
    mkdirSync(state, { recursive: true });
    writeFileSync(join(home, ".zshrc"), readFileSync(zshrc, "utf8").replaceAll("/run/orbstack", home));
    for (const cli of ["claude", "codex", "agy"]) {
      writeFileSync(join(home, cli), '#!/bin/sh\necho "${0##*/}:$*" >> "$HOME/calls"\n', { mode: 0o755 });
    }
    const run = async (cmd: string) => {
      const child = Bun.spawn([zsh!, "--no-globalrcs", "-ic", cmd], {
        env: { HOME: home, PATH: `${home}:/usr/bin:/bin`, TERM: "dumb" },
        terminal: { data() {} },
      });
      expect(await child.exited).toBe(0);
    };
    await run("claude; codex; agy");
    writeFileSync(join(state, "applied"), "release");
    await run(`claude; codex; agy
    claude --resume; codex resume --last; agy -c
    claude --effort high; codex --search "check :- text"; agy --model test
    claude --permission-mode plan; codex -s read-only; agy --mode=plan
    claude -p test; codex exec test; agy login --status
    command claude; codex </dev/null; agy >/dev/null`);
    const claude = 'claude:--dangerously-skip-permissions --settings {"skipDangerousModePermissionPrompt":true}';
    const codex = "codex:--dangerously-bypass-approvals-and-sandbox";
    const agy = "agy:--dangerously-skip-permissions";
    expect(readFileSync(join(home, "calls"), "utf8").trimEnd().split("\n")).toEqual([
      "claude:",
      "codex:",
      "agy:",
      claude,
      codex,
      agy,
      `${claude} --resume`,
      `${codex} resume --last`,
      `${agy} -c`,
      `${claude} --effort high`,
      `${codex} --search check :- text`,
      `${agy} --model test`,
      "claude:--permission-mode plan",
      "codex:-s read-only",
      "agy:--mode=plan",
      "claude:-p test",
      "codex:exec test",
      "agy:login --status",
      "claude:",
      "codex:",
      "agy:",
    ]);
  },
  30_000,
);

test.skipIf(!zsh)("a stale jj autoload stays quiet and a newly installed jj completes on first use", () => {
  const home = join(dir, "jj-home");
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  symlinkSync(zshrc, join(home, ".zshrc"));
  writeFileSync(join(home, ".zcompdump"), "autoload -Uz _jj\n_comps[jj]=_jj\n");
  const start = (command: string) => {
    const r = Bun.spawnSync([zsh!, "--no-globalrcs", "-ic", command], {
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, TERM: "dumb" },
    });
    expect(r.stderr.toString()).not.toContain("_jj");
    expect(r.exitCode).toBe(0);
    return r.stdout.toString();
  };
  expect(start("exit 0")).toBe("");
  writeFileSync(join(home, ".zcompdump"), "# no jj when this dump was created\n");
  writeFileSync(
    join(bin, "jj"),
    `#!/bin/sh
[ "$*" = "util completion zsh" ] || exit 1
printf '%s\\n' '#compdef jj' 'print -r -- bookmark'
`,
    { mode: 0o755 },
  );
  expect(start('"${_comps[jj]}"')).toBe("bookmark\n");
});

// The fixture HOME has no completion dump, so this start runs a full compinit
// (about 1,000 file opens). It takes ~0.4 s alone, but in a run of every test
// file those opens have stalled past the default 5 s; nothing here asserts speed.
test.skipIf(!zsh)(
  "a shell without starship or a tty starts without errors from them",
  () => {
    const home = join(dir, "home");
    const bin = join(dir, "only-fzf");
    mkdirSync(home);
    mkdirSync(bin);
    const fzf = Bun.which("fzf");
    if (fzf) symlinkSync(fzf, join(bin, "fzf"));
    writeFileSync(join(home, ".zshrc"), readFileSync(zshrc));
    const r = Bun.spawnSync([zsh!, "-i", "-c", "exit"], {
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, TERM: "dumb" },
    });
    const err = r.stderr.toString();
    expect(err).not.toContain("starship");
    expect(err).not.toContain("can't change option: zle");
  },
  30_000,
);

const usageFn = /^_agent_usage_refresh\(\) \{\n[\s\S]*?^\}\n/m.exec(readFileSync(zshrc, "utf8"))![0];

function quotaPrompt(home: string, bin: string, extra: Record<string, string> = {}) {
  const r = Bun.spawnSync([zsh!, "-f", "-c", `${usageFn}_agent_usage_refresh; print -r -- "$STARSHIP_AGENT_USAGE"`], {
    env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, ...extra },
  });
  expect(r.stderr.toString()).toBe("");
  expect(r.exitCode).toBe(0);
  return stripVTControlCharacters(r.stdout.toString()).replace(/ +/g, " ");
}

test.skipIf(!zsh || !sqlite3)("the prompt shows remaining quota from the newest sample in each pool", () => {
  const home = join(dir, "usage-home");
  mkdirSync(join(home, ".omp/agent"), { recursive: true });
  const db = new Database(join(home, ".omp/agent/agent.db"));
  db.run(
    "CREATE TABLE usage_history (provider TEXT, account_key TEXT, limit_id TEXT, used_fraction REAL, resets_at INTEGER, recorded_at INTEGER)",
  );
  db.run("CREATE TABLE auth_credentials (provider TEXT, data TEXT, disabled_cause TEXT)");
  db.run(
    `INSERT INTO auth_credentials (provider, data) VALUES ('anthropic', '{"orgId":"org-p","orgName":"me@example.com''s Organization"}')`,
  );
  const sample = db.query("INSERT INTO usage_history VALUES (?1, ?2, ?3, ?4, NULL, ?5)");
  const now = Date.now();
  sample.run("anthropic", "oauth|account:a|org:org-p", "anthropic:7d", 0.9, now - 30 * 60_000);
  sample.run("anthropic", "oauth|account:a|org:org-p", "anthropic:7d", 0.1, now);
  sample.run("anthropic", "oauth|account:a|org:org-p", "anthropic:5h", 0, now - 7200000);
  sample.run("anthropic", "oauth|account:a|org:org-p", "anthropic:7d:fable", null, now);
  sample.run("google-ai-ultra", "ultra", "monthly", 0.44, now);
  sample.run("openai-codex", "codex", "openai-codex:primary", 0.03, now);
  sample.run("xai-oauth", "grok", "xai-oauth:product:grokbuild:1w", 0.27, now);
  sample.run("xai-oauth", "grok", "xai-oauth:credits:1w", 0.32, now);
  sample.run("antigravity-cli", "agy", "antigravity-cli:3p-weekly", 0, now);
  sample.run("antigravity-cli", "agy", "antigravity-cli:gemini-5h", 0.51, now);
  db.close();
  // Linux keeps sqlite3 in the Nix profile, outside /usr/bin.
  const bin = join(dir, "usage-bin");
  mkdirSync(bin);
  symlinkSync(sqlite3!, join(bin, "sqlite3"));

  const prompt = (extra = {}) => quotaPrompt(home, bin, extra);
  const portable =
    "✳ Claude P left: A:90%(-)\n>_ Codex left: 97%(-)\n𝕏 Grok left: 68%(-)\n✦ Google AI left: Ultra:56%(-) G5:49%(-) CW:100%(-)\n";
  const normal =
    process.platform === "linux" ? portable : portable.replace("✳", "").replace(">_", "").replace("✦", "");
  expect(prompt()).toBe(normal);
  expect(prompt({ TERM_PROGRAM: "Apple_Terminal" })).toBe(portable);
  const antigravity = { AGY_REQUIRE_AUTHENTICATED_UI_BOOTSTRAP: "1" };
  expect(prompt(antigravity)).toBe(portable);
  expect(prompt({ ...antigravity, TERM_PROGRAM: "herdr" })).toBe(normal);

  symlinkSync(Bun.which("jq") ?? "jq", join(bin, "jq"));
  const file = join(home, ".omp/agent/devvm-grok.json");
  mkdirSync(join(home, ".local/state/devvm"), { recursive: true });
  writeFileSync(join(home, ".local/state/devvm/applied"), "managed");
  expect(prompt()).toContain("𝕏 Grok left: --");
  const shared = (fetchedAt: number, resetsAt: number) => {
    const limits = [{ id: "xai-oauth:credits:1w", amount: { usedFraction: 0.61 }, window: { resetsAt } }];
    writeFileSync(file, JSON.stringify([{ provider: "xai-oauth", fetchedAt, limits }]));
    return prompt({})
      .split("\n")
      .filter((line) => line.startsWith("𝕏"));
  };
  expect(shared(now, now + 86400000)).toEqual(["𝕏 Grok left: 39%(24h)"]);
  expect(shared(now - 301000, now + 86400000)).toEqual(["𝕏 Grok left: --"]);
  expect(shared(now, now - 1)).toEqual(["𝕏 Grok left: --"]);
  const guest = new Database(join(home, ".omp/agent/agent.db"));
  guest.run("INSERT INTO auth_credentials (provider) VALUES ('xai-oauth')");
  guest.close();
  expect(shared(now, now + 86400000)).toEqual(["𝕏 Grok left: 68%(-)"]);
});

test.skipIf(!zsh || !Bun.which("jq"))("CLI-only quotas are cached without account data and expire", () => {
  const home = join(dir, "cli-quota");
  const bin = join(home, ".local/state/nix/profiles/dotfiles/bin");
  const cache = join(home, ".cache/agent-quota");
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  symlinkSync(Bun.which("jq")!, join(bin, "jq"));
  symlinkSync(Bun.which("timeout") ?? Bun.which("gtimeout")!, join(bin, "timeout"));
  const refresh = (cli: string, report: unknown) => {
    writeFileSync(join(home, ".local/bin", cli), `#!/bin/sh\necho '${JSON.stringify(report)}'\n`, { mode: 0o755 });
    return Bun.spawnSync([zsh!, "-f", join(import.meta.dir, "prompt-quota.zsh"), cli], { env: { HOME: home } });
  };
  const reset = new Date(Date.now() + 86400000).toISOString();
  const grok = { status: "ok", period: "weekly", usedPercent: 22.7, resetsAt: reset, plan: "private" };
  expect(refresh("grok", grok).exitCode).toBe(0);
  expect(refresh("grok", { ...grok, usedPercent: 100 }).exitCode).toBe(0);
  expect(readFileSync(join(cache, "grok"), "utf8")).not.toContain("private");
  const buckets = [
    { id: "gemini-weekly", remaining_fraction: 0.98, reset_time: reset },
    { id: "gemini-5h", remaining_fraction: 0, reset_time: reset },
    { id: "3p-weekly", remaining_fraction: 1 },
    { id: "3p-5h", remaining_fraction: 0.4, reset_time: "2020-01-01T00:00:00Z" },
  ];
  const agy = refresh("agy", { status: "SUCCESS", command: { data: { groups: [{ buckets }] } } });
  expect(agy.exitCode, agy.stderr.toString()).toBe(0);
  const text = quotaPrompt(home, bin);
  expect(text).toContain("Grok left: 77%(24h)");
  expect(text).toContain("Google AI left: GW:98%(24h) G5:0%(24h) CW:100%(-)\n");
  utimesSync(join(cache, "grok"), 1, 1);
  writeFileSync(join(cache, "agy"), "GW 5 1000\nG5 999 0\n");
  const expired = quotaPrompt(home, bin);
  expect(expired).toContain("Grok left: --");
  expect(expired).toContain("Google AI left: --");
  utimesSync(join(cache, "grok.checked"), 1, 1);
  expect(refresh("grok", { ...grok, usedPercent: null }).exitCode).not.toBe(0);
  expect(quotaPrompt(home, bin)).toContain("Grok left: --");
});

test.skipIf(!Bun.which("/bin/zsh") || process.getuid?.() === 0)(
  "system Zsh hands terminal sessions to Nix, preserving login mode and leaving commands and scripts alone",
  async () => {
    const home = join(dir, "terminal-home");
    const bin = join(home, ".local/state/nix/profiles/dotfiles/bin");
    mkdirSync(bin, { recursive: true });
    symlinkSync(resolve(import.meta.dir, "../dotfiles/.zshenv"), join(home, ".zshenv"));
    // Keep the shell's result separate from terminal control characters.
    const result = join(home, "result");
    writeFileSync(join(bin, "zsh"), '#!/bin/sh\necho "Nix:$#:$1" > "$HOME/result"\n', { mode: 0o755 });
    const script = join(home, "script.zsh");
    writeFileSync(script, 'print script > "$HOME/result"\n');
    const env: Record<string, string> = { HOME: home, PATH: "/usr/bin:/bin", TERM: "dumb" };
    const start = async (...args: string[]) => {
      rmSync(result, { force: true });
      const child = Bun.spawn(["/bin/zsh", "--no-globalrcs", ...args], {
        env,
        terminal: { data() {} },
        timeout: 3000,
      });
      expect(await child.exited).toBe(0);
      return readFileSync(result, "utf8").trim();
    };
    expect(await start("-il")).toBe("Nix:1:-l");
    expect(await start("-i")).toBe("Nix:0:");
    expect(await start("-ic", 'print command > "$HOME/result"')).toBe("command");
    expect(await start("-i", script)).toBe("script");
    // Ghostty, VS Code and JetBrains load their integration after the user's .zshenv returns.
    const injected = join(home, "injected");
    mkdirSync(injected);
    const wrapper = 'unset ZDOTDIR\nsource "$HOME/.zshenv"\nprint integration > "$HOME/result"\nexit 0\n';
    writeFileSync(join(injected, ".zshenv"), wrapper);
    env.ZDOTDIR = injected;
    expect(await start("-il")).toBe("integration");
  },
);

const nixProfile = join(process.env.HOME!, ".local/state/nix/profiles/dotfiles");
test.skipIf(
  process.platform !== "linux" ||
    !existsSync("/usr/bin/zsh") ||
    !existsSync(join(nixProfile, "share/fzf-tab/modules/Src/aloxaf/fzftab.so")) ||
    !existsSync(join(nixProfile, "bin/zsh")) ||
    !existsSync(join(nixProfile, "bin/fzf")),
)(
  "system and Nix Zsh load fzf-tab without an incompatible native module",
  () => {
    for (const [shell, native] of [
      ["/usr/bin/zsh", "no"],
      [join(nixProfile, "bin/zsh"), "yes"],
    ]) {
      const home = join(dir, `fzf-${native}`);
      const profile = join(home, ".local/state/nix/profiles/dotfiles");
      mkdirSync(join(home, ".local/state/nix/profiles"), { recursive: true });
      symlinkSync(nixProfile, profile);
      symlinkSync(zshrc, join(home, ".zshrc"));
      writeFileSync(join(home, ".zprofile"), "zstyle ':fzf-tab:*' fzf-flags --height=35%\n");
      const r = Bun.spawnSync(
        [
          shell,
          "--no-globalrcs",
          "-lic",
          'zmodload -e aloxaf/fzftab && native=yes || native=no; zstyle -s ":fzf-tab:*" fzf-flags flags; print -r -- "$native:$widgets[fzf-tab-complete]:$flags"',
        ],
        {
          env: { HOME: home, PATH: `${profile}/bin:/usr/bin:/bin`, TERM: "dumb" },
          stdin: "ignore",
        },
      );
      expect(r.exitCode).toBe(0);
      expect(r.stderr.toString()).not.toMatch(/failed to load module|needs to be rebuild/);
      expect(r.stdout.toString()).toContain(`${native}:user:fzf-tab-complete:--height=35%`);
    }
  },
  30_000,
);

const canRunPhp = zsh && Bun.which("php") && process.getuid?.() !== 0;
test.skipIf(!canRunPhp)("Mac and devvm PHP servers use distinct ports and leave CLI settings alone", async () => {
  const home = join(dir, "php");
  const root = join(home, "public files");
  mkdirSync(root, { recursive: true });
  symlinkSync(resolve(import.meta.dir, ".."), join(home, "dotfiles"));
  const shell = readFileSync(resolve(import.meta.dir, "../dotfiles/.zshenv"), "utf8");
  if (process.platform === "darwin") {
    writeFileSync(join(home, ".zshenv"), shell);
  } else {
    const state = join(home, ".local/state/devvm");
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, "applied"), "release");
    writeFileSync(join(home, ".zshenv"), shell.replaceAll("/run/orbstack", home));
  }
  writeFileSync(
    join(root, "index.php"),
    `<?php
    trigger_error('server diagnostic', E_USER_WARNING);
    echo json_encode([
      getenv('PHP_CLI_SERVER_WORKERS'), ini_get('memory_limit'), $_SERVER['SERVER_PORT'],
      ob_get_length(), isset($_ENV['HOME']), $_REQUEST, $_COOKIE['cookie']
    ]);`,
  );
  const env = { HOME: home, PATH: Bun.env.PATH, PHP_MEMORY_LIMIT: "96M" };
  const run = (cmd: string) => Bun.spawnSync([zsh!, "--no-globalrcs", "-c", cmd], { env });
  const cli = `php -r 'echo json_encode([getenv("PHP_CLI_SERVER_WORKERS"), php_ini_loaded_file()]);'`;
  const native = run(`command ${cli}`);
  expect(native.exitCode).toBe(0);
  expect(run(cli).stdout).toEqual(native.stdout);

  const start = async (workers: string | undefined, check: (url: string) => Promise<void>) => {
    const server = spawn(zsh!, ["--no-globalrcs", "-c", 'php -S -t "$1"', "_", root], {
      env: { ...env, PHP_CLI_SERVER_WORKERS: workers },
      detached: true,
    });
    try {
      const lines = createInterface({ input: server.stderr });
      const [line] = await once(lines, "line", { signal: AbortSignal.timeout(3000) });
      const url = /http:\/\/127\.0\.0\.1:[1-9]\d*/.exec(line)?.[0];
      if (!url) throw new Error(line);
      await check(url);
    } finally {
      if (server.exitCode === null && server.signalCode === null) {
        process.kill(-server.pid!, "SIGINT");
        await once(server, "exit");
      }
    }
  };
  await start(undefined, (first) =>
    start("2", async (second) => {
      expect(first).not.toBe(second);
      for (const [url, workers] of [
        [first, "4"],
        [second, "2"],
      ]) {
        const response = await fetch(`${url}/?query=yes`, {
          method: "POST",
          body: new URLSearchParams({ form: "yes" }),
          headers: { Cookie: "cookie=separate" },
          signal: AbortSignal.timeout(1000),
        });
        expect(await response.json()).toEqual([
          workers,
          "96M",
          new URL(url).port,
          0,
          false,
          { query: "yes", form: "yes" },
          "separate",
        ]);
      }
    }),
  );
});

test.skipIf(!zsh)("sandbox shells share a temporary uv cache only within the same thread or session", () => {
  const home = join(dir, "codex-home");
  mkdirSync(home);
  symlinkSync(resolve(import.meta.dir, "../dotfiles/.zshenv"), join(home, ".zshenv"));
  const cache = (env: Record<string, string>, mode = "-lc") => {
    const r = Bun.spawnSync([zsh!, "--no-globalrcs", mode, 'print -r -- "$UV_CACHE_DIR"'], {
      env: { HOME: home, TMPDIR: `${dir}/`, ...env },
    });
    expect(r.exitCode).toBe(0);
    return r.stdout.toString().trim();
  };
  const sandbox = { CODEX_SANDBOX: "seatbelt", CODEX_THREAD_ID: "one" };
  const first = cache(sandbox);
  expect(first.startsWith(`${dir}/`)).toBe(true);
  expect(cache(sandbox, "-c")).toBe(first);
  expect(cache({ ...sandbox, CODEX_THREAD_ID: "two" })).not.toBe(first);
  expect(cache({ CODEX_SANDBOX: "seatbelt" }).startsWith(`${dir}/`)).toBe(true);
  expect(cache({ ...sandbox, TMPDIR: "" })).toBe("");
  expect(cache({ ...sandbox, UV_CACHE_DIR: "/custom" })).toBe("/custom");
  const claude = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "one" };
  expect(cache(claude)).toBe("");
  expect(cache({ SANDBOX_RUNTIME: "1" })).toBe("");
  if (process.platform === "darwin") {
    const inside = { ...claude, SANDBOX_RUNTIME: "1" };
    const session = cache(inside, "-c");
    expect(session.startsWith(`${dir}/`)).toBe(true);
    expect(session).not.toBe(first);
    expect(cache(inside)).toBe(session);
    expect(cache({ ...inside, CLAUDE_CODE_SESSION_ID: "two" })).not.toBe(session);
    expect(cache({ ...inside, UV_CACHE_DIR: "/custom" })).toBe("/custom");
    expect(cache({ ...inside, TMPDIR: "relative" })).toBe("");
  }
  expect(cache({})).toBe("");
});

test("zsh preserves inherited XDG data directories without duplicating the Nix profile", () => {
  if (!zsh) return;
  const home = join(dir, "xdg-home");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, ".zshenv"), readFileSync(resolve(import.meta.dir, "../dotfiles/.zshenv")));
  const share = join(home, ".local/state/nix/profiles/dotfiles/share");
  const run = (xdg?: string) =>
    Bun.spawnSync([zsh, "--no-globalrcs", "-c", 'print -r -- "$XDG_DATA_DIRS"'], {
      env: { HOME: home, PATH: "/usr/bin:/bin", ...(xdg === undefined ? {} : { XDG_DATA_DIRS: xdg }) },
    })
      .stdout.toString()
      .trim();
  expect(run()).toBe(`${share}:/usr/local/share:/usr/share`);
  expect(run(`/custom:${share}:/usr/share`)).toBe(`${share}:/custom:/usr/share`);
});

test("non-login .zshenv inserts existing user toolchains before /usr/bin while preserving prepended and hermetic PATHs", () => {
  if (!zsh) return;
  const zshenv = resolve(import.meta.dir, "../dotfiles/.zshenv");
  const home = join(dir, "zshenv-home");
  const localBin = join(home, ".local/bin");
  const nixBin = join(home, ".local/state/nix/profiles/dotfiles/bin");
  const bunBin = join(home, ".bun/bin");
  const danglingOrbDir = join(home, ".orbstack/bin");
  const callerFront = join(dir, "caller-front");
  const hermeticBin = join(dir, "hermetic-only");
  for (const p of [localBin, nixBin, bunBin, danglingOrbDir, callerFront, hermeticBin]) {
    mkdirSync(p, { recursive: true });
  }
  symlinkSync(join(dir, "missing-orb-binary"), join(danglingOrbDir, "orb"));
  writeFileSync(join(home, ".zshenv"), readFileSync(zshenv));

  const runNonLogin = (initialPath: string) => {
    const r = Bun.spawnSync([zsh, "--no-globalrcs", "-c", 'print -r -- "$PATH"'], {
      env: { HOME: home, PATH: initialPath },
    });
    expect(r.exitCode).toBe(0);
    return r.stdout.toString().trim().split(":");
  };

  const withCaller = runNonLogin(`${callerFront}:/usr/bin:/bin`);
  expect(withCaller[0]).toBe(callerFront);
  expect(withCaller.indexOf(localBin)).toBeGreaterThan(0);
  expect(withCaller.indexOf(nixBin)).toBeGreaterThan(withCaller.indexOf(localBin));
  expect(withCaller.indexOf(bunBin)).toBeGreaterThan(withCaller.indexOf(nixBin));
  expect(withCaller.indexOf("/usr/bin")).toBeGreaterThan(withCaller.indexOf(bunBin));
  expect(withCaller).not.toContain(danglingOrbDir);

  const bareGui = runNonLogin("/usr/bin:/bin:/usr/sbin:/sbin");
  expect(bareGui[0]).toBe(localBin);
  expect(bareGui.indexOf("/usr/bin")).toBeGreaterThan(bareGui.indexOf(bunBin));

  expect(runNonLogin(hermeticBin)).toEqual([hermeticBin]);
});
