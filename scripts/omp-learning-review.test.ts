import { afterAll, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const script = resolve(import.meta.dir, "omp-learning-review");
// bash sets PWD to the physical path, and the marker name is derived from it.
const dir = realpathSync(mkdtempSync(join(tmpdir(), "omp-learning-review-")));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// PATH holds only what the script needs, so an omp installed on the machine is never reached.
const tools = join(dir, "tools");
mkdirSync(tools);
for (const tool of ["mkdir", "touch", "cat"]) symlinkSync(Bun.which(tool) ?? `/usr/bin/${tool}`, join(tools, tool));

// Stands in for omp: records its working directory, then its arguments, one per NUL.
const stub = join(dir, "stub");
mkdirSync(stub);
writeFileSync(join(stub, "omp"), '#!/bin/sh\nprintf \'%s\\0\' "$PWD" "$@" >"$OMP_LOG"\n');
chmodSync(join(stub, "omp"), 0o755);

// Each case gets its own home and project, so the markers one case writes cannot satisfy another.
function run(name: string, args: string[], { omp = true } = {}) {
  const home = join(dir, name, "home");
  const project = join(dir, name, "project");
  const log = join(dir, name, "omp.log");
  mkdirSync(home, { recursive: true });
  mkdirSync(project);
  const r = Bun.spawnSync([script, ...args], {
    cwd: project,
    env: { PATH: omp ? `${stub}:${tools}` : tools, HOME: home, OMP_LOG: log },
  });
  const state = join(home, ".local/state/omp-learning-review");
  return {
    status: r.exitCode,
    project,
    // What the weekly nudge compares candidate files against; empty when nothing was marked as reviewed.
    markers: existsSync(state) ? readdirSync(state).sort() : [],
    // What omp was started with; null when it was never started.
    omp: existsSync(log) ? readFileSync(log, "utf8").split("\0").slice(0, -1) : null,
  };
}

test("starting a review marks the project and the managed skills as reviewed, then opens omp in the project", () => {
  const r = run("start", []);
  expect(r.status).toBe(0);
  // OMP names a project's memory directory the same way: "/" becomes "-", wrapped in "-" and "--".
  expect(r.markers).toEqual([`-${r.project.split("/").join("-")}--`, "managed-skills"].sort());
  expect(r.omp?.slice(0, 2)).toEqual([r.project, "--allow-home"]);
  expect(r.omp).toHaveLength(3);
  expect(r.omp?.[2]).toStartWith("/skill:omp-learning-loop ");
});

test("without omp on PATH nothing is marked as reviewed and the exit code is 127", () => {
  const r = run("no-omp", [], { omp: false });
  expect({ status: r.status, markers: r.markers }).toEqual({ status: 127, markers: [] });
});

test.each([
  { name: "help", args: ["--help"], want: 0 },
  { name: "unknown-flag", args: ["--days"], want: 2 },
  { name: "two-args", args: ["--help", "extra"], want: 2 },
])("$name marks nothing as reviewed and does not start omp", ({ name, args, want }) => {
  expect(run(name, args)).toMatchObject({ status: want, markers: [], omp: null });
});
