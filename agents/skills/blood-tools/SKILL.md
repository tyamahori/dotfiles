---
name: blood-tools
description: Choose standalone Blood CLIs on macOS for CSV/TSV summaries, TOML queries, disk usage, process snapshots, text and file search, JSON filters, sorting or diffs. Use when these tasks benefit from a local CLI or when comparing Blood tools with Unix commands. Not the Blood compiler.
---

# Use the standalone Blood tools alongside Unix commands

Keep host rules first. Use the agent's native read, search, LSP and process tools where required. Never use another executable to bypass a denied action. For `.blood` development use the `blood` skill.

When a shell command is appropriate, check `command -v` for the selected tool and use its installed `--help` for flags. Prefer a single read-only query with bounded, structured output. Pick by task:

- `bcsv` for quoted CSV/TSV rows, columns and statistics; `btoml` for TOML checks, queries and JSON conversion.
- `bdu` for disk usage reports; `bpm` for a non-interactive process snapshot. Limit output to the requested paths or processes. Avoid secrets in command lines. Do not delete files or signal processes.
- `bfd` for paths and `bgrep` for content (ripgrep syntax, not POSIX grep). Respect ignore files and search scope.
- `bjq` for ad hoc JSON filters, `bawk` for field processing, `bsort` for simple sorts and `bdiff` for comparing files. Keep project scripts on their specified tools. Do not assume identical flags, exit codes, Unicode or sort order.
- `blood-tools status --json` reports the five upstream drop-ins, not the entire suite. Check other commands individually. Never enable shims, aliases or PATH overrides.

If a tool is absent or lacks a required option, use the existing equivalent when allowed. A search with no matches is not an unsupported option. Never replay a consumed stream or a command with side effects. Only install or update on request; the Mac entry point for these CLIs alone is `~/dotfiles/scripts/blood-tools-setup`.
