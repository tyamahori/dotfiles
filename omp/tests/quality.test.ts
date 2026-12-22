import { expect, test } from "bun:test";
import { assess, response, review, safePrompt } from "../lib/quality.ts";

const gpt = "openai-codex/gpt-example";
const claude = "anthropic/claude-example";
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

test("a masked line cannot supply a PASS quote, even when its original text appears in the answer", async () => {
  const input = { ...packet, answer: "value = 8", evidence: ["a.ts:\npassword=example; value = 8\nother = 1"] };
  for (const quote of ["value = 8", "[credential line withheld]"]) {
    const items = [first, second].map((item) => ({ ...item, evidence: quote }));
    const result = await review(input, [gpt], async () => ({ model: claude, text: JSON.stringify({ items }) }));
    expect(result.verdict).toBe("INCONCLUSIVE");
  }
});

test("only a different known family can judge; a silent fallback cannot approve itself", async () => {
  for (const [author, reviewer, expected] of [
    [gpt, claude, "advisor"],
    [claude, gpt, "slow"],
  ]) {
    const result = await review(packet, [author], async (role, _, data) => {
      expect(role).toBe(expected);
      expect(JSON.parse(data)).toEqual(packet);
      return { model: reviewer, text };
    });
    expect(result.verdict).toBe("PASS");
  }
  await expect(review(packet, [gpt], async () => ({ model: "gpt-other", text }))).rejects.toThrow("same model family");
});

test("missing authors, mixed families, missing answer and restricted evidence never leave the process", async () => {
  let sent = false;
  const run = async () => {
    sent = true;
    return { model: claude, text };
  };
  for (const authors of [[], ["unknown"], [gpt, claude]]) await expect(review(packet, authors, run)).rejects.toThrow();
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
