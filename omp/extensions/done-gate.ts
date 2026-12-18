// done-contract の完了ゲートを OMP の session_stop に載せる。
//
// Claude Code と Codex は Stop hook（scripts/done-contract.ts stop）が transcript から
// 契約の持ち主を判定する。OMP の extension はセッションの中で動くので、このセッションが
// bash で `done-contract new|add|verify` を呼んだかどうかを持ち主の印にする。同じ checkout
// を使う別セッションの契約では止めない。再起動や /resume の後は verify を一度呼べば戻る。

import { decideStop, load, toplevel } from "../../scripts/done-contract.ts";
import { type HasUiNotify, safeNotify } from "../lib/ui";

type ToolEvent = { toolName?: unknown; input?: unknown };
type ExtensionContext = HasUiNotify & { cwd?: string; agent?: { kind?: string } };
type StopResult = { decision: "block"; reason: string } | undefined;

type ExtensionApi = {
  on(event: string, handler: (event: ToolEvent, ctx: ExtensionContext) => unknown): void;
};

// コマンド位置（行頭か ; & | ( の直後）の呼び出しだけを見る。status や引数中の文字列は印にしない。
// 正規表現 1 本で書くとパス部分の照合がバックトラックで二乗時間になるので、区切ってから語で見る。
export function owningCall(command: string): boolean {
  return command.split(/[;&|(\n]/).some((part) => {
    const [program, subcommand] = part.trim().split(/\s+/);
    return program?.split("/").pop() === "done-contract" && /^(?:new|add|verify)\b/.test(subcommand ?? "");
  });
}

export default function doneGate(pi: ExtensionApi): void {
  let owner = false;
  const reset = () => {
    owner = false;
  };
  pi.on("session_start", reset);
  pi.on("session_switch", reset);
  pi.on("session_clear", reset);

  pi.on("tool_call", (event, ctx) => {
    // subagent 自身のセッションでは session_stop が発火しないので、印も付けない。
    if (event.toolName !== "bash" || ctx?.agent?.kind === "sub") return;
    const command = (event.input as { command?: unknown } | undefined)?.command;
    if (typeof command === "string" && owningCall(command)) owner = true;
  });

  pi.on("session_stop", (_event, ctx): StopResult => {
    if (!owner) return;
    const root = toplevel(ctx?.cwd || process.cwd());
    const contract = root ? load(root) : undefined;
    if (!root || !contract) return;
    const decision = decideStop(root, contract);
    if (!decision) return;
    if ("block" in decision) return { decision: "block", reason: decision.block };
    safeNotify(ctx, decision.warn);
  });
}
