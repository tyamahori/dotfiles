interface Call {
  toolName: string;
  input?: { max_iterations?: unknown; new_segment?: boolean };
}

export type Guard = (call: Call) => { block: true; reason: string } | undefined;

interface Extension {
  on(event: "tool_call", handler: Guard): void;
}

const budgets = new Set<unknown>([1, 2, 3, 4, 5]);

export default function limit(api: Extension) {
  let runs = 0;
  api.on("tool_call", ({ toolName, input }) => {
    if (toolName === "init_experiment") {
      if (input?.new_segment || !budgets.has(input?.max_iterations)) {
        return { block: true, reason: "Use one segment and set max_iterations to an integer from 1 to 5." };
      }
    }
    // OMP's own cap is per segment and can be cleared by re-initialization.
    if (toolName === "run_experiment" && ++runs > 5) {
      return { block: true, reason: "Experiment budget exhausted. Stop and report results." };
    }
  });
}
