import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const script = resolve(import.meta.dir, "tool-release-review");

test("a failing claude cleans up the report, records nothing, and exits non-zero", () => {
  const home = mkdtempSync(join(tmpdir(), "tool-release-review-"));
  try {
    const bin = join(home, "bin");
    const state = join(home, ".local/state/tool-release-review");
    mkdirSync(bin);
    mkdirSync(state, { recursive: true });
    const stub = (name: string, body: string) => {
      writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`);
      chmodSync(join(bin, name), 0o755);
    };
    // Only claude is "installed", at a newer version than the reviewed one.
    stub("claude", '[ "$1" = --version ] && { echo "2.0.0 (Claude Code)"; exit 0; }\ncat >/dev/null\nexit 1');
    stub("gh", 'case "$2" in list) echo v2.0.0 ;; view) echo notes ;; esac');
    symlinkSync(Bun.which("jq")!, join(bin, "jq"));
    writeFileSync(join(state, "reviewed.json"), '{"claude":"1.0.0"}');

    const r = Bun.spawnSync([script], {
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, TOOL_RELEASE_REVIEW_PANE: "off" },
    });

    expect(r.exitCode).toBe(1);
    expect(readdirSync(state).filter((f) => f.startsWith("report-"))).toEqual([]);
    expect(existsSync(join(state, "reported.json"))).toBe(false);
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

function sandbox(claude: string, reviewed: string) {
  const home = mkdtempSync(join(tmpdir(), "tool-release-review-"));
  const bin = join(home, "bin");
  const state = join(home, ".local/state/tool-release-review");
  mkdirSync(bin);
  mkdirSync(state, { recursive: true });
  writeFileSync(join(bin, "claude"), `#!/bin/bash\n${claude}\n`);
  chmodSync(join(bin, "claude"), 0o755);
  symlinkSync(Bun.which("jq")!, join(bin, "jq"));
  writeFileSync(join(state, "reviewed.json"), reviewed);
  const run = (...args: string[]) =>
    Bun.spawnSync([script, ...args], {
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, TOOL_RELEASE_REVIEW_PANE: "off" },
    });
  return { home, state, run };
}

function saveReport(state: string, name = "report-2026-01-02-030405.md") {
  const report = join(state, name);
  writeFileSync(report, "Release review");
  writeFileSync(join(state, "reported.json"), JSON.stringify({ report, versions: { claude: "2.0.0" } }));
  return name;
}

test("a failing --ack keeps the reviewed baseline", () => {
  const { home, state, run } = sandbox("exit 3", '{"claude":"1.0.0"}');
  try {
    expect(run("--ack", saveReport(state)).exitCode).not.toBe(0);
    expect(readFileSync(join(state, "reviewed.json"), "utf8")).toBe('{"claude":"1.0.0"}');
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

// claude at 2.0.0 that fails the run if it is asked to review.
const idleClaude = '[ "$1" = --version ] && { echo "2.0.0 (Claude Code)"; exit 0; }\nexit 1';
const stub = (home: string, name: string, body: string) => {
  writeFileSync(join(home, "bin", name), `#!/bin/bash\n${body}\n`);
  chmodSync(join(home, "bin", name), 0o755);
};
const reviewed = (state: string) => JSON.parse(readFileSync(join(state, "reviewed.json"), "utf8"));
const reports = (state: string, prefix: string) => readdirSync(state).filter((f) => f.startsWith(prefix));

test("--ack records the tools it finds and keeps the reviewed version of one it does not", () => {
  const { home, state, run } = sandbox(idleClaude, '{"claude":"1.0.0","codex":"1.0.0"}');
  try {
    expect(run("--ack", saveReport(state)).exitCode).toBe(0);
    expect(reviewed(state)).toEqual({ claude: "2.0.0", codex: "1.0.0" });
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test.each(["", "null", "[]", '{"claude":'])("--ack recovers an invalid baseline %p", (baseline) => {
  const { home, state, run } = sandbox(idleClaude, baseline);
  try {
    expect(run("--ack", saveReport(state)).exitCode).toBe(0);
    expect(reviewed(state)).toEqual({ claude: "2.0.0" });
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test("--ack refuses an unnamed or superseded report even when installed versions match", () => {
  const { home, state, run } = sandbox(idleClaude, '{"claude":"1.0.0"}');
  try {
    const first = saveReport(state);
    saveReport(state, "report-2026-01-02-030406.md");
    expect(run("--ack").exitCode).not.toBe(0);
    expect(run("--ack", first).exitCode).not.toBe(0);
    expect(reviewed(state)).toEqual({ claude: "1.0.0" });
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test("the command shown by --apply cannot acknowledge an upgrade made during review", () => {
  const { home, state, run } = sandbox(
    '[ "$1" = --version ] && { echo "2.0.0 (Claude Code)"; exit 0; }\ncat >/dev/null\necho report',
    '{"claude":"1.0.0"}',
  );
  try {
    stub(home, "gh", 'case "$2" in list) echo v2.0.0 ;; view) echo notes ;; esac');
    expect(run().exitCode).toBe(0);
    stub(home, "claude", '[ "$1" = --version ] && { echo "3.0.0 (Claude Code)"; exit 0; }\necho "${!#}"');
    const prompt = run("--apply");
    expect(prompt.exitCode).toBe(0);
    const text = prompt.stdout.toString();
    const [report] = reports(state, "report-");
    expect(text).toContain(join(state, reports(state, "notes-")[0]));
    expect(text.match(/```sh\n[^\n]+ --ack (\S+)\n```/)?.[1]).toBe(report);
    expect(run("--ack", report).exitCode).toBe(1);
    expect(reviewed(state)).toEqual({ claude: "1.0.0" });
    stub(home, "claude", idleClaude);
    expect(run("--ack", report).exitCode).toBe(0);
    expect(reviewed(state)).toEqual({ claude: "2.0.0" });
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test("a tool that is not found keeps its reviewed version and starts no review", () => {
  const { home, state, run } = sandbox(idleClaude, '{"claude":"2.0.0","codex":"1.0.0"}');
  try {
    expect(run().exitCode).toBe(0);
    expect(reviewed(state)).toEqual({ claude: "2.0.0", codex: "1.0.0" });
    expect(reports(state, "report-")).toEqual([]);
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test("a tool the baseline has never seen is recorded at its current version without a review", () => {
  const { home, state, run } = sandbox(idleClaude, '{"claude":"2.0.0"}');
  try {
    stub(home, "codex", 'echo "codex-cli 1.5.0"');
    expect(run().exitCode).toBe(0);
    expect(reviewed(state)).toEqual({ claude: "2.0.0", codex: "1.5.0" });
    expect(reports(state, "report-")).toEqual([]);
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test("agy and Copilot baseline once, then review only the installed release range with each repo's tags", () => {
  const { home, state, run } = sandbox(
    '[ "$1" = --version ] && { echo "2.0.0 (Claude Code)"; exit 0; }\ncat >/dev/null\necho report',
    '{"claude":"2.0.0"}',
  );
  try {
    stub(home, "agy", "echo 1.5.32");
    stub(home, "copilot", 'echo "GitHub Copilot CLI 1.0.124."\necho "Run copilot version to check for updates."');
    expect(run().exitCode).toBe(0);
    expect(reviewed(state)).toEqual({ claude: "2.0.0", agy: "1.5.32", copilot: "1.0.124" });
    expect(reports(state, "report-")).toEqual([]);

    stub(home, "agy", "echo 1.6.1");
    stub(home, "copilot", 'echo "GitHub Copilot CLI 1.0.125."');
    stub(
      home,
      "gh",
      `case "$2:$4" in
      list:google-antigravity/antigravity-cli) printf '%s\\n' 1.6.2 1.6.1 v1.6.1 1.6.0 1.5.32 ;;
      list:github/copilot-cli) printf '%s\\n' v1.0.126 v1.0.125 v1.0.124 ;;
      view:*) echo "notes of $5 $3" ;;
      *) exit 1 ;;
    esac`,
    );
    expect(run().exitCode).toBe(0);
    const [notes] = reports(state, "notes-");
    expect(readFileSync(join(state, notes), "utf8").match(/notes of .+/g)).toEqual([
      "notes of google-antigravity/antigravity-cli 1.6.1",
      "notes of google-antigravity/antigravity-cli 1.6.0",
      "notes of github/copilot-cli v1.0.125",
    ]);
    expect(run("--ack", reports(state, "report-")[0]).exitCode).toBe(0);
    expect(reviewed(state)).toEqual({ claude: "2.0.0", agy: "1.6.1", copilot: "1.0.125" });
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test.each([
  ["agy", "echo 1.6.1; exit 1"],
  ["copilot", "echo 'unknown version'"],
])("an unreadable %s version cannot advance the baseline or acknowledge a report", (name, body) => {
  const { home, state, run } = sandbox(idleClaude, '{"claude":"1.0.0"}');
  try {
    stub(home, name, body);
    const report = saveReport(state);
    expect(run().exitCode).not.toBe(0);
    expect(run("--ack", report).exitCode).not.toBe(0);
    expect(reviewed(state)).toEqual({ claude: "1.0.0" });
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test("a missing installed agy tag stays retryable, but a published empty body does not block Copilot", () => {
  const { home, state, run } = sandbox(
    '[ "$1" = --version ] && { echo "2.0.0 (Claude Code)"; exit 0; }\ncat >/dev/null\necho report',
    '{"claude":"2.0.0","agy":"1.5.32","copilot":"1.0.124"}',
  );
  try {
    stub(home, "agy", "echo 1.6.1");
    stub(home, "copilot", 'echo "GitHub Copilot CLI 1.0.125."');
    stub(home, "gh", 'case "$2" in list) echo 1.6.0 ;; view) echo notes ;; esac');
    expect(run().exitCode).toBe(1);
    expect(existsSync(join(state, "reported.json"))).toBe(false);
    expect(reviewed(state).agy).toBe("1.5.32");

    stub(
      home,
      "gh",
      `case "$2:$4" in
      list:google-antigravity/antigravity-cli) echo 1.6.1 ;;
      list:github/copilot-cli) echo v1.0.125 ;;
      view:*) [ "$3" = 1.6.1 ] || echo "Copilot release notes" ;;
      *) exit 1 ;;
    esac`,
    );
    expect(run().exitCode).toBe(0);
    const notes = readFileSync(join(state, reports(state, "notes-")[0]), "utf8");
    expect(notes).toContain("1.6.1（GitHub にリリース本文なし）");
    expect(notes).toContain("Copilot release notes");
    expect(reviewed(state).agy).toBe("1.5.32");
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test("a tool found again is reviewed from the version kept while it was missing", () => {
  const { home, state, run } = sandbox(
    '[ "$1" = --version ] && { echo "2.0.0 (Claude Code)"; exit 0; }\ncat >/dev/null\necho report',
    '{"claude":"2.0.0","codex":"1.0.0"}',
  );
  try {
    expect(run().exitCode).toBe(0); // codex is not found on this run
    stub(home, "codex", 'echo "codex-cli 1.2.0"');
    stub(
      home,
      "gh",
      'case "$2" in list) printf "rust-v%s\\n" 1.2.0 1.1.0 1.0.0 0.9.0 ;; view) echo "notes of $3" ;; esac',
    );
    expect(run().exitCode).toBe(0);
    const [notes] = reports(state, "notes-");
    expect(readFileSync(join(state, notes), "utf8").match(/notes of \S+/g)).toEqual([
      "notes of rust-v1.2.0",
      "notes of rust-v1.1.0",
    ]);
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});
