import { readdirSync } from "node:fs";

// Dot directories hold tool metadata. Keep incomplete skills so the pins catch missing SKILL.md files.
export function skillDirectories(root: string) {
  const names: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory() && !entry.name.startsWith(".")) names.push(entry.name);
  }
  return names;
}
