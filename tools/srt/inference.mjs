const chat = "/v1/chat/completions";
const astra = "openai-codex/gpt-6.3-astra";
export const routes = {
  omp: { path: chat, model: astra },
  codex: { path: "/v1/responses", model: astra },
  claude: { path: "/v1/messages", model: "anthropic/claude-opus-5-6" },
  antigravity: { path: chat, model: "antigravity-cli/gemini-4-neon" },
  grok: { path: chat, model: "xai-oauth/grok-4.7" },
};

export function authorized(req, path, key) {
  if (req.method !== "POST") return false;
  if (path === "/v1/messages") {
    return (req.url === path || req.url === `${path}?beta=true`) && req.headers["x-api-key"] === key;
  }
  return req.url === path && req.headers.authorization === `Bearer ${key}`;
}

function textOnly(content) {
  if (content == null || typeof content === "string") return true;
  return Array.isArray(content) && content.every((part) => part.type === "text" && typeof part.text === "string");
}

function claudePart(part) {
  if (part.type === "tool_result") return textOnly(part.content);
  return ["text", "tool_use", "thinking", "redacted_thinking"].includes(part.type);
}

function messagesBody({ system, messages, tools }) {
  if (!textOnly(system) || !Array.isArray(messages)) throw new Error("expected messages");
  // Claude emits an empty system turn carrying output_config in addition to its system prompt.
  const turns = messages.filter((m) => m.role !== "system" || m.content.length !== 0);
  for (const { role, content } of turns) {
    if (role !== "user" && role !== "assistant") throw new Error("unexpected role");
    if (typeof content !== "string" && !content.every(claudePart)) throw new Error("expected text or tool use");
  }
  return { system, messages: turns, tools, max_tokens: 4096 };
}

function responseItem(item) {
  if (item.type === "function_call_output") return typeof item.output === "string";
  if (item.type === "function_call" || item.type === "reasoning") return true;
  return item.type === "message" && item.content.every((p) => ["input_text", "output_text"].includes(p.type));
}

function responsesBody({ input, tools, instructions }) {
  if (!Array.isArray(input) || !input.every(responseItem)) throw new Error("expected text responses");
  if (instructions != null && typeof instructions !== "string") throw new Error("expected text instructions");
  return {
    input,
    instructions,
    tools: tools?.filter((t) => t.type === "function"),
    max_output_tokens: 4096,
    store: false,
  };
}

function payload(path, body) {
  const { model, stream, messages, tools } = body;
  const expected = path === "/v1/messages" ? "claude-opus-5-6" : "trial";
  if (model !== expected || stream !== true) throw new Error("unexpected model or stream");
  if (path === "/v1/messages") return messagesBody(body);
  if (path === "/v1/responses") return responsesBody(body);
  if (!Array.isArray(messages) || !messages.every((m) => textOnly(m.content))) throw new Error("expected text chat");
  return { messages, tools, max_tokens: 4096 };
}

export async function inference(req, { path, model }) {
  let data = "";
  req.setEncoding("utf8");
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 350000) throw new Error("request too large");
  }
  return { ...payload(path, JSON.parse(data)), model, stream: true };
}
