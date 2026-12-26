import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { refuse } from "./remote-common.mjs";
import { vmSession } from "./vm.mjs";

const execute = promisify(execFile);
const dialog = `on run argv
  set choice to display dialog (item 1 of argv) with title (item 2 of argv) buttons {"Cancel", "Approve"} default button "Cancel" cancel button "Cancel" with icon caution giving up after 90
  if gave up of choice then return "expired"
  return button returned of choice
end run`;

// Never use the client's terminal for approval: it is controlled by the sandbox.
async function confirm(text, options, title = "SRT — GitHub") {
  if (text.length > 4096) refuse("confirmation exceeds 4096 characters; shorten the request");
  if (/[\p{Cf}\u2028\u2029]/u.test(text)) refuse("remove invisible formatting characters from the request");
  const pages = text.match(/[\s\S]{1,700}/gu);
  for (const [i, page] of pages.entries()) {
    const message = `${options.env.GH_REPO ?? "SRT"} (${i + 1}/${pages.length})\n\n${page}`;
    const result = await execute("/usr/bin/osascript", ["-e", dialog, message, title], {
      ...options,
      timeout: 95000,
    }).catch(() => null);
    if (result?.stdout.trim() !== "Approve") refuse("host approval declined or unavailable");
  }
}

async function mutate(options, method, path, payload) {
  const { stdout } = await execute("gh", ["auth", "token", "--hostname", "github.com"], options);
  const response = await fetch(`https://api.github.com/${path}`, {
    method,
    redirect: "error",
    signal: AbortSignal.any([options.signal, AbortSignal.timeout(30000)]),
    headers: {
      authorization: `Bearer ${stdout.trim()}`,
      "content-type": "application/json",
      "user-agent": "srt-gateway",
    },
    body: JSON.stringify(payload),
  }).catch(() => refuse("write result unknown; check GitHub before retrying"));
  if (!response.ok) refuse(`GitHub returned ${response.status}; check remote before retrying`);
  const result = await response.json().catch(() => refuse("write result unknown; check GitHub before retrying"));
  if (method === "PUT" && !result.merged) refuse("pull request not merged");
  return `${result.html_url ?? result.message ?? "OK"}\n`;
}

export function hostCommands(dir, repo, signal) {
  const home = homedir();
  const bin = realpathSync(join(home, ".local/state/nix/profiles/dotfiles/bin"));
  if (!bin.startsWith("/nix/store/")) refuse("Nix profile required");
  const env = {
    PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: home,
    LANG: "en_US.UTF-8",
    GH_REPO: repo,
    GH_HOST: "github.com",
    GH_PROMPT_DISABLED: "1",
    GH_PAGER: "cat",
    GH_NO_UPDATE_NOTIFIER: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: "https",
    GIT_NO_REPLACE_OBJECTS: "1",
  };
  const options = { cwd: dir, env, signal, timeout: 60000, maxBuffer: 8 * 1024 * 1024 };
  return {
    approve: (text) => confirm(text, options),
    approveWeb: (text, requestSignal) => confirm(text, { ...options, signal: requestSignal }, "SRT — Public HTTPS"),
    vm: vmSession(
      process.env.SRT_APP_PORT,
      (text, requestSignal) => confirm(text, { ...options, signal: requestSignal }, "SRT — Docker VM"),
      signal,
    ),
    mutate: (method, path, payload) => mutate(options, method, path, payload),
    async gh(args) {
      try {
        return (await execute(join(bin, "gh"), args, options)).stdout;
      } catch (error) {
        if (args[0] === "pr" && args[1] === "checks" && [1, 8].includes(error.code)) {
          if (error.stdout) return { status: error.code, output: error.stdout };
          refuse("no checks reported or status unavailable; use gh pr view to confirm");
        }
        throw error;
      }
    },
    async git(args, input, binary = false) {
      const command = execute(join(bin, "git"), args, {
        ...options,
        ...(binary ? { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 } : {}),
      });
      // A rejected pack can close the pipe before the last chunk is written.
      command.child.stdin.on("error", (err) => {
        if (err.code !== "EPIPE") command.child.kill();
      });
      command.child.stdin.end(input);
      return (await command).stdout;
    },
  };
}
