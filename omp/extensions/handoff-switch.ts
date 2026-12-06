// 引き継ぎメモ保存後のセッション切替を自動化する。
// エージェントは handoff_switch ツールにメモのパスを渡す → 現在の応答が終わった時点で
// 拡張が /handoff-switch <path> を入力欄に入れて送信する → command context の
// newSession() で空セッションに切り替え、メモを読む prompt を投入する。
// tool/event context には newSession がなく、pi.sendUserMessage は
// expandPromptTemplates:false で prompt() を通るので extension command を実行しない。
// omp 19.1 までは ctx.ui.custom の TUI 実体から injectDebugInput("\r") で Enter を注入していたが、
// 19.2 で入力を注入する公開 API がなくなった。19.3 の TUI は process.stdin の data イベントで
// キー入力を読むので、同じ経路に Enter を流す。TUI が読み方を変えれば何も起きず、
// コマンドが入力欄に残るので、利用者の Enter で切り替わる(19.2 以前の半自動と同じ)。
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { homedir } from "node:os";
import { resolve } from "node:path";

// The read/write tools expand a leading ~, so agents pass memo paths that way.
const memoPath = (cwd: string, path: string) => resolve(cwd, path.replace(/^~(?=\/|$)/, homedir()));

const COMMAND = "handoff-switch";

export default function handoffSwitch(pi: ExtensionAPI): void {
  let pending: string | undefined;

  pi.registerTool({
    name: "handoff_switch",
    label: "Handoff Switch",
    description:
      "引き継ぎメモを保存し終えたら、そのパスを渡して呼ぶ。現在の応答が完了すると切替コマンドが自動で送信され、新しいセッションへ切り替わって、新セッションがメモを読んで作業を続ける。メモには「承認済みでそのまま続ける次の一手」と「本人の確認・判断待ち」を分けて書くこと(新セッションは前者だけを進める)。未完の todo はメモに書いたうえで todo リストから外して(外せなければ完了にして)から呼ぶこと。未完 todo が残っていると停止時の todo リマインダーで作業が再開され、切替が着地しない。呼んだ後は完了報告を短く書いて応答を終えること。",
    parameters: pi.zod.object({
      path: pi.zod.string().min(1).describe("保存済みの引き継ぎメモのパス"),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      if (!ctx.hasUI) {
        return { content: [{ type: "text", text: "有人 TUI セッションではないので切り替えない" }], isError: true };
      }
      const path = memoPath(ctx.cwd, params.path);
      if (!(await Bun.file(path).exists())) {
        return { content: [{ type: "text", text: `引き継ぎメモが見つからない: ${path}` }], isError: true };
      }
      pending = path;
      return {
        content: [
          {
            type: "text",
            text: `この応答の完了後に切替コマンドを送信して新セッションへ切り替え、${path} を読み込ませる`,
          },
        ],
        details: { path },
      };
    },
  });

  pi.on("agent_end", (_event, ctx) => {
    if (!pending || !ctx.hasUI) return;
    const path = pending;
    pending = undefined;
    // agent_end 時点ではまだ streaming 扱いのことがあるので idle になってから入れる。
    const poll = ctx.setInterval(() => {
      if (!ctx.isIdle()) return;
      ctx.clearTimer(poll);
      ctx.ui.setEditorText(`/${COMMAND} ${path}`);
      ctx.ui.notify("handoff-switch: 新しいセッションへ切り替える(入力欄に残ったら Enter)", "info");
      process.stdin.emit("data", Buffer.from("\r"));
    }, 100);
  });

  pi.registerCommand(COMMAND, {
    description: "空セッションへ切り替え、引き継ぎメモを読み込ませる: /handoff-switch <path>",
    handler: async (args, ctx) => {
      const path = memoPath(ctx.cwd, args.trim());
      if (!args.trim() || !(await Bun.file(path).exists())) {
        ctx.ui.notify(`handoff-switch: 引き継ぎメモが見つからない: ${path}`, "error");
        return;
      }
      await ctx.waitForIdle();
      // newSession() は今の live model を引き継ぐ。リトライのフォールバックで乗り換えた
      // モデル(role "fallback")のままだと、後続セッションが既定外のモデルで連鎖する
      // (2026-11 に DNS 障害由来の sol が 5 日間続いた)。利用者が選んだモデルは残す。
      const lastModel = ctx.sessionManager.getBranch().findLast((entry) => entry.type === "model_change");
      const fromFallback = lastModel?.type === "model_change" && lastModel.role === "fallback";
      const { cancelled } = await ctx.newSession();
      if (cancelled) {
        ctx.ui.notify("handoff-switch: 新セッションへの切り替えが取り消された", "warning");
        return;
      }
      const defaultModel = fromFallback ? ctx.models.resolve("@default") : undefined;
      if (defaultModel) {
        await pi.setModel(defaultModel);
        ctx.ui.notify(
          `handoff-switch: フォールバック中のモデルを既定の ${defaultModel.provider}/${defaultModel.id} に戻した`,
          "info",
        );
      }
      // 以前は「指示を待つ」固定で、メモに次の一手があっても毎回止まっていた。
      // 承認範囲はメモ側が区別する (handoff_switch の description)。
      // omp v18.18.2 以降、ターン開始前に破棄されると reject する。
      // 誰も受けないと、新セッションがメモを読まないまま利用者にも伝わらない。
      try {
        await pi.sendUserMessage(
          `引き継ぎメモ ${path} を読み、未完タスク・決定事項・次の一手を短く要約してから作業を続けること。` +
            `メモで承認済み・続行可能とされた次の一手と、そこから明らかに続く確認はそのまま進める。` +
            `本人の確認・判断待ちと書かれた項目、メモで承認されていない外部への書き込み・破壊的操作・範囲の拡大に当たったら、そこで止めて報告すること。` +
            `続けられる一手がなければ、要約して指示を待つ。`,
        );
      } catch (error) {
        ctx.ui.notify(`handoff-switch: メモの投入に失敗した (${path}): ${String(error)}`, "error");
      }
    },
  });
}
