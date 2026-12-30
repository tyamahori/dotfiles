import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const home = realpathSync(homedir());
const catalog = join(root, "docs/skills.md");
const marker = "<!-- skill-catalog -->";
const read = (file: string) => readFileSync(file, "utf8");
const segment = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const local = join(root, "agents/skills");

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function installed(file: string, key: string) {
  if (!existsSync(file) || realpathSync(file) !== file) return {};
  return record(record(JSON.parse(read(file)))[key]);
}

function skillList(file: string, key: string) {
  const values = record(record(Bun.YAML.parse(read(join(root, file)))).skills)[key];
  if (!Array.isArray(values)) throw new Error(`Missing ${key} in ${file}`);
  return new Set(values);
}

const manual = skillList("omp/config.yml", "manualSkills");
const ignored = skillList("omp/config.yml", "ignoredSkills");
type Addition = { label: string; mode: string; description: string };
const rows = new Map<string, Addition>();
const doc = read(catalog);
if (realpathSync(catalog) !== catalog || doc.split(marker).length !== 2) {
  throw new Error("Expected a regular docs/skills.md with one skill-catalog marker");
}
const indexPattern = /\n<!-- skill-catalog-index\n([^<>]+)\n-->\n?/;
const indexData = indexPattern.exec(doc)?.[1];
if (!indexData && doc.includes("<!-- skill-catalog-index")) throw new Error("Invalid skill-catalog index");
const previous = new Map<string, string>();
for (const line of indexData?.split("\n") ?? []) {
  const [name, key] = line.split(" ");
  if (!segment.test(name) || !/^[\w./@-]+:[a-f0-9]{16}$/.test(key)) throw new Error("Invalid skill-catalog index");
  previous.set(name, key);
}
const reportOnly = process.env.DOTFILES_SKILL_CATALOG_REPORT_ONLY === "1";
const current = new Map<string, string>();
const unavailable = new Set<string>();
const scanned = new Set<string>();
const rowPattern = /^\| (?:\[([\w.-]+)\]\(\.\.\/agents\/skills\/[\w.-]+\/SKILL\.md\)|`([\w.-]+)`) \|/;
const listed = new Set<string>();
for (const line of doc.split("\n")) {
  const match = rowPattern.exec(line);
  if (match) listed.add(match[1] ?? match[2]);
}

function selection(name: string, disabled: boolean, claude: boolean) {
  if (claude) return disabled ? "Claude Code 手動" : "Claude Code 自動候補";
  if (ignored.has(name)) return "OMP 対象外";
  if (disabled || manual.has(name)) return "手動";
  return "自動候補";
}

function metadata(file: string, name: string) {
  const yaml = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(read(file))?.[1];
  let meta: Record<string, unknown>;
  try {
    meta = record(yaml && Bun.YAML.parse(yaml));
  } catch {
    console.warn(`skill-catalog: skipping ${name}: invalid SKILL.md YAML`);
    return;
  }
  if (typeof meta.description !== "string" || !meta.description.trim()) {
    console.warn(`skill-catalog: skipping ${name}: missing SKILL.md description`);
    return;
  }
  // Descriptions from third-party packages are text, never Markdown or HTML.
  const description = meta.description
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[\\`*_{}[\]()<>|!&~$]/g, "\\$&");
  return { description, disabled: meta["disable-model-invocation"] === true };
}

function retain(name: string) {
  // A guest must report missing installs, not fill them in from the shared catalog.
  if (reportOnly) return;
  const key = previous.get(name);
  if (key && listed.has(name) && !current.has(name)) current.set(name, key);
}

function add(dir: string, name: string, source: string, claude = false) {
  if (!segment.test(name) || current.has(name)) return;
  const file = join(dir, name, "SKILL.md");
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile() || realpathSync(file) !== file) return;
  const info = metadata(file, name);
  if (!info) return retain(name);
  unavailable.delete(source);
  const digest = Bun.CryptoHasher.hash("sha256", info.description, "hex").slice(0, 16);
  current.set(name, `${source}:${digest}`);
  if (listed.has(name)) return;
  const label = dir === local ? `[${name}](../agents/skills/${name}/SKILL.md)` : `\`${name}\``;
  const mode = selection(name, info.disabled, claude);
  rows.set(name, { label, mode, description: info.description });
}

function scan(base: string, source: string, claude = false) {
  if (!existsSync(base) || realpathSync(base) !== base) return;
  const dir = join(base, "skills");
  const folder = lstatSync(dir, { throwIfNoEntry: false });
  if (folder && !folder.isDirectory()) return;
  scanned.add(source);
  unavailable.delete(source);
  if (!folder) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) add(dir, entry.name, source, claude);
  }
}

function declarations() {
  const script = read(join(root, "scripts/agent-tools"));
  const block = /^global_skills=\(([\s\S]*?)\)/m.exec(script)?.[1];
  if (block === undefined) throw new Error("Missing global_skills in scripts/agent-tools");
  const declared = new Map(Array.from(block.matchAll(/^\s*"(\S+)\s+([^"\s]+)/gm), (m) => [m[1], m[2]]));
  const packs = new Set(
    Array.from(script.matchAll(/^\s*npx -y skills@latest add (\S+) -g --skill '\*'/gm), (m) => m[1]),
  );
  return { declared, packs };
}

function globalSkills() {
  const { declared, packs } = declarations();
  for (const pack of packs) unavailable.add(`pack/${pack}`);
  for (const [name, entry] of Object.entries(installed(join(home, ".agents/.skill-lock.json"), "skills"))) {
    const { source } = record(entry);
    if (typeof source !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(source)) continue;
    if (source === declared.get(name)) add(join(home, ".agents/skills"), name, `global/${source}`);
    else if (packs.has(source)) {
      const pack = `pack/${source}`;
      add(join(home, ".agents/skills"), name, pack);
      if (!unavailable.has(pack)) scanned.add(pack);
      retain(name);
    }
  }
  // A declaration, not the state of this machine, determines individual installs.
  for (const name of declared.keys()) retain(name);
}

function pluginPath(base: string, id: string, version: unknown, claude: boolean) {
  const [name, market] = id.split("@");
  if (!name || !market || id !== `${name}@${market}` || typeof version !== "string") return;
  if (![name, market, version].every((s) => segment.test(s))) return;
  return claude
    ? join(base, "cache", market, name, version)
    : join(base, "cache/plugins", `${name}___${market}___${version}`);
}

function pluginSkills(claude: boolean) {
  const base = join(home, claude ? ".claude/plugins" : ".omp/plugins");
  const enabled = claude
    ? installed(join(root, "claude/settings.json"), "enabledPlugins")
    : Object.fromEntries(
        Array.from(read(join(root, "scripts/omp-plugins")).matchAll(/^\s*"(\S+@\S+) [^"]+"/gm), (m) => [m[1], true]),
      );
  const registry = installed(join(base, "installed_plugins.json"), "plugins");
  for (const [id, active] of Object.entries(enabled)) {
    if (active !== true) continue;
    const source = `plugin/${id}`;
    if (!scanned.has(source)) unavailable.add(source);
    const installs = registry[id];
    if (!Array.isArray(installs)) continue;
    const { version, installPath } = record(installs.find((item) => record(item).scope === "user"));
    const path = pluginPath(base, id, version, claude);
    if (path && installPath === path) scan(path, source, claude);
  }
}

unavailable.add("repo");
scan(join(root, "agents"), "repo");
globalSkills();
pluginSkills(false);
pluginSkills(true);
if (reportOnly) {
  for (const [name, key] of previous) {
    if (!current.has(name)) console.warn(`skill-catalog: not found locally: ${name}`);
    else if (current.get(name) !== key) console.warn(`skill-catalog: source or description differs: ${name}`);
  }
  for (const name of current.keys()) {
    if (!previous.has(name)) console.warn(`skill-catalog: not in shared catalog: ${name}`);
  }
  process.exit(0);
}
for (const [name, key] of previous) {
  if (unavailable.has(key.split(":")[0])) retain(name);
}

// A pull can advance the shared catalog while this checkout still has an older
// install. Only reconcile a changed bundle from a locally observed baseline.
const stateDir = join(root, ".agent-msgs");
const stateFile = join(stateDir, "skill-catalog.json");
const baseline = installed(stateFile, "sources");
const verified = new Map<string, string>();
for (const source of unavailable) {
  const saved = baseline[source];
  if (typeof saved === "string") verified.set(source, saved);
}

function bundle(index: Map<string, string>, source: string) {
  const members = [...index].filter(([, key]) => key.startsWith(`${source}:`));
  const fingerprint = Bun.CryptoHasher.hash("sha256", JSON.stringify(members.sort()), "hex");
  return { members, fingerprint };
}

for (const source of scanned) {
  if (source === "repo") continue;
  const shared = bundle(previous, source);
  const here = bundle(current, source);
  const initial = !shared.members.length && !baseline[source];
  if (initial || shared.fingerprint === here.fingerprint || shared.fingerprint === baseline[source]) {
    verified.set(source, here.fingerprint);
    continue;
  }
  for (const [name] of here.members) {
    rows.delete(name);
    current.delete(name);
  }
  for (const [name] of shared.members) retain(name);
  const saved = baseline[source];
  if (typeof saved === "string") verified.set(source, saved);
  console.warn(`skill-catalog: keeping shared entries for ${source}; local install differs from catalog`);
}

const header = "## 新しく追加したスキル\n\n| スキル | 選び方 | 配布元の説明 |\n| --- | --- | --- |\n";
const removed = new Set([...previous.keys()].filter((name) => listed.has(name) && !current.has(name)));
const renamed = new Map<string, { name: string; row: Addition }>();
// Only transfer an edited row for an unambiguous match within one source.
const addedByKey = Map.groupBy(rows.keys(), (name) => current.get(name));
for (const [key, old] of Map.groupBy(removed, (name) => previous.get(name))) {
  const matches = addedByKey.get(key);
  if (old.length !== 1 || matches?.length !== 1) continue;
  const name = matches[0];
  const row = rows.get(name);
  if (row) renamed.set(old[0], { name, row });
  rows.delete(name);
}

function render({ label, mode, description }: Addition) {
  return `| ${label} | ${mode} | ${description} |`;
}

function updateLine(line: string) {
  const match = rowPattern.exec(line);
  if (!match) return line;
  const name = match[1] ?? match[2];
  if (!removed.has(name)) return line;
  const replacement = renamed.get(name);
  if (!replacement) return;
  const { name: next, row } = replacement;
  // An untouched generated description can take the new name's activation setting too.
  const details = line.slice(match[0].length).replaceAll(`\`/skill:${name} `, `\`/skill:${next} `);
  if (
    details.endsWith(` | ${row.description} |`) &&
    /^ (?:自動候補|手動|OMP 対象外|Claude Code (?:手動|自動候補)) \| /.test(details)
  )
    return render(row);
  return `| ${row.label} |${details}`;
}

let updated = doc
  .replace(indexPattern, "")
  .split("\n")
  .map(updateLine)
  .filter((line) => line !== undefined)
  .join("\n");
if (rows.size) {
  const title = updated.includes(header) ? "" : header;
  const additions = [...rows]
    .sort(([a], [b]) => a.localeCompare(b, "en"))
    .map(([, row]) => render(row))
    .join("\n");
  updated = updated.replace(marker, () => `${title}${additions}\n${marker}`);
}
updated = updated.replace(header + marker, marker);
if (current.size) {
  const index = [...current.keys()]
    .sort()
    .map((name) => `${name} ${current.get(name)}`)
    .join("\n");
  updated = `${updated.trimEnd()}\n\n<!-- skill-catalog-index\n${index}\n-->\n`;
}
function replaceFile(path: string, content: string, mode = 0o644) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, content, { flag: "wx", mode });
  renameSync(tmp, path);
}

if (updated !== doc) {
  replaceFile(catalog, updated);
  console.log(`docs/skills.md: ${rows.size} 件追加、${removed.size - renamed.size} 件削除、${renamed.size} 件改名`);
}
if (
  verified.size !== Object.keys(baseline).length ||
  [...verified].some(([source, hash]) => baseline[source] !== hash)
) {
  mkdirSync(stateDir, { recursive: true });
  if (realpathSync(stateDir) !== stateDir) throw new Error("Expected a local .agent-msgs directory");
  replaceFile(stateFile, JSON.stringify({ sources: Object.fromEntries(verified) }));
}
