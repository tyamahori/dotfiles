import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "clean-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const bin = join(dir, "bin");
mkdirSync(bin);
const stub = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
stub("uname", "echo Linux");
stub("sudo", '[ -n "$SUDO_RC" ] && exit "$SUDO_RC"\n[ "$1" = -v ] && exit 0\nexec "$@"');
stub(
  "du",
  `printf '2.0G\\t/a\\n3.0G\\t/\\n1.0G*\\t/b\\n'
exit "\${DU_RC:-0}"`,
);

function clean(home: string, env: Record<string, string> = {}) {
  return Bun.spawnSync(["/bin/bash", resolve(import.meta.dir, "clean")], {
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, ...env },
  });
}

test.each(["SUDO_RC", "DU_RC"])("a failure (%s) keeps both previous reports", (failure) => {
  const home = join(dir, failure);
  const desktop = join(home, "Desktop");
  mkdirSync(desktop, { recursive: true });
  const report = join(desktop, "DiskSpace.txt");
  const sorted = join(desktop, "SortedDiskSpace.txt");
  writeFileSync(report, "previous\n");
  writeFileSync(sorted, "previous sorted\n");
  expect(clean(home, { [failure]: "1" }).exitCode).not.toBe(0);
  expect(readFileSync(report, "utf8")).toBe("previous\n");
  expect(readFileSync(sorted, "utf8")).toBe("previous sorted\n");
  expect(readdirSync(desktop).sort()).toEqual(["DiskSpace.txt", "SortedDiskSpace.txt"]);
});

test("a home without ~/Desktop (headless Linux) still gets the report", () => {
  const home = join(dir, "linux");
  mkdirSync(home);
  expect(clean(home).exitCode).toBe(0);
  expect(readFileSync(join(home, "Desktop/DiskSpace.txt"), "utf8")).toBe("2.0G\t/a\n3.0G\t/\n");
  expect(readFileSync(join(home, "Desktop/SortedDiskSpace.txt"), "utf8")).toBe("3.0G\t/\n2.0G\t/a\n1.0G*\t/b\n");
});
