// README facts that have a source of truth elsewhere in the repository. Each test
// reads the README claim and the source, and fails when either side changes alone.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

// Fold line breaks so a rewrapped README paragraph still matches.
const readme = () => read("README.md").replace(/\s+/g, " ");

function capture(text: string, pattern: RegExp, where: string): string {
  const match = text.match(pattern);
  if (!match?.[1]) throw new Error(`${where}: no match for ${pattern}`);
  return match[1];
}

const words: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  twenty: 20,
  thirty: 30,
};
function number(token: string): number {
  const value = /^\d+$/.test(token) ? Number(token) : words[token.toLowerCase()];
  if (value === undefined) throw new Error(`not a number: ${token}`);
  return value;
}

const backticked = (text: string) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const sorted = (items: Iterable<string>) => [...items].sort();

test("README, the shell clobber check and the OMP clobber guard watch the same agent config files", () => {
  const bullet = capture(readme(), /\*\*agent config clobber check\*\*(.*?)(?= - \*\*|$)/, "README");
  const named = sorted(backticked(capture(bullet, /warns at .*? when (.*?) carry uncommitted/, "README bullet")));

  const shell = read("scripts/jbcontext-clobber-check");
  const shellArgs = capture(shell, /status --porcelain --([\s\S]*?)2>/, "jbcontext-clobber-check");
  const shellFiles = sorted(shellArgs.split(/[\s\\]+/).filter(Boolean));

  const guard = read("omp/extensions/jbcontext-clobber-guard.ts");
  const watched = capture(guard, /const WATCHED\s*=\s*\[([\s\S]*?)\]/, "jbcontext-clobber-guard.ts");
  const guardFiles = sorted([...watched.matchAll(/["'`]([^"'`]+)["'`]/g)].map((m) => m[1]));

  expect(named.length).toBeGreaterThan(0);
  expect(shellFiles).toEqual(guardFiles);
  expect(named).toEqual(shellFiles);
});

test("README names exactly the tools tool-release-review checks and reviews", () => {
  // README wording for each key the script uses.
  const names: Record<string, string> = {
    herdr: "herdr",
    omp: "omp",
    "Claude Code": "claude",
    Codex: "codex",
    "Antigravity CLI (`agy`)": "agy",
    "GitHub Copilot CLI": "copilot",
  };
  const list = capture(readme(), /the installed version of (.*?) differs from the last reviewed one/, "README");
  const items = list
    .split(/,\s*(?:or\s+)?|\s+or\s+/)
    .map((item) => item.trim())
    .filter(Boolean);
  const unknown = items.filter((item) => !(item in names));
  expect(unknown).toEqual([]);
  const documented = sorted(items.map((item) => names[item]));

  const script = read("scripts/tool-release-review");
  const versions = capture(script, /'\{([^}]*)\}\s*\|\s*with_entries/, "versions_json");
  const recorded = sorted([...versions.matchAll(/(\w+)\s*:\s*\$\w+/g)].map((m) => m[1]));
  const reviewed = sorted(
    capture(script, /for tool in ([\w ]+); do/, "review loop")
      .trim()
      .split(/\s+/),
  );

  expect(recorded).toEqual(reviewed);
  expect(documented).toEqual(recorded);
});

test("README states the cap tool-release-review puts on the review", () => {
  const minutes = number(capture(readme(), /the review is capped at (\w+) minutes/, "README"));
  const seconds = Number(
    capture(read("scripts/tool-release-review"), /limit=\(timeout (\d+)\)/, "tool-release-review"),
  );
  expect(seconds).toBe(minutes * 60);
});

test("README states the Antigravity command guard's own limit and Antigravity's hook timeout", () => {
  const text = readme();
  const guardLimit = number(
    capture(text, /The command guard returns `deny` if .*? runs for more than (\w+) seconds/, "README"),
  );
  const hookLimit = number(capture(text, /before Antigravity's (\w+)-second timeout/, "README"));

  const launcher = read("antigravity/hooks/deny-command.sh");
  const killAfter = Number(capture(launcher, /timeout\s+(?:-s\s+\w+\s+)?(\d+)\s/, "deny-command.sh"));

  type Hook = { command: string; timeout?: number };
  const hooks = JSON.parse(read("antigravity/plugins/dotfiles/hooks.json")) as Record<
    string,
    { PreToolUse?: Array<{ hooks: Hook[] }> }
  >;
  const timeouts = Object.values(hooks)
    .flatMap((plugin) => plugin.PreToolUse ?? [])
    .flatMap((entry) => entry.hooks)
    .filter((hook) => hook.command.includes("deny-command.sh"))
    .map((hook) => hook.timeout);
  expect(timeouts.length).toBeGreaterThan(0);
  expect(new Set(timeouts).size).toBe(1);
  const configured = timeouts[0];

  // The launcher must give up early enough to print its own decision.
  expect(killAfter).toBeLessThan(configured!);
  const stated = launcher.match(/(\d+)s deadline/);
  if (stated) expect(Number(stated[1])).toBe(configured);

  expect(guardLimit).toBe(killAfter);
  expect(hookLimit).toBe(configured);
});

test("README states the time the mac-clean launch agent runs", () => {
  const [hour, minute] = capture(readme(), /`com\.tyamahori\.mac-clean`\. At (\d{1,2}:\d{2}) local time/, "README")
    .split(":")
    .map(Number);
  const plist = read("launchd/com.tyamahori.mac-clean.plist");
  const interval = capture(plist, /<key>StartCalendarInterval<\/key>\s*<dict>([\s\S]*?)<\/dict>/, "plist");
  const field = (key: string) =>
    Number(capture(interval, new RegExp(`<key>${key}</key>\\s*<integer>(\\d+)</integer>`), `plist ${key}`));
  expect([field("Hour"), field("Minute")]).toEqual([hour, minute]);
});

test("README states how many scheduled and manual readings mac-clean keeps", () => {
  const text = readme();
  const scheduledKept = number(capture(text, /The last (\w+) scheduled and \w+ manual readings/, "README"));
  const manualKept = number(capture(text, /The last \w+ scheduled and (\w+) manual readings/, "README"));

  const source = read("scripts/mac-clean.ts");
  // The scheduled save keeps the last N earlier rows plus the new one.
  const scheduledPrior = Number(
    capture(
      source,
      /save\(\s*scheduled\s*,\s*\[\s*\.\.\.\s*\w+\.slice\(\s*-(\d+)\s*\)\s*,\s*\w+\s*\]\s*\)/,
      "mac-clean.ts",
    ),
  );
  const manualSlice = Number(capture(source, /save\(\s*manual\s*,\s*\w+\.slice\(\s*-(\d+)\s*\)\s*\)/, "mac-clean.ts"));

  expect(scheduledPrior + 1).toBe(scheduledKept);
  expect(manualSlice).toBe(manualKept);
});

test("README quotes the Claude Code apt upgrade as update-tools prints it", () => {
  const quoted = capture(read("README.md").replace(/\s+/g, " "), /upgrade with `(sudo apt[^`]+claude-code)`/, "README");
  expect(read("scripts/update-tools")).toContain(`run: ${quoted}"`);
});

test("README counts the Strix skills agent-tools installs and the policy lists", () => {
  const stated = number(capture(readme(), /all (\w+) skills from `usestrix\/strix`/, "README"));
  const installed = [...read("scripts/agent-tools").matchAll(/^\s*"[\w-]+ usestrix\/strix"$/gm)].length;
  const policy = JSON.parse(read("agents/skill-policy.json")).manualPacks.strix.length;
  expect([installed, policy]).toEqual([stated, stated]);
});

test("README states the oxlint limits .oxlintrc.json sets", () => {
  const stated = /complexity (\d+), nesting depth (\d+), (\d+)-line functions, (\d+) parameters/.exec(readme());
  expect(stated).not.toBeNull();
  const rules = JSON.parse(read(".oxlintrc.json")).rules;
  const max = (rule: string) => rules[rule][1].max;
  expect((stated as RegExpExecArray).slice(1).map(Number)).toEqual([
    max("eslint/complexity"),
    max("eslint/max-depth"),
    max("eslint/max-lines-per-function"),
    max("eslint/max-params"),
  ]);
});

test("README states the Playwright versions tools/playwright pins", () => {
  const pinned = JSON.parse(read("tools/playwright/package.json")).devDependencies as Record<string, string>;
  const stated = Object.fromEntries(
    [...readme().matchAll(/`(@playwright\/(?:cli|mcp))@(\d+\.\d+\.\d+)`/g)].map((match) => [match[1], match[2]]),
  );
  expect(stated).toEqual(pinned);
});

test("README states the diff size below which commit-msg-why accepts a subject-only message", () => {
  const stated = capture(readme(), /subject-only messages for changes over (\d+) lines/, "README");
  const coded = capture(read("git/global-hooks/checks/commit-msg-why"), /\(\(changed <= (\d+)\)\)/, "commit-msg-why");
  expect(stated).toBe(coded);
});

test("README states mac-clean's ranking size and its notification thresholds", () => {
  const text = readme();
  const top = number(capture(text, /ranks the (\w+) largest increases/, "README"));
  expect(read("scripts/mac-clean.ts")).toContain(`.slice(0, ${top})`);
  const [upper, lower] = capture(text, /\(below (\d+ GB or below \d+) GB\)/, "README").split(" GB or below ");
  const growth = capture(text, /grows by at least (\d+) GB in a week/, "README");
  const storage = read("scripts/mac-storage.ts");
  expect(storage).toContain(`free < ${lower}e9`);
  expect(storage).toContain(`free < ${upper}e9`);
  expect(storage).toContain(`bytes >= ${growth}e9`);
});
