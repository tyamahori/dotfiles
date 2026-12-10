---
name: copilot-preflight
description: Use before requesting Copilot review, or to measure recurring Copilot findings in a repository. Applies verified-review with attention to recurring contract drift.
---

# Copilot Preflight

Catch the findings Copilot would post before asking for its review, so the
review round that follows is short. The review itself is `verified-review`:
rules first, run first, every candidate settled by execution. This skill adds
Copilot-specific history analysis, not another review pass.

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

Run `verified-review` steps 2 to 7 on the fixed target once. Its common
viewpoints already cover contract drift and executable documentation.
Copilot's recurring findings are cross-file drift, omitted paths, boundary
failures, and executable-documentation defects; use relevant repository
history to prioritize those viewpoints within that pass.

## Report

Use the report shape of `verified-review` step 8, and separate confirmed
findings, questions requiring product or scope judgment, likely false
positives Copilot may still raise (with the evidence that rejects them), and
structural debt that should become follow-up work rather than block the PR.
When asked to fix findings, implement only confirmed items and rerun their
checks plus checks of affected contracts. Do not repeat the whole review or
contract sweep for unaffected work.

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
