import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { violations } from "./measured-notes";

const root = mkdtempSync(join(tmpdir(), "measured-notes-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, "scripts/hooks"), { recursive: true });
writeFileSync(join(root, "scripts/hooks/guard"), "");
writeFileSync(join(root, ".semgrep.yaml"), "");

const notes = (...entries: string[]) => `# Measured notes\n\nPreamble.\n\n${entries.join("\n\n")}\n`;
const entry = (title: string, ...paragraphs: string[]) => `## ${title}\n\n${paragraphs.join("\n\n")}`;
const check = (...entries: string[]) => violations(notes(...entries), root);

test("the repository's own measured notes hold the convention", () => {
  const repo = join(import.meta.dir, "..");
  expect(violations(readFileSync(join(repo, "agents/measured-notes.md"), "utf8"), repo)).toEqual([]);
});

test("accepts mechanized entries naming an existing file, and unmechanized entries giving only a reason", () => {
  expect(
    check(
      entry("Hook", "2026-01-01: incident.", "Mechanized: scripts/hooks/guard (wired via `scripts/hooks/guard`)."),
      entry("Rule", "Incident.", "Mechanized: yes — .semgrep.yaml rule no-session-uuid."),
      entry("Judgment", "Incident.", "Mechanized: no — judgment call."),
      entry("Half", "Incident.", "Mechanized: partially — the rest is a judgment call."),
      entry("Wrapped", "Incident.", "Mechanized: `scripts/hooks/guard` blocks it; the\nrest is reported."),
    ),
  ).toEqual([]);
});

test("reports an entry whose last paragraph is not a Mechanized line", () => {
  for (const body of [
    ["Incident only."],
    ["Mechanized: no — judgment call.", "A later paragraph."],
    ["Incident. Mechanized: no — inline, not its own paragraph."],
    ["Mechanized no — missing colon."],
  ]) {
    const found = check(entry("Broken", ...body));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("Broken");
  }
});

test("reports each named repository path that does not exist, whatever the verdict", () => {
  const found = check(
    entry("Gone", "Incident.", "Mechanized: scripts/hooks/guard and scripts/hooks/removed, plus `scripts/old.ts`."),
    entry("Typo", "Incident.", "Mechanized: no — scripts/hooks/gaurd only reports."),
    entry("Dotfile", "Incident.", "Mechanized: .semgrep.yml rule x."),
  );
  expect(found).toHaveLength(5);
  expect(found.filter((line) => line.includes("Gone"))).toHaveLength(2);
  expect(found.some((line) => line.includes("scripts/hooks/removed"))).toBe(true);
  expect(found.some((line) => line.includes("scripts/old.ts"))).toBe(true);
  expect(found.some((line) => line.includes("Typo") && line.includes("scripts/hooks/gaurd"))).toBe(true);
  // A missing dotfile is both a missing path and a claim with no existing file.
  expect(found.filter((line) => line.includes("Dotfile"))).toHaveLength(2);
});

test("reports a mechanized claim that names no existing file", () => {
  for (const verdict of [
    "Mechanized: yes — the settings block it.",
    "Mechanized: enforced by a hook.",
    "Mechanized: yes — scripts/hooks is the place.",
  ]) {
    const found = check(entry("Claim", "Incident.", verdict));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("Claim");
  }
});

test("does not read hook names, issue references or dotted keys as repository paths", () => {
  expect(
    check(
      entry(
        "Noise",
        "Incident.",
        "Mechanized: scripts/hooks/guard (PostToolUse/PostToolUseFailure matcher); openai/codex#34289 and `pull.ff = only` remain.",
      ),
    ),
  ).toEqual([]);
});

test("only level-two headings start an entry", () => {
  expect(check(entry("Parent", "### Detail", "Incident.", "Mechanized: no — judgment call."))).toEqual([]);
  expect(violations("# Measured notes\n\nNo entries yet.\n", root)).toEqual([]);
});
