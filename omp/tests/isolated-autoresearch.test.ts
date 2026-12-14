import { expect, test } from "bun:test";
import limit, { type Guard } from "../../agents/skills/isolated-autoresearch/limit";

function session() {
  let call: Guard | undefined;
  limit({
    on(_, handler) {
      call = handler;
    },
  });
  if (!call) throw new Error("missing tool guard");
  return call;
}

test("initialization cannot remove the cap or move to another segment", () => {
  const check = session();
  const toolName = "init_experiment";
  for (const max_iterations of [1, 5]) expect(check({ toolName, input: { max_iterations } })).toBeUndefined();
  for (const max_iterations of [undefined, null, 0, -1, 2.5, "1", 6]) {
    expect(check({ toolName, input: { max_iterations } })?.block).toBe(true);
  }
  expect(check({ toolName, input: { new_segment: true, max_iterations: 5 } })?.block).toBe(true);
});

test("reconfiguring cannot buy another attempt, but the last result can still be recorded", () => {
  const check = session();
  const run = { toolName: "run_experiment" };
  for (let i = 0; i < 5; i++) expect(check(run)).toBeUndefined();
  check({ toolName: "init_experiment", input: { max_iterations: 5 } });
  expect(check(run)?.block).toBe(true);
  expect(check({ toolName: "log_experiment" })).toBeUndefined();
  expect(session()(run)).toBeUndefined();
});
