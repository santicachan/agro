import { formatCuit, isValidCuit } from "@/lib/crm/documents";
import { arcaPadronProvider } from "./arca-padron";
import { tangoFacturaProvider } from "./tangofactura";
import type { CuitLookupResult, CuitProvider } from "./types";

const PROVIDERS: CuitProvider[] = [arcaPadronProvider, tangoFacturaProvider];

export function listCuitProviders() {
  return PROVIDERS.filter((p) => p.available()).map((p) => ({ id: p.id, label: p.label }));
}

export async function lookupCuit(raw: string): Promise<CuitLookupResult> {
  const digits = raw.replace(/\D/g, "");
  if (!isValidCuit(digits)) return { ok: false, error: "El CUIT no es válido. Revisá el número (incluye el dígito verificador)." };
  const available = PROVIDERS.filter((p) => p.available());
  if (!available.length) return { ok: false, error: "No hay una fuente de padrón configurada. Cargalo a mano." };
  let last: CuitLookupResult = { ok: false, error: "No pudimos consultar el padrón. Cargalo a mano." };
  for (const provider of available) {
    last = await provider.lookup(digits);
    if (last.ok) {
      last.person.cuit = formatCuit(digits);
      return last;
    }
  }
  return last;
}
