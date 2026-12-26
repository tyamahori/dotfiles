import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const filter = join(import.meta.dir, "devvm-usage.jq");

test("only project quota fields leave the host and windows come from a single usable account", () => {
  const meter = (id: string, usedFraction: number) => ({
    id,
    label: "private-label",
    amount: { usedFraction },
    window: { resetsAt: Date.now() + 60000 },
  });
  const report = (weekly: number, short: number) => ({
    provider: "anthropic",
    metadata: { email: "private-account" },
    fetchedAt: Date.now(),
    limits: [meter("anthropic:7d", weekly), meter("anthropic:5h", short), meter("private-id", 0.1)],
  });
  const reports = [
    report(0.1, 0.95),
    report(0.4, 0.6),
    { ...report(0, 0), fetchedAt: Date.now() - 3600000 },
    { ...report(0, 0), provider: "private-provider" },
    report(3, 0),
  ];
  const result = Bun.spawnSync(["jq", "-ec", "-f", filter], { stdin: Buffer.from(JSON.stringify({ reports })) });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).not.toContain("private-");
  expect(JSON.parse(result.stdout.toString())).toMatchObject([
    { provider: "anthropic", limits: [{ amount: { usedFraction: 0.4 } }, { amount: { usedFraction: 0.6 } }] },
  ]);
});

test.each(["models.yml", "models.yaml", "models.json", "local-login"])(
  "guest preserves %s without starting a forward",
  (name: string) => {
    const home = mkdtempSync(join(tmpdir(), "devvm-guest-"));
    try {
      const agent = join(home, ".omp/agent");
      const bin = join(home, ".local/state/nix/profiles/dotfiles/bin");
      mkdirSync(agent, { recursive: true });
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, "flock"), "#!/bin/bash\nexit 0\n", { mode: 0o700 });
      const local = name === "local-login";
      if (local) {
        const db = new Database(join(agent, "agent.db"));
        db.run("CREATE TABLE auth_credentials (provider TEXT, disabled_cause TEXT)");
        db.run("INSERT INTO auth_credentials VALUES ('anthropic',NULL)");
        db.close();
        const sqlite = Bun.which("sqlite3");
        if (!sqlite) throw Error("sqlite3 required");
        symlinkSync(sqlite, join(bin, "sqlite3"));
      } else writeFileSync(join(agent, name), "custom settings");
      const result = Bun.spawnSync(["/bin/bash", join(import.meta.dir, "devvm-omp-guest")], {
        env: { HOME: home, PATH: `${bin}:${process.env.PATH}`, XDG_RUNTIME_DIR: home },
      });
      expect(result.exitCode).toBe(0);
      expect(result.stdout.toString().trim()).toBe(local ? "local-login" : "custom");
      if (!local) expect(readFileSync(join(agent, name), "utf8")).toBe("custom settings");
      if (name !== "models.yml") expect(existsSync(join(agent, "models.yml"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);
