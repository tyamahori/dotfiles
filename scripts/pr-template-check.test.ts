import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { missingTemplateHeadings, TOPICS, templateReason } from "./pr-template-check";

const root = mkdtempSync(join(tmpdir(), "pr-template-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
function checkout(template?: string) {
  const dir = mkdtempSync(join(root, "repo-"));
  writeFileSync(join(dir, ".git"), "gitdir: /elsewhere\n");
  if (template) {
    mkdirSync(join(dir, ".github"));
    writeFileSync(join(dir, ".github/pull_request_template.md"), template);
  }
  return dir;
}

const repo = checkout();
const body = `## Summary
Preserve the saved filter on reload.
## Impact
Only the search view reads this preference.
## Test plan
Reload kept the filter; reset cleared it.
## Merge decision
Pending CI on abc1234.
<details>
<summary>Details</summary>

### Why
Reloading lost the user selection.
### Changes
Restore the filter on navigation.
### Evidence
In a fresh session, select open, reload: open remained selected.
### Risks
Invalid saved data resets the selection.
### Rollback
Revert abc1234; older clients ignore the key.
### Review focus
Check handling of an unknown filter.
</details>`;
const command = (text: string) => `gh pr create --draft --body '${text}'`;
const check = (text: string, cwd = repo) => missingTemplateHeadings(command(text), cwd);

test("requires both the verification summary and evidence even without a template", () => {
  expect(check(body)).toEqual([]);
  expect(check("## Summary\nKeep filter")).toContain("マージ判断");
  expect(check(body.replace("## Test plan", "Test plan"))).toEqual(["検証結果"]);
  expect(check(body.replace("### Evidence", "Evidence"))).toEqual(["検証詳細"]);
  const template = join(import.meta.dir, "../agents/skills/github-pr-create/references/template.md");
  const missing = missingTemplateHeadings(`gh pr create -d -F '${template}'`, repo);
  expect(missing).toContain("検証詳細");
  expect(missing).toContain("マージ判断");
});

test("a folded appendix cannot fill the preceding decision or a missing summary", () => {
  const emptyDecision = body.replace("Pending CI on abc1234.", "");
  expect(check(emptyDecision)).toEqual(["マージ判断"]);
  expect(check(emptyDecision, checkout("## Merge decision"))).toContain("マージ判断");
  const nested = body.replace("## Test plan", "## Testing\n### Manual");
  expect(check(nested)).toEqual(["検証結果"]);
  expect(check(nested, checkout("## Testing"))).toEqual([]);
  expect(
    check(nested.replace("Reload kept the filter; reset cleared it.", "- [ ] Reload"), checkout("## Testing")),
  ).toContain("検証結果");
});

test("the existing template still requires its own nonempty sections, except optional and fenced headings", () => {
  const custom = checkout(`## Summary
## Test plan
## Ticket
## Screenshots

<!-- pr-template:optional -->
\x60\x60\x60sh
# run tests
\x60\x60\x60
~~~
# also code
~~~`);
  expect(check(body, custom)).toContain("required repository sections");
  expect(check(`${body}\n## Ticket\n<!-- add the link -->`, custom)).toContain("required repository sections");
  expect(check(`${body}\n## Ticket\nCloses #17`, custom)).toEqual([]);
  expect(check(`${body.replace("## Summary", "## Overview")}\n## Ticket\nCloses #17`, custom)).toContain(
    "required repository sections",
  );
});

test("a complete project format can combine or translate headings without adding visible sections", () => {
  const project = checkout("## Context\n## Scope\n## QA\n## Shipping\n## Review notes");
  const combined = `## Context <!-- pr:summary why what -->
Reload used to reset the filter. Now it restores the saved value.
## Scope
Only search consumes the saved value.
## QA <!-- pr:verification evidence -->
Selected open and reloaded; the expected open filter was visible.
## Shipping <!-- pr:risk rollback merge -->
Awaiting CI on abc1234. Revert if old preferences fail to load.
## Review notes
Please check the default.`;
  expect(check(combined, project)).toEqual([]);
  expect(check(combined.replace("verification evidence", "verification"), project)).toEqual(["検証詳細"]);
});

test("headings, instructions and placeholders are not proof", () => {
  for (const empty of [
    "",
    "<!-- examples\npassed\n-->",
    "**TBD**",
    "TODO: test",
    "未記入",
    "対象外",
    "テスト済み",
    "- [ ] test",
    "**Result**:",
    "| Proof | Result |\n|---|---|\n| | |",
    "~~~\n# tested\n~~~",
  ]) {
    expect(check(body.replace("Reload kept the filter; reset cleared it.", empty))).toContain("検証結果");
  }
  expect(check(body.replace("Pending CI on abc1234.", "マージ可能"))).toContain("マージ判断");
  expect(check(body.replace("### Evidence", "<!--\n### Evidence\n-->"))).toContain("検証詳細");
});

test("checks all writes including new, repository flags and edited bodies, never mentions or title-only edits", () => {
  for (const cmd of [
    "gh pr view --body x",
    "gh pr edit 2 -t '--body'",
    "echo gh pr create --body x",
    'git commit -m "gh pr create --body x"',
  ]) {
    expect(missingTemplateHeadings(cmd, repo)).toEqual([]);
  }
  for (const cmd of [
    "time gh pr create",
    "if true; then gh pr new -d -b x; fi",
    "{ gh pr create -d; }",
    "GH_REPO=o/r gh pr create --draft --body x",
    "gh -R o/r pr edit 2 -bx",
    "gh pr --repo=o/r new --draft --body=x",
    `${command(body)} && gh pr create -d --body x`,
    `echo '${body}'; gh pr create -d -b x`,
  ]) {
    expect(missingTemplateHeadings(cmd, repo)).not.toEqual([]);
  }
  expect(missingTemplateHeadings(`gh pr new -d --body='${body}\nrun npm test -w pkg'`, repo)).toEqual([]);
  expect(missingTemplateHeadings(`gh pr edit 4 -b '${body}'`, repo)).toEqual([]);
});

test("rejects unverifiable input, duplicate bodies, non-regular files and substitutions", () => {
  symlinkSync(".git", join(repo, "link"));
  writeFileSync(join(repo, "large"), "x".repeat(1024 * 1024 + 1));
  for (const args of [
    "--fill",
    "-T x",
    "--web",
    "--body-file -",
    "-F missing",
    "-F .",
    "-F link",
    "-F large",
    '--body "$BODY"',
    `-b "$(cat <<EOF\n${body}\nEOF\n)"`,
    `-b '${body}' -b x`,
  ]) {
    const missing = missingTemplateHeadings(`gh pr create --draft ${args}`, repo);
    expect(missing).toEqual(["inspectable PR body"]);
    expect(templateReason(missing)).toContain("--body-file");
    expect(templateReason(missing)).toContain("existing regular file");
    expect(templateReason(["概要", "検証詳細"])).toContain('概要, 検証詳細. Give each a "## <name>" heading');
  }
});

test("uses the nearest checkout template but resolves body files from the working directory", () => {
  const dir = checkout("## Ticket");
  const pkg = join(dir, "pkg");
  const inner = join(pkg, "vendor");
  mkdirSync(join(inner, ".git"), { recursive: true });
  writeFileSync(join(pkg, "body.md"), body);
  expect(missingTemplateHeadings("gh pr create -d --body-file body.md", pkg)).toContain("required repository sections");
  expect(missingTemplateHeadings("gh pr create -d --body-file=../body.md", inner)).toEqual([]);
  writeFileSync(join(pkg, "body.md"), `${body}\n## Ticket\nCloses #17`);
  expect(missingTemplateHeadings("gh pr create -d -Fbody.md", pkg)).toEqual([]);
});

test("resolves home-relative body files as the shell does", () => {
  writeFileSync(join(repo, "home-body.md"), body);
  const script = `import { missingTemplateHeadings } from ${JSON.stringify(join(import.meta.dir, "pr-template-check.ts"))};
console.log(JSON.stringify(missingTemplateHeadings("gh pr create --draft --body-file ~/home-body.md", ${JSON.stringify(repo)})));`;
  const child = Bun.spawnSync(["bun", "-e", script], { env: { ...process.env, HOME: repo } });
  expect(child.exitCode).toBe(0);
  expect(JSON.parse(child.stdout.toString())).toEqual([]);
});

test("the skill lists exactly the topic names the hook accepts in `<!-- pr:… -->`", () => {
  const skill = readFileSync(join(import.meta.dir, "../agents/skills/github-pr-create/SKILL.md"), "utf8");
  const sentence = /使える名前は(.*?)。/.exec(skill)?.[1] ?? "";
  const listed = [...sentence.matchAll(/`(\w+)`/g)].map((match) => match[1]);
  expect(listed.toSorted()).toEqual(Object.keys(TOPICS).toSorted());
});
