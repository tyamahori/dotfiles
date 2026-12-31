import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("knowledge lists and returns only complete, current public summaries by exact topic", () => {
  const home = mkdtempSync(join(tmpdir(), "knowledge-"));
  const dir = join(home, "dotfiles/.agent-msgs/knowledge");
  const lookup = (...args: string[]) =>
    Bun.spawnSync([join(import.meta.dir, "knowledge"), ...args], { env: { HOME: home, PATH: process.env.PATH } });
  try {
    expect(lookup().exitCode).not.toBe(0);
    mkdirSync(dir, { recursive: true });
    const summary = {
      scope: "manual review",
      decision: "direct CLI",
      reason: "wrapper failed",
      source: "offline comparison",
      last_verified: "2026-12-25",
      recheck: "when the workaround is withdrawn",
      conflicts: "normal route via wrapper",
    };
    const entry = { ...summary, status: "durable", sensitivity: "public" };
    const store = join(dir, "decisions.json");
    const records = {
      route: { ...entry, raw: "not for sharing" },
      other: { ...entry, decision: "different topic" },
      candidate: { ...entry, status: "candidate" },
      retired: { ...entry, status: "superseded" },
      private: { ...entry, sensitivity: "private" },
      incomplete: { ...entry, source: " " },
    };
    writeFileSync(store, JSON.stringify(records));
    expect(JSON.parse(lookup().stdout.toString())).toEqual(["route", "other"]);
    expect(JSON.parse(lookup("route").stdout.toString())).toEqual(summary);
    for (const key of ["candidate", "private", "retired", "incomplete", "rou", "", "../inbox.md", ".[]"]) {
      const result = lookup(key);
      expect(result.exitCode).not.toBe(0);
      expect(result.stdout.toString()).toBe("");
    }
    records.route.status = "stale";
    writeFileSync(store, JSON.stringify(records));
    expect(lookup("route").stdout.toString()).toBe("");
    expect(JSON.parse(lookup().stdout.toString())).toEqual(["other"]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
