import { execFileSync } from "node:child_process";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";

// Preloaded only in the interactive srt CLI. Its allowPty grants access to every
// /dev/ttys*, but the inherited descriptors need just ioctl on this terminal.
const tty = execFileSync("/usr/bin/tty", { stdio: ["inherit", "pipe", "inherit"], encoding: "utf8" }).trim();
if (!/^\/dev\/ttys[0-9]+$/.test(tty)) throw new Error("expected a macOS terminal");

const wrap = SandboxManager.wrapWithSandbox;
SandboxManager.wrapWithSandbox = async (...args) => {
  const command = await wrap(...args);
  const start = command.indexOf("/usr/bin/sandbox-exec -p '(version 1)\n(deny default ");
  const rule = '(allow file-ioctl (literal "/dev/tty"))';
  const index = command.indexOf(rule);
  if (start < 0 || index < start || index !== command.lastIndexOf(rule)) throw new Error("unexpected srt profile");
  return command.replace(
    rule,
    `${rule}\n(allow file-ioctl (literal "${tty}"))\n(deny file-ioctl (ioctl-command TIOCSTI))`,
  );
};
