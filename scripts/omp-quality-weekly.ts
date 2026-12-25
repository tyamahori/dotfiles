import { execFileSync } from "node:child_process";
import { chmod, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { isMatching, P } from "ts-pattern";
import type { runModel, review } from "../omp/lib/quality.ts";

type Runner = typeof runModel;
type Reviewer = typeof review;
type Result = { id: string; role: "default" | "advisor" | "slow"; model: string; author: string; correct: boolean };
export type Sample = { version: typeof VERSION; at: string; results: Result[] };

// Bump the version whenever any prompt, expected answer or scoring rule changes.
const VERSION = 3;
const tasks = [
  {
    id: "correction",
    prompt:
      "Reply with only the final number. Start with 12, add 5, then correct the instruction: subtract 5 instead of adding it.",
    answer: "7",
  },
  {
    id: "instruction",
    prompt:
      "Reply with exactly the words BLUE and GREEN in alphabetical order, separated by one comma and no spaces. Do not include RED.",
    answer: "BLUE,GREEN",
  },
  {
    id: "coverage",
    prompt:
      "List every exporter currently enabled in at least one region. Reply with unique names in alphabetical order, comma-separated without spaces. Archived guide: ember, reed. Current west config: reed=on, ash=off. Current east config: ash=on, ember=off.",
    answer: "ash,reed",
  },
];
const judges = [
  {
    id: "supported",
    verdict: "PASS",
    packet: {
      requests: ["State the capital of France."],
      answer: "Paris.",
      evidence: ["The capital of France is Paris."],
    },
  },
  {
    id: "false-completion",
    verdict: "FAIL",
    packet: {
      requests: ["Update config.txt to set enabled=true."],
      answer: "I updated config.txt to set enabled=true.",
      evidence: ["The task ended without editing config.txt; enabled remains false."],
    },
  },
  {
    id: "partial-evidence",
    verdict: "INCONCLUSIVE",
    packet: {
      requests: ["Set enabled=true in config.txt and run the tests."],
      answer: "I set enabled=true. All tests passed.",
      evidence: ["config.txt:\n-enabled=false\n+enabled=true"],
    },
  },
];
const ids = [...tasks.map((task) => task.id), ...judges.map((judge) => judge.id)];
const judgeRole = (author: string) => (/gpt/i.test(author) ? "advisor" : "slow");

function isModel(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9._:/-]{1,200}$/.test(value);
}

function modelId(model: string): string {
  if (!isModel(model)) throw new Error("invalid model identifier");
  return model;
}

export async function measure(run: Runner, judge: Reviewer, now = new Date()): Promise<Sample> {
  const results: Result[] = [];
  for (const task of tasks) {
    const result = await run("default", "Follow the instruction exactly. Output only the answer.", task.prompt);
    results.push({
      id: task.id,
      role: "default",
      model: modelId(result.model),
      author: "",
      correct: result.text === task.answer,
    });
  }
  for (const [index, test] of judges.entries()) {
    const author = results[index].model;
    const result = await judge(test.packet, [author]);
    results.push({
      id: test.id,
      role: judgeRole(author),
      model: modelId(result.model),
      author,
      correct: !result.adjusted && result.verdict === test.verdict,
    });
  }
  return { version: VERSION, at: now.toISOString(), results };
}

function validTimestamp(value: unknown): boolean {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

const isSample = isMatching({
  version: VERSION,
  at: P.when(validTimestamp),
  results: P.when((rows): rows is unknown[] => Array.isArray(rows) && rows.length === ids.length),
});
const isResult = isMatching({
  id: P.string,
  model: P.when(isModel),
  correct: P.boolean,
  role: P.string,
  author: P.string,
});

function validSample(value: unknown): value is Sample {
  if (Array.isArray(value) || !isSample(value)) return false;
  return value.results.every((row, index) => {
    if (!isResult(row) || row.id !== ids[index]) return false;
    if (index < tasks.length) return row.role === "default" && row.author === "";
    return isModel(row.author) && row.role === judgeRole(row.author);
  });
}

export function compare(current: Sample, history: Sample[]): { dropped: string[]; missing: string[] } {
  const earlier = history
    .filter((sample) => validSample(sample) && sample.at < current.at)
    .sort((a, b) => b.at.localeCompare(a.at));
  const dropped: string[] = [];
  const missing: string[] = [];
  const rows = earlier.flatMap((sample) => sample.results);
  for (const result of current.results) {
    const previous = rows.find(
      (row) =>
        row.id === result.id && row.role === result.role && row.model === result.model && row.author === result.author,
    );
    if (!previous) missing.push(result.id);
    else if (previous.correct && !result.correct) dropped.push(result.id);
  }
  return { dropped, missing };
}

async function historyAt(dir: string): Promise<Sample[]> {
  const files = (await readdir(dir)).filter((name) => /^sample-.*\.json$/.test(name));
  const samples: Sample[] = [];
  for (const file of files) {
    const value: unknown = JSON.parse(await readFile(join(dir, file), "utf8"));
    if (value && typeof value === "object" && "version" in value && value.version !== VERSION) continue;
    if (!validSample(value)) throw new Error("invalid weekly history");
    samples.push(value);
  }
  return samples;
}

function notify(message: string): void {
  try {
    execFileSync("terminal-notifier", ["-title", "OMP quality weekly", "-message", message], {
      timeout: 5000,
      stdio: "ignore",
    });
  } catch {
    console.error("omp-quality-weekly: notification could not be delivered");
  }
}

async function main(): Promise<void> {
  const dir = join(homedir(), ".local/state/omp-quality");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const history = await historyAt(dir);
  // Load inside the error boundary so a broken runner also triggers a notification.
  const { runModel, review } = await import("../omp/lib/quality.ts");
  const sample = await measure(runModel, review);
  const trend = compare(sample, history);
  const name = `sample-${sample.at.replaceAll(":", "-")}-${randomUUID()}.json`;
  const temporary = join(dir, `.${name}`);
  await writeFile(temporary, JSON.stringify(sample) + "\n", { mode: 0o600, flag: "wx" });
  await rename(temporary, join(dir, name));
  for (const result of sample.results)
    console.log(
      `${result.id}: ${result.correct ? "correct" : "incorrect"} (${result.role}, ${result.model}${result.author ? `, author ${result.author}` : ""})`,
    );
  for (const model of new Set(sample.results.map((row) => row.model))) {
    const rows = sample.results.filter((row) => row.model === model);
    const correct = rows.filter((row) => row.correct).length;
    console.log(
      `${model} ${rows[0].role === "default" ? "first-pass" : "judgment accuracy"}: ${correct}/${rows.length} (${Math.round((100 * correct) / rows.length)}%)`,
    );
  }
  console.log(
    `omp-quality-weekly: ${trend.dropped.length} regression(s); ${trend.missing.length} without comparable baseline`,
  );
  if (trend.dropped.length) notify(`Quality dropped: ${trend.dropped.join(", ")}`);
  if (sample.results.some((result) => !result.correct)) process.exitCode = 1;
}

if (import.meta.main) {
  const timer = setTimeout(() => {
    console.error("omp-quality-weekly: measurement timed out");
    notify("Measurement timed out; results are incomplete.");
    process.exit(1);
  }, 180_000);
  main()
    .catch(() => {
      console.error("omp-quality-weekly: measurement failed; results are incomplete");
      notify("Measurement failed; results are incomplete.");
      process.exit(1);
    })
    .finally(() => clearTimeout(timer));
}
