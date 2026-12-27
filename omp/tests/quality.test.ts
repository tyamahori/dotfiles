import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assess, response, review, safePrompt } from "../lib/quality.ts";

const gpt = "openai-codex/gpt-example";
const claude = "anthropic/claude-example";
const gemini = "agy/gemini-4-neon-high";
const packet = {
  requests: ["Set the value to 7", "Make it 8 instead"],
  answer: "Changed it.",
  evidence: ["value = 8"],
};
const first = { request: 1, requirement: "set the value", verdict: "PASS", evidence: "value = 8" };
const second = { ...first, request: 2, requirement: "use 8" };
const text = JSON.stringify({ items: [first, second] });

test("each correction must be covered with real evidence, and every item must pass", () => {
  expect(assess(text, packet).verdict).toBe("PASS");
  expect(assess(text, { ...packet, answer: "value = 8", evidence: ["value = 7"] }).verdict).toBe("INCONCLUSIVE");
  for (const verdict of ["FAIL", "INCONCLUSIVE"]) {
    expect(assess(JSON.stringify({ items: [first, { ...second, verdict }] }), packet).verdict).toBe(verdict);
  }
  for (const items of [
    [],
    [first],
    [first, first],
    [null],
    [first, { ...second, request: 0 }],
    [first, { ...second, evidence: "imaginary" }],
    [first, { ...second, verdict: "ok" }],
  ]) {
    expect(() => assess(JSON.stringify({ items }), packet)).toThrow();
  }
  expect(() => assess("not JSON", packet)).toThrow();
  expect(() => assess(JSON.stringify({ verdict: "FAIL", items: [first, second] }), packet)).toThrow();
});

test("a change and a test in one request need separate support, and a contradiction still wins", () => {
  const input = { requests: ["Set the value and run tests"], answer: "3 pass", evidence: ["value = 8"] };
  const tests = { ...first, requirement: "run tests", evidence: "3 pass" };
  const claims = JSON.stringify({ items: [first, tests] });
  const partial = assess(claims, input);
  expect(partial.verdict).toBe("INCONCLUSIVE");
  expect(partial.items[0]).toEqual(first);
  expect(partial.items[1]).toMatchObject({ verdict: "INCONCLUSIVE", evidence: expect.stringContaining("run tests") });
  expect(assess(claims, { ...input, evidence: [...input.evidence, "test result: 3 pass"] }).verdict).toBe("PASS");
  expect(assess(claims, { ...input, evidence: ["value = 8", "3 pass"], kinds: ["full", "previous"] }).verdict).toBe(
    "INCONCLUSIVE",
  );
  const failed = JSON.stringify({ items: [{ ...first, verdict: "FAIL" }, tests] });
  expect(assess(failed, input).verdict).toBe("FAIL");
});

test("the answer can prove a text-only task, but a previous reply cannot prove execution", () => {
  const reply = { requests: ["Give the value"], answer: "value = 8", evidence: [] };
  const claim = JSON.stringify({ items: [first] });
  expect(assess(claim, reply).verdict).toBe("PASS");
  expect(assess(claim, { ...packet, requests: ["Set the value"], kinds: ["previous"] }).verdict).toBe("INCONCLUSIVE");
});

test("a status quote needs the latest matching check, not a statement, file or lookalike tool output", () => {
  const command = "ts-js-check --changed";
  const check = { command, error: false };
  const ok = JSON.stringify({ ...check, tail: "oxlint" });
  const failed = JSON.stringify({ command, error: true, tail: ok });
  const input: Parameters<typeof assess>[1] = {
    requests: [`Run ${command} and report the outcome`],
    answer: "検査に成功しました",
    evidence: [ok],
    kinds: ["check"],
  };
  const report = { ...first, requirement: "report the outcome", evidence: "成功しました", check };
  const claim = JSON.stringify({ items: [report] });
  expect(assess(claim, input).verdict).toBe("PASS");
  for (const kinds of [["full"], ["previous"], ["tool"]] as const) {
    expect(assess(claim, { ...input, kinds: [...kinds] }).verdict).toBe("INCONCLUSIVE");
  }
  expect(assess(claim, { ...input, evidence: [] }).verdict).toBe("INCONCLUSIVE");
  expect(assess(claim, { ...input, evidence: [ok.replace(command, "php-check")] }).verdict).toBe("INCONCLUSIVE");
  const latest = { ...input, evidence: [ok, failed], kinds: input.kinds?.concat("check") };
  expect(assess(claim, latest).verdict).toBe("INCONCLUSIVE");
  const failure = { ...report, evidence: "失敗", check: { command, error: true } };
  expect(assess(JSON.stringify({ items: [failure] }), { ...latest, answer: "検査に失敗" }).verdict).toBe("PASS");
  expect(() => assess(claim, { ...input, answer: "実行しました" })).toThrow("invalid_quote");
});

test.each([
  ["invalid_assessment", "private malformed output"],
  ["incomplete_coverage", JSON.stringify({ items: [first] })],
  ["invalid_quote", JSON.stringify({ items: [first, { ...second, evidence: "invented" }] })],
])("repair %s once with unchanged input and no raw output", async (reason: string, invalid: string) => {
  const calls: string[] = [];
  const result = await review(packet, [gpt], async (_, instructions, prompt) => {
    calls.push(prompt);
    expect(instructions).not.toContain(invalid);
    return { model: claude, text: calls.length === 1 ? invalid : text };
  });
  expect(result).toMatchObject({ verdict: "PASS", adjusted: true });
  expect(calls).toEqual([JSON.stringify(packet), JSON.stringify(packet)]);
  let count = 0;
  await expect(
    review(packet, [gpt], async () => {
      count++;
      return { model: claude, text: invalid };
    }),
  ).rejects.toMatchObject({ code: `judge/${reason}` });
  expect(count).toBe(2);
});

test("only a complete JSON fence is harmless; a repair cannot substitute another model or overturn a verdict", async () => {
  expect(assess(`\`\`\`json\n${text}\n\`\`\``, packet).verdict).toBe("PASS");
  expect(() => assess(`not approved\n\`\`\`json\n${text}\n\`\`\``, packet)).toThrow();
  let changed = false;
  await expect(
    review(packet, [gpt], async () => {
      const model = changed ? "claude-other" : claude;
      changed = true;
      return { model, text: "invalid" };
    }),
  ).rejects.toMatchObject({ code: "judge/no_independent_route" });
  for (const verdict of ["FAIL", "INCONCLUSIVE"]) {
    let count = 0;
    const rejected = JSON.stringify({ items: [first, { ...second, verdict }] });
    const result = await review(packet, [gpt], async () => ({ model: claude, text: ++count === 1 ? rejected : text }));
    expect(result.verdict).toBe(verdict);
    expect(count).toBe(1);
  }
});

test("a bad sibling cannot erase a rejection and a failed repair retains the original reason", async () => {
  const fail = { ...first, verdict: "FAIL", evidence: "wrong value" };
  for (const [items, expected] of [
    [[fail, { ...second, evidence: "not a quote" }], "FAIL"],
    [[fail], "judge/incomplete_coverage"],
    [[fail, null], "judge/invalid_assessment"],
  ] as const) {
    let count = 0;
    const result = review(packet, [gpt], async () => ({
      model: claude,
      text: ++count === 1 ? JSON.stringify({ items }) : text,
    }));
    const verdict = await result.then(
      (row) => row.verdict,
      (error) => error.code,
    );
    expect(verdict).toBe(expected);
    expect(count).toBe(1);
  }
  let calls = 0;
  await expect(
    review(packet, [gpt], async () => {
      if (++calls === 2) throw Error("private transport error");
      return { model: claude, text: JSON.stringify({ items: [first] }) };
    }),
  ).rejects.toMatchObject({ code: "judge/incomplete_coverage" });
  expect(calls).toBe(2);
});

test("a quoted multiline command matches the decoded check, not a string in another record", () => {
  const command = 'set -e\nbun test "sample.test.ts"';
  const input: Parameters<typeof assess>[1] = {
    requests: ["Run the check"],
    answer: "Done.",
    evidence: [JSON.stringify({ command, error: false, tail: "" })],
    kinds: ["check"],
  };
  const claim = JSON.stringify({ items: [{ ...first, evidence: command }] });
  expect(assess(claim, input).verdict).toBe("PASS");
  expect(() => assess(claim, { ...input, kinds: ["full"] })).toThrow("invalid_quote");
});

test("a masked line cannot supply a PASS quote, even when its original text appears in the answer", async () => {
  const input = { ...packet, answer: "value = 8", evidence: ["a.ts:\npassword=example; value = 8\nother = 1"] };
  for (const quote of ["value = 8", "[credential line withheld]"]) {
    const items = [first, second].map((item) => ({ ...item, evidence: quote }));
    const result = await review(input, [gpt], async () => ({ model: claude, text: JSON.stringify({ items }) }));
    expect(result.verdict).toBe("INCONCLUSIVE");
  }
});

test("only a different known family can judge; a silent fallback cannot approve itself", async () => {
  for (const [authors, reviewer, expected] of [
    [[gpt], claude, "advisor"],
    [[claude], gpt, "slow"],
    [[gpt, gemini], claude, "advisor"],
    [[claude, gemini], gpt, "slow"],
    [[gpt, claude], gemini, "gemini"],
    [[claude, gpt, claude], gemini, "gemini"],
  ] as const) {
    const result = await review(packet, [...authors], async (role, _, data) => {
      expect(role).toBe(expected);
      expect(JSON.parse(data)).toEqual(packet);
      return { model: reviewer, text };
    });
    expect(result.verdict).toBe("PASS");
  }
  await expect(review(packet, [gpt], async () => ({ model: "gpt-other", text }))).rejects.toThrow("same model family");
});

test("a short agy review can repair an invalid quote after the first wait window", async () => {
  const clock = spyOn(performance, "now").mockReturnValue(0);
  const budgets: number[] = [];
  try {
    const result = await review(packet, [gpt, claude], async (role, _, __, seconds = 0) => {
      expect(role).toBe("gemini");
      budgets.push(seconds);
      clock.mockReturnValue(24000);
      return { model: gemini, text: budgets.length === 1 ? text.replace("value = 8", "wrong quote") : text };
    });
    expect(result).toMatchObject({ model: gemini, verdict: "PASS", adjusted: true });
    expect(budgets).toEqual([42, 18]);
  } finally {
    clock.mockRestore();
  }
});

test("a mixed GPT and Claude task cannot fall back to either author family", async () => {
  for (const model of [gpt, claude]) {
    await expect(review(packet, [gpt, claude], async () => ({ model, text }))).rejects.toMatchObject({
      code: "judge/no_independent_route",
    });
  }
});

test("missing authors, all three families, missing answer and restricted evidence never leave the process", async () => {
  let sent = false;
  const run = async () => {
    sent = true;
    return { model: claude, text };
  };
  for (const authors of [[], ["unknown"], [gpt, claude, gemini]]) {
    await expect(review(packet, authors, run)).rejects.toMatchObject({ code: "judge/no_independent_route" });
  }
  for (const answer of ["", "x".repeat(160001), "password=not-for-disclosure"]) {
    await expect(review({ ...packet, answer }, [gpt], run)).rejects.toThrow();
  }
  for (const file of ['config.json:\n{"password": "example"}', JSON.stringify({ tail: '{"api_key":"example"}' })]) {
    await expect(review({ ...packet, evidence: [file] }, [gpt], run)).rejects.toThrow("restricted");
  }
  expect(sent).toBe(false);
});

test("the byte limit includes JSON escaping and accepts exactly 160000 bytes", () => {
  const input = { requests: ['確認 "x"\n'], answer: "", evidence: [] };
  input.answer = "x".repeat(160000 - Buffer.byteLength(JSON.stringify(input)));
  expect(Buffer.byteLength(safePrompt(input))).toBe(160000);
  expect(() => safePrompt({ ...input, answer: `${input.answer}x` })).toThrow("oversized packet");
});

test("withhold credential-bearing source lines while preserving independently verifiable work", async () => {
  const evidence = ["example.ts:\nconst password='fixture-value';\nvalue = 8"];
  const result = await review({ ...packet, evidence }, [gpt], async (_, __, prompt) => {
    expect(prompt).not.toContain("fixture-value");
    expect(prompt).toContain("credential line withheld");
    expect(prompt).toContain("value = 8");
    return { model: claude, text };
  });
  expect(result.verdict).toBe("PASS");
});

test("masks short assignments on both sides of a patch", () => {
  const evidence = ["sample.txt:\n@@ -1,2 +1,2 @@\n-token=abc\n+secret=xyz\n context"];
  const sent = safePrompt({ ...packet, evidence, kinds: ["patch"] });
  expect(() => safePrompt({ ...packet, evidence: [evidence[0].replace("\n context", "")], kinds: ["patch"] })).toThrow(
    "restricted",
  );
  expect(JSON.parse(sent).evidence).toEqual([
    "sample.txt:\n@@ -1,2 +1,2 @@\n[credential line withheld]\n[credential line withheld]\n context",
  ]);
});

test("ordinary variable references aren't credential values", async () => {
  const evidence = [...packet.evidence, "const token = tokens[at];"];
  const result = await review({ ...packet, evidence }, [gpt], async () => ({ model: claude, text }));
  expect(result.verdict).toBe("PASS");
});

test("agy accepts only a successful single-turn response from the requested strict session", () => {
  const conversation_id = "test";
  const init = { model: "gemini-4-neon-high", permission_mode: "strict" };
  const start = { event: "init", conversation_id, init };
  const step = { event: "step_update", step_update: { conversation_id, step_type: "agent_response", state: "DONE" } };
  const user = { event: "step_update", step_update: { conversation_id, step_type: "user_input", state: "DONE" } };
  const active = { ...step, step_update: { ...step.step_update, state: "ACTIVE" } };
  const result = { conversation_id, status: "SUCCESS", num_turns: 1, response: `${text}\n` };
  const end = { event: "result", result };
  const parse = (...events: unknown[]) => response(events.map((event) => JSON.stringify(event)).join("\n"), gemini);
  expect(parse(start, user, active, step, end)).toEqual({ model: gemini, text });
  expect(() => parse({ ...start, init: { ...init, model: "claude-example" } }, step, end)).toThrow();
  expect(() => parse({ ...start, init: { ...init, permission_mode: "auto" } }, step, end)).toThrow();
  expect(() => parse(start, { ...step, step_update: { conversation_id, step_type: "run_command" } }, end)).toThrow();
  expect(() => parse(start, step, end, end)).toThrow();
  expect(() => parse(start, end)).toThrow();
  expect(() => parse(start, user, active, end)).toThrow();
  expect(() => parse(start, step)).toThrow();
  for (const change of [{ status: "ERROR" }, { num_turns: 2 }, { conversation_id: "other" }, { response: "" }]) {
    expect(() => parse(start, step, { ...end, result: { ...result, ...change } })).toThrow();
  }
});

test("runtime identity and normal completion come from the actual response, never from the requested role", () => {
  const message = {
    role: "assistant",
    provider: "anthropic",
    model: "claude-example",
    stopReason: "stop",
    content: [
      { type: "thinking", text: "hidden" },
      { type: "text", text },
    ],
  };
  const line = JSON.stringify({ type: "message_end", message });
  expect(response(`{}\n${line}`, claude)).toEqual({ model: claude, text });
  expect(() => response(line, gpt)).toThrow();
  expect(() => response(line.replace('"stop"', '"length"'), claude)).toThrow();
  expect(() => response("{}", claude)).toThrow();
});

// macOS launches the Homebrew binary, which a scratch HOME cannot replace.
test.skipIf(process.platform === "darwin")("on Linux the judge runs the omp that scripts/apps installs", () => {
  const home = mkdtempSync(join(tmpdir(), "omp-judge-home-"));
  try {
    mkdirSync(join(home, ".local/bin"), { recursive: true });
    mkdirSync(join(home, ".omp/agent"), { recursive: true });
    const db = new Database(join(home, ".omp/agent/agent.db"));
    db.run("CREATE TABLE auth_credentials (provider TEXT, credential_type TEXT, disabled_cause TEXT)");
    db.run("INSERT INTO auth_credentials VALUES ('openai-codex', 'oauth', NULL)");
    db.close();
    writeFileSync(
      join(home, ".local/bin/omp"),
      `#!/bin/bash
while [[ $1 != --model ]]; do shift; done
printf '{"type":"message_end","message":{"role":"assistant","provider":"%s","model":"%s","stopReason":"stop","content":[{"type":"text","text":"judged"}]}}\\n' "\${2%%/*}" "\${2#*/}"
`,
      { mode: 0o755 },
    );
    const script = `import { runModel } from ${JSON.stringify(join(import.meta.dir, "../lib/quality.ts"))};
console.log((await runModel("slow", "system", "prompt")).text);`;
    const run = Bun.spawnSync([process.execPath, "-e", script], { env: { HOME: home, PATH: "/usr/bin:/bin" } });
    expect(run.stderr.toString()).toBe("");
    expect(run.stdout.toString()).toBe("judged\n");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
