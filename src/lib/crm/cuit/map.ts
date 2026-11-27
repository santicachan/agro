import { formatCuit } from "@/lib/crm/documents";
import type { TaxCondition } from "@/lib/crm/documents";
import type { CuitPerson } from "./types";
import { asRecord } from "./http";

/** CUIT prefixes issued to natural persons (AFIP/ARCA). */
const PHYSICAL_PREFIXES = new Set(["20", "23", "24", "27"]);

const SOURCE_LABELS: Record<string, string> = {
  cuitalizer: "Cuitalizer",
  indicadores: "Indicadores.ar",
  consultacuit: "el padrón público (ConsultaCUIT)",
};

export function pickString(obj: Record<string, unknown>, keys: string[]): string | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return null;
}

/** Best-effort IVA condition from taxes / flags. Left blank when unsure. */
export function inferTaxCondition(c: Record<string, unknown>, taxes: unknown[]): TaxCondition | null {
  const situacion = asRecord(c.situacion_fiscal) ?? {};
  const iva =
    pickString(situacion, ["iva", "condicionIva", "condicion_iva"]) ??
    pickString(c, ["iva", "condicionIva", "condicion_iva"]);
  const mono =
    pickString(situacion, ["monotributo"]) ??
    pickString(c, ["monotributo"]) ??
    pickString(asRecord(c.codigos_crudos) ?? {}, ["monotributo"]);
  if (isActiveMonotributo(mono)) return "MONO";
  if (iva && /exento/i.test(iva)) return "EX";
  if (iva && /responsable inscripto|^ri$|^ac$/i.test(iva)) return "RI";

  const blob = `${JSON.stringify(c).toLowerCase()} ${JSON.stringify(taxes).toLowerCase()}`;
  if (/iva[_\s-]?exento|exento de iva/.test(blob)) return "EX";
  if (/iva[_\s-]?responsable inscripto|responsable inscripto/.test(blob)) return "RI";
  const ids = taxes.map((t) => {
    const rec = t && typeof t === "object" ? (t as Record<string, unknown>) : {};
    return String(rec.idImpuesto ?? rec.id ?? rec.impuesto ?? "");
  });
  // AFIP tax id 30 = IVA; 20 = monotributo (commonly referenced).
  if (ids.includes("20") || ids.includes("32")) return "MONO";
  if (ids.includes("30")) return "RI";
  return null;
}

function isActiveMonotributo(value: string | null): boolean {
  if (!value) return false;
  const v = value.trim().toLowerCase();
  if (!v || v === "ni" || v === "00" || v === "n" || v.startsWith("no ")) return false;
  return true;
}

export function isPhysicalPersonCuit(cuit: string): boolean {
  return PHYSICAL_PREFIXES.has(cuit.replace(/\D/g, "").slice(0, 2));
}

/**
 * Tipo de sociedad / persona. Prefixes 20/23/24/27 are always "Persona física".
 * Otherwise prefer the source legal form; map bare FISICA/JURIDICA labels.
 */
export function inferLegalForm(cuit: string, raw?: string | null): string | null {
  if (isPhysicalPersonCuit(cuit)) return "Persona física";
  if (!raw || !raw.trim()) return null;
  const n = raw.trim();
  if (/f[ií]sica|humana/i.test(n)) return "Persona física";
  if (/^jur[ií]dica$/i.test(n) || /^persona jur[ií]dica$/i.test(n)) return "Persona jurídica";
  return n;
}

export function emptyPerson(cuit: string, source: string): CuitPerson {
  const digits = cuit.replace(/\D/g, "");
  return {
    cuit: formatCuit(digits),
    name: null,
    legalForm: inferLegalForm(digits, null),
    province: null,
    city: null,
    address: null,
    activity: null,
    taxCondition: null,
    adminEmail: null,
    adminPhone: null,
    purchasesEmail: null,
    purchasesPhone: null,
    source,
  };
}

/** First non-empty value wins (callers should pass the preferred source first). */
export function mergePersons(base: CuitPerson, extra: CuitPerson): CuitPerson {
  const sources = [...new Set([...base.source.split("+"), ...extra.source.split("+")].map((s) => s.trim()).filter(Boolean))];
  return {
    cuit: base.cuit || extra.cuit,
    name: base.name || extra.name,
    legalForm: base.legalForm || extra.legalForm,
    province: base.province || extra.province,
    city: base.city || extra.city,
    address: base.address || extra.address,
    activity: base.activity || extra.activity,
    taxCondition: base.taxCondition || extra.taxCondition,
    adminEmail: base.adminEmail || extra.adminEmail,
    adminPhone: base.adminPhone || extra.adminPhone,
    purchasesEmail: base.purchasesEmail || extra.purchasesEmail,
    purchasesPhone: base.purchasesPhone || extra.purchasesPhone,
    source: sources.join("+"),
  };
}

export function hasCoreFields(person: CuitPerson): boolean {
  return Boolean(person.name && person.legalForm && person.province && person.city && person.activity);
}

export function sourceLabel(source: string): string {
  const parts = source
    .split("+")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => SOURCE_LABELS[s] ?? s);
  if (parts.length === 0) return "el padrón";
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return `${parts[0]} y ${parts[1]}`;
  return `${parts.slice(0, -1).join(", ")} y ${parts[parts.length - 1]}`;
}

export function addressFromParts(...parts: Array<string | null | undefined>): string | null {
  const joined = parts
    .map((p) => (p ?? "").trim())
    .filter(Boolean)
    .join(" ")
    .trim();
  return joined || null;
}

export { asRecord };
