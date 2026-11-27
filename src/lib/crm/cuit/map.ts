import type { TaxCondition } from "@/lib/crm/documents";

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
  const blob = `${JSON.stringify(c).toLowerCase()} ${JSON.stringify(taxes).toLowerCase()}`;
  if (/iva[_\s-]?exento|exento de iva/.test(blob)) return "EX";
  if (/monotribut/.test(blob)) return "MONO";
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
