// The locked-1Password hint is decided twice: scripts/push-agent-hint (a regex,
// for Claude Code and Codex) and omp/extensions/ssh-agent-hint.ts (a word
// walker, for OMP). Each file's comment asks for changes "in both places", and
// each has its own test table, so the two can drift while both suites stay
// green. This runs one list of commands through both and fails on any
// disagreement; a new command shape belongs here as well as in either table.

import { expect, test } from "bun:test";
import { resolve } from "node:path";
import sshAgentHint from "../omp/extensions/ssh-agent-hint.ts";

const locked = "sign_and_send_pubkey: communication with agent failed";

function hookFires(command: string): boolean {
  const out = Bun.spawnSync([resolve(import.meta.dir, "push-agent-hint")], {
    stdin: Buffer.from(JSON.stringify({ tool_input: { command }, tool_response: locked })),
  }).stdout.toString();
  return out.includes('"decision": "block"');
}

function extensionFires(command: string): boolean {
  let handler: ((event: unknown) => void) | undefined;
  let steers = 0;
  sshAgentHint({
    on: (_name, fn) => {
      handler = fn as (event: unknown) => void;
    },
    sendUserMessage: () => {
      steers++;
    },
  });
  handler?.({ toolName: "bash", input: { command }, content: [{ type: "text", text: locked }], isError: true });
  return steers > 0;
}

test.each<[string, boolean]>([
  ["git push origin main", true],
  ["ssh -T git@github.com", true],
  ["scp a host:b", true],
  ["cd repo && git -C /tmp/r fetch", true],
  ["GIT_TRACE=1 git -c core.sshCommand=ssh push", true],
  ["git --git-dir /repo/.git --work-tree /repo pull --ff-only", true],
  ["git submodule update --init", true],
  ["(git ls-remote origin)", true],
  ["git remote -v", false],
  ["git submodule", false],
  ["git show HEAD:docs/push.md", false],
  ["git log -- scripts/push-agent-hint", false],
  ["printf 'x; git push origin'", false],
  ['git commit -m "fix; git push later"', false],
  ["echo ssh host", false],
])("both implementations agree on %s", (command, fires) => {
  expect({ hook: hookFires(command), extension: extensionFires(command) }).toEqual({ hook: fires, extension: fires });
});
