export const IMPORT_TYPES = [
  "factura_venta",
  "nota_credito_venta",
  "nota_debito_venta",
  "recibo",
  "factura_compra",
  "nota_credito_compra",
  "nota_debito_compra",
  "orden_pago",
  "apertura",
] as const;

export type ImportDocType = (typeof IMPORT_TYPES)[number];

export const IMPORT_TYPE_LABEL: Record<ImportDocType, string> = {
  factura_venta: "Factura de venta (X)",
  nota_credito_venta: "Nota de crédito (X)",
  nota_debito_venta: "Nota de débito (X)",
  recibo: "Recibo",
  factura_compra: "Factura de compra (X)",
  nota_credito_compra: "NC de proveedor (X)",
  nota_debito_compra: "ND de proveedor (X)",
  orden_pago: "Orden de pago",
  apertura: "Saldo de apertura",
};

export type ImportCurrency = "ARS" | "USD" | "BRL";

export interface ProposedLine {
  description: string;
  quantity: number;
  unitPrice: number;
  total: number;
  /** ENTREGAS or similar. Never includes PROVEEDOR. */
  notes?: string;
}

export interface ProposedMovement {
  /** Client-side id, stable across edits. */
  id: string;
  issueDate: string;
  type: ImportDocType;
  pointOfSale: number | null;
  /** Original number if the sheet had one. Stored in meta; the DB auto-numbers. */
  number: number | null;
  amount: number;
  currency: ImportCurrency;
  description: string;
  openingBalance?: boolean;
  warnings: string[];
  lines?: ProposedLine[];
  /** Tipo de cambio (pagos). */
  fxRate?: number | null;
  usdAmount?: number | null;
  beneficiary?: string;
  originalRef?: string;
}

export interface ColumnMapping {
  date?: string;
  type?: string;
  number?: string;
  pointOfSale?: string;
  amount?: string;
  debit?: string;
  credit?: string;
  currency?: string;
  description?: string;
}

export interface Reconciliation {
  salesTotal: number;
  paymentsTotal: number;
  computedBalance: number;
  sheetDebe: number | null;
  mismatch: boolean;
}

export interface ParseResult {
  rows: ProposedMovement[];
  mapping: ColumnMapping;
  headers: string[];
  fileName: string;
  source: "gestion-sheet" | "excel" | "csv" | "pdf-text" | "ocr" | "manual";
  ocr: { configured: boolean; provider: string | null; message?: string };
  textPreview?: string;
  warnings: string[];
  reconciliation: Reconciliation;
}

export const MAX_IMPORT_BYTES = 20 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 500;

export const RECONCILE_TOLERANCE = 0.05;

export function reconcile(rows: ProposedMovement[], sheetDebe: number | null): Reconciliation {
  const salesTotal = round2(rows.filter((r) => isSale(r.type)).reduce((s, r) => s + Math.abs(r.amount), 0));
  const paymentsTotal = round2(rows.filter((r) => isPayment(r.type)).reduce((s, r) => s + Math.abs(r.amount), 0));
  const computedBalance = round2(salesTotal - paymentsTotal);
  const mismatch = sheetDebe != null && Math.abs(computedBalance - sheetDebe) > RECONCILE_TOLERANCE;
  return { salesTotal, paymentsTotal, computedBalance, sheetDebe, mismatch };
}

/** Sign in the client's cuenta corriente: +1 increases what they owe us. */
export function importSign(type: ImportDocType): 1 | -1 | 0 {
  switch (type) {
    case "factura_venta":
    case "nota_debito_venta":
    case "nota_credito_compra":
    case "orden_pago":
    case "apertura":
      return 1;
    case "nota_credito_venta":
    case "recibo":
    case "factura_compra":
    case "nota_debito_compra":
      return -1;
    default:
      return 0;
  }
}

export function isSale(type: ImportDocType) {
  return importSign(type) > 0;
}

export function isPayment(type: ImportDocType) {
  return importSign(type) < 0;
}

export function round2(n: number) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
