---
name: copilot-preflight
description: Use before requesting Copilot review, or to measure recurring Copilot findings in a repository. Runs verified-review, then the changed-contract sweep.
---

# Copilot Preflight

Catch the findings Copilot would post before asking for its review, so the
review round that follows is short. The review itself is `verified-review`:
rules first, run first, every candidate settled by execution. This skill adds
the one pass Copilot's history shows is worth repeating on every diff, and the
script that measures that history.

Resolve `SKILL_DIR` as the directory containing this `SKILL.md` before running
the bundled script. Never assume the repository working directory is the skill
directory.

## Establish the target

1. Resolve the repository with `gh repo view --json nameWithOwner -q .nameWithOwner`.
2. Resolve the review surface:
   - PR: read `gh pr view --json number,baseRefName,baseRefOid,headRefName,headRefOid,title,body,url` and fix both commit SHAs.
   - Local work: inspect `git diff`, `git diff --cached`, and committed branch changes against the intended base. Record an immutable snapshot (a temporary commit in a worktree); a moving working tree is not a review target.
3. Read current repository-owned instructions and specifications: `AGENTS.md`, `CLAUDE.md`, `.github/copilot-instructions.md`, contribution guides, task or spec documents, and review checklists. They are the source of repository-specific rules; do not copy their contents into this skill.
4. If the repository has a large historical review archive, locate only sections relevant to the changed paths or symbols with `rg`.

## Review

Run `verified-review` steps 2 to 7 on the fixed target. Copilot's recurring
findings in this machine's history are cross-file drift, omitted paths,
boundary failures, and executable-documentation defects, so after the
viewpoint pass, repeat the contract sweep on its own:

1. List changed and removed identifiers, literals, defaults, limits, paths, commands, environment variables, response fields, documented counts, and old design terminology.
2. Search both old and new forms across code, schemas, tests, documentation, examples, workflows, runbooks, and the PR description. When the design changed during the PR, implementation tends to follow the new design while comments and documents keep the old one.
3. Treat the PR body, Markdown links, copied commands, examples, migrations, CI workflows, environment templates, and runbooks as executable or contractual artifacts: verify links against Git-tracked files, run safe read-only variants of commands, and compare quality claims with the latest test run.
4. Re-read only the final diff and challenge claims such as "already handled", "unchanged", "out of scope", and "same as before" with current evidence.

Settle each finding the same way as any other candidate: a failing test or
reproduction on the fixed revision, or a cited repository contradiction.
Label unproven concerns as questions, not findings.

## Report

Use the report shape of `verified-review` step 8, and separate confirmed
findings, questions requiring product or scope judgment, likely false
positives Copilot may still raise (with the evidence that rejects them), and
structural debt that should become follow-up work rather than block the PR.
When asked to fix findings, implement only confirmed items, rerun affected
checks, and repeat the contract sweep after every correction.

## Reduce recurring findings structurally

When the same drift recurs, do not only add another checklist item. Reduce the
synchronization surface: one executable source of truth, generated indexes or
summaries, PR scope derived from the diff, and no manually maintained counts or
duplicated values where practical.

## Analyze review history

For repository-wide metrics, run:

```bash
uv run "$SKILL_DIR/scripts/analyze_copilot_history.py" --repo OWNER/REPO
```

Omit `--repo` inside a checkout to infer the current GitHub repository. Add `--with-reviews` to count review events; it performs one API read per PR. Read [methodology.md](references/methodology.md) before interpreting acceptance rates or category percentages.
