import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function settings(home, dir, content) {
  mkdirSync(join(home, dir), { recursive: true });
  writeFileSync(join(home, dir, "config.toml"), content, { flag: "wx" });
}

function claude({ home, run }, base, key, { prompt, json, skills }) {
  const tools = "Bash,Read,Edit,Write";
  if (!prompt) {
    // Recognize only this run's proxy key. Claude still asks whether to trust the folder.
    const config = {
      hasCompletedOnboarding: true,
      customApiKeyResponses: { approved: [key.slice(-20)], rejected: [] },
    };
    writeFileSync(join(home, ".claude.json"), JSON.stringify(config), { flag: "wx", mode: 0o600 });
  }
  return run(
    [
      "claude",
      "--bare",
      // Bare mode resolves slash commands but does not advertise skills to the model.
      "--append-system-prompt",
      `Use Read on the relevant dotfiles SKILL.md before working. Resolve references relative to it:\n${skills.join("\n")}`,
      "--model",
      "claude-opus-5-6",
      "--tools",
      tools,
      "--allowedTools",
      tools,
      ...(prompt ? ["--output-format", json ? "json" : "text", "-p", prompt] : []),
    ],
    {
      ANTHROPIC_BASE_URL: base,
      ANTHROPIC_API_KEY: key,
      CLAUDE_CODE_TMPDIR: join(home, "tmp"),
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    },
    !prompt,
  );
}

function codex({ home, run }, base, key, { prompt, json }) {
  // The standard Responses wire format uses function tools, not Codex's private incremental tool protocol.
  settings(
    home,
    ".codex",
    `model_provider = "trial"
model = "trial"
web_search = "disabled"
[model_providers.trial]
name = "trial"
base_url = "${base}/v1"
env_key = "SRT_INFERENCE_KEY"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
[features]
multi_agent_v2 = false
incremental_tools = false
incremental_tools_legacy = false
hooks = false
memories = false
# Codex validates the user layer on its own when saving the folder trust decision.
[mcp_servers.playwright]
command = "playwright-mcp"
enabled = false
[mcp_servers.1password]
command = "1password-mcp"
enabled = false
`,
  );
  // macOS refuses a nested sandbox_apply. The outer srt policy already covers Codex and all its children.
  return run(
    [
      "codex",
      "--sandbox",
      "danger-full-access",
      ...(prompt
        ? ["exec", "--ephemeral", "--ignore-rules", "--no-subagents", ...(json ? ["--json"] : []), prompt]
        : ["--no-daemon"]),
    ],
    { SRT_INFERENCE_KEY: key },
    !prompt,
  );
}

async function grok({ home, daemon, run }, base, key, { prompt, json }) {
  settings(
    home,
    ".grok",
    `[model.trial]
model = "trial"
name = "Trial"
base_url = "${base}/v1"
env_key = "SRT_INFERENCE_KEY"
api_backend = "chat_completions"
max_retries = 0
`,
  );
  const result = await run(
    [
      "grok",
      "--leader-socket",
      join(daemon, "leader.sock"),
      "--no-memory",
      "--no-subagents",
      "--disable-web-search",
      "--model",
      "trial",
      "--tools",
      "Shell,Read,Write,StrReplace,Glob,Grep",
      "--always-approve",
      ...(prompt ? ["--output-format", "json", "-p", prompt] : []),
    ],
    { SRT_INFERENCE_KEY: key, GROK_DISABLE_AUTOUPDATER: "1" },
    !prompt,
  );
  if (!prompt) return result;
  // Grok exits zero even on refusal or truncation.
  const reply = JSON.parse(result.stdout);
  if (!json) result.stdout = `${reply.result}\n`;
  if (reply.is_error || reply.stopReason !== "end_turn") {
    result.stderr = `${result.stderr}Grok stop reason: ${reply.stopReason}\n`;
    throw Object.assign(new Error("Grok did not complete"), result);
  }
  return result;
}

export const clients = { claude, codex, grok };
