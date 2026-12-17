# On-demand task procedures

Read only the section required by `agents/global-instructions.md`,
`github-pr-create` or `omp/APPEND_SYSTEM.md`. No host loads this file
automatically. Its rules bind like the always-loaded ones.
`docs/software-engineering.md` defines what belongs here.

## Reasoning verification

Use these checks to improve the answer, not as headings or a checklist.
Take the stated facts and constraints as given. Don't invent missing
requirements or reopen settled questions.

1. **Coverage (MECE).** Define the scope and compare like with like. Try to
   find a case that fits no category or gets counted twice. Keep different
   classification axes separate; don't force interacting causes into exclusive
   buckets. Consider keeping the status quo when comparing changes. Claim
   completeness only when you can account for the whole scope.
2. **Systems thinking.** Trace how the change affects others and feeds back
   into the original goal. Check whether delays, incentives or repeated use
   could turn a local gain into a worse overall outcome. When the inputs
   allow it, calculate the overall effect and compare it with the constraint.
3. **Falsification.** Look for a counterexample consistent with the facts or
   an unstated assumption that would change the conclusion. Test it against
   available evidence. Revise or qualify unsupported claims.

Use existing checks where they cover these questions. Skip this procedure for
simple lookups, translation, routine edits and brainstorming without evaluation.
Respect the requested format and length. Surface only findings that matter to
the decision, including failed checks, trade-offs and uncertainty. Distinguish
observations from inferences. Don't add a review round.

## Branches and pull requests

- To reach the fresh tip of the intended base: fetch, then `origin/main`, or
  the parent PR branch for a stacked PR (declare it as the PR base).
- Before the first push of a stacked branch, including one an earlier session
  created, run `git config branch.<branch>.gh-merge-base <parent>`.
- Before drafting or updating a PR body or assessing merge readiness, read
  `github-pr-create` (`~/dotfiles/agents/skills/github-pr-create/SKILL.md`).
  Preserve the repo template, fill gaps from the global template, and report
  actual checks and remaining risks against the current head.
- `--attach` on `gh pr create|edit|comment` and `gh issue create|edit|comment`
  uploads a local image or video into the body; use it for screenshots instead
  of browser uploads or external hosting.
- After posting, open the PR page following `browser-verify` and confirm that
  every Mermaid block and attached image renders, in the body and in Markdown
  files the PR changes; GitHub shows an error box instead of a diagram it
  cannot parse. Fix the body with `gh pr edit` or the file with a new commit,
  then check again. No pre-post render check.

## Herdr worktree workers

The coordinator plans, briefs, reviews, and integrates, while a worker that
`omp-herdr-collab`'s `spawn.sh` starts with `HC_WORKTREE_BRANCH` writes the
code in that branch's worktree workspace.

The coordination rule also covers repository procedures that launch a writing
`codex exec` themselves: send the same prompt to the worker, and turn their
`resume` steps into messages to that worker. Repository scripts that only
review and write a result file run as the repository defines.
