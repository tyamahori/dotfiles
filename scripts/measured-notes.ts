import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const UNMECHANIZED = new Set(["no", "partially"]);

function paragraphs(body: string): string[] {
  return body
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
}

/**
 * Repository paths a paragraph names: `dir/...` whose first segment is a top-level
 * entry of `root`, or a bare root dotfile such as `.semgrep.yaml`.
 */
export function namedPaths(paragraph: string, root: string): string[] {
  // Keying on the top-level entry keeps hook names (`PostToolUse/PostToolUseFailure`)
  // and issue refs (`openai/codex#1`) out; the cost is that a typo in the
  // first segment is not reported as a missing path.
  const topLevel = new Set(readdirSync(root));
  const paths = new Set<string>();
  for (const word of paragraph.split(/\s+/)) {
    const token = word.replace(/^[`"'(<[]+/, "").replace(/[`"')>\],.;:!?]+$/, "");
    if (!/^[\w.-]+(?:\/[\w.-]+)*\/?$/.test(token)) continue;
    const [first] = token.split("/");
    const isPath = token.includes("/") ? topLevel.has(first) : /^\.[\w-]/.test(token);
    if (isPath) paths.add(token.replace(/\/$/, ""));
  }
  return [...paths];
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Every way an entry fails the `Mechanized:` convention; empty when all entries hold it. */
export function violations(text: string, root: string): string[] {
  const found: string[] = [];
  for (const entry of text.split(/^## /m).slice(1)) {
    const [heading, ...rest] = entry.split("\n");
    const title = heading.trim();
    const last = paragraphs(rest.join("\n")).at(-1);
    if (!last?.startsWith("Mechanized:")) {
      found.push(`${title}: the last paragraph does not start with "Mechanized:"`);
      continue;
    }
    const paths = namedPaths(last, root);
    for (const path of paths) {
      if (!existsSync(join(root, path))) found.push(`${title}: names ${path}, which does not exist`);
    }
    const value = /^Mechanized:\s*(\w*)/.exec(last)?.[1].toLowerCase() ?? "";
    if (!UNMECHANIZED.has(value) && !paths.some((path) => isFile(join(root, path)))) {
      found.push(`${title}: claims mechanization but names no existing file`);
    }
  }
  return found;
}
