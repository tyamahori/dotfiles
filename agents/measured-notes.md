# Measured notes

Evidence behind the "measured" rules in `global-instructions.md`. This file
is not loaded by any agent; the incidents live here so the always-loaded
instructions stay small.

A `Mechanized: no` or `partially` line gives, in one sentence, the reason
the rest resists mechanization (a judgment call, a one-time decision, no
structural signal to key on). `scripts/measured-notes.test.ts` checks the
rest of the `Mechanized:` format.

## Run authenticated gh separately

2026-12-27: Claude Code denied access to the GitHub CLI credential file
in compound commands starting with `cd` or `date`, despite the `gh *`
sandbox exclusion. In a temporary home with an empty `hosts.yml` and no
credentials, `gh api user --jq .login` reached the login prompt. Both
`cd . && gh api user --jq .login` and `gh api user | jq .login` failed
to read `hosts.yml` with "Operation not permitted".

Mechanized: partially — `claude/settings.json` excludes `gh *`; the agent chooses how to compose the command.

## Commits and PRs — branch from an up-to-date base

2026-08-24: two sessions needed `rebase --onto` and a force-push after a
branch cut from an unmerged branch dragged in 17 unrelated commits.

Mechanized: git/global-hooks/checks/pre-push-base-freshness (wired via git/global-hooks/dispatch, 2026-09-17).

## Remote pulls stay fast-forward-only

The repository rule is `git pull --ff-only`; an implicit merge can import
unrelated remote history without an explicit decision.

Mechanized: `dotfiles/.gitconfig` sets `pull.ff = only`, and
`agents/command-rules.json` blocks agent-issued `git pull` commands that omit
`--ff-only`.

## Root-cause claims need reproduction

2026-08-24: two investigations blamed an external API's plan and an
"invalid" API key; the user's own curl probe disproved both.

Mechanized: no — epistemic judgment call; no structural signal distinguishes a grounded root-cause claim from a guess.

## Fail fast on repeated identical failures

2026-08-23: one session repeated an identity-mismatch sweep 15 times, and
three sessions burned ~20 identical no-op turns on blocked delivery, with
the correct diagnosis already made on the first attempt.

Mechanized: scripts/fail-fast-hook (Claude Code PostToolUse/PostToolUseFailure Bash matcher) and omp/extensions/fail-fast.ts (OMP). Codex is not covered: its PostToolUse payload has no exit status (openai/codex#34289).

## Session hygiene — quota goes to context re-reads

2026-08-16: one resumed session consumed 64% of a week's Anthropic quota,
half of it compaction churn.

Mechanized: partially — scripts/session-hygiene-hook's resume case catches the costliest re-read pattern (idle >1h, transcript >5MB); overall quota burn is tracked, not blocked, via scripts/agent-usage-weekly.

## Session hygiene — don't resume a large idle context

2026-08-19: a 2h17m same-day resume rewrote 239k cache tokens, then
reprocessed 3.07M context tokens over 10 turns.

Mechanized: scripts/session-hygiene-hook (resume case) and omp/extensions/session-day-guard.ts (OMP, same thresholds).

## Session hygiene — settings.json vs update-config skill

2026-08-18: three sessions in one week each absorbed a 177k–240k-char
settings-schema injection, re-read on every later turn (~50k tokens).

Mechanized: yes — claude/settings.json `skillOverrides.update-config =
"user-invocable-only"` (commit 1779fe4, 2026-08-26) blocks agent-initiated
invocation structurally; manual `/update-config` still works. This entry
said "Mechanized: no" until 2026-09-16 — the note was committed five days
after the actual fix and never updated to match.

## ~/dotfiles is public

2026-08-18: a usage journal with session IDs landed in public history
before being untracked.

Mechanized: .semgrep.yaml rule no-session-uuid.

## Herdr vs Orca

2026-09-03: Herdr server log showed 51 active days since 07-02 (daily for
the last two weeks), 8 live workspaces, 3 of them feature worktrees; Orca
showed 13 active days in July then 3 since 08-28, with feature counters of
terminal-tabs 500–999 versus agent-orchestration 10–19, account-switching
5–9, usage-tracking 50–99, automations 3–4 — Orca use was mostly a
duplicate terminal.

Mechanized: no — one-time comparative decision record, not a recurring invariant to check.

## Reading documents — no component library

2026-09-15: a side-by-side rebuild of a 6-section stakeholder spec page in
Tailwind 4 + daisyUI 5 reproduced the hand-written version's look only
after re-applying the same typography and spacing rules as utilities; the
library itself contributed a color theme, a link style, and one stat
block. Its table needed every cell overridden to get ruled financial
tables, `table-sm` shrank body text to ~12px, `menu` removed link
underlines, CSS grew from 6KB to 49KB inline, and the build added 22MB of
dependencies. Text content was byte-identical; readability was not better.

2026-12-26: a 14-slide event deck was called AI-looking. Session history
showed no visual-design skill was read before the PPTX layout was fixed,
only the prose skill `natural-japanese` with its `slide.md` and two
unrelated ones. That file's title/message/evidence triple matches the
screen repeated on 12 slides (small label, bold headline, then a list,
table, cards or screenshot), and the community's own site colors and mascot
were never used. Three of its slides rebuilt with Astryx 0.7.35 components
in the neutral, butter and matcha themes changed color, radius and type but
kept that skeleton, so the fix went into material and per-slide layout
guidance.

Mechanized: no — design judgment call; can't structurally distinguish a "reading document" page from a "mock app" page.

## Hold the Mac awake during unattended agent work

2026-10-28: three parallel subagents stalled for about 52 minutes when the
Mac entered sleep on battery while the main session was waiting on them.
`pmset -g log` showed the sleep and the lid-open wake; every agent's model
requests failed with `getaddrinfo ENOTFOUND` throughout, and the last error
was logged within a second of the wake. Retry backoff had grown to about 17
minutes by then. No work was lost, only wall time.

Mechanized: no — depends on the agent judging that the work will run
unattended, and on the user keeping the lid open.

## Codex code-mode `exec` output is capped per script

2026-11-27: over one week of Codex sessions, 505 of 2,765 `exec` calls came
back truncated at 10,000 tokens (420 of 699 in non-interactive review runs),
dropping about 5.1M tokens (the sum of the `N tokens truncated` markers). The model set
`max_output_tokens` on nested `exec_command` calls but used the script-level
`// @exec` pragma in 0 of 2,681 calls, so batched reads of skills, rules, and
diffs lost their middle. `tool_output_token_limit` did not lift the cap; the
pragma did, and with the `developer_instructions` text in `codex/config.toml`
the model set it unprompted.

Mechanized: no — Codex 0.172.0 has no config key for the script-level budget; `developer_instructions` carries the rule, and the usage snapshot reports the truncation rate each cycle.

## Reviews — one independent round

2026-12-06: over 28 days of OMP main sessions, 20 sessions launched a
review (a reviewer or security-reviewer subagent, or a Codex review run).
They made a median of 5 review calls each and up to 26. 17% of all active
session time came after the second review call in a session. In one task
the worker was re-spawned nine times for successive fix rounds.

Mechanized: no — judging a finding's severity is the reviewer's call; `agents/skills/agent-usage-review/scripts/review-rounds.py` reports the rounds and the time share in each usage snapshot.
