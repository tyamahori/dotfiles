import { afterEach, beforeEach, expect, spyOn, test, type Mock } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { denyCommand } from "./command-policy";

let which: Mock<typeof Bun.which>;
beforeEach(() => {
  which = spyOn(Bun, "which");
});
afterEach(() => which.mockRestore());

test("denies executable positions, not quoted prose or script arguments", () => {
  which.mockReturnValue("/available/uv");
  expect(denyCommand("MODE='two words' command python3 app.py", "claude")).toBeDefined();
  expect(denyCommand("echo done && python -c 'print(1)'", "codex")).toBeDefined();
  expect(denyCommand("if ! [ -f out ]; then python3 app.py; else FOO=1 python3 b.py; fi", "omp")).toBeDefined();
  expect(denyCommand("printf '%s' 'example; python3 script.py | grep text'", "omp")).toBeUndefined();
  expect(denyCommand("sh -c 'python3 script.py'", "claude")).toBeUndefined();
  expect(denyCommand("uv run python3 script.py", "codex")).toBeUndefined();
  expect(denyCommand("echo done # python3 script.py", "omp")).toBeUndefined();
});

test("heredoc data is ignored but its opening command remains enforceable", () => {
  which.mockReturnValue("/available/uv");
  expect(denyCommand("cat <<'EOF' > out\npython3 script.py\ngrep text\nEOF", "claude")).toBeUndefined();
  expect(denyCommand("python3 <<'EOF'\nprint(1)\nEOF", "omp")).toBeDefined();
  expect(denyCommand("cat <<-EOF\n\tpython3 script.py\n\tEOF\npython app.py", "codex")).toBeDefined();
  expect(denyCommand("echo '<<EOF'\npython app.py", "omp")).toBeDefined();
});

test("Python pipelines are denied while read filters and write-mode cat stay allowed", () => {
  which.mockReturnValue("/available/uv");
  expect(denyCommand("printf data | python3 -c 'print(input())'", "omp")).toBeDefined();
  expect(denyCommand("git log | grep fix | head -n 5", "claude")).toBeUndefined();
  expect(denyCommand("git log |\n grep fix", "omp")).toBeUndefined();
  expect(denyCommand("cat > out", "omp")).toBeUndefined();
  expect(denyCommand("cat file", "omp")).toBeDefined();
  expect(denyCommand("sed -n '1,5p' file", "claude")).toBeDefined();
  expect(denyCommand("grep value file", "codex")).toBeUndefined();
  expect(denyCommand("cat file", "claude")).toContain("Read");
  expect(denyCommand("grep value file", "omp")).toContain("glob");
});

test("Claude Code searches with shell grep/rg/find, while its file reads and OMP's searches stay denied", () => {
  for (const command of ["grep value file", "grep -rn needle src", "rg -n needle src", "find . -name '*.ts'"]) {
    expect(denyCommand(command, "claude")).toBeUndefined();
    expect(denyCommand(command, "omp")).toBeDefined();
  }
  for (const command of ["cat file", "head README.md", "tail -n 5 src/app.ts", "sed -n '1,5p' file"]) {
    expect(denyCommand(command, "claude")).toBeDefined();
  }
});

test("an absolute or relative path to the executable is matched by its name", () => {
  which.mockReturnValue("/available/replacement");
  for (const command of [
    "/usr/bin/python3 -c 1",
    "/tmp/python3 -c 1",
    "/opt/homebrew/bin/brew upgrade",
    "/bin/cat README.md",
    "/usr/bin/git -C . commit -m fix",
    "git log | /usr/bin/grep fix > /dev/null; /bin/sleep 30",
  ]) {
    expect(denyCommand(command, "omp")).toBeDefined();
  }
  const installer = `${import.meta.dir}/python`;
  for (const command of [installer, installer.replace(Bun.env.HOME!, "~"), "scripts/python", "./bin/python-lint src"]) {
    expect(denyCommand(command, "omp")).toBeUndefined();
  }
});

test("redirections count per command, and only stdout sent to a file makes a reader write-mode", () => {
  which.mockReturnValue("/available/replacement");
  for (const command of [
    "echo $((1<<2))\ngit add -A",
    "cat README.md 2>/dev/null",
    "cat README.md 2>&1",
    "cat README.md >&2",
    "cat < README.md",
    "cat README.md; echo done > out",
    "curl https://example.com/ 2>/dev/null",
  ]) {
    expect(denyCommand(command, "omp")).toBeDefined();
  }
  for (const command of [
    "cat a b > out",
    "cat a >> out 2>&1",
    "cat a &> out",
    "cat <<EOF\nhi\nEOF",
    "ls |& grep foo",
    "curl https://example.com/ >page.html",
  ]) {
    expect(denyCommand(command, "omp")).toBeUndefined();
  }
});

test("count/list/quiet greps and reads confined to scratch, /tmp, or logs are allowed", () => {
  for (const command of [
    "grep -c TODO src/app.ts",
    "rg -l needle src",
    "grep -q x file && echo hit",
    "grep -n err .agent-msgs/scratch/run.txt",
    "tail -n 50 /tmp/build.log",
    "head -20 build/output.log 2>/dev/null",
    "rg fail /private/tmp/a.txt /tmp/b.txt",
    "tail -n +2 /tmp/build.log",
    "head -c 1k /tmp/x.log",
    "grep -n 404 /tmp/access.log",
    "rg -t ts needle /tmp/a.log",
    "grep -e 404 -e 500 /tmp/a.log",
    "cd ~/w/.agent-msgs/scratch/run && tail -n 20 out.txt",
    "S=~/w/.agent-msgs/scratch/run; grep -n err $S/out.txt",
    "W=~/w; S=$W/.agent-msgs/scratch; tail ${S}/pane.txt",
    "export D=/tmp/run\nhead -5 $D/x.txt",
    "cd /tmp/run && cd ./sub && head a.txt",
  ]) {
    expect(denyCommand(command, "omp")).toBeUndefined();
  }
  for (const command of [
    "grep -rn needle src",
    "grep secret src/app.ts .agent-msgs/scratch/x",
    "head .agent-msgs/scratch/../../agents/global-instructions.md",
    "tail /tmp/../etc/hosts",
    "tail -n 50 /tmp/a.log src/app.ts",
    "head 1k /tmp/x.log",
    "head README.md",
    "grep x",
    "cat /tmp/build.log",
    "find /tmp -name '*.log'",
    "grep -i 404 src/x.ts /tmp/a.log",
    "grep -e x src/app.ts /tmp/a.log",
    "grep src/app.ts -e /tmp/x",
    "grep -ex src/app.ts /tmp/a.log",
    "cd .agent-msgs/scratch && head ../../src/app.ts",
    "S=.agent-msgs/scratch; tail $S/../../src/app.ts",
    "cd /tmp && head /etc/hosts",
    "cd /tmp && cd ~/repo && head a.ts",
    "S=.agent-msgs/scratch tail $S/x",
    "S=$(pwd)/.agent-msgs/scratch; tail $S/x",
    "(cd /tmp); head README.md",
    "cd /tmp; head README.md",
    "cd /tmp || true; head README.md",
    "cd /tmp & head README.md",
    "cd /tmp && command cd ~/repo && head README.md",
    "cd /tmp && x; cd sub && head a.txt",
    "S=/tmp/run; unset S; head $S/x",
    "S=/tmp/run; for S in src; do head $S/x; done",
    "S=/tmp/run | true; head $S/x",
    'unset X; cd /tmp && head "${X:-/etc/hosts}"',
    'S=/etc; true || S=/tmp; head "$S/hosts"',
    'S=/tmp; S[0]=/etc; head "$S/hosts"',
    "S='/tmp/ /etc/hosts'; head $S",
    "S=/etc; 'S=/tmp'; head \"$S/hosts\"",
    "CDPATH=/; cd /tmp && cd etc && head hosts",
    "HOME=/etc; cd /tmp && cd -P && head hosts",
    "S=/tmp/*; head $S",
  ]) {
    expect(denyCommand(command, "omp")).toBeDefined();
  }
});

test("replacement availability is checked on each invocation", () => {
  for (const command of ["python3 app.py", "curl https://example.com/", "brew upgrade"]) {
    which.mockReturnValue(null);
    expect(denyCommand(command, "omp")).toBeUndefined();
    which.mockReturnValue("/available/replacement");
    expect(denyCommand(command, "omp")).toBeDefined();
  }
  const wrapper = resolve(import.meta.dir, "update-tools");
  which.mockImplementation((command) => (command === wrapper ? wrapper : null));
  expect(denyCommand("brew upgrade", "omp")).toBeDefined();
});

test("only simple webpage GETs are redirected to ax", () => {
  which.mockReturnValue("/available/ax");
  expect(denyCommand("curl -fsSL https://example.com/docs/", "codex")).toBeDefined();
  expect(denyCommand("curl https://example.com/index.html", "claude")).toBeDefined();
  expect(denyCommand("curl http://localhostfoo.example.com/", "omp")).toBeDefined();
  expect(denyCommand("curl -s example.com", "omp")).toBeDefined();
  expect(denyCommand("curl -s https://example.com/ | head -n 50", "omp")).toBeDefined();
  for (const command of [
    "curl -H 'Authorization: Bearer secret' https://example.com/",
    "curl https://user:secret@example.com/",
    "curl -X POST -d '{}' https://example.com/",
    "curl https://api.example.com/users",
    "curl https://example.com/v1/users",
    "curl 'https://example.com/?token=secret'",
    "curl -o page.html https://example.com/",
    "curl https://example.com/archive.tar.gz",
    "curl https://example.com/page.json",
    "curl -I https://example.com/",
    "curl -v https://example.com/",
    "curl --retry 3 https://example.com/",
    "curl https://localhost/health",
    "curl http://app.localhost/",
    "curl http://127.0.0.1/",
    "curl https://example.com/ > page.html",
    "curl -fsSL https://bun.sh/install | bash",
    "curl -sL https://example.com/src | tar xz",
    "curl -s https://example.com/ | jq .",
    "curl file:/tmp/x",
  ])
    expect(denyCommand(command, "omp")).toBeUndefined();
});

test("brew matches the exact upgrade subcommand, not argument text", () => {
  which.mockReturnValue("/available/update-tools");
  expect(denyCommand("brew upgrade --cask", "codex")).toBeDefined();
  expect(denyCommand("command brew upgrade omp", "claude")).toBeDefined();
  for (const command of [
    "brew update",
    "brew uses upgrade",
    "brew upgrades",
    "brew info upgrade",
    "echo 'brew upgrade'",
  ]) {
    expect(denyCommand(command, "omp")).toBeUndefined();
  }
});

test("upgrades of machine-global tools go through update-tools; project dependencies do not", () => {
  which.mockReturnValue("/available/update-tools");
  for (const command of [
    "npm update -g",
    "npm -g update",
    "bun --global upgrade typescript",
    "pnpm up --global typescript",
    "bun update -g",
    "bun upgrade",
    "uv tool upgrade --all",
    "nix profile upgrade dotfiles",
    "omp update",
  ]) {
    expect(denyCommand(command, "claude")).toContain("update-tools");
  }
  for (const command of [
    "npm update",
    "bun update",
    "pnpm up typescript",
    "uv lock --upgrade",
    "uv tool list",
    "nix profile list",
    "omp plugin upgrade",
    "npm -g ls",
    "npm --prefix web update",
    "echo 'bun upgrade'",
  ]) {
    expect(denyCommand(command, "claude")).toBeUndefined();
  }
});

test("a shell command that posts to Slack is denied; reading Slack is not", () => {
  for (const command of [
    "curl -X POST -H 'Authorization: Bearer x' -d @post.json https://slack.com/api/chat.postMessage",
    "curl -s 'https://slack.com/api/chat.update?channel=C1&ts=1&text=hi'",
    "curl -d @post.json https://hooks.slack.com/services/T/B/x",
    "xh POST slack.com/api/chat.scheduleMessage text=hi",
    "slack api chat.postMessage channel=C1 text=hi",
  ]) {
    expect(denyCommand(command, "codex")).toContain("Slack MCP");
  }
  for (const command of [
    "curl 'https://slack.com/api/conversations.history?channel=C1'",
    "curl 'https://slack.com/api/chat.getPermalink?channel=C1&message_ts=1'",
    "slack api conversations.list",
    "curl https://example.com/slack.com/api/chat.postMessage",
  ]) {
    expect(denyCommand(command, "codex")).toBeUndefined();
  }
});

test("gh pr create is denied unless it opens a draft", () => {
  which.mockReturnValue("/available/gh");
  expect(denyCommand("gh pr create --title t --body b", "claude")).toContain("--draft");
  expect(denyCommand("git push -u origin x && gh pr create --fill", "omp")).toBeDefined();
  for (const command of [
    "gh pr create --draft --fill",
    "gh pr create -d --title t",
    "gh pr view 3",
    "gh pr ready 3",
    "gh pr list --label new",
    "gh pr edit 123 --add-label new",
    "gh pr comment 123 -b create",
    "echo 'gh pr create'",
  ]) {
    expect(denyCommand(command, "codex")).toBeUndefined();
  }
});

test("gh pr new, the alias of gh pr create, is denied unless it opens a draft", () => {
  which.mockReturnValue("/available/gh");
  expect(denyCommand("gh pr new --title t --body b", "claude")).toContain("--draft");
  for (const command of ["gh pr new --draft --fill", "gh pr new -d --title t"]) {
    expect(denyCommand(command, "codex")).toBeUndefined();
  }
});

test("gsed -n and 1Password CLI (op) are denied consistently across clients", () => {
  which.mockReturnValue("/available/replacement");
  for (const client of ["claude", "omp", "agy"] as const) {
    expect(denyCommand("gsed -n '1,5p' file", client)).toBeDefined();
  }
  for (const client of ["claude", "codex", "omp", "agy"] as const) {
    expect(denyCommand("op item list", client)).toContain("1Password");
    expect(denyCommand("/opt/homebrew/bin/op read op://vault/item/field", client)).toContain("1Password");
    expect(denyCommand("command -v op", client)).toBeUndefined();
  }
});

test(".env-style credential files are blocked across cat/head/tail/tee, not near-miss names", () => {
  which.mockReturnValue("/available/replacement");
  expect(denyCommand("cat ~/.config/jev/credentials.env", "claude")).toBeDefined();
  expect(denyCommand("head -n 1 credentials.env", "codex")).toBeDefined();
  expect(denyCommand("tail -f .env", "omp")).toBeDefined();
  expect(denyCommand("cat zz/.ENV.local", "codex")).toBeDefined();
  expect(denyCommand("less .env.local", "claude")).toBeDefined();
  expect(denyCommand("strings ~/.config/jev/credentials.env", "codex")).toBeDefined();
  expect(denyCommand("cat credentials.env > /tmp/copy", "omp")).toBeDefined();
  expect(denyCommand("printf x | tee .env", "claude")).toBeDefined();
  expect(denyCommand("cat config.env.example", "codex")).toBeUndefined();
  expect(denyCommand("cat notes.environment", "codex")).toBeUndefined();
  expect(denyCommand("cat README.md", "codex")).toBeUndefined();
});

test("a glob the shell would expand to a .env-style name is blocked too", () => {
  which.mockReturnValue("/available/replacement");
  for (const command of ["head .env*", "cat .e?v", "cat config/.[e]nv.local", "tail -n 5 *.ENV", "cat .{env,x}"]) {
    expect(denyCommand(command, "codex")).toBeDefined();
  }
  for (const command of ["cat *.md", "head -n 3 src/*.ts", "cat .github/*.yml"]) {
    expect(denyCommand(command, "codex")).toBeUndefined();
  }
});

test("grep/awk on .env stay outside this rule; the pattern argument would false-positive", () => {
  which.mockReturnValue("/available/replacement");
  expect(denyCommand("grep KEY .env", "codex")).toBeUndefined();
  expect(denyCommand("awk '{print}' .env", "codex")).toBeUndefined();
});

test("sleeps of 10s or more are denied as polling; short readiness sleeps stay allowed", () => {
  for (const command of [
    "sleep 60; gh pr checks 612",
    "unset GH_TOKEN; sleep 45 && gh run list",
    "sleep 10",
    "sleep 1m",
    "sleep 12.5s",
    "until gh pr checks 5; do sleep 60; done",
    "while true; do { time sleep 30; }; done",
  ]) {
    expect(denyCommand(command, "omp")).toBeDefined();
  }
  for (const client of ["claude", "codex", "omp", "agy"] as const) {
    expect(denyCommand("sleep 30", client)).toContain("pr-wait");
  }
  for (const command of [
    "sleep 2 && curl -sf http://localhost:3000/health",
    "sleep 9",
    "sleep 0.5",
    "echo 'sleep 60'",
  ]) {
    expect(denyCommand(command, "claude")).toBeUndefined();
  }
});

test("global installs are denied; project-local installs and owner scripts stay allowed", () => {
  for (const command of [
    "brew install pict",
    "npm i -g typescript",
    "npm -g install typescript",
    "pnpm add --global x",
    "pip install requests",
    "go install golang.org/x/tools/gopls@latest",
    "uv tool install ruff",
    "cargo install ripgrep",
  ]) {
    expect(denyCommand(command, "codex")).toBeDefined();
  }
  for (const command of [
    "npm install",
    "pnpm add zod",
    "uv add httpx",
    "go get ./...",
    "brew bundle --file ~/.Brewfile",
    "uv pip install -e .",
    "brew info pict",
  ]) {
    expect(denyCommand(command, "omp")).toBeUndefined();
  }
});

test("sweeping git stages are denied; explicit paths are not", () => {
  for (const command of ["git add -A", "git add .", "git add -u", "git commit -am 'msg'", "git commit --all -m x"]) {
    expect(denyCommand(command, "claude")).toBeDefined();
  }
  for (const command of [
    "git add src/a.ts docs/b.md",
    "git add -p src/a.ts",
    "git commit -m 'add -A flag docs' -m 'why'",
    "git commit --amend --no-edit",
  ]) {
    expect(denyCommand(command, "claude")).toBeUndefined();
  }
});

test("subject-only commits are denied before the hooks run; any possible body passes", () => {
  for (const command of [
    "git commit -m 'fix parser'",
    "git commit -qm 'fix parser'",
    "git commit -m'fix parser' src/a.ts",
    "git commit --message 'fix parser'",
    "git commit --message='fix parser'",
    "git -C repo commit --amend -m 'fix parser'",
    'cd repo && git commit -m "fix parser"',
    "git commit -S -m 'fix parser'",
  ]) {
    expect(denyCommand(command, "omp")).toBeDefined();
  }
  for (const command of [
    "git commit -m 'fix parser' -m 'Why: tokens were dropped'",
    "git commit -m 'fix parser\n\nWhy: tokens were dropped'",
    "git commit -m \"$(cat <<'EOF'\nfix parser\n\nWhy: tokens were dropped\nEOF\n)\"",
    "git commit -F - <<'EOF'\nfix parser\n\nWhy\nEOF",
    "git commit -F .git/msg",
    "git commit --no-verify -m 'typo'",
    "git commit -nm 'typo'",
    "git commit -e -m 'fix parser'",
    "git commit -m 'fixup! fix parser'",
    "git commit --fixup HEAD~1",
    "git commit",
    "git log -m 'not a commit'",
    "git commit -s -m 'fix parser'",
    "git commit -sm 'fix parser'",
    "git commit --signoff -m 'fix parser'",
    "git commit --trailer 'Fixes: #1' -m 'fix parser'",
  ]) {
    expect(denyCommand(command, "omp")).toBeUndefined();
  }
});

test("remote pulls require effective fast-forward-only", () => {
  for (const command of [
    "git pull",
    "git pull --rebase",
    "git pull origin main",
    "git -C repo pull",
    "git -c pull.ff=false pull",
  ]) {
    expect(denyCommand(command, "claude")).toBeDefined();
  }
  for (const command of [
    "git pull --ff-only",
    "git pull origin main --ff-only",
    "git -C repo pull --ff-only",
    "git -c pull.ff=only pull --ff-only",
  ]) {
    expect(denyCommand(command, "claude")).toBeUndefined();
  }
  for (const command of [
    "git pull --ff-only --no-ff",
    "git pull --no-ff --ff-only",
    "git pull --ff-only --ff",
    "git -C repo pull --ff=false --ff-only",
  ]) {
    expect(denyCommand(command, "claude")).toBeDefined();
  }
});

test("git global options before the subcommand do not hide it", () => {
  which.mockReturnValue("/available/git");
  for (const command of [
    "git --no-pager add -A",
    "git -P pull",
    "git --git-dir ../x/.git --work-tree . add -A",
    "git -C repo --no-optional-locks commit -am 'fix parser'",
    "git -p commit -m 'fix parser'",
  ]) {
    expect(denyCommand(command, "claude")).toBeDefined();
  }
  // --work-tree takes `pull` as its path here; the subcommand is status.
  for (const command of ["git --no-pager log -p", "git -C repo --git-dir .git status", "git --work-tree pull status"]) {
    expect(denyCommand(command, "claude")).toBeUndefined();
  }
});

test("raw git worktree add is denied for OMP only inside Herdr", () => {
  which.mockReturnValue("/available/herdr");
  const saved = process.env.HERDR_ENV;
  try {
    process.env.HERDR_ENV = "1";
    expect(denyCommand("git worktree add ../repo-pr1 -b feat/x origin/main", "omp")).toContain("herdr worktree create");
    for (const command of ["git worktree list", "git worktree remove ../repo-pr1", "git add src/worktree.ts"]) {
      expect(denyCommand(command, "omp")).toBeUndefined();
    }
    expect(denyCommand("git worktree add ../x", "claude")).toBeUndefined();
    which.mockReturnValue(null);
    expect(denyCommand("git worktree add ../x", "omp")).toBeUndefined();
    which.mockReturnValue("/available/herdr");
    delete process.env.HERDR_ENV;
    expect(denyCommand("git worktree add ../x", "omp")).toBeUndefined();
  } finally {
    if (saved === undefined) delete process.env.HERDR_ENV;
    else process.env.HERDR_ENV = saved;
  }
});

test("in-place shell edits are denied for clients with an edit tool", () => {
  for (const command of [
    "sed -i '' 's/a/b/' f",
    "sed -Ei 's/a/b/' f",
    "gsed --in-place 's/a/b/' f",
    "perl -pi -e 's/a/b/' f",
    "perl -i.bak -pe 1 f",
  ]) {
    expect(denyCommand(command, "omp")).toBeDefined();
    expect(denyCommand(command, "codex")).toBeDefined();
  }
  for (const command of ["sed 's/a/b/' f > g", "printf x | sed 's/-i/x/'", "perl -Ilib script.pl"]) {
    expect(denyCommand(command, "omp")).toBeUndefined();
    expect(denyCommand(command, "codex")).toBeUndefined();
  }
});

test("playwright-cli close-all/kill-all are denied even after a session option; close stays allowed", () => {
  for (const client of ["claude", "codex", "omp", "agy"] as const) {
    for (const command of [
      "playwright-cli close-all",
      "playwright-cli kill-all",
      "playwright-cli -s=checkout close-all",
      "playwright-cli -s checkout kill-all",
      "PLAYWRIGHT_MCP_OUTPUT_DIR=/tmp/x playwright-cli --session=checkout close-all",
      "playwright-cli -s=a close && playwright-cli close-all",
    ]) {
      expect(denyCommand(command, client)).toContain("-s=<name> close");
    }
  }
  for (const command of [
    "playwright-cli -s=checkout close",
    "playwright-cli list",
    "playwright-cli -s=checkout open http://localhost:3000",
    "echo 'playwright-cli close-all'",
  ]) {
    expect(denyCommand(command, "claude")).toBeUndefined();
  }
});

test("playwright-cli page commands need a named session", () => {
  for (const client of ["claude", "codex", "omp", "agy"] as const) {
    for (const command of [
      "playwright-cli open http://localhost:3000",
      "playwright-cli snapshot",
      "playwright-cli click e12",
      "playwright-cli screenshot --filename=.agent-msgs/screenshots/a.png",
      "playwright-cli close",
      "PLAYWRIGHT_MCP_OUTPUT_DIR=/tmp/x playwright-cli video-start a.webm",
      "playwright-cli -s=a open http://localhost:3000 && playwright-cli snapshot",
    ]) {
      expect(denyCommand(command, client)).toContain("-s=<task>");
    }
  }
  for (const command of [
    "playwright-cli -s=checkout open http://localhost:3000",
    "playwright-cli -s checkout snapshot",
    "playwright-cli --session=checkout click e12",
    "PLAYWRIGHT_MCP_OUTPUT_DIR=/tmp/x playwright-cli -s=checkout screenshot --filename=a.png",
    "playwright-cli open --help",
    "playwright-cli --help",
    "playwright-cli --version",
    "playwright-cli list",
    "echo 'playwright-cli open http://localhost:3000'",
  ]) {
    expect(denyCommand(command, "claude")).toBeUndefined();
  }
});

test("Biome is denied a directory or `.`, and allowed explicit files", () => {
  for (const command of [
    "biome format --write .",
    "biome check ./",
    "biome lint scripts/",
    "biome format --write ..",
    "git diff --name-only && biome check --write src/",
  ]) {
    expect(denyCommand(command, "claude")).toContain("Pass the files explicitly");
    expect(denyCommand(command, "omp")).toBeDefined();
  }
  for (const command of [
    "biome format --write scripts/a.ts scripts/b.ts",
    "biome format --no-errors-on-unmatched -- a.ts",
    "biome check ./scripts/a.ts",
    "biome --version",
    "echo 'biome format .'",
  ]) {
    expect(denyCommand(command, "codex")).toBeUndefined();
  }
});

test("Biome checks each target in the command's working directory, including directory links", () => {
  const cwd = mkdtempSync(resolve(tmpdir(), "biome-"));
  try {
    mkdirSync(resolve(cwd, "scripts/src v2.0"), { recursive: true });
    mkdirSync(resolve(cwd, "format"));
    mkdirSync(resolve(cwd, "git"));
    mkdirSync(resolve(cwd, "eslint"));
    mkdirSync(resolve(cwd, "-dir"));
    symlinkSync("scripts", resolve(cwd, "linked.ts"));
    writeFileSync(resolve(cwd, "LICENSE"), "");
    for (const client of ["claude", "codex", "omp", "agy"] as const) {
      for (const command of [
        "biome format --write scripts",
        "biome check --write a.ts linked.ts",
        'biome lint "./scripts/src v2.0"',
        `biome format --write "${cwd}/scripts"`,
        'cd scripts && biome check "src v2.0"',
        'cd scripts; biome check "src v2.0"',
        'cd scripts\nbiome check "src v2.0"',
        "cd missing; biome check scripts",
        "biome format --write -- -dir",
        "biome check --config-path scripts -- scripts",
      ]) {
        expect(denyCommand(command, client, cwd), command).toContain("Pass the files explicitly");
      }
      expect(denyCommand("biome format --config-path scripts -- LICENSE", client, cwd)).toBeUndefined();
      expect(denyCommand("biome check --config-path=scripts/ a.ts", client, cwd)).toBeUndefined();
      expect(denyCommand("biome format --vcs-client-kind git --log-path scripts a.ts", client, cwd)).toBeUndefined();
      expect(denyCommand("biome migrate --write eslint", client, cwd)).toBeUndefined();
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("system package installs are denied like other ad hoc global installs", () => {
  for (const command of ["apt-get install -y rsync", "apt-get -y -q install shellcheck", "apt install jq"]) {
    expect(denyCommand(command, "claude")).toContain("report the missing tool");
  }
  for (const command of ["apt-get update", "apt list --installed", "apt-cache policy rsync"]) {
    expect(denyCommand(command, "claude")).toBeUndefined();
  }
});

test("agents may not launch hunk's watch session", () => {
  expect(denyCommand("hunk diff --watch", "omp")).toBeDefined();
  expect(denyCommand("hunk session list", "omp")).toBeUndefined();
});

test("agents may not clear the user's hunk review comments", () => {
  for (const client of ["claude", "codex", "omp", "agy"] as const) {
    expect(denyCommand("hunk session comment clear", client)).toContain("ask the user");
    expect(denyCommand("cd repo && hunk session comment clear --session s1", client)).toBeDefined();
  }
  for (const command of [
    "hunk session comment list",
    "hunk session comment add --file a.ts --line 3 --body 'done'",
    "hunk session comment apply",
    "hunk session comment clear --help",
    "echo hunk session comment clear",
  ]) {
    expect(denyCommand(command, "claude")).toBeUndefined();
  }
});

test("unattended agent CLIs need an explicit stdin", () => {
  for (const command of [
    'claude -p "summarize"',
    'claude --model m --print "x"',
    'codex exec "fix it"',
    'codex --model m exec "x"',
    'agy -p "x"',
    "claude -p", // would read the prompt from the inherited stdin
    'claude -p "x" > out.txt 2>&1', // output redirections feed nothing
    'claude -p "x" 3</dev/null', // another descriptor is not stdin
    'claude -p "a" </dev/null && claude -p "b"', // each call needs its own
    'true </dev/null; codex exec "x"',
    'claude -p "x" | tee log.txt',
    'claude -p "what does < mean"',
  ]) {
    expect(denyCommand(command, "claude")).toContain("</dev/null");
  }
  for (const command of [
    'claude -p "x" </dev/null',
    'claude -p "x" 0</dev/null > out.txt 2>&1',
    "claude -p < prompt.md",
    "git diff | claude -p review",
    "git diff |\n codex exec -",
    "codex exec - <<EOF\nfix\nEOF",
    'claude -p <<< "hello"',
    "claude",
    "claude --permission-mode plan",
    "codex resume --last",
    "echo 'claude -p x; codex exec y'",
  ]) {
    expect(denyCommand(command, "claude")).toBeUndefined();
  }
  for (const client of ["codex", "omp", "agy"] as const) expect(denyCommand("agy -p x", client)).toBeDefined();
  expect(denyCommand("claude -p x", "copilot")).toBeUndefined();
});

test("gh pr create --dry-run is denied because it can still push", () => {
  expect(denyCommand("gh pr create --draft --dry-run --title t --body-file b.md", "claude")).toContain(
    "pr-template-check",
  );
  expect(denyCommand("gh pr new -d --dry-run", "omp")).toContain("pr-template-check");
  expect(denyCommand("gh release create v1 --dry-run", "claude")).toBeUndefined();
});

test("an agent posts a review as a comment, never as an approval or a change request", () => {
  for (const client of ["claude", "codex", "omp", "agy"] as const) {
    for (const command of [
      "gh pr review 12 --approve",
      "gh pr review --request-changes --body-file review.md",
      "gh pr review 12 --approve --body ok && echo done",
      "gh api repos/o/r/pulls/12/reviews -f event=APPROVE",
      "gh api -X POST repos/o/r/pulls/12/reviews -fevent=REQUEST_CHANGES -f body=x",
      "gh api repos/o/r/pulls/12/reviews --raw-field event=APPROVE",
      "gh api repos/o/r/pulls/12/reviews --field=event=REQUEST_CHANGES",
      "glab mr approve 12",
      "glab mr approve",
    ]) {
      expect(denyCommand(command, client)).toContain("--comment");
    }
  }
  for (const command of [
    "gh pr review 12 --comment --body-file review.md",
    "gh pr create --draft --body-file body.md -a me -r you",
    "gh pr view 12 --json reviewDecision",
    "gh api repos/o/r/pulls/12/reviews -f event=COMMENT -f body=x",
    "gh api repos/o/r/pulls/12/reviews --jq '.[] | select(.state == \"APPROVED\")'",
    "gh api repos/o/r/issues/12/comments -f body=event=APPROVE-looks-fine",
    "echo 'gh pr review --approve'",
    "glab mr note 12 -m approve",
    "glab mr view 12",
    "glab mr approvers 12",
    "glab mr approve --help",
    "glab api projects/g%2Fp/merge_requests/12/notes --input -",
  ]) {
    expect(denyCommand(command, "claude")).toBeUndefined();
  }
});

test("a new OrbStack machine is created isolated from the Mac's files and network", () => {
  for (const client of ["claude", "codex", "omp", "agy"] as const) {
    for (const command of [
      "orb create ubuntu:24.04 dev",
      "orb create --isolated ubuntu:24.04 dev",
      "orb create --isolate-network ubuntu:24.04 dev",
      "orbctl create -c cloud-init/ubuntu.yaml ubuntu dev",
      "cd /tmp && orb create ubuntu dev",
    ]) {
      expect(denyCommand(command, client)).toContain("--isolate-network");
    }
  }
  for (const command of [
    "orb create --isolated --isolate-network ubuntu:24.04 dev",
    "orb create --isolate-network --isolated --forward-ssh-agent -c cloud-init/ubuntu.yaml ubuntu:24.04 dev",
    "orb create --help",
    "orb list",
    "orb -m dev uname -a",
    "orb delete dev",
    "echo orb create ubuntu dev",
  ]) {
    expect(denyCommand(command, "claude")).toBeUndefined();
  }
});

test("a subcommand path is found after the executable's value-taking global options", () => {
  for (const command of [
    "docker context use orbstack",
    "/usr/local/bin/docker context use orbstack",
    "DOCKER_HOST=unix:///tmp/x.sock command docker context use orbstack",
    "docker -D --log-level debug context use orbstack",
    "docker --context orbstack context use default",
    "if docker context ls | grep -q orbstack; then docker context use orbstack; fi",
  ]) {
    expect(denyCommand(command, "claude")).toContain("docker --context <name>");
  }
  for (const command of [
    "docker context ls",
    "docker context use --help",
    "docker context inspect orbstack",
    "docker --context orbstack ps",
    "docker --context use ps",
    "DOCKER_CONTEXT=orbstack docker compose up -d",
    "docker run --rm alpine echo context use",
    "docker run --rm alpine sh -c 'docker context use x'",
    "echo 'docker context use orbstack'",
  ]) {
    expect(denyCommand(command, "claude")).toBeUndefined();
  }
  expect(denyCommand("docker context use orbstack", "copilot")).toBeUndefined();
});

test("setup commands that rewrite user or repository state are denied, their read-only siblings are not", () => {
  for (const [command, hint] of [
    ["orb reset", "orb logs docker"],
    ["yes | /opt/homebrew/bin/orbctl reset", "orb logs docker"],
    ["ctx7 setup --claude", "ctx7 --base-url https://context7.com docs"],
    [
      "CTX7_TELEMETRY_DISABLED=1 ctx7 --base-url https://context7.com login",
      "ctx7 --base-url https://context7.com docs",
    ],
    ["echo start; jbcontext setup-agent claude", "jbcontext search"],
  ]) {
    for (const client of ["claude", "codex", "omp", "agy"] as const) {
      expect(denyCommand(command, client)).toContain(hint);
    }
  }
  for (const command of [
    "orb logs docker",
    "orb reset --help",
    "orb -m devvm git reset --hard HEAD",
    "ctx7 --help",
    "ctx7 login -h",
    "jbcontext setup-agent --help",
    "CTX7_TELEMETRY_DISABLED=1 ctx7 --base-url https://context7.com docs /vercel/next.js login",
    "ctx7 library better-auth setup",
    "jbcontext search setup-agent",
    "jbcontext config get skip-agents-on-upgrade",
  ]) {
    expect(denyCommand(command, "codex")).toBeUndefined();
  }
});

test("fetching a search engine's result page is denied, other pages and search APIs are not", () => {
  for (const command of [
    "curl -sL 'https://www.google.com/search?q=bun test'",
    "curl google.co.jp/search?q=x -o out.html",
    "curl https://www.google.com.br/search?q=x > out.html",
    "HTTPS_PROXY=http://127.0.0.1:1 /usr/bin/curl HTTPS://WWW.GOOGLE.COM/search",
    "wget -qO- https://www.bing.com/search?q=x | head -50",
    "curl 'https://duckduckgo.com/html?kl=jp-jp&q=x'",
    "ax https://lite.duckduckgo.com/lite/?q=x",
    "xh GET search.brave.com/search?q=x",
    "echo start; curl -s https://search.yahoo.co.jp/search?p=x",
  ]) {
    for (const client of ["claude", "codex", "omp", "agy"] as const) {
      expect(denyCommand(command, client)).toContain("web search tool");
    }
  }
  for (const command of [
    "curl -s https://www.google.com/maps/search/tokyo?hl=ja -o m.html",
    "curl -s https://www.google.com/searchconsole/about -o s.html",
    "curl -s 'https://duckduckgo.com/?ia=web' -o d.html",
    "curl -s 'https://github.com/search?q=x' -o g.html",
    "curl -s 'https://www.google.com.evil.example/search?q=x' -o e.html",
    "curl -s 'https://example.com/redirect?u=https://www.google.com/search?q=x' -o e.html",
    "curl -s 'https://api.search.brave.com/res/v1/web/search?q=x' -H 'X-Subscription-Token: t'",
    "curl -s 'https://www.googleapis.com/customsearch/v1?q=x&key=k'",
    "curl -sS -G https://duckduckgo.com/html/ --data-urlencode q=x -o d.html",
    "xh post api.example.com/v1/items q=google.com/search",
    "curl --help",
    "wget -h",
    "echo https://www.google.com/search?q=x",
    "gh issue create --title t --body 'see https://www.google.com/search?q=x'",
  ]) {
    expect(denyCommand(command, "claude")).toBeUndefined();
  }
  // No rule of Copilot's own; its hook also applies Codex's (scripts/deny-command-hook.test.ts).
  expect(denyCommand("curl https://www.google.com/search?q=x", "copilot")).toBeUndefined();
});
