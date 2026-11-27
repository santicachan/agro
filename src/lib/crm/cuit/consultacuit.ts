/**
 * ConsultaCUIT — free no-key last fallback (padrón AFIP/ARCA publicado).
 * GET https://consultacuit.fluxorhub.com/v1/cuit/{cuit}
 * Docs: https://consultacuit.fluxorhub.com/api
 *
 * Fields: denominación (nombre / razón social), tipo de persona, condición IVA.
 * Does not publish provincia, localidad or actividad.
 */
import type { CuitLookupResult, CuitPerson, CuitProvider } from "./types";
import { asRecord, fetchJson } from "./http";
import { emptyPerson, inferLegalForm, inferTaxCondition, pickString } from "./map";

const BASE = "https://consultacuit.fluxorhub.com/v1/cuit";
const UA = "CampagroxCRM/1.0 (+https://campagrox.vercel.app)";

export const consultaCuitProvider: CuitProvider = {
  id: "consultacuit",
  label: "Padrón público (ConsultaCUIT)",
  available: () => process.env.CUIT_PROVIDER !== "none",
  async lookup(cuit: string): Promise<CuitLookupResult> {
    const res = await fetchJson(`${BASE}/${cuit}`, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": UA,
      },
    });
    if (!res.ok || res.status >= 400) return { ok: false, error: "" };
    const json = asRecord(res.json);
    if (!json || json.encontrado === false) return { ok: false, error: "" };
    const person = mapConsultaCuit(cuit, json);
    if (!person.name) return { ok: false, error: "" };
    return { ok: true, person };
  },
};

export function mapConsultaCuit(cuit: string, data: Record<string, unknown>): CuitPerson {
  const person = emptyPerson(cuit, "consultacuit");
  const situacion = asRecord(data.situacion_fiscal) ?? {};
  person.name = pickString(data, ["denominacion", "razonSocial", "nombre"]);
  person.legalForm = inferLegalForm(cuit, pickString(data, ["tipo_persona", "tipoPersona"]));
  person.taxCondition = inferTaxCondition({ ...data, ...situacion }, []);
  return person;
}
