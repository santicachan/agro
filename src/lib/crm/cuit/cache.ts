import type { CuitLookupResult } from "./types";

const TTL_OK_MS = 10 * 60 * 1000;
const TTL_ERR_MS = 30 * 1000;

type Entry = { at: number; result: CuitLookupResult };

const store = new Map<string, Entry>();

export function cacheGet(cuit: string): CuitLookupResult | null {
  const hit = store.get(cuit);
  if (!hit) return null;
  const ttl = hit.result.ok ? TTL_OK_MS : TTL_ERR_MS;
  if (Date.now() - hit.at > ttl) {
    store.delete(cuit);
    return null;
  }
  return hit.result;
}

export function cacheSet(cuit: string, result: CuitLookupResult) {
  store.set(cuit, { at: Date.now(), result });
}

export function clearCuitCache() {
  store.clear();
}
