// session_start で ~/dotfiles のエージェント管理ファイルの未コミット差分を検知して通知する。
// 外部ツールの setup / 自動更新（rex, herdr, plannotator, jbcontext setup-agent /
// AutoUpdater 等）が symlink 越しにこれらを書き換える事故（2026-08-26 jbcontext 自動更新、
// 2026-12-07 rex session-start 注入など）を、数日後の謎 diff 調査ではなくセッション
// 開始時の即時警告に変える。Claude/Codex/Antigravity は scripts/jbcontext-clobber-check
// で同じ検査を行う。

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const REPO = join(homedir(), "dotfiles");
const WATCHED = [
  "agents/global-instructions.md",
  "antigravity/plugins/dotfiles/hooks.json",
  "claude/settings.json",
  "codex/hooks.json",
  "copilot/hooks/dotfiles.json",
];

type Ctx = {
  hasUI?: boolean;
  ui?: { notify?: (message: string, level?: string) => void };
};

type ExtensionHandlerApi = {
  on(event: string, handler: (event: unknown, ctx: Ctx | undefined) => void): void;
};

let checked = false;

export default function (pi: ExtensionHandlerApi): void {
  pi.on("session_start", (_event, ctx) => {
    if (checked || !ctx?.hasUI) return;
    checked = true;
    if (!existsSync(join(REPO, ".git"))) return;
    // 絶対パスで呼ぶ: PATH の書き込み可能な場所に置かれた別の git を拾わない（Sonar S4036）。
    // git は macOS・Linux とも OS 付属の /usr/bin/git を使う。
    const result = spawnSync("/usr/bin/git", ["-C", REPO, "status", "--porcelain", "--", ...WATCHED], {
      encoding: "utf8",
      timeout: 5_000,
    });
    if (result.error || result.status !== 0) return;
    const dirty = result.stdout.trim();
    if (!dirty) return;
    ctx.ui?.notify?.(
      `jbcontext-clobber-guard: ~/dotfiles のエージェント管理ファイルに未コミット差分(${dirty.replace(/\n/g, ", ")})。` +
        `意図した編集でなければ外部 CLI（rex / herdr / plannotator / jbcontext 等）による symlink 越しの書き換えを疑い、` +
        `git -C ~/dotfiles diff で内容を確認して正式反映または checkout で復旧する`,
    );
  });
}
