/**
 * Unofficial public AFIP mirror used as a convenience lookup.
 * No API key. It can go down, rate-limit or return stale data — never treat it
 * as the official padrón. If it fails, the user fills the form by hand.
 *
 * Documented endpoint (community): GET https://afip.tangofactura.com/Rest/GetContribuyenteFull?cuit={cuit}
 */
import { formatCuit } from "@/lib/crm/documents";
import type { CuitLookupResult, CuitPerson, CuitProvider } from "./types";
import { inferTaxCondition, pickString } from "./map";

const URL = "https://afip.tangofactura.com/Rest/GetContribuyenteFull";

export const tangoFacturaProvider: CuitProvider = {
  id: "tangofactura",
  label: "Padrón público (TangoFactura)",
  available: () => process.env.CUIT_PROVIDER !== "arca_padron" && process.env.CUIT_PROVIDER !== "none",
  async lookup(cuit: string): Promise<CuitLookupResult> {
    const digits = cuit.replace(/\D/g, "");
    try {
      const res = await fetch(`${URL}?cuit=${digits}`, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(8000),
        cache: "no-store",
      });
      if (!res.ok) return { ok: false, error: `La consulta pública no está disponible (${res.status}). Cargalo a mano.` };
      const json = (await res.json()) as Record<string, unknown>;
      if (json.errorGetData === true || json.error === true) {
        const msg = pickString(json, ["errorMessage", "message", "error"]) || "No se encontró ese CUIT.";
        return { ok: false, error: String(msg) };
      }
      const person = mapTango(digits, json);
      if (!person.name) return { ok: false, error: "La fuente pública no devolvió la razón social. Cargalo a mano." };
      return { ok: true, person };
    } catch {
      return { ok: false, error: "No pudimos consultar el padrón público. Cargalo a mano." };
    }
  },
};

function mapTango(cuit: string, json: Record<string, unknown>): CuitPerson {
  const c = (asRecord(json.contribuyente) ?? json) as Record<string, unknown>;
  const dom = asRecord(c.domicilioFiscal) ?? asRecord(c.domicilio) ?? {};
  const actividades = Array.isArray(c.actividades) ? c.actividades : Array.isArray(json.actividades) ? json.actividades : [];
  const principal = actividades.find((a) => asRecord(a)?.esPrincipal) ?? actividades[0];
  const activity =
    pickString(asRecord(principal) ?? {}, ["descripcionActividad", "descripcion", "nombre", "actividad"]) ??
    pickString(c, ["actividadPrincipal", "descripcionActividadPrincipal"]);
  const taxes = Array.isArray(c.impuestos) ? c.impuestos : [];
  return {
    cuit: formatCuit(cuit),
    name: pickString(c, ["nombre", "razonSocial", "nombreFantasia", "denominacion"]) ?? pickString(json, ["nombre", "razonSocial"]),
    legalForm: pickString(c, ["tipoClave", "tipoPersona", "tipoSociedad", "formaJuridica", "categoria"]) ?? null,
    province: pickString(dom, ["nombreProvincia", "provincia", "descripcionProvincia"]) ?? pickString(c, ["provincia"]),
    city: pickString(dom, ["localidad", "nombreLocalidad", "ciudad"]) ?? pickString(c, ["localidad"]),
    address: pickString(dom, ["direccion", "calle", "domicilio"]) ?? pickString(c, ["domicilioFiscal", "direccion"]),
    activity: activity ?? null,
    taxCondition: inferTaxCondition(c, taxes),
    adminEmail: pickString(c, ["emailAdministracion", "emailAdmin"]) ?? null,
    adminPhone: pickString(c, ["telefonoAdministracion", "telefonoAdmin"]) ?? null,
    purchasesEmail: pickString(c, ["emailCompras"]) ?? null,
    purchasesPhone: pickString(c, ["telefonoCompras"]) ?? null,
    source: "tangofactura",
  };
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}
