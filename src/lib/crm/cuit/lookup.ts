import { formatCuit, isValidCuit } from "@/lib/crm/documents";
import { cacheGet, cacheSet } from "./cache";
import { consultaCuitProvider } from "./consultacuit";
import { cuitalizerProvider } from "./cuitalizer";
import { CUIT_LOOKUP_UNAVAILABLE } from "./errors";
import { indicadoresProvider } from "./indicadores";
import { hasCoreFields, mergePersons } from "./map";
import type { CuitLookupResult, CuitPerson, CuitProvider } from "./types";

/**
 * Preferred order: Indicadores.ar (primary, 100 free credits), Cuitalizer (15/month free),
 * ConsultaCUIT (free, no key). Fields missing in one source (e.g. IVA condition) are
 * filled from the next one; we stop as soon as the core fields + IVA are complete.
 */
const PROVIDERS: CuitProvider[] = [indicadoresProvider, cuitalizerProvider, consultaCuitProvider];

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
    if (hasCoreFields(merged) && merged.taxCondition) break;
  }

  const out: CuitLookupResult = merged?.name
    ? { ok: true, person: { ...merged, cuit: formatCuit(digits) } }
    : { ok: false, error: CUIT_LOOKUP_UNAVAILABLE };
  cacheSet(digits, out);
  return out;
}
