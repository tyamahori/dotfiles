import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { skillDirectories } from "./skill-directories.ts";
import { parseSkillPolicy } from "./skill-policy.ts";

const root = resolve(import.meta.dir, "..");
const home = realpathSync(homedir());
const segment = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const digest = (text: string) => Bun.CryptoHasher.hash("sha256", text, "hex");
const fingerprint = (value: unknown) => (typeof value === "string" && value ? digest(value) : null);
const bytes = Buffer.byteLength;
const shared = ".agents/skills";
const providers = [shared, ".omp/agent/skills", ".omp/agent/managed-skills", ".claude/skills", ".codex/skills"];

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid object");
  return value as Record<string, unknown>;
}

function strings(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) throw new Error("invalid list");
  return value;
}

function read(file: string) {
  const stat = statSync(file);
  if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw new Error("invalid file");
  return readFileSync(file, "utf8");
}

function json(file: string) {
  return record(JSON.parse(read(file)));
}

// Only checkout identifiers can appear verbatim, never names supplied by a prompt or a remote snapshot.
function declarations() {
  const policy = parseSkillPolicy(json(join(root, "agents/skill-policy.json")));
  const ignored = [...policy.disabled, ...policy.retired, ...policy.hostOnly.claude, ...policy.hostOnly.codex];
  const manual = Object.values(policy.manualPacks).flat();
  const authored = skillDirectories(join(root, "agents/skills"));
  const tools = read(join(root, "scripts/agent-tools"));
  const block = /^global_skills=\(([\s\S]*?)\n\)/m.exec(tools)?.[1];
  if (block === undefined) throw new Error("invalid declarations");
  const external = new Map(Array.from(block.matchAll(/^\s*"([\w.-]+)\s+([^"\s]+)/gm), (m) => [m[1], m[2]]));
  const plugins = read(join(root, "scripts/omp-plugins"));
  const catalog = read(join(root, "docs/skills.md")).split("<!-- skill-catalog-index\n")[1]?.split("-->")[0];
  if (!catalog) throw new Error("invalid catalog");
  for (const [, name, kind, source] of catalog.matchAll(/^([\w.-]+) (pack|plugin)\/([^:\s]+):/gm)) {
    if (kind === "pack" ? tools.includes(`add ${source} -g --skill '*'`) : plugins.includes(`"${source} `)) {
      external.set(name, source);
    }
  }
  const managed = new Set([...authored, ...external.keys()]);
  const vendored = new Set(
    authored.filter((name) => existsSync(join(root, "agents/skills", name, ".openskills.json"))),
  );
  const known = new Set([...managed, ...ignored, ...manual, ...policy.hostOnly.omp]);
  const id = (name: string) => (known.has(name) && segment.test(name) ? name : `#${digest(name).slice(0, 16)}`);
  return { managed, external, vendored, ignored, manual, id };
}

type Policy = {
  managed: Set<string>;
  external: Map<string, string>;
  vendored: Set<string>;
  ignored: string[];
  manual: string[];
  id: (name: string) => string;
};
type Plugin = { id: string; version: string; dir: string };
type Skill = {
  name: string;
  declared?: string;
  dir: string;
  description: string;
  manual: boolean;
  hash: string;
  plugin?: Plugin;
};

function metadata(text: string) {
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
  if (!header) return;
  const meta = record(Bun.YAML.parse(header));
  if (typeof meta.description !== "string" || !meta.description.trim()) return;
  const declared = typeof meta.name === "string" && segment.test(meta.name) ? meta.name : undefined;
  return { declared, description: meta.description, manual: meta["disable-model-invocation"] === true };
}

function directory(path: string) {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory();
}

function inventory(dir: string): Skill[] {
  const folder = join(home, dir);
  if (!directory(folder)) return [];
  const skills: Skill[] = [];
  for (const name of readdirSync(folder).sort()) {
    if (!segment.test(name) || !directory(join(folder, name))) continue;
    const file = join(folder, name, "SKILL.md");
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue;
    const path = realpathSync(file);
    if (![home, root, "/nix/store"].some((base) => path.startsWith(base + sep))) continue;
    const text = read(path);
    const info = metadata(text);
    if (info) skills.push({ name, dir, ...info, hash: digest(text) });
  }
  return skills;
}

function pluginSkills(policy: Policy): Skill[] {
  const registry = join(home, ".omp/plugins/installed_plugins.json");
  if (!existsSync(registry)) return [];
  const plugins = record(json(registry).plugins);
  const skills: Skill[] = [];
  for (const id of new Set(policy.external.values())) {
    const installs = plugins[id];
    if (!/^[\w.-]+@[\w.-]+$/.test(id) || !Array.isArray(installs)) continue;
    const user = installs.map(record).find((item) => item.scope === "user");
    if (!user) continue;
    const { version } = user;
    if (typeof version !== "string" || !segment.test(version)) continue;
    const dir = `.omp/plugins/cache/plugins/${id.replace("@", "___")}___${version}`;
    if (user.installPath !== join(home, dir)) continue;
    const plugin = { id, version, dir };
    for (const skill of inventory(join(dir, "skills"))) skills.push({ ...skill, plugin });
  }
  return skills;
}

function mirrorPlugins(base: string, skills: Skill[]) {
  const plugins = new Map();
  for (const { plugin } of skills) {
    if (!plugin || plugins.has(plugin.id)) continue;
    const { id, version, dir } = plugin;
    plugins.set(id, [{ scope: "user", version, installPath: join(base, dir) }]);
    put(base, join(dir, ".claude-plugin/plugin.json"), JSON.stringify({ name: id.split("@")[0], version }));
  }
  if (plugins.size)
    put(
      base,
      ".omp/plugins/installed_plugins.json",
      JSON.stringify({ version: 2, plugins: Object.fromEntries(plugins) }),
    );
}

function put(base: string, file: string, text: string) {
  const path = join(base, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { flag: "wx", mode: 0o600 });
}

function mirrorConfig(base: string, from: string, to: string) {
  if (!existsSync(from)) return;
  const config = record(Bun.YAML.parse(read(from)) ?? {});
  const skills = record(config.skills ?? {});
  const settings: Record<string, string[]> = {};
  for (const key of ["manualSkills", "ignoredSkills"]) {
    if (key in skills) settings[key] = strings(skills[key]);
  }
  const enabledProviders = config.enabledProviders === undefined ? undefined : strings(config.enabledProviders);
  put(base, to, JSON.stringify({ skills: settings, enabledProviders }));
}

// Never load extensions, MCP servers, credentials, project instructions or writable state from the live profile.
function renderer(base: string, skills: Skill[]) {
  const cwd = join(base, "project");
  // Stop project discovery before it reaches skill trees or extensions above TMPDIR.
  mkdirSync(join(cwd, ".git"), { recursive: true });
  const config = ".omp/agent/config.yml";
  const local = ".omp/agent/config.local.yml";
  mirrorConfig(base, join(home, config), config);
  mirrorConfig(base, join(home, local), local);
  mirrorConfig(cwd, resolve(".omp/config.yml"), ".omp/config.yml");
  mirrorPlugins(base, skills);
  for (const skill of skills) {
    const description = JSON.stringify(skill.description);
    put(
      base,
      join(skill.dir, skill.name, "SKILL.md"),
      `---\nname: ${skill.declared ?? skill.name}\ndescription: ${description}\ndisable-model-invocation: ${skill.manual}\n---\n`,
    );
  }
  const env = {
    HOME: base,
    TMPDIR: base,
    PATH: process.env.PATH,
    OMP_OFFLINE: "1",
    NO_COLOR: "1",
    PI_CONFIG_FILES: existsSync(join(base, local)) ? join(base, local) : undefined,
  };
  return (...args: string[]) => {
    const result = Bun.spawnSync(["omp", ...args], {
      cwd,
      env,
      stdin: "ignore",
      timeout: 10000,
      maxBuffer: 4 * 1024 * 1024,
    });
    if (!result.success) throw new Error("client failed");
    return result.stdout.toString();
  };
}

function listing(prompt: string) {
  const blocks = [...prompt.matchAll(/^<skills>\r?\n([\s\S]*?)^<\/skills>\r?$/gm)];
  if (!blocks.length && !prompt.includes("<skills>") && prompt.includes("# Tool Inventory"))
    return { names: [], skillBytes: 0 };
  if (blocks.length !== 1) throw new Error("invalid prompt");
  const names = blocks[0][1]
    .trim()
    .split(/\r?\n/)
    .map((line) => {
      const name = /^- ((?:[\w.-]+\/)?[\w.-]+):/.exec(line)?.[1];
      if (!name) throw new Error("invalid listing");
      return name;
    });
  return { names, skillBytes: bytes(blocks[0][0]) };
}

function audit(policy: Policy, skills: Skill[], run: (...args: string[]) => string) {
  const prompt = run("render-system", "-p");
  const { names, skillBytes } = listing(prompt);
  const get = (key: string) => strings(record(JSON.parse(run("config", "get", `skills.${key}`, "--json"))).value);
  const ignored = get("ignoredSkills");
  const manual = get("manualSkills");
  const disabled = new Set([...policy.ignored, ...ignored]);
  const hidden = new Set([...policy.manual, ...manual]);
  const automatic = new Set(skills.filter((s) => !s.manual).map((s) => s.name));
  for (const skill of skills) if (skill.manual && !automatic.has(skill.name)) hidden.add(skill.name);
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const listed of names) {
    const name = listed.slice(listed.lastIndexOf("/") + 1);
    if (ignored.includes(listed)) disabled.add(name);
    if (manual.includes(listed)) hidden.add(name);
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
  }
  const ids = (items: Iterable<string>) => [...items].map(policy.id).sort();
  const issues = {
    unexpectedlyHidden: ids(
      [...policy.managed].filter(
        (name) =>
          !policy.ignored.includes(name) &&
          !policy.manual.includes(name) &&
          (ignored.includes(name) || manual.includes(name)),
      ),
    ),
    disabled: ids([...seen].filter((name) => disabled.has(name))),
    manual: ids([...seen].filter((name) => hidden.has(name))),
    missing: ids([...policy.managed].filter((name) => !disabled.has(name) && !hidden.has(name) && !seen.has(name))),
    duplicates: ids(duplicates),
    notIgnored: ids(policy.ignored.filter((name) => !ignored.includes(name))),
    notManual: ids(policy.manual.filter((name) => !manual.includes(name))),
  };
  return {
    status: "actual-isolated",
    bytes: bytes(prompt),
    skillBytes,
    skills: names.length,
    ignored: ignored.length,
    manual: manual.length,
    unmanaged: ids([...seen].filter((name) => !policy.managed.has(name))),
    issues,
  };
}

function measureOmp(policy: Policy, skills: Skill[]) {
  if (!Bun.which("omp")) return { status: "missing-client" };
  const base = mkdtempSync(join(tmpdir(), "agent-context-"));
  try {
    return audit(policy, skills, renderer(base, skills));
  } catch {
    return { status: "failed" };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

const clients = {
  claude: [".claude/settings.json", ".claude/CLAUDE.md", "claude"],
  codex: [".codex/config.toml", ".codex/AGENTS.md", "codex"],
  antigravity: [".gemini/config/skills.json", ".gemini/config/plugins/dotfiles/rules/AGENTS.md", "agy"],
};
type Client = keyof typeof clients;

function codexSettings(file: string) {
  const config = record(Bun.TOML.parse(read(file)));
  const developer = typeof config.developer_instructions === "string" ? config.developer_instructions : "";
  const entries = record(config.skills ?? {}).config ?? [];
  if (!Array.isArray(entries)) throw new Error("invalid skills");
  const off = new Set<string>();
  for (const item of entries) {
    const entry = record(item);
    if (entry.enabled === false && typeof entry.path === "string") off.add(entry.path.replace(/^~\//, `${home}/`));
  }
  return { off, nameOnly: new Set<string>(), developer };
}

function clientSettings(client: Client, file: string) {
  if (client === "codex") return codexSettings(file);
  const off = new Set<string>();
  const nameOnly = new Set<string>();
  if (client === "claude") {
    for (const [name, mode] of Object.entries(record(json(file).skillOverrides ?? {}))) {
      if (mode === "off") off.add(name);
      if (mode === "name-only") nameOnly.add(name);
    }
  } else {
    for (const name of strings(json(file).exclude)) off.add(name);
  }
  return { off, nameOnly, developer: "" };
}

function estimate(client: Client, skills: Skill[]) {
  const [config, instruction, binary] = clients[client];
  const clientFound = Boolean(Bun.which(binary));
  const file = join(home, config);
  if (!existsSync(file)) return { status: "unconfigured", clientFound };
  try {
    const { off, nameOnly, developer } = clientSettings(client, file);
    const dirs = { claude: [".claude/skills"], codex: [shared, ".codex/skills"], antigravity: [shared] };
    const listed = new Map<string, number>();
    for (const { name, dir, description, manual } of skills) {
      if (!dirs[client].includes(dir) || manual) continue;
      if (off.has(client === "codex" ? join(home, dir, name, "SKILL.md") : name)) continue;
      listed.set(name, bytes(name) + (nameOnly.has(name) ? 0 : bytes(description)));
    }
    const skillBytes = [...listed.values()].reduce((sum, n) => sum + n, 0);
    const path = join(home, instruction);
    const instructionBytes = (existsSync(path) ? statSync(path).size : 0) + bytes(developer);
    return {
      status: "estimated",
      render: "unsupported",
      clientFound,
      skills: listed.size,
      skillBytes,
      instructionBytes,
      bytes: instructionBytes + skillBytes,
      suppressed: off.size,
      nameOnly: nameOnly.size,
    };
  } catch {
    return { status: "invalid-config", clientFound };
  }
}

const fields = ["source", "version", "lockHash", "hash"] as const;
type Entry = Record<(typeof fields)[number], string | null>;

function externalSkills(policy: Policy, skills: Skill[]) {
  const lock = join(home, ".agents/.skill-lock.json");
  const entries = existsSync(lock) ? record(json(lock).skills) : {};
  const installed = new Map(skills.filter((s) => s.dir === shared || s.plugin).map((s) => [s.name, s]));
  const names = new Set([...policy.external.keys(), ...policy.vendored, ...Object.keys(entries), ...installed.keys()]);
  const mismatched: string[] = [];
  const external = new Map<string, Entry>();
  for (const name of [...names].sort()) {
    const skill = installed.get(name);
    const expected = policy.external.get(name);
    const item = provenance(name, entries, skill, policy);
    if (!item) continue;
    if (expected && (expected !== item.source || !skill)) mismatched.push(policy.id(name));
    external.set(policy.id(name), {
      source: fingerprint(item.source),
      version: fingerprint(item.version),
      lockHash: fingerprint(item.lockHash),
      hash: skill?.hash ?? null,
    });
  }
  return { external: Object.fromEntries(external), mismatched };
}

type Source = { source: unknown; version: unknown; lockHash?: unknown };
function provenance(
  name: string,
  entries: Record<string, unknown>,
  skill: Skill | undefined,
  policy: Policy,
): Source | undefined {
  if (skill?.plugin) return { source: skill.plugin.id, version: skill.plugin.version };
  if (policy.vendored.has(name)) return vendoredSource(name, skill);
  if (!Object.hasOwn(entries, name)) {
    if (policy.managed.has(name) && !policy.external.has(name)) return;
    return { source: null, version: null };
  }
  const item = record(entries[name]);
  return { source: item.source, version: item.commit ?? item.version ?? item.ref, lockHash: item.skillFolderHash };
}

function vendoredSource(name: string, skill: Skill | undefined) {
  const file = join(home, shared, name, ".openskills.json");
  const meta = skill && existsSync(file) ? json(file) : {};
  return { source: meta.repoUrl, version: meta.commit };
}

function snapshot(policy: Policy) {
  const skills = [...providers.flatMap(inventory), ...pluginSkills(policy)];
  const omp = measureOmp(policy, skills);
  const { external, mismatched } = externalSkills(policy, skills);
  const clientsReport = {
    omp,
    claude: estimate("claude", skills),
    codex: estimate("codex", skills),
    antigravity: estimate("antigravity", skills),
  };
  if (!omp.issues || Object.values(omp.issues).some((list) => list.length) || mismatched.length) process.exitCode = 1;
  return { schema: 1, clients: clientsReport, external, mismatched };
}

function offline(file: string) {
  const data = json(file);
  if (data.schema !== 1) throw new Error("unknown schema");
  const external = record(data.external);
  for (const value of Object.values(external)) {
    const entry = record(value);
    for (const key of fields) {
      const field = entry[key];
      if (field !== null && !(typeof field === "string" && /^[a-f0-9]{64}$/.test(field)))
        throw new Error("invalid digest");
    }
  }
  return external;
}

function compare(policy: Policy, before: Record<string, unknown>, after: Record<string, unknown>) {
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  const drift = [];
  for (const key of [...names].sort()) {
    const name = /^#[a-f0-9]{16}$/.test(key) ? key : policy.id(key);
    if (!Object.hasOwn(before, key)) drift.push({ name, changes: ["added"] });
    else if (!Object.hasOwn(after, key)) drift.push({ name, changes: ["removed"] });
    else {
      const a = record(before[key]);
      const b = record(after[key]);
      const changes = fields.filter((field) => a[field] !== b[field]);
      if (changes.length) drift.push({ name, changes });
    }
  }
  if (drift.length) process.exitCode = 1;
  return { drift };
}

function measureStdin() {
  const buffer = Buffer.allocUnsafe(64 * 1024);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let prompt = "";
  for (;;) {
    const count = readSync(0, buffer, 0, buffer.length, null);
    if (!count) break;
    size += count;
    if (size > 4 * 1024 * 1024) throw new Error("prompt too large");
    prompt += decoder.decode(buffer.subarray(0, count), { stream: true });
  }
  const { names, skillBytes } = listing(prompt + decoder.decode());
  return { status: "actual-stdin", bytes: size, skillBytes, skills: names.length };
}

function main(args: string[]) {
  if (args.length === 1 && args[0] === "--stdin") return measureStdin();
  const policy = declarations();
  if (!args.length) return snapshot(policy);
  if (args[0] !== "--compare" || ![2, 3].includes(args.length)) throw new Error("invalid arguments");
  const before = offline(args[1]);
  const after =
    args.length === 3
      ? offline(args[2])
      : externalSkills(policy, [...inventory(shared), ...pluginSkills(policy)]).external;
  return compare(policy, before, after);
}

try {
  console.log(JSON.stringify(main(process.argv.slice(2)), null, 2));
} catch {
  console.error(
    "agent-context: invalid input or unreadable data; usage: agent-context [--stdin | --compare BASE [CURRENT]]",
  );
  process.exitCode = 2;
}
