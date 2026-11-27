import type { ColumnMapping, ImportCurrency, ImportDocType } from "./types";

export const normalizeHeader = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Internal column on Gestión sheets. Never stored, mapped or shown. */
const OMIT_HEADERS = new Set(["proveedor", "proveedores", "supplier", "vendor"]);

export function isOmittedHeader(header: string) {
  const n = normalizeHeader(header);
  return OMIT_HEADERS.has(n) || n.startsWith("proveedor ");
}

const normalize = normalizeHeader;

const ALIASES: Record<keyof ColumnMapping, string[]> = {
  date: ["fecha", "date", "emision", "f emision", "dia", "fec"],
  type: ["tipo", "type", "comprobante", "cbte", "documento", "doc", "clase"],
  number: ["numero", "nro", "n", "number", "folio", "nro cbte", "nro comprobante", "num"],
  pointOfSale: ["punto de venta", "pto vta", "pto venta", "pv", "pos", "sucursal", "punto", "ptes vta"],
  amount: ["importe", "total", "monto", "amount", "valor", "importe total"],
  debit: ["debe", "debito", "debit", "cargo"],
  credit: ["haber", "credito", "credit", "abono"],
  currency: ["moneda", "currency", "divisa"],
  description: ["descripcion", "detalle", "concepto", "observaciones", "nota", "glosa", "comentario"],
};

export function guessMapping(headers: string[]): ColumnMapping {
  const mapping: ColumnMapping = {};
  const used = new Set<string>();
  for (const [field, aliases] of Object.entries(ALIASES) as [keyof ColumnMapping, string[]][]) {
    for (const header of headers) {
      if (used.has(header)) continue;
      if (isOmittedHeader(header)) continue;
      const n = normalize(header);
      if (!n) continue;
      if (aliases.some((a) => n === a || n.startsWith(a + " ") || n.endsWith(" " + a))) {
        mapping[field] = header;
        used.add(header);
        break;
      }
    }
  }
  return mapping;
}

export function parseDocNumber(raw: string): { pointOfSale: number | null; number: number | null } {
  const t = raw.trim();
  const combo = t.match(/(\d{1,5})\s*[-/]\s*(\d{1,8})/);
  if (combo) return { pointOfSale: Number(combo[1]), number: Number(combo[2]) };
  const digits = t.replace(/[^\d]/g, "");
  if (digits) return { pointOfSale: null, number: Number(digits) };
  return { pointOfSale: null, number: null };
}

export function parseAmount(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return Math.round(raw * 100) / 100;
  if (raw instanceof Date) return null;
  if (raw == null) return null;
  let s = String(raw).trim();
  if (!s) return null;
  s = s.replace(/\s/g, "").replace(/[^\d,.\-]/g, "");
  if (!s || s === "-" || s === "." || s === ",") return null;
  if (s.includes(",") && s.includes(".")) {
    // 1.234,56 vs 1,234.56
    s = s.lastIndexOf(",") > s.lastIndexOf(".") ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (s.includes(",")) {
    const frac = s.split(",")[1] ?? "";
    s = frac.length === 3 && !s.includes(".") ? s.replace(",", "") : s.replace(",", ".");
  }
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

export function parseDate(raw: unknown): string | null {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const y = raw.getFullYear();
    const m = String(raw.getMonth() + 1).padStart(2, "0");
    const d = String(raw.getDate()).padStart(2, "0");
    if (y < 1990 || y > 2100) return null;
    return `${y}-${m}-${d}`;
  }
  if (typeof raw === "number" && raw > 20000 && raw < 80000) {
    // Excel serial, epoch 1899-12-30
    const ms = Date.UTC(1899, 11, 30) + Math.round(raw) * 86400000;
    return parseDate(new Date(ms));
  }
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/);
  if (dmy) {
    const dd = Number(dmy[1]);
    const mm = Number(dmy[2]);
    let yy = Number(dmy[3]);
    if (yy < 100) yy += yy >= 70 ? 1900 : 2000;
    if (mm < 1 || mm > 12 || dd < 1 || dd > 31 || yy < 1990 || yy > 2100) return null;
    return `${yy}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
  }
  return null;
}

export function parseCurrency(raw: unknown): ImportCurrency | null {
  const s = String(raw ?? "")
    .trim()
    .toUpperCase();
  if (!s) return null;
  if (s.includes("USD") || s === "U$S" || s === "US$" || s.includes("DOLAR") || s.includes("DÓLAR")) return "USD";
  if (s.includes("BRL") || s.includes("REAL")) return "BRL";
  if (s.includes("ARS") || s.includes("PESO") || s === "$") return "ARS";
  return null;
}

export function inferType(raw: string): ImportDocType | null {
  const n = normalize(raw);
  if (!n) return null;
  if (/\b(apertura|saldo inicial|saldos? inicial(?:es)?|balance inicial)\b/.test(n)) return "apertura";
  if (/\b(nota de credito de compra|nc de compra|nc compra|nc c)\b/.test(n)) return "nota_credito_compra";
  if (/\b(nota de debito de compra|nd de compra|nd compra|nd c)\b/.test(n)) return "nota_debito_compra";
  if (/\b(nota de credito|nc venta|n cred|nc)\b/.test(n)) return "nota_credito_venta";
  if (/\b(nota de debito|nd venta|n deb|nd)\b/.test(n)) return "nota_debito_venta";
  if (/\b(factura de compra|fc compra|fc c|fac compra)\b/.test(n)) return "factura_compra";
  if (/\b(orden de pago|\bop\b|pago a proveedor)\b/.test(n)) return "orden_pago";
  if (/\b(recibo|cobro|\brc\b|\brto\b)\b/.test(n) && !/\bremito\b/.test(n)) return "recibo";
  if (/\b(factura|fac|\bfc\b|\bfact\b)\b/.test(n)) return "factura_venta";
  return null;
}

export function cell(row: Record<string, unknown>, key?: string): unknown {
  if (!key) return undefined;
  return row[key];
}
