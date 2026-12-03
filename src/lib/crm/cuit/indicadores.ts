/**
 * Indicadores.ar — PRIMARY source when INDICADORES_API_KEY is set (1 credit per ficha;
 * errors and 404 are free; the same query repeated within 5 minutes is not charged).
 * GET https://indicadores.ar/v1/empresa?cuit=...
 * Auth: header api-key (or Authorization: Bearer). Documented at https://indicadores.ar/api-empresas/docs
 *
 * A person's CUIT is answered with the persona ficha (ficha: "persona").
 * Fields: razón social / nombre, forma legal, jurisdicción (provincia), ciudad (localidad), actividad.
 */
import type { TaxCondition } from "@/lib/crm/documents";
import type { CuitLookupResult, CuitPerson, CuitProvider } from "./types";
import { asRecord, fetchJson } from "./http";
import { emptyPerson, inferLegalForm, inferTaxCondition, pickString } from "./map";

const URL = "https://indicadores.ar/v1/empresa";

export function isIndicadoresConfigured() {
  return Boolean(process.env.INDICADORES_API_KEY?.trim());
}

export const indicadoresProvider: CuitProvider = {
  id: "indicadores",
  label: "Indicadores.ar",
  available: isIndicadoresConfigured,
  async lookup(cuit: string): Promise<CuitLookupResult> {
    const key = process.env.INDICADORES_API_KEY?.trim();
    if (!key) return { ok: false, error: "" };
    const res = await fetchJson(`${URL}?cuit=${encodeURIComponent(cuit)}`, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "api-key": key,
      },
    });
    if (!res.ok || res.status >= 400) return { ok: false, error: "" };
    const json = asRecord(res.json);
    if (!json) return { ok: false, error: "" };
    const person = mapIndicadores(cuit, json);
    if (!person.name) return { ok: false, error: "" };
    return { ok: true, person };
  },
};

export function mapIndicadores(cuit: string, data: Record<string, unknown>): CuitPerson {
  const person = emptyPerson(cuit, "indicadores");
  const fiscal = asRecord(data.fiscal) ?? {};
  const actividad =
    asRecord(data.actividad) ??
    asRecord(fiscal.actividad) ??
    (Array.isArray(data.actividades) ? asRecord(data.actividades[0]) : null) ??
    {};
  const domicilio =
    asRecord(data.domicilio) ??
    asRecord(fiscal.domicilio) ??
    asRecord(data.domicilio_fiscal) ??
    {};

  person.name = pickString(data, ["razon_social", "nombre_completo", "nombre", "denominacion"]);
  const legalRaw =
    pickString(data, ["forma_legal", "tipo_persona", "tipoPersona", "formaJuridica"]) ??
    pickString(fiscal, ["forma_legal", "tipo_persona"]);
  person.legalForm = inferLegalForm(cuit, legalRaw);
  person.province =
    pickString(data, ["jurisdiccion", "provincia"]) ??
    pickString(fiscal, ["jurisdiccion", "provincia"]) ??
    pickString(domicilio, ["provincia", "jurisdiccion"]);
  person.city =
    pickString(data, ["ciudad", "localidad"]) ??
    pickString(fiscal, ["ciudad", "localidad"]) ??
    pickString(domicilio, ["localidad", "ciudad"]);
  // Persona ficha (real response, Dec 2026): fiscal.domicilio is ONE string
  // "CALLE 123 Piso:4, LOCALIDAD, PROVINCIA" and fiscal.actividad is a string.
  const fiscalDomStr = typeof fiscal.domicilio === "string" ? fiscal.domicilio.trim() : null;
  if (fiscalDomStr) {
    const parts = fiscalDomStr.split(",").map((x) => x.trim()).filter(Boolean);
    if (parts.length >= 3) {
      person.province = person.province ?? parts[parts.length - 1];
      person.city = person.city ?? parts[parts.length - 2];
    }
  }
  const fiscalAddress = typeof data.domicilio_fiscal === "string" ? data.domicilio_fiscal.trim() : null;
  const legalAddress = typeof data.domicilio_legal === "string" ? data.domicilio_legal.trim() : null;
  person.address =
    pickString(domicilio, ["direccion", "domicilio", "calle"]) ??
    (fiscalAddress || null) ??
    (legalAddress || null) ??
    (fiscalDomStr ? fiscalDomStr.split(",").map((x) => x.trim()).filter(Boolean).slice(0, -2).join(", ") || fiscalDomStr : null);
  person.activity =
    pickString(actividad, ["nombre", "descripcion", "actividad"]) ??
    pickString(data, ["actividad_nombre"]) ??
    pickString(fiscal, ["actividad"]);
  person.taxCondition = conditionFromIndicadores(fiscal) ?? inferTaxCondition({ ...data, ...fiscal }, []);
  const contacto = asRecord(data.contacto);
  if (contacto) {
    person.adminEmail = pickString(contacto, ["email"]);
    person.adminPhone = pickString(contacto, ["telefono"]);
  }
  return person;
}

/**
 * fiscal.condicion (persona): responsable_inscripto | monotributo | autonomo …
 * fiscal.iva (ARCA code): AC responsable inscripto, EX exento, NI/NA/XN/AN no inscripto.
 */
function conditionFromIndicadores(fiscal: Record<string, unknown>): TaxCondition | null {
  const cond = typeof fiscal.condicion === "string" ? fiscal.condicion.toLowerCase() : "";
  if (cond.includes("monotribut")) return "MONO";
  if (cond.includes("responsable_inscripto") || cond.includes("responsable inscripto")) return "RI";
  const iva = typeof fiscal.iva === "string" ? fiscal.iva.trim().toUpperCase() : "";
  if (iva === "AC") return "RI";
  if (iva === "EX" || iva === "XN") return "EX";
  if (typeof fiscal.monotributo_categoria === "string" && fiscal.monotributo_categoria.trim()) return "MONO";
  return null;
}
