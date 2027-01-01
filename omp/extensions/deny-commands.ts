import { denyCommand } from "../../scripts/command-policy.ts";
import { shellGuardDenyReason } from "../../scripts/deny-command-hook.ts";
import { missingTemplateHeadings, templateReason } from "../../scripts/pr-template-check.ts";
import { slackNoticeViolation } from "../../scripts/slack-notice.ts";

interface ToolCallEvent {
  toolName: string;
  input?: { command?: unknown };
}

type ToolCallResult = { block: true; reason: string } | undefined;

interface ExtensionApi {
  on(event: "tool_call", handler: (event: ToolCallEvent, ctx?: { cwd?: string }) => Promise<ToolCallResult>): void;
}

export default function denyCommands(pi: ExtensionApi) {
  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "bash") {
      const reason = slackNoticeViolation(event.toolName, event.input);
      return reason ? { block: true, reason } : undefined;
    }
    const command = event.input?.command;
    if (typeof command !== "string") return;
    const base = ctx?.cwd || process.cwd();
    const reason = denyCommand(command, "omp", base) ?? shellGuardDenyReason(command, "omp", base);
    if (reason) return { block: true, reason };
    const missing = missingTemplateHeadings(command, base);
    if (missing.length > 0) return { block: true, reason: templateReason(missing) };
  });
}
