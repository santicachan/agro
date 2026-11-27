/**
 * Official ARCA (ex AFIP) padrón web service (ws_sr_padron_a5 / a13).
 * Requires a WSAA ticket signed with the same certificate used for factura
 * electrónica (ARCA_CERT + ARCA_KEY). The SOAP transport is prepared behind
 * this adapter and is only attempted when those env vars are present.
 *
 * Until the SOAP client is connected, a configured env still yields a clear
 * "no disponible, cargalo a mano" so the public provider can take over.
 */
import type { CuitLookupResult, CuitProvider } from "./types";

export function isPadronConfigured() {
  return Boolean(process.env.ARCA_CERT && process.env.ARCA_KEY);
}

export const arcaPadronProvider: CuitProvider = {
  id: "arca_padron",
  label: "Padrón ARCA (ws_sr_padron_a5)",
  available: () => isPadronConfigured() && (process.env.CUIT_PROVIDER === "arca_padron" || process.env.CUIT_PROVIDER === "auto"),
  async lookup(cuit: string): Promise<CuitLookupResult> {
    void cuit;
    if (!isPadronConfigured()) {
      return { ok: false, error: "El padrón de ARCA no está configurado (faltan ARCA_CERT y ARCA_KEY). Cargalo a mano." };
    }
    // Adapter hook: a future SOAP client should call WSAA (scope ws_sr_padron_a5)
    // and GetPersona_A5 / GetPersona. We do not invent data if the transport is missing.
    return {
      ok: false,
      error: "El padrón oficial de ARCA está preparado (certificado detectado) pero el transporte WSAA/SOAP todavía no está conectado. Cargalo a mano o usá la consulta pública.",
    };
  },
};
