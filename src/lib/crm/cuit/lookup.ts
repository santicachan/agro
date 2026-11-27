import { formatCuit, isValidCuit } from "@/lib/crm/documents";
import { cacheGet, cacheSet } from "./cache";
import { consultaCuitProvider } from "./consultacuit";
import { cuitalizerProvider } from "./cuitalizer";
import { CUIT_LOOKUP_UNAVAILABLE } from "./errors";
import { indicadoresProvider } from "./indicadores";
import { hasCoreFields, mergePersons } from "./map";
import type { CuitLookupResult, CuitPerson, CuitProvider } from "./types";

/** Preferred order: paid primary, paid fallback, free no-key last. */
const PROVIDERS: CuitProvider[] = [cuitalizerProvider, indicadoresProvider, consultaCuitProvider];

export function listCuitProviders() {
  return PROVIDERS.filter((p) => p.available()).map((p) => ({ id: p.id, label: p.label }));
}

export async function lookupCuit(raw: string): Promise<CuitLookupResult> {
  const digits = raw.replace(/\D/g, "");
  if (!isValidCuit(digits)) {
    return { ok: false, error: "El CUIT no es válido. Revisá el número (incluye el dígito verificador)." };
  }
  const cached = cacheGet(digits);
  if (cached) return cached;

  const available = PROVIDERS.filter((p) => p.available());
  let merged: CuitPerson | null = null;
  for (const provider of available) {
    let result: CuitLookupResult;
    try {
      result = await provider.lookup(digits);
    } catch {
      continue;
    }
    if (!result.ok) continue;
    merged = merged ? mergePersons(merged, result.person) : result.person;
    merged.cuit = formatCuit(digits);
    if (hasCoreFields(merged)) break;
  }

  const out: CuitLookupResult = merged?.name
    ? { ok: true, person: { ...merged, cuit: formatCuit(digits) } }
    : { ok: false, error: CUIT_LOOKUP_UNAVAILABLE };
  cacheSet(digits, out);
  return out;
}
