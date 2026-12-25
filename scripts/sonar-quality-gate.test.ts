import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const script = resolve(import.meta.dir, "sonar-quality-gate");

// A home with stubbed tools and a Git repo carrying sonar-project.properties.
// `os` is what the stubbed `uname -s` reports.
function fixture(os: "Darwin" | "Linux") {
  const home = mkdtempSync(join(tmpdir(), "sonar-quality-gate-"));
  const bin = join(home, "bin");
  const repo = join(home, "repo");
  mkdirSync(bin);
  mkdirSync(join(home, "dotfiles/sonarqube"), { recursive: true });
  writeFileSync(join(home, "dotfiles/sonarqube/compose.yaml"), "");
  const stub = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  stub("uname", `if [[ $1 == -m ]]; then echo "\${TEST_ARCH:-x86_64}"; else echo ${os}; fi`);
  stub(
    "docker",
    `touch '${home}/docker-called'
[[ $1 == run ]] && printf '%s\\n' "$@" > '${home}/args'
exit 0`,
  );
  stub("dscacheutil", ":");
  stub("curl", `echo '{"status":"UP","valid":true}'`);
  stub("sonar-scanner", `printf '%s\\n' "$@" > '${home}/args'; printf '%s' "$SONAR_TOKEN" > '${home}/scanner-token'`);
  for (const tool of ["jq", "git"]) symlinkSync(Bun.which(tool)!, join(bin, tool));
  mkdirSync(repo);
  Bun.spawnSync(["git", "init", "-q", repo]);
  writeFileSync(join(repo, "sonar-project.properties"), "sonar.projectKey=my-key\n");
  const run = (args: string[] = [], env: Record<string, string> = {}) =>
    Bun.spawnSync([script, ...args], {
      cwd: repo,
      env: {
        HOME: home,
        PATH: `${bin}:/usr/bin:/bin`,
        DOTFILES_ROOT: join(home, "dotfiles"),
        SONAR_HOST_URL: "http://sonar.test",
        ...env,
      },
    });
  return { home, repo, stub, run, cleanup: () => rmSync(home, { force: true, recursive: true }) };
}

test("sonar-project.properties continuations, spaced keys, and a final line without a newline all reach the scanner", () => {
  const f = fixture("Darwin");
  try {
    writeFileSync(join(f.repo, "untracked.txt"), "");
    writeFileSync(
      join(f.repo, "sonar-project.properties"),
      "sonar.exclusions=gen/**,\\\n    vendor/**\nsonar.projectKey = my-key",
    );

    const r = f.run([], { SONAR_TOKEN: "t" });

    expect(r.stdout.toString()).toContain("passed (my-key)");
    expect(readFileSync(join(f.home, "args"), "utf8")).toContain(
      "-Dsonar.exclusions=gen/**,vendor/**,sonar-project.properties,untracked.txt\n",
    );
  } finally {
    f.cleanup();
  }
});

test("on Linux without SONAR_TOKEN or a token file, the gate fails and points at the token file", () => {
  const f = fixture("Linux");
  try {
    const r = f.run();

    expect(r.exitCode).toBe(1);
    expect(r.stderr.toString()).toContain(join(f.home, ".config/sonar-quality-gate/token"));
    expect(r.stderr.toString()).not.toContain("devvm up");
    expect(existsSync(join(f.home, "args"))).toBe(false);
  } finally {
    f.cleanup();
  }
});

test("an invalid Linux token requires replacement, not provisioning through devvm", () => {
  const f = fixture("Linux");
  try {
    mkdirSync(join(f.home, ".config/sonar-quality-gate"), { recursive: true });
    writeFileSync(join(f.home, ".config/sonar-quality-gate/token"), "expired");
    f.stub("curl", `echo '{"status":"UP","valid":false}'`);
    const r = f.run();
    expect(r.exitCode).toBe(1);
    expect(r.stderr.toString()).toContain("SONAR_TOKEN");
    expect(r.stderr.toString()).not.toContain("devvm up");
    expect(existsSync(join(f.home, "args"))).toBe(false);
  } finally {
    f.cleanup();
  }
});

test("on Linux with a token file, the gate analyses with that token and never starts a server", () => {
  const f = fixture("Linux");
  try {
    mkdirSync(join(f.home, ".config/sonar-quality-gate"), { recursive: true });
    writeFileSync(join(f.home, ".config/sonar-quality-gate/token"), "vm-token");

    const r = f.run();

    expect(r.stdout.toString()).toContain("passed (my-key)");
    expect(readFileSync(join(f.home, "scanner-token"), "utf8")).toBe("vm-token");
    expect(existsSync(join(f.home, "docker-called"))).toBe(false);
  } finally {
    f.cleanup();
  }
});

test("on Linux with the Mac's server unreachable, the gate fails without analysing", () => {
  const f = fixture("Linux");
  try {
    f.stub("curl", "exit 7");

    const r = f.run([], { SONAR_TOKEN: "t" });

    expect(r.exitCode).toBe(1);
    expect(r.stderr.toString()).toContain("SonarQube is not up at http://sonar.test");
    expect(existsSync(join(f.home, "args"))).toBe(false);
  } finally {
    f.cleanup();
  }
});

test("--issue-token on the Mac prints a fresh token named for the VM and leaves the Mac's Keychain token alone", () => {
  const f = fixture("Darwin");
  try {
    f.stub("security", `echo "$@" >> '${f.home}/security-calls'; [[ $1 == find-generic-password ]] && echo admin-pw`);
    f.stub(
      "curl",
      `case "$*" in
  *user_tokens/search*) echo '{"userTokens":[]}' ;;
  *user_tokens/generate*) echo "$*" > '${f.home}/generate'; echo '{"token":"vm-tok"}' ;;
  *) echo '{"status":"UP","valid":true}' ;;
esac`,
    );

    const r = f.run(["--issue-token", "vmname"]);

    expect(r.exitCode).toBe(0);
    expect(r.stdout.toString()).toBe("vm-tok\n");
    const generateArgs = readFileSync(join(f.home, "generate"), "utf8");
    expect(generateArgs).toContain("name=dotfiles-quality-gate-vmname");
    expect(generateArgs).not.toContain("admin-pw");
    expect(readFileSync(join(f.home, "security-calls"), "utf8")).not.toContain("add-generic-password");
  } finally {
    f.cleanup();
  }
});

test("Apple Silicon runs the native scanner with a separate cache and stops if the build fails", () => {
  const f = fixture("Darwin");
  try {
    const env = { TEST_ARCH: "arm64", SONAR_TOKEN: "test-token" };
    writeFileSync(join(f.home, "dotfiles/sonarqube/Dockerfile.scanner"), "native");
    f.stub(
      "docker",
      `case "$1" in
         build) [[ $(< /dev/stdin) == native ]] || exit 1; echo sha256:abc ;;
         run) printf '%s\\n' "$@" > "$HOME/args" ;;
       esac`,
    );
    expect(f.run([], env).exitCode).toBe(0);
    const args = readFileSync(join(f.home, "args"), "utf8");
    expect(args).toContain("--platform\nlinux/arm64\n");
    expect(args).toContain("sonar-scanner-cache-arm64:/opt/sonar-scanner/.sonar/cache");
    expect(args).toContain("sha256:abc\n-Dsonar.qualitygate.wait=true");
    expect(args).not.toContain(env.SONAR_TOKEN);

    rmSync(join(f.home, "args"));
    f.stub("docker", `if [[ $1 == build ]]; then exit 17; fi; touch "$HOME/args"`);
    expect(f.run([], env).exitCode).toBe(17);
    expect(existsSync(join(f.home, "args"))).toBe(false);
  } finally {
    f.cleanup();
  }
});

const localEnv = {
  SONAR_TOKEN: "test-token",
  SONAR_HOST_URL: "http://sonarqube.local",
  TASK_REPLY: '{"task":{"id":"task-1","componentKey":"my-key","status":"SUCCESS","analysisId":"analysis-1"}}',
};

function localGate() {
  const f = fixture("Darwin");
  f.stub("dscacheutil", "echo registered");
  f.stub("sleep", `echo "$1" >> "$HOME/delays"`);
  f.stub(
    "docker",
    `[[ $1 == run ]] || exit 0
printf '%s\\n' "$@" > "$HOME/args"
echo "scanner log"
for arg in "$@"; do
  case $arg in
    *:/tmp/report-task.txt) report=\${arg%:*} ;;
    -Dsonar.scanner.metadataFilePath=/tmp/report-task.txt) echo "ceTaskId=task-1" > "$report" ;;
  esac
done
exit "\${SCAN_EXIT:-0}"`,
  );
  f.stub(
    "curl",
    `echo "\${!#}" >> "$HOME/urls"
case "$*" in
  *api/ce/task*|*api/qualitygates/*)
    [[ $* != *"$SONAR_TOKEN"* && $(</dev/stdin) == "Authorization: Bearer $SONAR_TOKEN" ]] || exit 1
    echo "$*" >> "$HOME/requests" ;;
  *) echo '{"status":"UP","valid":true}'; exit 0 ;;
esac
case "$*" in
  *id=task-1*)
    if [[ ! -f $HOME/delays ]]; then echo '{"task":{"id":"task-1","componentKey":"my-key","status":"IN_PROGRESS"}}'
    else echo "$TASK_REPLY"; fi ;;
  *analysisId=analysis-1*) printf '{"projectStatus":{"status":"%s"}}' "\${GATE:-OK}" ;;
  *) exit 1 ;;
esac`,
  );
  return f;
}

test.each(["", "http://sonarqube.local", "http://sonarqube.local/", "https://sonarqube.local/"])(
  "Mac uses HTTPS for the local API and Compose for the scanner with SONAR_HOST_URL=%s",
  (url: string) => {
    const f = localGate();
    try {
      expect(f.run([], { ...localEnv, SONAR_HOST_URL: url }).exitCode).toBe(0);
      const urls = readFileSync(join(f.home, "urls"), "utf8").trim().split("\n");
      expect(urls).toContain("https://sonarqube.local/api/system/status");
      expect(urls).toContain("https://sonarqube.local/api/authentication/validate");
      expect(urls).toContain("https://sonarqube.local/api/qualitygates/project_status");
      for (const request of urls) expect(request).toStartWith("https://sonarqube.local/api/");
      const args = readFileSync(join(f.home, "args"), "utf8");
      expect(args).toContain("--network\nsonarqube_default\n");
      expect(args).toContain("-e\nSONAR_HOST_URL=http://server:9000\n");
    } finally {
      f.cleanup();
    }
  },
);

test("local Mac gate waits less than five seconds to recheck and follows this scan's analysis ID", () => {
  const f = localGate();
  try {
    const result = f.run([], { ...localEnv, COMPOSE_PROJECT_NAME: "local-analysis" });
    expect(result.exitCode).toBe(0);
    expect(readFileSync(join(f.home, "args"), "utf8")).toContain("--network\nlocal-analysis_default\n");
    expect(result.stdout.toString()).toBe("sonar-quality-gate: passed (my-key)\n");
    expect(Number(readFileSync(join(f.home, "delays"), "utf8"))).toBeLessThan(5);
    expect(readFileSync(join(f.home, "requests"), "utf8")).toContain("analysisId=analysis-1");
  } finally {
    f.cleanup();
  }
});

test("local Mac gate fails closed on scan, task, response and quality failures", () => {
  const f = localGate();
  try {
    const failedScan = f.run([], { ...localEnv, SCAN_EXIT: "1" });
    expect(failedScan.exitCode).toBe(1);
    expect(existsSync(join(f.home, "requests"))).toBe(false);
    for (const reply of [
      "not-json",
      '{"task":{"id":"task-1","componentKey":"my-key","status":"FAILED"}}',
      '{"task":{"id":"task-1","componentKey":"my-key","status":"SUCCESS"}}',
      localEnv.TASK_REPLY.replace("task-1", "other-task"),
    ]) {
      expect(f.run([], { ...localEnv, TASK_REPLY: reply }).exitCode).toBe(1);
    }
    const failedGate = f.run([], { ...localEnv, GATE: "ERROR" });
    expect(failedGate.exitCode).toBe(1);
    expect(failedGate.stderr.toString()).toContain("scanner log");
    expect(failedGate.stderr.toString()).toContain("QUALITY GATE STATUS: FAILED");
    expect(failedGate.stdout.toString()).not.toContain("passed");
  } finally {
    f.cleanup();
  }
});

test("on the Mac the scanner runs in a container that also mounts a Git directory kept outside the work tree", () => {
  const f = fixture("Darwin");
  try {
    rmSync(f.repo, { force: true, recursive: true });
    const gitDir = join(f.home, "git-dir");
    Bun.spawnSync(["git", "init", "-q", `--separate-git-dir=${gitDir}`, f.repo]);
    writeFileSync(join(f.repo, "sonar-project.properties"), "sonar.projectKey=my-key\n");
    rmSync(join(f.home, "bin/sonar-scanner"));

    const r = f.run([], { SONAR_TOKEN: "t" });

    expect(r.stdout.toString()).toContain("passed (my-key)");
    const args = readFileSync(join(f.home, "args"), "utf8");
    const realGitDir = Bun.spawnSync(["git", "-C", f.repo, "rev-parse", "--path-format=absolute", "--git-common-dir"])
      .stdout.toString()
      .trim();
    expect(args).toContain(`${realGitDir}:${realGitDir}:ro\n`);
    expect(args).toContain("-e\nSONAR_HOST_URL\n");
    expect(args).not.toContain("--network");
    expect(args).toContain("sonarsource/sonar-scanner-cli\n");
  } finally {
    f.cleanup();
  }
});

test("a declared coverage report that was not generated stops the gate before anything starts", () => {
  const f = fixture("Linux");
  try {
    writeFileSync(
      join(f.repo, "sonar-project.properties"),
      "sonar.projectKey=my-key\nsonar.javascript.lcov.reportPaths=cov/lcov.info\nsonar.python.coverage.reportPaths = cov/python.xml\n",
    );
    mkdirSync(join(f.repo, "cov"));
    writeFileSync(join(f.repo, "cov/lcov.info"), "TN:\n");

    const missing = f.run([], { SONAR_TOKEN: "t" });

    expect(missing.exitCode).toBe(1);
    expect(missing.stderr.toString()).toContain(
      "coverage report cov/python.xml (sonar.python.coverage.reportPaths) is missing",
    );
    expect(existsSync(join(f.home, "args"))).toBe(false);

    writeFileSync(join(f.repo, "cov/python.xml"), "<coverage/>\n");

    expect(f.run([], { SONAR_TOKEN: "t" }).stdout.toString()).toContain("passed (my-key)");
  } finally {
    f.cleanup();
  }
});
