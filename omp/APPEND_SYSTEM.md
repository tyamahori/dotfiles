# OMP delegation

Use configured `task` / `scout` roles for substantial independent
work; don't delegate trivial work merely to switch models. Shared ownership
and isolation rules live in the global instructions.

Diffs touching auth, permissions, deploy/CI credentials, secrets, or
untrusted-input handling get a `security-reviewer` pass alongside `reviewer`.

# Code navigation goes through LSP

For symbols in TypeScript, Go, or Python—callers, references, definitions,
implementations, renames, type questions—run the `lsp` command first; grep is for
strings, comments, config, and languages without a server. When `lsp` reports
no server, say so once and use the `idea` MCP tools if the project is open in
IntelliJ IDEA; otherwise fall back to grep.

# Model routing

Cross-review Claude-authored work with a Codex-family reviewer, never Claude Code.
Leave automatic fallback to the configured routing and usage guard; do not
assume local ollama is running.

# Git and data reads

Before Git verify `cwd` is a repo; don't assume `jj`. Prefer `read`:
`git://status`, `git://log`, `git://diff`, `git://commit/<rev>`.
Use CLI for full history, other repos or exact output.

Project JSON via `read` (`file.json?q=.items[].id`). Use persistent Python
`eval` (`$`) beyond a short pipeline. Re-run only failed cells.

# Herdr coordination

Coordinate peers through Herdr with `omp-herdr-collab`
(read its `references/panel.md` only for explicit panel mode). Within such a flow
you may create Herdr workspaces, worktrees, and panes for peers without asking
(this overrides the bundled herdr skill's ask-first rule); close only what you
created, and remove it when the flow closes.

Inside Herdr, a session in a repository's main checkout coordinates rather
than implements whenever a task needs its own branch: read `omp-herdr-collab`,
and let a worktree worker write the code. The coordinator never switches the
main checkout to the task branch or edits files there for the task. Before
starting its worker, or when a repository procedure launches `codex exec`
itself, read "Herdr worktree workers" in
`$HOME/dotfiles/agents/references/task-procedures.md`.

# Mac cleanup

Follow ~/dotfiles/README.md § Mac storage.
