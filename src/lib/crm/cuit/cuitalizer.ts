/**
 * Cuitalizer — primary CUIT lookup when CUITALIZER_API_KEY is set.
 * POST https://api.cuitalizer.com.ar/api/v1/contribuyente/consultar
 * Auth: header X-API-Key. Costs 1 credit. Documented at https://cuitalizer.com.ar/docs
 *
 * Fields: razón social, tipo/forma jurídica, provincia, localidad, actividad, domicilio.
 */
import type { CuitLookupResult, CuitPerson, CuitProvider } from "./types";
import { asRecord, fetchJson } from "./http";
import { addressFromParts, emptyPerson, inferLegalForm, inferTaxCondition, pickString } from "./map";

const URL = "https://api.cuitalizer.com.ar/api/v1/contribuyente/consultar";

export function isCuitalizerConfigured() {
  return Boolean(process.env.CUITALIZER_API_KEY?.trim());
}

export const cuitalizerProvider: CuitProvider = {
  id: "cuitalizer",
  label: "Cuitalizer",
  available: isCuitalizerConfigured,
  async lookup(cuit: string): Promise<CuitLookupResult> {
    const key = process.env.CUITALIZER_API_KEY?.trim();
    if (!key) return { ok: false, error: "" };
    const res = await fetchJson(URL, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-API-Key": key,
      },
      body: JSON.stringify({ cuit }),
    });
    if (!res.ok || res.status >= 400) return { ok: false, error: "" };
    const json = asRecord(res.json);
    if (!json) return { ok: false, error: "" };
    if (json.success === false) return { ok: false, error: "" };
    const data = asRecord(json.data) ?? asRecord(json.contribuyente) ?? json;
    const person = mapCuitalizer(cuit, data);
    if (!person.name) return { ok: false, error: "" };
    return { ok: true, person };
  },
};

export function mapCuitalizer(cuit: string, data: Record<string, unknown>): CuitPerson {
  const person = emptyPerson(cuit, "cuitalizer");
  const firstDom = Array.isArray(data.domicilios) ? asRecord(data.domicilios[0]) : null;
  const legalRaw =
    pickString(data, ["formaJuridica", "tipoSociedad", "tipoPersona"]) ??
    pickString(firstDom ?? {}, []);
  person.name = pickString(data, ["razonSocial", "nombre", "denominacion"]);
  person.legalForm = inferLegalForm(cuit, legalRaw);
  person.province =
    pickString(data, ["domicilioProvincia", "provincia"]) ?? pickString(firstDom ?? {}, ["provincia"]);
  person.city =
    pickString(data, ["domicilioLocalidad", "localidad"]) ?? pickString(firstDom ?? {}, ["localidad"]);
  person.address =
    addressFromParts(
      pickString(data, ["domicilioCalle"]) ?? pickString(firstDom ?? {}, ["calle"]),
      pickString(data, ["domicilioNumero"]) ?? pickString(firstDom ?? {}, ["numero"]),
    ) ?? pickString(firstDom ?? {}, ["direccion"]);
  person.activity = pickString(data, ["actividadPrincipalDescripcion", "actividadPrincipal", "actividad"]);
  person.taxCondition = inferTaxCondition(data, Array.isArray(data.impuestos) ? data.impuestos : []);
  return person;
}
