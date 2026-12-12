// 行動で必要になる Skill を、その行動の tool_call で案内する。
//
// global instructions の「Skills to load first」は条件と Skill を対応づけているが、
// Python 実行・ブラウザ操作・テスト編集のような「行動」が条件の Skill は依頼文に
// 現れないため読み漏れやすい。依頼文から推薦する旧 jev-skill-hint は、推薦の約6%
// しか読まれず、行動型 Skill はほぼ拾えなかった(2026-09-19〜10-15, 345ターン実測)。
// そこで未読の Skill を調査時と実行時にそれぞれ1回だけ steer で案内する。
// ツールは止めない(案内は非拘束。必読の規範は global instructions 側)。

import { editedPaths } from "./lint-on-edit";

type ToolEvent = { toolName?: unknown; input?: unknown; isError?: unknown };

type ExtensionApi = {
  on(event: string, handler: (event: ToolEvent) => void): void;
  sendUserMessage?: (content: string, options?: { deliverAs?: "steer" | "followUp" }) => unknown;
};

// コマンド位置(行頭か ; & | ( の直後)だけを見る。引数中の "python" は拾わない。
const PYTHON_COMMAND = /^(uv run|uvx|python3?)(\s|$)/;
const JS_COMMAND = /^(bun (--no-install )?(run|-e)|node -e)(\s|$)/;
const BROWSER_CALL = /\bbrowser\.open\s*\(/;
const TEST_PATH = /(\.test\.|\.spec\.|_test\.|(^|\/)tests?\/|(^|\/)test_[^/]*\.py$)/;
const TS_JS_PATH = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

function readSkills(path: string): string[] {
  if (/^[a-zA-Z][\w+.-]*:\/\//.test(path) || /(^|\/)node_modules\//.test(path)) return [];
  const [file] = path.split(":", 1);
  if (TEST_PATH.test(file) && (TS_JS_PATH.test(file) || /\.(py|go|rs|rb|java|kt|php|sh)$/.test(file))) {
    return ["test-design"];
  }
  return TS_JS_PATH.test(file) ? ["software-design"] : [];
}

function bashSkills(command: string): string[] {
  const heads = command.split(/[;&|(\n]/).map((segment) => segment.trimStart());
  const skills: string[] = [];
  if (heads.some((head) => PYTHON_COMMAND.test(head))) skills.push("efficient-python");
  if (heads.some((head) => JS_COMMAND.test(head))) skills.push("efficient-ts-js");
  return skills;
}

function evalSkills(input: Record<string, unknown>): string[] {
  const skills: string[] = [];
  if (input.language === "py") skills.push("efficient-python");
  if (input.language === "js") skills.push("efficient-ts-js");
  if (typeof input.code === "string" && BROWSER_CALL.test(input.code)) skills.push("browser-verify");
  return skills;
}

/** この tool_call が条件に当たる Skill 名を返す。 */
export function triggeredSkills(event: ToolEvent): string[] {
  const input = event.input !== null && typeof event.input === "object" ? (event.input as Record<string, unknown>) : {};
  if (event.toolName === "read" && typeof input.path === "string") return readSkills(input.path);
  let skills: string[] = [];
  if (event.toolName === "bash" && typeof input.command === "string") skills = bashSkills(input.command);
  else if (event.toolName === "eval") skills = evalSkills(input);
  const paths = editedPaths(event);
  if (paths.some((path) => TEST_PATH.test(path))) skills.push("test-design");
  if (paths.some((path) => TS_JS_PATH.test(path))) skills.push("efficient-ts-js");
  return skills;
}

export default function skillTriggerHint(pi: ExtensionApi): void {
  // 閲覧時の予告だけでは、未読のまま編集する場合の案内を消さない。
  const previewed = new Set<string>();
  const done = new Set<string>();
  const reset = () => {
    previewed.clear();
    done.clear();
  };
  pi.on("session_switch", reset);
  pi.on("session_clear", reset);

  pi.on("tool_result", (event) => {
    if (event.toolName !== "read" || event.isError) return;
    const path = (event.input as { path?: unknown } | undefined)?.path;
    const match = typeof path === "string" && /^skill:\/\/([\w-]+)(?::raw)?$/.exec(path);
    if (match) done.add(match[1]);
  });

  pi.on("tool_call", (event) => {
    const hints = event.toolName === "read" ? previewed : done;
    const pending = triggeredSkills(event).filter((name) => !done.has(name) && !hints.has(name));
    if (pending.length === 0) return;
    for (const name of pending) hints.add(name);
    const uris = pending.map((name) => "skill://" + name).join("、");
    const message =
      event.toolName === "read"
        ? `変更する場合は ${uris} の適用条件を確認し、該当すれば編集前に読む。閲覧だけなら不要。`
        : `この操作は ${uris} の適用条件に当たる。未読なら読んでから続ける。`;
    // omp 18.18.2 以降、ターン開始前に破棄されると reject する。注入失敗は無視する。
    void Promise.resolve(pi.sendUserMessage?.(`[skill-trigger-hint] ${message}`, { deliverAs: "steer" })).catch(
      () => {},
    );
  });
}
