import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

let root: string;
let home: string;
let bin: string;
const secret = "private-canary";
const config = "skills:\n  manualSkills: [manual]\n  ignoredSkills: [blocked, other]\n";

function put(file: string, text: string) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function install(dir: string, name: string, body = secret) {
  put(join(home, dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: あ\n---\n${body}`);
}

function lock(source: string, commit: string) {
  put(
    join(home, ".agents/.skill-lock.json"),
    JSON.stringify({ skills: { extra: { source, commit, skillFolderHash: secret } } }),
  );
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "agent-context-test-")));
  home = join(root, "home");
  bin = join(root, "bin");
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, "bun"));
  symlinkSync("/usr/bin/dirname", join(bin, "dirname"));
  const scripts = join(root, "scripts");
  mkdirSync(scripts);
  for (const file of ["agent-context", "agent-context.ts", "skill-policy.ts", "skill-directories.ts"]) {
    copyFileSync(join(import.meta.dir, file), join(scripts, file));
  }
  put(
    join(root, "agents/skill-policy.json"),
    JSON.stringify({
      disabled: ["blocked"],
      retired: [],
      hostOnly: { claude: ["other"], codex: [], omp: [] },
      manualPacks: { pack: ["manual"] },
    }),
  );
  put(join(root, "agents/skills/core/SKILL.md"), "repo");
  put(join(root, "docs/skills.md"), "<!-- skill-catalog-index\ncore repo:0000\n-->\n");
  put(join(scripts, "agent-tools"), 'global_skills=(\n "extra owner/repo"\n)\n');
  put(join(scripts, "omp-plugins"), "marketplace_plugins=()\n");
  put(join(home, ".omp/agent/config.yml"), config);
  for (const name of ["core", "extra", "manual", "blocked", "other"]) install(".agents/skills", name);
  lock("owner/repo", "one");
});

afterEach(() => rmSync(root, { force: true, recursive: true }));

function client(script: string) {
  put(join(bin, "omp"), `#!/bin/sh\n${script}\n`);
  chmodSync(join(bin, "omp"), 0o755);
}

function render(prompt: string) {
  client(`test -z "$OPENAI_API_KEY" && test "$HOME" != '${home}' || exit 7
case "$*" in
  'render-system -p') printf '%s\\n' '${prompt}' ;;
  'config get skills.manualSkills --json') echo '{"value":["manual"]}' ;;
  'config get skills.ignoredSkills --json') echo '{"value":["blocked","other"]}' ;;
  *) exit 8 ;;
esac`);
}

function run(args: string[] = [], path = bin, input = "") {
  const result = Bun.spawnSync([join(root, "scripts/agent-context"), ...args], {
    stdin: Buffer.from(input),
    env: { HOME: home, PATH: path, TMPDIR: home, OPENAI_API_KEY: secret },
    cwd: root,
    timeout: 35000,
  });
  const out = result.stdout.toString();
  const err = result.stderr.toString();
  expect(out + err).not.toContain(secret);
  expect(out + err).not.toContain(root);
  expect(out + err).not.toContain("owner/repo");
  return { status: result.exitCode, out, err, data: out ? JSON.parse(out) : undefined };
}

const good = "<skills>\n- core: あ\n- extra: あ\n</skills>";

test("measures a live listing without echoing the prompt or starting OMP", () => {
  const listing = good.replace("core", secret);
  const input = `${secret.padEnd(65535)}あ\n${listing}\n`;
  const result = run(["--stdin"], bin, input);
  expect(result.status).toBe(0);
  expect(result.data).toEqual({
    status: "actual-stdin",
    bytes: Buffer.byteLength(input),
    skillBytes: Buffer.byteLength(listing),
    skills: 2,
  });
  expect(run(["--stdin"], bin, secret).status).toBe(2);
});

test("reports actual UTF-8 bytes separately from each host's configured estimate", () => {
  render(`${secret}\n${good}`);
  for (const name of ["core", "extra", "blocked"]) install(".claude/skills", name);
  put(join(home, ".claude/settings.json"), '{"skillOverrides":{"blocked":"off","extra":"name-only"}}');
  put(join(home, ".claude/CLAUDE.md"), "あ");
  put(
    join(home, ".codex/config.toml"),
    'developer_instructions="ab"\n[[skills.config]]\npath="~/.agents/skills/extra/SKILL.md"\nenabled=false',
  );
  install(".codex/skills", "core");
  put(join(home, ".gemini/config/skills.json"), '{"exclude":["blocked","other","manual"]}');
  const { status, data } = run();
  expect(status).toBe(0);
  expect(data.clients.omp).toMatchObject({
    status: "actual-isolated",
    skills: 2,
    bytes: Buffer.byteLength(`${secret}\n${good}\n`),
    skillBytes: Buffer.byteLength(good),
  });
  expect(data.clients.claude).toMatchObject({
    status: "estimated",
    render: "unsupported",
    skills: 2,
    skillBytes: 12,
    bytes: 15,
  });
  expect(data.clients.codex).toMatchObject({ skills: 4, instructionBytes: 2, skillBytes: 34 });
  expect(data.clients.antigravity).toMatchObject({ skills: 2, skillBytes: 15 });
  expect(readFileSync(join(home, ".omp/agent/config.yml"), "utf8")).toBe(config);
});

test("rejects disabled, other-host, manual, duplicate and missing listings without printing private names", () => {
  render(
    `- extra: outside\n<skills>\n- blocked: x\n- other: x\n- manual: x\n- core: x\n- core: x\n- ${secret}: x\n</skills>`,
  );
  const { status, data } = run();
  expect(status).toBe(1);
  expect(data.clients.omp.issues).toMatchObject({
    disabled: ["blocked", "other"],
    manual: ["manual"],
    duplicates: ["core"],
    missing: ["extra"],
  });
  expect(data.clients.omp.unmanaged[0]).toMatch(/^#[a-f0-9]{16}$/);
});

test("counts provider-qualified copies as duplicates and applies policy to the underlying name", () => {
  render("<skills>\n- core: ok\n- claude/core: copy\n- codex/blocked: violation\n- extra: ok\n</skills>");
  const { data, status } = run();
  expect(status).toBe(1);
  expect(data.clients.omp.issues).toMatchObject({ disabled: ["blocked"], duplicates: ["core"], missing: [] });
});

test("distinguishes missing clients, invalid host settings, broken renderer and unrecognised output", () => {
  put(join(home, ".claude/settings.json"), secret);
  const missing = run();
  expect(missing.status).toBe(1);
  expect(missing.data.clients.omp.status).toBe("missing-client");
  expect(missing.data.clients.claude.status).toBe("invalid-config");
  expect(missing.data.clients.codex.status).toBe("unconfigured");
  client(`echo ${secret} >&2; exit 9`);
  expect(run().data.clients.omp.status).toBe("failed");
  render(`<skills>\n${secret}`);
  expect(run().data.clients.omp.status).toBe("failed");
});

test("compares source, revision and installed bytes locally and offline without needing OMP", () => {
  render(good);
  const base = join(root, "base.json");
  const current = join(root, "current.json");
  put(base, run().out);
  expect(run(["--compare", base]).status).toBe(0);
  install(".agents/skills", "extra", "changed body");
  lock(`https://${secret}@example.invalid/repo`, "two");
  const changed = run();
  expect(changed.status).toBe(1);
  expect(changed.data.mismatched).toEqual(["extra"]);
  put(current, changed.out);
  rmSync(join(bin, "omp"));
  for (const args of [
    ["--compare", base],
    ["--compare", base, current],
  ]) {
    const result = run(args);
    expect(result.status).toBe(1);
    expect(result.data.drift).toEqual([{ name: "extra", changes: ["source", "version", "hash"] }]);
  }
  put(current, JSON.stringify({ schema: 1, external: { [secret]: { hash: secret } } }));
  expect(run(["--compare", base, current]).status).toBe(2);
});

test("accounts for marketplace installs and reports registry drift without running plugin code", () => {
  put(join(root, "scripts/omp-plugins"), 'marketplace_plugins=(\n "tool@market owner/tools"\n)\n');
  put(join(root, "docs/skills.md"), "<!-- skill-catalog-index\nplug plugin/tool@market:0000\n-->\n");
  const dir = ".omp/plugins/cache/plugins/tool___market___1.0";
  install(`${dir}/skills`, "plug");
  put(join(home, dir, "skills/README.md"), secret);
  symlinkSync("README.md", join(home, dir, "skills/link"));
  put(
    join(home, ".omp/plugins/installed_plugins.json"),
    JSON.stringify({
      plugins: {
        "tool@market": [{ scope: "user", version: "1.0", installPath: join(home, dir) }],
      },
    }),
  );
  render(good.replace("</skills>", "- plug: OK\n</skills>"));
  const first = run();
  expect(first.status).toBe(0);
  expect(first.data.external.plug.version).toMatch(/^[a-f0-9]{64}$/);
  const before = join(root, "before.json");
  put(before, first.out);
  put(join(home, ".omp/plugins/installed_plugins.json"), '{"plugins":{}}');
  expect(run(["--compare", before]).data.drift).toEqual([{ name: "plug", changes: ["source", "version", "hash"] }]);
});

test("distinguishes missing policy settings from an actual listing violation", () => {
  client(`case "$*" in
    'render-system -p') printf '%s\\n' '${good}' ;;
    *) echo '{"value":[]}' ;;
  esac`);
  const { data, status } = run();
  expect(status).toBe(1);
  expect(data.clients.omp.issues).toMatchObject({
    notIgnored: ["blocked", "other"],
    notManual: ["manual"],
    disabled: [],
    manual: [],
  });
});

test.skipIf(!Bun.which("omp"))(
  "real OMP lists only eligible skills in a disposable profile",
  () => {
    for (const dir of [".omp/agent/skills", ".claude/skills", ".codex/skills"]) {
      mkdirSync(join(home, dir), { recursive: true });
      symlinkSync(join(home, ".agents/skills/core"), join(home, dir, "core"));
    }
    const result = run([], `${bin}:${process.env.PATH}`);
    expect(result.data.clients.omp).toMatchObject({ status: "actual-isolated", skills: 2, manual: 1, ignored: 2 });
    expect(result.status).toBe(0);
  },
  40000,
);
