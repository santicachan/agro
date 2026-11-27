import type { CuitLookupResult } from "./types";

/** Safe payload for unauthenticated preview probes — never includes the person's name or address. */
export function redactCuitLookup(res: CuitLookupResult) {
  if (!res.ok) return { ok: false as const, error: res.error };
  const p = res.person;
  return {
    ok: true as const,
    source: p.source,
    legalForm: p.legalForm,
    taxCondition: p.taxCondition,
    filled: {
      name: Boolean(p.name),
      legalForm: Boolean(p.legalForm),
      province: Boolean(p.province),
      city: Boolean(p.city),
      activity: Boolean(p.activity),
      address: Boolean(p.address),
      taxCondition: Boolean(p.taxCondition),
    },
  };
}
