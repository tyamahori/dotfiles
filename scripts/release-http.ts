export type Platform = "darwin" | "linux";
export type Pin = { version: string; hash: string };

export async function bytes(url: string, limit: number): Promise<Uint8Array> {
  if (new URL(url).protocol !== "https:") throw new Error(`Expected HTTPS: ${url}`);
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(60_000) });
  if (!response.ok || !response.body) throw new Error(`${url}: HTTP ${response.status}`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error(`Oversized response: ${url}`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export async function json<T>(url: string): Promise<T> {
  return JSON.parse(new TextDecoder().decode(await bytes(url, 8 * 1024 * 1024)));
}

export function sri(hex: string): string {
  if (typeof hex !== "string" || !/^(?:[a-f\d]{64}){1,2}$/i.test(hex)) throw new Error("Invalid release digest");
  return `sha${hex.length * 4}-${Buffer.from(hex, "hex").toString("base64")}`;
}

export function stable(value: unknown): value is string {
  return typeof value === "string" && /^\d{1,10}(?:\.\d{1,10}){1,3}$/.test(value);
}

export const versions = new Intl.Collator("en", { numeric: true });
