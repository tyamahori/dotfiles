import { execFileSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import type { Snapshot } from "./mac-storage";

function output(command: string, args: string[], timeout = 120_000): string {
  return execFileSync(command, args, { timeout, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export function diskUsage(paths: string[]) {
  // Parse only the final total; a project name may contain tabs or newlines.
  const total = output("/usr/bin/du", ["-skcx", ...paths])
    .trimEnd()
    .split("\n")
    .at(-1);
  const bytes = Number(total?.split("\t", 1)[0]) * 1024;
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error("du: invalid total");
  return bytes;
}

const artifacts = ["node_modules", ".next", "target", ".venv"];

export function projectUsage(root: string | undefined): Snapshot["sizes"] {
  const result: Snapshot["sizes"] = {};
  try {
    // Never follow symlinks, descend into dependencies, or count nested outputs twice.
    const names = artifacts.flatMap((name) => ["-o", "-name", name]);
    const paths = root
      ? output("/usr/bin/find", [
          "-x",
          root,
          "-type",
          "d",
          "(",
          "-name",
          ".git",
          ...names,
          ")",
          "-prune",
          "-print0",
        ]).split("\0")
      : [];
    for (const name of artifacts) {
      const matches = paths.filter((p) => p.endsWith(`/${name}`));
      let total = 0;
      for (let i = 0; i < matches.length; i += 64) total += diskUsage(matches.slice(i, i + 64));
      result[name] = total;
    }
  } catch {
    console.error("プロジェクトの生成物を計測できませんでした。");
    for (const name of artifacts) result[name] = null;
  }
  return result;
}

export function dockerCache(home: string) {
  const socket = join(home, ".orbstack/run/docker.sock");
  if (!lstatSync(socket, { throwIfNoEntry: false })?.isSocket()) return null;
  // Never use the current context: it may target a remote engine or another VM.
  const raw = output(
    "/Applications/OrbStack.app/Contents/MacOS/xbin/docker",
    ["--host", `unix://${socket}`, "system", "df", "--format", '{{if eq .Type "Build Cache"}}{{.Size}}{{end}}'],
    15_000,
  ).trim();
  const match = /^(\d+(?:\.\d+)?)\s*([kKMGT]?)B$/.exec(raw);
  if (!match) throw new Error("docker system df: invalid size");
  const power = ["", "K", "M", "G", "T"].indexOf(match[2].toUpperCase());
  const bytes = Math.round(Number(match[1]) * 1000 ** power);
  if (!Number.isSafeInteger(bytes)) throw new Error("docker system df: invalid size");
  return bytes;
}
