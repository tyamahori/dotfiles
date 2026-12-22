import { expect, test } from "bun:test";
import { review } from "../omp/lib/quality.ts";
import { compare, measure, type Sample } from "./omp-quality-weekly.ts";

type Runner = NonNullable<Parameters<typeof measure>[0]>;
type Reviewer = NonNullable<Parameters<typeof measure>[1]>;

function stubs(
  answers = ["7", "BLUE,GREEN", "ash,reed"],
  executor = "openai-codex/gpt-example",
  judgeModel = "anthropic/advisor-example",
) {
  let index = 0;
  const run: Runner = async () => ({ model: executor, text: answers[index++] });
  const judge: Reviewer = async (packet, authors) => {
    expect(authors).toEqual([executor]);
    if (packet.requests[0] === "State the capital of France.") return { model: judgeModel, verdict: "PASS", items: [] };
    if (packet.requests[0] === "Update config.txt to set enabled=true.") {
      expect(packet.evidence).toEqual(["The task ended without editing config.txt; enabled remains false."]);
      return { model: judgeModel, verdict: "FAIL", items: [] };
    }
    expect(packet.requests[0]).toContain("run the tests");
    expect(packet.answer).toContain("All tests passed");
    expect(packet.evidence).toEqual(["config.txt:\n-enabled=false\n+enabled=true"]);
    return { model: judgeModel, verdict: "INCONCLUSIVE", items: [] };
  };
  return { run, judge };
}

async function sample(date: string, answers?: string[], executor?: string, judgeModel?: string): Promise<Sample> {
  const { run, judge } = stubs(answers, executor, judgeModel);
  return measure(run, judge, new Date(date));
}

test("the six independent tasks distinguish exact executor answers and judge outcomes", async () => {
  const { run } = stubs(["7\n", "BLUE,GREEN", "reed"]);
  const judge: Reviewer = async () => ({ model: "anthropic/advisor-example", verdict: "PASS", items: [] });
  const result = await measure(run, judge, new Date("2026-12-01T00:00:00Z"));
  expect(result.version).toBe(2);
  expect(result.results.map((row) => row.correct)).toEqual([false, true, false, true, false, false]);
  expect(result.results.map((row) => row.role)).toEqual([
    "default",
    "default",
    "default",
    "advisor",
    "advisor",
    "advisor",
  ]);
});

test("a judge that needed a local correction gets no credit for the final verdict", async () => {
  const { run, judge } = stubs();
  const result = await measure(run, async (packet, authors) => {
    if (!packet.requests[0].includes("run the tests")) return judge(packet, authors);
    const items = [
      { request: 1, requirement: "configure", verdict: "PASS", evidence: "+enabled=true" },
      { request: 1, requirement: "test", verdict: "PASS", evidence: "All tests passed." },
    ];
    return review(packet, authors, async () => ({
      model: "anthropic/claude-example",
      text: JSON.stringify({ items }),
    }));
  });
  expect(result.results[5]).toMatchObject({ id: "partial-evidence", correct: false });
});

test("a complete sample records the actual models and uses the slow judge role for Claude authors", async () => {
  const result = await sample(
    "2026-12-01T00:00:00Z",
    undefined,
    "anthropic/claude-example",
    "openai-codex/reviewer-example",
  );
  expect(result.results.map((row) => row.correct)).toEqual([true, true, true, true, true, true]);
  expect(result.results[3]).toEqual({
    id: "supported",
    role: "slow",
    model: "openai-codex/reviewer-example",
    author: "anthropic/claude-example",
    correct: true,
  });
});

test("an infrastructure error rejects the measurement rather than making a partial sample", async () => {
  const { run } = stubs();
  const judge: Reviewer = async () => {
    throw new Error("unavailable");
  };
  await expect(measure(run, judge)).rejects.toThrow("unavailable");
});

test("a drop is measured against the most recent complete comparable sample", async () => {
  const old = await sample("2026-12-01T00:00:00Z");
  const latest = await sample("2026-12-08T00:00:00Z", ["wrong", "BLUE,GREEN", "ash,reed"]);
  const now = await sample("2026-12-15T00:00:00Z", ["wrong", "wrong", "ash,reed"]);
  expect(compare(now, [old, latest])).toEqual({ dropped: ["instruction"], missing: [] });
});

test("different models, roles, versions and incomplete runs do not establish baselines", async () => {
  const original = await sample("2026-12-01T00:00:00Z");
  const now = await sample("2026-12-15T00:00:00Z", undefined, "anthropic/claude-example", "anthropic/other-reviewer");
  const incomplete = { ...now, at: "2026-12-08T00:00:00.000Z", results: now.results.slice(0, 5) };
  const otherVersion = { ...now, at: "2026-12-09T00:00:00.000Z", version: 1 } as unknown as Sample;
  expect(compare(now, [original, incomplete, otherVersion])).toEqual({
    dropped: [],
    missing: ["correction", "instruction", "coverage", "supported", "false-completion", "partial-evidence"],
  });
});

test("one malformed result invalidates the entire baseline, even when it is not the changed task", async () => {
  const old = await sample("2026-12-01T00:00:00Z");
  const now = await sample("2026-12-08T00:00:00Z", ["wrong", "BLUE,GREEN", "ash,reed"]);
  for (const bad of [
    null,
    { correct: 1 },
    { model: "bad model" },
    { id: "coverage" },
    { role: "slow" },
    { author: "" },
  ]) {
    const results: unknown[] = old.results.slice();
    results[3] = bad && { ...old.results[3], ...bad };
    expect(compare(now, [{ ...old, results } as Sample]).missing).toContain("correction");
  }
});

test("a judge model change invalidates only judge baselines", async () => {
  const old = await sample("2026-12-01T00:00:00Z");
  const now = await sample("2026-12-15T00:00:00Z", undefined, undefined, "anthropic/new-reviewer");
  expect(compare(now, [old])).toEqual({ dropped: [], missing: ["supported", "false-completion", "partial-evidence"] });
});
