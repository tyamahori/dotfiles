import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const mutations = [
  {
    module: "command-policy",
    name: "a glob the shell would expand to a .env-style name is blocked too",
    original: "globMatchesSample(word, match.anyArgGlobSamples)",
    replacement: "false",
    failure: /error: expect\(received\)\.toBeDefined\(\)\s+Received: undefined/,
  },
  {
    module: "done-contract",
    name: "completion reports every unmet check and scope violation together",
    original: "check.state === state",
    replacement: "true",
    failure: /^-\s+"c1 passed before the latest edits: build"/m,
  },
];

for (const mutation of mutations) {
  test(`${mutation.module} rejects the mutation in ${mutation.name}`, () => {
    const root = mkdtempSync(join(tmpdir(), "gate-mutation-"));
    try {
      const suite = `scripts/${mutation.module}.test.ts`;
      for (const file of [
        suite,
        "agents/command-rules.json",
        "scripts/command-policy.ts",
        "scripts/done-contract.ts",
        "omp/extensions/done-gate.ts",
        "omp/lib/ui.ts",
      ]) {
        mkdirSync(dirname(join(root, file)), { recursive: true });
        copyFileSync(join(import.meta.dir, "..", file), join(root, file));
      }
      const run = () => {
        const result = Bun.spawnSync(
          [process.execPath, "test", "--config=/dev/null", "--no-env-file", "-t", `^${mutation.name}$`, `./${suite}`],
          {
            cwd: root,
            env: { HOME: root, PATH: process.env.PATH, NO_COLOR: "1" },
            timeout: 4000,
          },
        );
        return { code: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
      };
      const control = run();
      expect(control.code, control.output).toBe(0);
      expect(control.output).toContain(`(pass) ${mutation.name}`);

      const target = join(root, "scripts", `${mutation.module}.ts`);
      const source = readFileSync(target, "utf8");
      expect(source.split(mutation.original)).toHaveLength(2);
      writeFileSync(target, source.replace(mutation.original, mutation.replacement));

      const mutant = run();
      expect(mutant.code, mutant.output).toBe(1);
      expect(mutant.output).toContain(`(fail) ${mutation.name}`);
      expect(mutant.output).toMatch(mutation.failure);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
