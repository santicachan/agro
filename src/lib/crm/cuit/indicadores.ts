/**
 * Indicadores.ar — fallback when INDICADORES_API_KEY is set.
 * GET https://indicadores.ar/v1/empresa?cuit=...
 * Auth: header api-key (or Authorization: Bearer). Documented at https://indicadores.ar/api-empresas/docs
 *
 * A person's CUIT is answered with the persona ficha (ficha: "persona").
 * Fields: razón social / nombre, forma legal, jurisdicción (provincia), ciudad (localidad), actividad.
 */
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
  const fiscalAddress = typeof data.domicilio_fiscal === "string" ? data.domicilio_fiscal.trim() : null;
  const legalAddress = typeof data.domicilio_legal === "string" ? data.domicilio_legal.trim() : null;
  person.address =
    pickString(domicilio, ["direccion", "domicilio", "calle"]) ??
    (fiscalAddress || null) ??
    (legalAddress || null);
  person.activity =
    pickString(actividad, ["nombre", "descripcion", "actividad"]) ??
    pickString(data, ["actividad_nombre"]) ??
    pickString(fiscal, ["actividad"]);
  person.taxCondition = inferTaxCondition({ ...data, ...fiscal }, []);
  const contacto = asRecord(data.contacto);
  if (contacto) {
    person.adminEmail = pickString(contacto, ["email"]);
    person.adminPhone = pickString(contacto, ["telefono"]);
  }
  return person;
}
