export type Snapshot = { time: string; free: number; sizes: Record<string, number | null> };

export function format(bytes: number, signed = false) {
  const prefix = signed && bytes > 0 ? "+" : "";
  const abs = Math.abs(bytes);
  if (abs >= 1e9) return `${prefix}${(bytes / 1e9).toFixed(2)} GB`;
  if (abs >= 1e6) return `${prefix}${(bytes / 1e6).toFixed(2)} MB`;
  return `${prefix}${Math.round(bytes / 1024)} KiB`;
}

// Compare local calendar days even when launchd catches up after sleep or a DST change.
export function day(time: string) {
  const d = new Date(time);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
}

export function weeklyDue(rows: Snapshot[], now: string) {
  const last = rows.findLast((r) => Object.keys(r.sizes).length > 0);
  return !last || day(now) - day(last.time) >= 7;
}

export function baseline(rows: Snapshot[], time: string, days: 7 | 30) {
  const target = day(time) - days;
  let closest: Snapshot | undefined;
  let distance = days === 7 ? 1 : 3;
  for (const row of rows) {
    const gap = Math.abs(day(row.time) - target);
    if (gap > distance || !Object.keys(row.sizes).length) continue;
    closest = row;
    distance = gap;
  }
  return closest;
}

export function growth(now: Snapshot, before: Snapshot) {
  const changes: [string, number][] = [];
  for (const [name, size] of Object.entries(now.sizes)) {
    const old = before.sizes[name];
    if (size != null && old != null && size > old) changes.push([name, size - old]);
  }
  return changes.sort((a, b) => b[1] - a[1]);
}

function level(free: number) {
  if (free < 50e9) return 2;
  return free < 100e9 ? 1 : 0;
}

export function alertMessage(rows: Snapshot[], now: Snapshot) {
  const previous = rows.at(-1);
  const severity = level(now.free);
  const escalated = severity > (previous ? level(previous.free) : 0);
  const lastScan = rows.findLast((row) => Object.keys(row.sizes).length > 0);
  const elapsed = lastScan ? day(now.time) - day(lastScan.time) : 0;
  // A late wake is still this week's run. Don't turn a multi-week gap into a weekly spike.
  const spikes =
    lastScan && elapsed >= 7 && elapsed < 14 ? growth(now, lastScan).filter(([, bytes]) => bytes >= 10e9) : [];
  if (!escalated && !spikes.length) return;
  const title = ["容量増加", "注意", "警告"][severity];
  const details = spikes.slice(0, 3).map(([name, bytes]) => `${name} ${format(bytes, true)}`);
  if (spikes.length > 3) details.push(`ほか${spikes.length - 3}件`);
  if (spikes.length) details.unshift(`前回計測から${elapsed}日間`);
  return [`${title}：空き ${format(now.free)}`, ...details, "mac-clean --history で確認"].join(" / ");
}
