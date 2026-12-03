/**
 * ARCA "Libro IVA Digital" import files (RG 4597, ex Régimen de Información de
 * Compras y Ventas): fixed-width TXT, one record per line, CRLF.
 *
 *   arca-ventas-cbte       266 chars  LIBRO_IVA_DIGITAL_VENTAS_CBTE
 *   arca-ventas-alicuotas   62 chars  LIBRO_IVA_DIGITAL_VENTAS_ALICUOTAS
 *   arca-compras-cbte      325 chars  LIBRO_IVA_DIGITAL_COMPRAS_CBTE
 *   arca-compras-alicuotas  84 chars  LIBRO_IVA_DIGITAL_COMPRAS_ALICUOTAS
 *
 * Approximations (documented in docs and on the libros page):
 *  - Código de operación: "0" (no corresponde) or "E" when everything is exempt / 0%.
 *  - Percepciones/IIBB/municipales/internos are not itemized: all `other_taxes` go to "Otros tributos".
 *  - Comprobantes C (and purchases B) have no alícuota records; purchases B/C inform the total only.
 *  - Lines with rate 0 go to "Operaciones exentas"; unknown rates are informed as exempt too.
 *  - Amounts are in the comprobante's currency with its exchange rate (PES / DOL only).
 */
import type { DocType } from "@/lib/crm/documents";
import type { BookDocument } from "./books";

export type ArcaFile = "arca-ventas-cbte" | "arca-ventas-alicuotas" | "arca-compras-cbte" | "arca-compras-alicuotas";
export const ARCA_FILES: { id: ArcaFile; title: string; width: number }[] = [
  { id: "arca-ventas-cbte", title: "Ventas · Comprobantes", width: 266 },
  { id: "arca-ventas-alicuotas", title: "Ventas · Alícuotas", width: 62 },
  { id: "arca-compras-cbte", title: "Compras · Comprobantes", width: 325 },
  { id: "arca-compras-alicuotas", title: "Compras · Alícuotas", width: 84 },
];
export const isArcaFile = (v: string): v is ArcaFile => ARCA_FILES.some((f) => f.id === v);

const ALICUOTA_CODE: Record<string, string> = { "0": "0003", "10.5": "0004", "21": "0005", "27": "0006", "5": "0008", "2.5": "0009" };
const BASE: Partial<Record<DocType, number>> = {
  factura_venta: 1,
  nota_debito_venta: 2,
  nota_credito_venta: 3,
  factura_compra: 1,
  nota_debito_compra: 2,
  nota_credito_compra: 3,
};
const LETTER_OFFSET: Record<string, number> = { A: 0, B: 5, C: 10 };
const SALES: DocType[] = ["factura_venta", "nota_debito_venta", "nota_credito_venta"];
const PURCHASES: DocType[] = ["factura_compra", "nota_debito_compra", "nota_credito_compra"];

/** FA 001, ND A 002, NC A 003, FB 006, ND B 007, NC B 008, FC 011, ND C 012, NC C 013. */
export function cbteCode(type: DocType, letter: string | null): string | null {
  const base = BASE[type];
  const off = LETTER_OFFSET[(letter ?? "").toUpperCase()];
  if (base == null || off == null) return null;
  return String(base + off).padStart(3, "0");
}

const ascii = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/g, " ");
export const txt = (s: string | null | undefined, n: number) => ascii(s ?? "").slice(0, n).padEnd(n, " ");
export const num = (v: number | string, n: number) => String(Math.trunc(Math.abs(Number(v) || 0))).slice(-n).padStart(n, "0");
/** Unsigned, 2 implied decimals. */
export const amt = (v: number, n = 15) => String(Math.round(Math.abs(v) * 100)).padStart(n, "0").slice(-n);
const date = (iso: string) => iso.replaceAll("-", "").slice(0, 8);
const fxField = (rate: number) => String(Math.round(rate * 1e6)).padStart(10, "0").slice(-10);

export function buyerDoc(taxId: string | null): { code: string; id: string } {
  const digits = (taxId ?? "").replace(/\D/g, "");
  if (digits.length === 11) return { code: digits.startsWith("2") || digits.startsWith("3") ? "80" : "86", id: digits };
  if (digits.length >= 7 && digits.length <= 8) return { code: "96", id: digits };
  return { code: "99", id: "0" };
}

interface Split {
  taxed: { code: string; net: number; vat: number }[];
  exempt: number;
}
function split(d: BookDocument): Split {
  const map = new Map<string, { code: string; net: number; vat: number }>();
  let exempt = 0;
  for (const l of d.lines) {
    const rate = String(Number(l.vat_rate));
    const code = ALICUOTA_CODE[rate];
    if (!code || rate === "0") {
      exempt += Number(l.net) + (code ? 0 : Number(l.vat));
      continue;
    }
    const cur = map.get(code) ?? { code, net: 0, vat: 0 };
    cur.net += Number(l.net);
    cur.vat += Number(l.vat);
    map.set(code, cur);
  }
  return { taxed: [...map.values()], exempt };
}

const discriminates = (d: BookDocument, sales: boolean) => {
  const l = (d.letter ?? "").toUpperCase();
  return sales ? l === "A" || l === "B" : l === "A";
};
const currency = (d: BookDocument) => (d.currency === "USD" ? "DOL" : "PES");
const rateOf = (d: BookDocument) => (d.currency === "ARS" ? 1 : Number(d.fx_rate) || 1);

export interface ArcaResult {
  content: string;
  skipped: { id: string; reason: string }[];
  count: number;
}

export function buildArcaFile(file: ArcaFile, docs: BookDocument[]): ArcaResult {
  const sales = file.startsWith("arca-ventas");
  const types = sales ? SALES : PURCHASES;
  const lines: string[] = [];
  const skipped: ArcaResult["skipped"] = [];
  for (const d of docs) {
    if (!types.includes(d.type) || (d.status !== "issued" && d.status !== "authorized")) continue;
    const code = cbteCode(d.type, d.letter);
    if (!code) {
      skipped.push({ id: d.id, reason: `Letra ${d.letter ?? "—"} sin código ARCA` });
      continue;
    }
    if (!d.number) {
      skipped.push({ id: d.id, reason: "Sin número de comprobante" });
      continue;
    }
    const doc = buyerDoc(d.party.tax_id);
    const s = split(d);
    const disc = discriminates(d, sales);
    const taxed = disc ? s.taxed : [];
    const exempt = disc ? s.exempt : 0;
    const allExempt = disc && taxed.length === 0;
    const alic = allExempt ? [{ code: "0003", net: 0, vat: 0 }] : taxed;
    const op = allExempt ? "E" : "0";
    const total = Number(d.total);
    const other = Number(d.other_taxes);
    const noGravado = 0;
    const pv = num(d.point_of_sale, 5);
    const nro = num(d.number, 20);

    if (file === "arca-ventas-cbte") {
      lines.push(
        date(d.issue_date) + code + pv + nro + nro + doc.code + num(doc.id, 20) + txt(d.party.name || "CONSUMIDOR FINAL", 30) +
          amt(total) + amt(noGravado) + amt(0) + amt(exempt) + amt(0) + amt(0) + amt(0) + amt(0) +
          currency(d) + fxField(rateOf(d)) + String(alic.length && disc ? alic.length : 0).slice(-1) + op + amt(other) + "00000000",
      );
    } else if (file === "arca-ventas-alicuotas") {
      if (!disc) continue;
      for (const a of alic) lines.push(code + pv + nro + amt(a.net) + a.code + amt(a.vat));
    } else if (file === "arca-compras-cbte") {
      const credit = taxed.reduce((x, a) => x + a.vat, 0);
      lines.push(
        date(d.issue_date) + code + pv + nro + txt("", 16) + doc.code + num(doc.id, 20) + txt(d.party.name, 30) +
          amt(total) + amt(noGravado) + amt(exempt) + amt(0) + amt(0) + amt(0) + amt(0) + amt(0) +
          currency(d) + fxField(rateOf(d)) + String(disc ? alic.length : 0).slice(-1) + op + amt(credit) + amt(other) +
          "00000000000" + txt("", 30) + amt(0),
      );
    } else {
      if (!disc) continue;
      for (const a of alic) lines.push(code + pv + nro + doc.code + num(doc.id, 20) + amt(a.net) + a.code + amt(a.vat));
    }
  }
  return { content: lines.length ? `${lines.join("\r\n")}\r\n` : "", skipped, count: lines.length };
}
