import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { missingTemplateHeadings } from "./pr-template-check";

const repo = mkdtempSync(join(tmpdir(), "pr-template-"));
mkdirSync(join(repo, ".github"));
writeFileSync(join(repo, ".github/pull_request_template.md"), "## Summary\n\ntext\n\n## Test plan\n- [ ] run\n");
afterAll(() => rmSync(repo, { recursive: true, force: true }));

test("reports template headings missing from an inline or file body", () => {
  expect(missingTemplateHeadings("gh pr create --draft --body '## Summary\nx'", repo)).toEqual(["Test plan"]);
  writeFileSync(join(repo, "body.md"), "## Summary\n## Test plan\n");
  expect(missingTemplateHeadings("gh pr create --draft --body-file body.md", repo)).toEqual([]);
});

test("stays silent when gh applies the template itself or there is nothing to check", () => {
  for (const command of [
    "gh pr create --draft --fill",
    "gh pr create --draft -T x",
    "gh pr create --draft --body-file -",
    "gh pr view --body x",
  ]) {
    expect(missingTemplateHeadings(command, repo)).toEqual([]);
  }
  expect(missingTemplateHeadings("gh pr create --draft --body x", tmpdir())).toEqual([]);
});

test("checks only a real gh pr create segment and ignores flag-like body text", () => {
  for (const command of [
    `git commit -m "docs: explain PR flow" -m "Why: agents run gh pr create --body and skip the template"`,
    "echo gh pr create --body hi",
  ]) {
    expect(missingTemplateHeadings(command, repo)).toEqual([]);
  }
  expect(missingTemplateHeadings("gh pr create --draft --body '## Summary\nrun npm test -w pkg'", repo)).toEqual([
    "Test plan",
  ]);
  expect(missingTemplateHeadings("GH_REPO=o/r gh pr create --draft --body '## Summary'", repo)).toEqual(["Test plan"]);
  for (const command of [
    "time gh pr create --body x",
    "if true; then gh pr create --body x; fi",
    "{ gh pr create --body x; }",
  ]) {
    expect(missingTemplateHeadings(command, repo)).toEqual(["Summary", "Test plan"]);
  }
  expect(missingTemplateHeadings(`gh pr create --draft --body "$(cat <<'EOF'\n## Summary\nx\nEOF\n)"`, repo)).toEqual([
    "Test plan",
  ]);
  expect(missingTemplateHeadings(`echo "## Test plan"; gh pr create --draft --body "## Summary"`, repo)).toEqual([
    "Test plan",
  ]);
  expect(missingTemplateHeadings("gh pr create --draft --body='## Summary\n## Test plan'", repo)).toEqual([]);
});

test("checks gh pr new, the alias of gh pr create, the same way", () => {
  expect(missingTemplateHeadings("gh pr new --draft --body '## Summary\nx'", repo)).toEqual(["Test plan"]);
  expect(missingTemplateHeadings("gh pr new --draft --body '## Summary\n## Test plan'", repo)).toEqual([]);
});

test("reads a --body-file under ~/ from the home directory the shell expands it to", () => {
  writeFileSync(join(repo, "home-body.md"), "just text\n");
  // homedir() is fixed at startup, so HOME has to be set for a fresh process.
  const script = `import { missingTemplateHeadings } from ${JSON.stringify(join(import.meta.dir, "pr-template-check.ts"))};
console.log(JSON.stringify(missingTemplateHeadings("gh pr create --body-file ~/home-body.md", ${JSON.stringify(repo)})));`;
  const child = Bun.spawnSync(["bun", "-e", script], { env: { ...process.env, HOME: repo } });
  expect(JSON.parse(child.stdout.toString())).toEqual(["Summary", "Test plan"]);
});

test("does not require sections the template marks optional", () => {
  const optional = mkdtempSync(join(tmpdir(), "pr-template-optional-"));
  try {
    mkdirSync(join(optional, ".github"));
    writeFileSync(
      join(optional, ".github/pull_request_template.md"),
      "## Summary\ntext\n\n## Screenshots\n\n<!-- pr-template:optional -->\n- Before:\n\n## Notes\n<!-- other comment -->\n",
    );
    expect(missingTemplateHeadings("gh pr create --draft --body '## Summary\nx'", optional)).toEqual(["Notes"]);
  } finally {
    rmSync(optional, { recursive: true, force: true });
  }
});

test("does not treat # lines inside fenced code as sections", () => {
  const fenced = mkdtempSync(join(tmpdir(), "pr-template-fenced-"));
  try {
    mkdirSync(join(fenced, ".github"));
    writeFileSync(
      join(fenced, ".github/pull_request_template.md"),
      "## Summary\n\n```sh\n# run tests\nbun test\n```\n\n~~~\n# also code\n~~~\n\n## Test plan\n",
    );
    expect(missingTemplateHeadings("gh pr create --draft --body '## Summary\nx'", fenced)).toEqual(["Test plan"]);
  } finally {
    rmSync(fenced, { recursive: true, force: true });
  }
});

test("finds the template at the checkout root when gh pr create runs from a subdirectory", () => {
  const checkout = mkdtempSync(join(tmpdir(), "pr-template-subdir-"));
  try {
    // A linked worktree's `.git` is a file, a nested checkout's a directory.
    mkdirSync(join(checkout, ".github"));
    mkdirSync(join(checkout, "pkg/deep"), { recursive: true });
    mkdirSync(join(checkout, "vendor/inner/.git"), { recursive: true });
    writeFileSync(join(checkout, ".git"), "gitdir: /elsewhere\n");
    writeFileSync(join(checkout, ".github/pull_request_template.md"), "## Summary\n\n## Test plan\n");
    writeFileSync(join(checkout, "pkg/body.md"), "## Summary\n");

    const command = "gh pr create --draft --body '## Summary\nx'";
    expect(missingTemplateHeadings(command, join(checkout, "pkg/deep"))).toEqual(["Test plan"]);
    // A relative --body-file is still the one the shell would read from the subdirectory.
    expect(missingTemplateHeadings("gh pr create --body-file body.md", join(checkout, "pkg"))).toEqual(["Test plan"]);
    // The outer template does not belong to a checkout nested inside it.
    expect(missingTemplateHeadings(command, join(checkout, "vendor/inner"))).toEqual([]);
  } finally {
    rmSync(checkout, { recursive: true, force: true });
  }
});
