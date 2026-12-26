// Turns the Mac's OMP routing into exact gateway grants. An omitted grant list
// means "every model" to the gateway, so anything unclear throws instead.
type Chains = Map<string, string[]>;

// `web/` names search engines and `local/` on-device models; neither is a cloud model.
const LOCAL = /^(web|local)\//;
// shortcut: no `:level`, `@upstream`, nested IDs or role -> b/* chains; add them here once omp/config.yml uses one.
const MODEL = /^[a-z0-9][a-z0-9-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

function section(value: unknown, name: string) {
  if (typeof value !== "object" || value === null || Array.isArray(value) || !Object.keys(value).length)
    throw Error(`${name} must be a non-empty mapping`);
  return Object.entries(value);
}

function selectors(value: unknown, name: string) {
  if (typeof value !== "string") throw Error(`${name} must hold model names`);
  return value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => !LOCAL.test(item));
}

function concrete(selector: string) {
  if (!MODEL.test(selector)) throw Error(`unsupported model selector: ${selector}`);
  return selector;
}

function readChains(value: unknown): Chains {
  return new Map(
    section(value, "retry.fallbackChains").map(([key, chain]) => {
      if (!Array.isArray(chain)) throw Error(`retry.fallbackChains.${key} must be a list`);
      return [key, chain.flatMap((item) => selectors(item, key))];
    }),
  );
}

// `a/*: [b/*]` retries the same ID on b, so it adds b only for IDs already named on a.
function sameIdTargets(model: string, chains: Chains) {
  const [provider, id] = model.split("/");
  const chain = chains.get(model) ?? chains.get(`${provider}/*`) ?? [];
  return chain.filter((item) => item.endsWith("/*")).map((item) => concrete(item.slice(0, -1) + id));
}

export function cloudModels(yaml: string): string[] {
  const config = Bun.YAML.parse(yaml) as { modelRoles?: unknown; retry?: { fallbackChains?: unknown } } | null;
  const roles = section(config?.modelRoles, "modelRoles").flatMap(([role, value]) => selectors(value, role));
  const chains = readChains(config?.retry?.fallbackChains);
  const keys = [...chains.keys()].filter((key) => key.includes("/") && !LOCAL.test(key));
  // A wildcard is valid only in a chain, and grants nothing until sameIdTargets names its models.
  const routes = [...keys, ...[...chains.values()].flat()].filter((item) => !/^[a-z0-9-]+\/\*$/.test(item));
  const models = new Set([...roles, ...routes].map(concrete));
  // A Set also visits what the loop adds, which follows a/* -> b/* -> c/*.
  for (const model of models) for (const target of sameIdTargets(model, chains)) models.add(target);
  if (!models.size) throw Error("no cloud model is configured");
  return [...models];
}
