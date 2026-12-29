// subscription pool の残量ガード。
//
// Anthropic 7日枠（モデル別枠 anthropic:7d:fable などを含む）の reserve 到達時の
// Codex 切替は、omp 本体の usage-aware fallback が担う（Claude の
// scopeLimitsForReserve が共通枠と現在モデルの family/tier 枠を見る）。
// devvm の Gateway は API キー扱いで本体の事前切替対象外。Mac の使用率と
// モデル制限を使い、既定の Astra から Opus への切替だけをここで補う。
//
// 1. Codex 週次枠（openai-codex:primary）の残量が20%以下になったら通知する。
//    切替はしない: omp 本体の usage-aware fallback が
//    retry.fallbackChains（openai-codex/* → anthropic）で退避する。
// 2. 各 pool の残量を editor 下の widget に常時表示する。Claude は組織ごとに
//    personal / team の行に分け、その後に Codex 週次枠、Grok 週次クレジット、
//    Google AI（Ultra と agy）の枠を1行ずつ置く。
//    アイコンとサービス名は Starship のプロンプトに揃える。
//    agent.db に agy の枠がなければ既定プロファイルでは Starship とキャッシュを共有する。
//    セッション開始時と5分ごとに更新する。
// 2b. omp 本体に agy の usage provider が無いので、antigravity-cli に登録して補う。
//    取得結果は本体の usage cache / history に入り、widget と `omp usage` に出る。
// 3. Claude 共通週次枠と Codex 週次枠がともに 98% 以上のときだけ、ローカル ollama を probe して
//    応答があればメインを qwen へ退避する。ollama 不在なら何もしない。
//
// 一度通知/退避した後は、その枠が閾値を下回るまで再発火しない。

import { Database } from "bun:sqlite";
import { execFile } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@oh-my-pi/pi-utils";
import { type HasUiNotify, safeNotify } from "../lib/ui.ts";

// getAgentDir() は --profile / OMP_PROFILE / XDG を解決済みの agent dir を返す。
// ~/.omp/agent 固定だと team プロファイルでも既定プロファイルの枠を監視してしまう。
const USAGE_DB = join(getAgentDir(), "agent.db");
const USAGE_RESERVE_PCT = 20;
const CHECK_INTERVAL_MS = 5 * 60 * 1000;
// 両pool枯渇時の最終退避先。ローカルollamaが「起動していてモデルが居る」
// 場合だけ使う(あれば使う)。chainに入れないのは、停止中でもretry budget
// を浪費する上、利用枠なし=常にeligible扱いでreserve帯から降格するため。
// ollama の公式形式 `127.0.0.1:11434` はスキームが無く、そのままでは fetch が Invalid URL を投げて「ollama不在」扱いになる。
// ollama はスキーム無しの値だけ既定ポートを 11434 とする(`http://host` は 80)ので、それに合わせる。
const OLLAMA_HOST = (() => {
  const host = process.env.OLLAMA_HOST || "http://127.0.0.1:11434";
  if (host.includes("://")) return host;
  try {
    const url = new URL(`http://${host}`);
    url.port ||= "11434";
    return url.origin;
  } catch {
    return `http://${host}`; // 不正値は従来どおり probe 側の失敗として扱う
  }
})();
const LOCAL_RESCUE_MODEL = "ollama/qwen3.6:35b-mlx";
const DEPLETED_PCT = 98;

type Model = { provider?: string; id?: string };

type Ctx = HasUiNotify & {
  agent?: { kind: string };
  ui?: {
    setWidget?: (key: string, content?: string[], opts?: { placement?: "aboveEditor" | "belowEditor" }) => void;
  };
  models?: {
    current(): Model | undefined;
    resolve(spec: string): Model | undefined | Promise<Model | undefined>;
  };
  setInterval?: (fn: () => void, ms: number) => unknown;
};

// agy の非公開 quota API。daily でないホストは全枠を「残り100%」と返し、User-Agent が
// hub 形式でないと Gemini 枠が返らない（2026-12-09 に実アカウントで確認）。
const AGY_PROVIDER = "antigravity-cli";
const AGY_QUOTA_URL = "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary";
const AGY_USER_AGENT = "antigravity/hub/2.24.0 darwin/arm64";
const AGY_WINDOW_MS: Record<string, number> = { weekly: 7 * 24 * 60 * 60 * 1000, "5h": 5 * 60 * 60 * 1000 };

type AgyBucket = {
  bucketId?: string;
  displayName?: string;
  window?: string;
  resetTime?: string;
  remainingFraction?: number;
};
type AgySummary = { groups?: ({ displayName?: string; buckets?: (AgyBucket | null)[] } | null)[] };

/** @oh-my-pi/pi-ai の UsageLimit のうち、ここで埋める部分。 */
type UsageLimit = {
  id: string;
  label: string;
  scope: { provider: string; windowId: string };
  window: { id: string; label: string; durationMs?: number; resetsAt?: number };
  amount: { used: number; usedFraction: number; unit: "percent" };
};
type UsageFetchParams = {
  credential: { type: string; accessToken?: string; email?: string };
  signal?: AbortSignal;
};
type UsageProvider = {
  id: string;
  cacheVersion: number;
  fetchUsage(
    params: UsageFetchParams,
    ctx: { fetch: typeof fetch },
  ): Promise<{ provider: string; fetchedAt: number; limits: UsageLimit[]; metadata?: { email: string } } | null>;
};

type ExtensionHandlerApi = {
  setLabel?(label: string): void;
  on(event: string, handler: (event: unknown, ctx: Ctx | undefined) => void | Promise<void>): void;
  setModel(model: Model): Promise<boolean>;
  registerProvider?(name: string, config: { usage: UsageProvider }): void;
};

function agyWindow(bucket: AgyBucket & { bucketId: string }): UsageLimit["window"] {
  const id = bucket.window ?? bucket.bucketId;
  const durationMs = AGY_WINDOW_MS[id];
  const resetsAt = Date.parse(bucket.resetTime ?? "");
  return {
    id,
    label: id,
    ...(durationMs ? { durationMs } : {}),
    ...(Number.isFinite(resetsAt) ? { resetsAt } : {}),
  };
}

/** 形の崩れた枠は undefined。proto3 の JSON は 0 を省くので、remainingFraction の無い枠は使い切り。 */
function agyRemaining(bucket: AgyBucket | null): number | undefined {
  const remaining: unknown = bucket?.remainingFraction ?? 0;
  return typeof remaining === "number" && Number.isFinite(remaining) ? remaining : undefined;
}

function agyLimit(groupName: string | undefined, bucket: AgyBucket | null): UsageLimit[] {
  const bucketId = bucket?.bucketId;
  const remaining = agyRemaining(bucket);
  if (!bucket || typeof bucketId !== "string" || remaining === undefined) return [];
  const used = Math.min(1, Math.max(0, 1 - remaining));
  return [
    {
      // 本体は id をそのまま usage_history.limit_id に書く。他 provider と同じく provider 名を前置する。
      id: `${AGY_PROVIDER}:${bucketId}`,
      // displayName は「Weekly Limit Remaining」で、使用率の表示と逆の意味に読めるので使わない。
      label: [groupName, bucket.window ?? bucketId].filter(Boolean).join(" "),
      scope: { provider: AGY_PROVIDER, windowId: bucketId },
      window: agyWindow({ ...bucket, bucketId }),
      amount: { used: used * 100, usedFraction: used, unit: "percent" },
    },
  ];
}

const agyUsageProvider: UsageProvider = {
  id: AGY_PROVIDER,
  // 報告の形を変えたら上げる。本体は agent.db の cache をこの値ごとに分けて持つ。
  cacheVersion: 2,
  async fetchUsage(params, { fetch }) {
    const token = params.credential.type === "oauth" ? params.credential.accessToken : undefined;
    if (!token) return null;
    const res = await fetch(AGY_QUOTA_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "User-Agent": AGY_USER_AGENT },
      body: "{}",
      signal: params.signal,
    });
    // 失敗を空の枠で埋めると「使用 0%」の誤表示になるので、報告自体を出さない。
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as AgySummary | null;
    const groups = Array.isArray(body?.groups) ? body.groups : [];
    const limits = groups.flatMap((group) =>
      (Array.isArray(group?.buckets) ? group.buckets : []).flatMap((b) => agyLimit(group?.displayName, b)),
    );
    if (limits.length === 0) return null;
    const email = params.credential.email;
    return { provider: AGY_PROVIDER, fetchedAt: Date.now(), limits, ...(email ? { metadata: { email } } : {}) };
  },
};

type UsageRow = {
  provider: string;
  accountKey: string;
  /** Anthropic の組織種別。ログアウト済みの組織は gone、他 provider は null。 */
  kind: "personal" | "team" | "gone" | "gateway" | null;
  limitId: string;
  pct: number;
  resetsAt: number | null;
};

/** account・limit 毎の最新行一覧（期限切れ除外）。
 *  Anthropic は使用量 0 の枠を utilization 0 / resets_at null で返すので、
 *  NULL を期限切れ扱いにすると枠リセット直後に Claude 表示が丸ごと消える。 */
function latestUsageRows(): UsageRow[] | undefined {
  try {
    const db = new Database(USAGE_DB, { readonly: true });
    try {
      return db
        .query(
          `SELECT lower(u.provider) AS provider,
					        coalesce(u.account_key, '') AS accountKey,
					        CASE WHEN lower(u.provider) <> 'anthropic' THEN NULL ELSE coalesce((
					          -- ponytail: 個人組織は Anthropic 既定名 "<email>'s Organization" で判定。
					          -- 個人組織を改名したら OMP 認証情報に組織種別が載るまで team と誤判定する。
					          SELECT CASE WHEN json_extract(c.data, '$.orgName') LIKE '%''s Organization'
					                      THEN 'personal' ELSE 'team' END
					          FROM auth_credentials c
					          WHERE c.provider = 'anthropic'
					            AND json_extract(c.data, '$.orgId')
					                = substr(u.account_key, instr(u.account_key, '|org:') + 5)
					          LIMIT 1), 'gone') END AS kind,
					        u.limit_id AS limitId,
					        u.used_fraction * 100 AS pct,
					        u.resets_at AS resetsAt
					 FROM usage_history u
					 -- 枠ごとの最新時刻は1回の走査で求める。行ごとの相関サブクエリは lower() で
					 -- 索引が効かず、履歴の行数に比例して遅くなる（1.2万行で約0.3秒）。
					 JOIN (SELECT lower(provider) AS p, coalesce(account_key, '') AS a,
					              lower(limit_id) AS l, MAX(recorded_at) AS r
					       FROM usage_history GROUP BY p, a, l) m
					   ON lower(u.provider) = m.p AND coalesce(u.account_key, '') = m.a
					  AND lower(u.limit_id) = m.l AND u.recorded_at = m.r
					 WHERE (u.resets_at IS NULL OR u.resets_at > ?1)
					   AND (lower(u.provider) <> 'antigravity-cli' OR u.resets_at IS NOT NULL
					        OR u.recorded_at > ?1 - 3600000)
					   AND (?2 = 0 OR lower(u.provider) <> 'xai-oauth' OR EXISTS (
					     SELECT 1 FROM auth_credentials WHERE provider = 'xai-oauth' AND disabled_cause IS NULL))
					 ORDER BY u.limit_id`,
        )
        .all(Date.now(), Number(existsSync(`${process.env.HOME}/.local/state/devvm/applied`))) as UsageRow[];
    } finally {
      db.close();
    }
  } catch {
    // 読み取り失敗を空の履歴と区別し、通知・退避の抑止を解除しない。
    return undefined;
  }
}

/** 指定した枠の使用率（丸め前の%）。アカウント毎に最大を取り、
 *  アカウント間では最小（omp 本体が選べる最も余裕のあるアカウント）を返す。
 *  合う枠が無ければ（記録が無い・期限切れ）、使っていない枠として 0。 */
function latestUsedPct(rows: UsageRow[], provider: string, limitId: string): number {
  const perAccount = new Map<string, number>();
  for (const row of rows) {
    if (
      // ログアウト済みの組織は omp が選べず、ウィジェットも隠す。低い値が実際の枯渇を隠さないよう除外する。
      row.kind === "gone" ||
      row.provider !== provider ||
      // NULL reset = unused pool (see latestUsageRows), still a valid account.
      (row.resetsAt !== null && row.resetsAt <= Date.now()) ||
      row.limitId.toLowerCase() !== limitId
    ) {
      continue;
    }
    perAccount.set(row.accountKey, Math.max(perAccount.get(row.accountKey) ?? 0, row.pct));
  }
  return perAccount.size === 0 ? 0 : Math.min(...perAccount.values());
}

function formatReset(resetsAt: number | null): string {
  if (resetsAt === null) return "-";
  const mins = Math.max(0, Math.round((resetsAt - Date.now()) / 60000));
  if (mins < 120) return `${mins}m`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

function coloredPct(used: number): string {
  const left = 100 - Math.round(used);
  if (left <= USAGE_RESERVE_PCT) return `\x1b[31m${left}%\x1b[39m`;
  if (left <= 50) return `\x1b[33m${left}%\x1b[39m`;
  return `${left}%`;
}

/** 同じ枠に複数組織があれば最も逼迫している値を `12%(3h)` の形で出す。 */
function tightest(hits: UsageRow[]): string {
  const row = hits.reduce((a, b) => (b.pct > a.pct ? b : a), hits[0]);
  return `${coloredPct(row.pct)}\x1b[2m(${formatReset(row.resetsAt)})\x1b[22m`;
}

// プロンプトと同じ略号: F=モデル別7d(fable) A=全モデル7d S=5h。
const CLAUDE_LIMITS: [string, string][] = [
  ["anthropic:7d:fable", "F"],
  ["anthropic:7d", "A"],
  ["anthropic:5h", "S"],
];

// agy の略号: G=Gemini 枠、C=Claude・GPT 枠、W=週次、5=5時間。
const AGY_LIMITS: [string, string][] = [
  ["antigravity-cli:gemini-weekly", "GW"],
  ["antigravity-cli:gemini-5h", "G5"],
  ["antigravity-cli:3p-weekly", "CW"],
  ["antigravity-cli:3p-5h", "C5"],
];

// .zshrc と同じく、Nerd Font のロゴが表示できない端末では標準文字を使う。
// Herdr でロゴが2セルに広がっても名前と重ならないように空白を取る。
const ICONS =
  process.platform === "linux" ||
  process.env.TERM_PROGRAM === "Apple_Terminal" ||
  (process.env.AGY_REQUIRE_AUTHENTICATED_UI_BOOTSTRAP === "1" && !process.env.TERM_PROGRAM)
    ? { claude: "✳", codex: ">_", agy: "✦" }
    : { claude: "\uec82", codex: "\uec81 ", agy: "\uf1a0" };

function limitParts(rows: UsageRow[], limits: [string, string][]): string[] {
  return limits.flatMap(([limitId, key]) => {
    const hits = rows.filter((r) => r.limitId.toLowerCase() === limitId);
    return hits.length > 0 ? [`${key}:${tightest(hits)}`] : [];
  });
}

function claudeLine(rows: UsageRow[], kind: "personal" | "team"): string | null {
  const parts = limitParts(
    rows.filter((r) => r.kind === kind),
    CLAUDE_LIMITS,
  );
  const org = kind === "personal" ? "P" : "T";
  return parts.length > 0 ? `\x1b[38;5;208m${ICONS.claude}  Claude ${org}\x1b[39m   left: ${parts.join(" ")}` : null;
}

function agyCacheHome(rows: UsageRow[]): string | undefined {
  const home = process.env.HOME;
  if (!home || getAgentDir() !== join(home, ".omp/agent")) return;
  for (const row of rows) {
    const limitId = row.limitId.toLowerCase();
    if (AGY_LIMITS.some(([id]) => id === limitId)) return;
  }
  return home;
}

function parseAgyRow(line: string, now: number): UsageRow | undefined {
  const match = /^(\w+)\s+(\d{1,3})\s+(\d{1,10})$/.exec(line);
  if (!match) return;
  const limitId = AGY_LIMITS.find(([, key]) => key === match[1])?.[0];
  const pct = Number(match[2]);
  const reset = Number(match[3]) * 1000;
  if (!limitId || pct > 100 || (reset ? reset <= now : pct !== 0)) return;
  return { provider: AGY_PROVIDER, accountKey: "agy", kind: null, limitId, pct, resetsAt: reset || null };
}

function cachedAgy(home: string): UsageRow[] {
  const path = join(home, ".cache/agent-quota/agy");
  const now = Date.now();
  try {
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (!file?.isFile() || file.size > 1024 || Math.floor(file.mtimeMs) > now || now - file.mtimeMs >= 600_000)
      return [];
    const rows: UsageRow[] = [];
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const row = parseAgyRow(line, now);
      if (row) rows.push(row);
    }
    return rows;
  } catch {
    // キャッシュが読めなくても他の枠は表示する。
    return [];
  }
}

function refreshAgy(home: string, redraw: () => void): void {
  const zsh = join(home, ".local/state/nix/profiles/dotfiles/bin/zsh");
  const reader = join(home, "dotfiles/scripts/prompt-quota.zsh");
  if (!existsSync(join(home, ".local/bin/agy")) || !existsSync(reader) || !existsSync(zsh)) return;
  // シェルと同じロックと5分の取得間隔を使い、入力欄は取得完了を待たずに表示する。
  execFile(zsh, ["-f", reader, "agy"], { cwd: home, timeout: 20_000 }, (error: Error | null) => {
    if (!error) redraw();
  });
}

function googleLine(rows: UsageRow[]): string | null {
  const parts = limitParts(rows, AGY_LIMITS);
  const ultra = rows.filter((row) => row.provider === "google-ai-ultra");
  if (ultra.length) parts.unshift(`Ultra:${tightest(ultra)}`);
  return parts.length > 0 ? `\x1b[34m${ICONS.agy}  Google AI\x1b[39m  left: ${parts.join(" ")}` : null;
}

/** 1アカウント1行の残量。表示対象の枠が無ければ空配列。
 *  その端末の OMP にログインしていない組織の行は出さない。 */
function buildUsageLines(rows: UsageRow[]): string[] {
  const lines = [claudeLine(rows, "personal"), claudeLine(rows, "team")];
  const shared = limitParts(
    rows.filter((r) => r.kind === "gateway"),
    CLAUDE_LIMITS,
  );
  if (shared.length) lines.push(`\x1b[38;5;208m${ICONS.claude}  Claude Mac\x1b[39m left: ${shared.join(" ")}`);
  // Codex の spark:* は補助枠で常時ほぼ0%のうえ意味が不明瞭なのでノイズとして省く。
  // guard の判定も primary（週次）だけを使っている。Grok は Build/API 別枠も
  // あるが、Sheprd の Weekly と同じ全体クレジット枠だけを出す。
  for (const [limitId, label] of [
    ["openai-codex:primary", `\x1b[36m${ICONS.codex} Codex    \x1b[39m`],
    ["xai-oauth:credits:1w", "\x1b[35m𝕏  Grok     \x1b[39m"],
  ]) {
    const hits = rows.filter((r) => r.limitId.toLowerCase() === limitId);
    if (hits.length > 0) lines.push(`${label}  left: ${tightest(hits)}`);
  }
  lines.push(googleLine(rows));
  return lines.filter((line): line is string => line !== null);
}

const WIDGET_KEY = "usage-summary";

function usageWidget(gateway: string | undefined) {
  let widgetRevision = 0;
  return (ctx: Ctx, rows: UsageRow[] | undefined) => {
    if (!ctx.hasUI || !ctx.ui?.setWidget) return;
    const revision = ++widgetRevision;
    const local = withGrok(rows ?? []);
    const meters = gateway ? gatewayRows(gateway, local) : local;
    // 使用率が NULL の枠を残り100%と表示しない。
    const display = meters.filter(({ pct }) => Number.isFinite(pct) && pct >= 0 && pct <= 100);
    const home = rows && agyCacheHome(display);
    drawWidget(ctx, display, home);
    if (home) {
      refreshAgy(home, () => {
        if (revision === widgetRevision) drawWidget(ctx, display, home);
      });
    }
  };
}

function drawWidget(ctx: Ctx, display: UsageRow[], home?: string): void {
  try {
    const lines = buildUsageLines(home ? display.concat(cachedAgy(home)) : display);
    ctx.ui?.setWidget?.(WIDGET_KEY, lines.length > 0 ? lines : undefined, { placement: "belowEditor" });
  } catch {
    // widget 描画の失敗は guard 本体の判定に影響させない。
  }
}

/** ollama が応答し、spec のモデルが pull 済みなら true。 */
async function ollamaHasModel(spec: string): Promise<boolean> {
  const wantedId = spec.split("/", 2)[1];
  try {
    const res = await fetch(`${OLLAMA_HOST}/api/tags`, { signal: AbortSignal.timeout(1000) });
    if (!res.ok) return false;
    const tags = (await res.json()) as { models?: { name?: string }[] };
    return tags.models?.some((m) => m.name === wantedId) ?? false;
  } catch {
    // ollama不在は正常系: 何もせず従来どおり枠リセットを待つ。
    return false;
  }
}

/** 使用率が閾値以上になったら一度だけ発火し、閾値を下回ると再び発火できるようになる。 */
class ThresholdLatch {
  private fired = false;

  constructor(private readonly threshold: number) {}

  /** 閾値以上でまだ発火していなければ true。閾値未満なら再武装して false。 */
  armed(pct: number): boolean {
    if (pct < this.threshold) this.fired = false;
    return pct >= this.threshold && !this.fired;
  }

  fire(): void {
    this.fired = true;
  }
}

type GatewayReport = { provider: string; fetchedAt: number; limits: UsageLimit[] };

function gatewaySnapshot(): string | undefined {
  const file = join(getAgentDir(), "models.yml");
  if (!lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) return;
  const target = readlinkSync(file);
  if (target.endsWith("/devvm-omp/models.yml")) return join(dirname(target), "usage.json");
}

function validMeter(limit: UsageLimit, now: number): boolean {
  const used = limit.amount.usedFraction;
  const reset = limit.window.resetsAt;
  if (!Number.isFinite(used) || used < 0 || used > 1) return false;
  return reset == null ? used === 0 : Number.isFinite(reset) && reset > now;
}

function gatewayReports(path: string): GatewayReport[] {
  try {
    const now = Date.now();
    const reports: GatewayReport[] = JSON.parse(readFileSync(path, "utf8"));
    return reports.filter(
      (r) =>
        Number.isFinite(r.fetchedAt) &&
        r.fetchedAt <= now &&
        now - r.fetchedAt < CHECK_INTERVAL_MS &&
        r.limits.every((limit) => validMeter(limit, now)),
    );
  } catch {
    // A tunnel can disappear between inputs. Missing usage never means a full pool.
    return [];
  }
}

// A VM with its own Claude/Codex login receives only the Mac's Grok meter.
function withGrok(rows: UsageRow[]): UsageRow[] {
  const file = join(getAgentDir(), "devvm-grok.json");
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile() || rows.some((row) => row.provider === "xai-oauth"))
    return rows;
  const report = gatewayReports(file).find((r) => r.provider === "xai-oauth");
  const limit = report?.limits.find((item) => item.id === "xai-oauth:credits:1w");
  if (limit) {
    rows.push({
      provider: "xai-oauth",
      kind: "gateway",
      accountKey: "gateway",
      limitId: limit.id,
      pct: limit.amount.usedFraction * 100,
      resetsAt: limit.window.resetsAt ?? null,
    });
  }
  return rows;
}

function gatewayLoad(reports: GatewayReport[], provider: string, required: string): number | undefined {
  const limits = reports.find((report) => report.provider === provider)?.limits;
  if (!limits?.some((limit) => limit.id === required)) return;
  return Math.max(
    ...limits.filter((limit) => limit.id !== "anthropic:7d:fable").map((limit) => limit.amount.usedFraction),
  );
}

function shouldSwitchToOpus(reports: GatewayReport[]) {
  const codex = gatewayLoad(reports, "openai-codex", "openai-codex:primary");
  const claude = gatewayLoad(reports, "anthropic", "anthropic:7d");
  const threshold = 1 - USAGE_RESERVE_PCT / 100;
  return codex !== undefined && claude !== undefined && codex >= threshold && claude < threshold;
}

function registerGateway(pi: ExtensionHandlerApi, path: string) {
  for (const id of ["openai-codex", "anthropic"]) {
    pi.registerProvider?.(id, {
      usage: {
        id,
        cacheVersion: 302,
        async fetchUsage() {
          return gatewayReports(path).find((r) => r.provider === id) ?? null;
        },
      },
    });
  }
  const pinned = process.argv.some((arg, i, args) => {
    const spec = arg === "--model" ? args[i + 1] : arg.match(/^--model=(.+)$/)?.[1];
    return spec && spec !== "@default";
  });
  if (pinned) return;
  pi.on("before_agent_start", async (_event, ctx) => {
    if (!ctx?.models || ctx.agent?.kind === "sub") return;
    const current = ctx.models.current();
    if (current && `${current.provider}/${current.id}` === "openai-codex/gpt-6.3-astra") {
      await switchIfNeeded(ctx);
    }
  });

  async function switchIfNeeded(ctx: Ctx) {
    if (!shouldSwitchToOpus(gatewayReports(path))) return;
    const target = await ctx.models?.resolve("anthropic/claude-opus-5-6");
    if (target && (await pi.setModel(target))) safeNotify(ctx, "devvm: Codex の残量が少ないため Opus に切り替えました");
  }
}

function gatewayRows(path: string, rows: UsageRow[]): UsageRow[] {
  const local = rows.filter((r) => r.provider !== "openai-codex" && r.provider !== "anthropic");
  for (const { provider, limits } of gatewayReports(path)) {
    for (const limit of limits) {
      local.push({
        provider,
        kind: "gateway",
        accountKey: "gateway",
        limitId: limit.id,
        pct: limit.amount.usedFraction * 100,
        resetsAt: limit.window.resetsAt ?? null,
      });
    }
  }
  return local;
}

export default function (pi: ExtensionHandlerApi): void {
  pi.setLabel?.("Usage Guard");
  pi.registerProvider?.(AGY_PROVIDER, { usage: agyUsageProvider });
  const gateway = gatewaySnapshot();
  if (gateway) registerGateway(pi, gateway);

  let inflight = false;
  const codexReserve = new ThresholdLatch(100 - USAGE_RESERVE_PCT);
  const bothDepleted = new ThresholdLatch(DEPLETED_PCT);

  function checkCodex(ctx: Ctx, codexPct: number): void {
    if (!codexReserve.armed(codexPct)) return;
    codexReserve.fire();
    const pct = Math.round(codexPct);
    safeNotify(
      ctx,
      `usage-guard: Codex 週次枠 ${pct}% 使用（残り${100 - pct}% ≤ ${USAGE_RESERVE_PCT}%）。退避は retry.fallbackChains が処理`,
    );
  }

  /** 両pool枯渇時のみ、ローカルollamaが応答しモデルが存在すれば切り替える。 */
  async function checkLocalRescue(ctx: Ctx, anthropicPct: number, codexPct: number): Promise<void> {
    if (!bothDepleted.armed(Math.min(anthropicPct, codexPct))) return;
    if (ctx.models?.current()?.provider === "ollama") return;
    if (!(await ollamaHasModel(LOCAL_RESCUE_MODEL))) return;

    const target = await ctx.models?.resolve(LOCAL_RESCUE_MODEL);
    if (target && (await pi.setModel(target))) {
      bothDepleted.fire();
      safeNotify(
        ctx,
        `usage-guard: 両pool枯渇（Anthropic ${Math.round(anthropicPct)}% / Codex ${Math.round(codexPct)}%）→ ローカル ${LOCAL_RESCUE_MODEL} へ退避。戻すには /model`,
      );
    }
  }

  const updateWidget = usageWidget(gateway);

  async function check(ctx: Ctx | undefined): Promise<void> {
    if (!ctx || (!ctx.hasUI && !ctx.models)) return;
    const rows = latestUsageRows();
    updateWidget(ctx, rows);
    if (gateway || !rows || inflight || !ctx.models) return;
    inflight = true;
    try {
      const codexPct = latestUsedPct(rows, "openai-codex", "openai-codex:primary");
      checkCodex(ctx, codexPct);
      await checkLocalRescue(ctx, latestUsedPct(rows, "anthropic", "anthropic:7d"), codexPct);
    } finally {
      inflight = false;
    }
  }

  pi.on("session_start", async (_event, ctx) => {
    await check(ctx);
    ctx?.setInterval?.(() => void check(ctx), CHECK_INTERVAL_MS);
  });

  // 19.4.10 から widget は会話単位。/new や /resume で会話が替わると消えるので、
  // 切替後の ctx で登録し直す。
  pi.on("session_switch", (_event, ctx) => void check(ctx));
}
