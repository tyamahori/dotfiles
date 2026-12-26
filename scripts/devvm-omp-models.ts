// Turns the Mac's OMP routing into exact gateway grants. An omitted grant list
// means "every model" to the gateway, so anything unclear throws instead.

// The only Mac logins to share; devvm-omp-guest routes the same IDs. Antigravity
// stays out because the gateway would run the Mac's own agy on input from the VM.
const SHARED = ["anthropic", "google-ai-ultra", "openai-codex", "xai-oauth"];
// `web/` names search engines and `local/` on-device models; neither is a cloud model.
const LOCAL = /^(web|local)\//;
// `provider/*` is valid only in a chain, and names no model to grant.
const WILDCARD = /^[a-z0-9-]+\/\*$/;
// shortcut: no `:level`, `@upstream` or nested IDs; add them here once omp/config.yml uses one.
const MODEL = /^[a-z0-9][a-z0-9-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

function section(value: unknown, name: string) {
  if (typeof value !== "object" || value === null || Array.isArray(value) || !Object.keys(value).length)
    throw Error(`${name} must be a non-empty mapping`);
  return Object.entries(value);
}

function selectors(value: unknown, name: string) {
  if (typeof value !== "string") throw Error(`${name} must hold model names`);
  return value.split(",").map((item) => item.trim());
}

function routes([key, chain]: [string, unknown]) {
  if (!Array.isArray(chain)) throw Error(`retry.fallbackChains.${key} must be a list`);
  const targets = chain.flatMap((item) => selectors(item, key));
  return (key.includes("/") ? [key, ...targets] : targets).filter((item) => !WILDCARD.test(item));
}

export function cloudModels(yaml: string): string[] {
  const config = Bun.YAML.parse(yaml) as { modelRoles?: unknown; retry?: { fallbackChains?: unknown } } | null;
  const roles = section(config?.modelRoles, "modelRoles").flatMap(([role, value]) => selectors(value, role));
  const chains = section(config?.retry?.fallbackChains, "retry.fallbackChains").flatMap(routes);
  const named = [...roles, ...chains].filter((item) => !LOCAL.test(item));
  const unsupported = named.find((item) => !MODEL.test(item));
  if (unsupported !== undefined) throw Error(`unsupported model selector: ${unsupported}`);
  const models = new Set(named.filter((item) => SHARED.includes(item.split("/")[0])));
  if (!models.size) throw Error("no shared cloud model is configured");
  return [...models];
}
