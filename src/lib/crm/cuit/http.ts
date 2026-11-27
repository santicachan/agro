const TIMEOUT_MS = 5000;

export type JsonFetchOk = { ok: true; status: number; json: unknown };
export type JsonFetchErr = { ok: false };
export type JsonFetchResult = JsonFetchOk | JsonFetchErr;

export async function fetchJson(url: string, init: RequestInit = {}): Promise<JsonFetchResult> {
  try {
    const res = await fetch(url, {
      ...init,
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await res.text();
    let json: unknown = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return { ok: true, status: res.status, json };
  } catch {
    return { ok: false };
  }
}

export function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}
