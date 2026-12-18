import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "mac-guard-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const mac = test.skipIf(process.platform !== "darwin" || !existsSync("/usr/bin/timeout"));

function inspect(...args: string[]) {
  const r = Bun.spawnSync([join(import.meta.dir, "mac-guard"), ...args], { cwd: root });
  return { code: r.exitCode, output: r.stdout.toString() + r.stderr.toString() };
}

mac("settings report the installed XProtect version, not the legacy bundle", () => {
  const version = Bun.spawnSync(["/usr/bin/xprotect", "version", "--json"]);
  expect(version.exitCode).toBe(0);
  const installed = JSON.parse(version.stdout.toString()).xprotect_bundle_version;
  expect(installed).toMatch(/^\d+(\.\d+)*$/);
  const r = inspect();
  expect(r.output).toContain(`XProtect: 定義バージョン ${installed}（`);
  if (r.output.includes("無効。")) expect(r.code).not.toBe(0);
});

mac("the system calculator passes signature checks but cannot pass a disabled Gatekeeper", () => {
  const status = Bun.spawnSync(["/usr/sbin/spctl", "--status"], { env: { LC_ALL: "C" } });
  const enabled = (status.stdout.toString() + status.stderr.toString()).trim() === "assessments enabled";
  const r = inspect("/System/Applications/Calculator.app");
  expect(r.output).toContain("署名: 整合性の検証に成功");
  expect(r.code).toBe(enabled ? 0 : 2);
  expect(r.output.includes("Gatekeeper判定: 許可")).toBe(enabled);
});

mac("rejects missing files, symlinks, wrong kinds and extra arguments before inspection", () => {
  writeFileSync(join(root, "fake.app"), "not a bundle");
  symlinkSync("fake.app", join(root, "link.pkg"));
  for (const args of [["missing.pkg"], ["link.pkg"], ["fake.app"], [""], ["a.app", "b.app"]]) {
    const r = inspect(...args);
    expect(r.code).toBe(2);
    expect(r.output).not.toContain("Gatekeeper判定:");
  }
});

mac("never executes the inspected bundle or evaluates its filename as shell input", () => {
  const app = "- $(touch injected).app";
  const bin = join(root, app, "Contents/MacOS");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "probe"), '#!/bin/sh\ntouch "$PWD/launched"\n', { mode: 0o755 });
  writeFileSync(
    join(root, app, "Contents/Info.plist"),
    "<plist><dict><key>CFBundleExecutable</key><string>probe</string></dict></plist>",
  );
  const r = inspect(`${app}/`);
  expect([1, 2]).toContain(r.code);
  expect(r.output).toContain("署名: 検証に失敗");
  expect(existsSync(join(root, "injected"))).toBe(false);
  expect(existsSync(join(root, "launched"))).toBe(false);
});

mac("unsigned installer and broken disk image cannot pass", () => {
  const pkg = "unsigned.pkg";
  const build = Bun.spawnSync(
    ["/usr/bin/pkgbuild", "--nopayload", "--identifier", "test.guard", "--version", "1", pkg],
    {
      cwd: root,
    },
  );
  expect(build.exitCode).toBe(0);
  writeFileSync(join(root, "bad.dmg"), "not a disk image");
  for (const file of [pkg, "bad.dmg"]) {
    const r = inspect(file);
    expect([1, 2]).toContain(r.code);
    expect(r.output).not.toContain("整合性の検証に成功");
    expect(r.output).toContain("Gatekeeper判定:");
  }
});
