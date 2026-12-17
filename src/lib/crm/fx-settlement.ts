/**
 * Diferencia de cambio + IVA (lógica de JC Agroinsumos).
 *
 * Cuando se factura en USD (o en pesos pactados a un TC) y se cobra/paga, parcial o
 * total, a otra cotización:
 *   1. Diferencia cotización = cotización destino (pago) − cotización origen (factura)
 *   2. Diferencia de cambio (neto) = diferencia cotización × USD a cancelar (neto)
 *   3. IVA diferencia de cambio = neto × 21 % (configurable)
 *   4. Total diferencia de cambio = neto + IVA → cuenta "DEUDORES DIF.CAMBIO"
 *   5. Pesos a cotización destino + IVA DC = USD a cancelar × cotización destino + IVA DC
 * Positivo (a favor de JC en ventas) → Nota de débito; negativo → Nota de crédito.
 * En compras se espeja igual que antes: sube el dólar → ND del proveedor.
 *
 * "USD a cancelar" se toma NETO: USD cancelados (con IVA) ÷ 1,21. Así el total de la
 * nota (neto + 21 %) coincide con la diferencia económica (USD con IVA × diferencia de TC)
 * y la cuenta corriente cierra, cualquiera sea la alícuota de la factura.
 */
import type { DocType } from "./documents";

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const r4 = (n: number) => Math.round((n + Number.EPSILON) * 10000) / 10000;

export const FX_DIFF_VAT_DEFAULT = 21;
export const FX_DIFF_ACCOUNT = "DEUDORES DIF.CAMBIO";

export interface FxDiffInput {
  side: "venta" | "compra";
  /** Cotización origen: TC de la factura. */
  originRate: number;
  /** Cotización destino: TC del día del cobro/pago. */
  destRate: number;
  /** USD (con IVA) que cancela este cobro/pago. */
  usdGross: number;
  /** Alícuota de IVA sobre la diferencia de cambio (default 21). */
  vatRate?: number;
}

export interface FxDiffBreakdown {
  originRate: number;
  destRate: number;
  /** 1. Diferencia cotización. */
  rateDiff: number;
  usdGross: number;
  /** 2. USD a cancelar (neto). */
  usdNet: number;
  /** 2. Diferencia de cambio neta (con signo). */
  net: number;
  vatRate: number;
  /** 3. IVA de la diferencia de cambio (con signo). */
  vat: number;
  /** 4. Total diferencia de cambio (con signo). */
  total: number;
  /** 5. Pesos a cotización destino + IVA DC. */
  pesified: number;
  /** Pesos que efectivamente entran/salen por los USD cancelados (USD con IVA × TC destino). */
  cashArs: number;
}

export interface FxDiffNote {
  type: DocType;
  net: number;
  vat: number;
  total: number;
  vatRate: number;
}

export function fxDifference(i: FxDiffInput): FxDiffBreakdown | null {
  if (!(i.originRate > 0) || !(i.destRate > 0)) return null;
  const vatRate = i.vatRate != null && i.vatRate >= 0 ? i.vatRate : FX_DIFF_VAT_DEFAULT;
  const usdGross = Math.max(0, i.usdGross);
  // USD a cancelar neto = USD cancelados (con IVA) sin el IVA de la diferencia (21 % por defecto).
  const usdNet = r4(usdGross / (1 + vatRate / 100));
  const rateDiff = r4(i.destRate - i.originRate);
  // Total exacto = USD cancelados (con IVA) × diferencia de cotización; neto e IVA se separan de ese total.
  const total = r2(usdGross * rateDiff);
  const net = r2(total / (1 + vatRate / 100));
  const vat = r2(total - net);
  const pesified = r2(usdNet * i.destRate + vat);
  return {
    originRate: i.originRate,
    destRate: i.destRate,
    rateDiff,
    usdGross: r4(usdGross),
    usdNet,
    net,
    vatRate,
    vat,
    total,
    pesified,
    cashArs: r2(usdGross * i.destRate),
  };
}

/** ND/NC a emitir por la diferencia (null si no hay diferencia). */
export function fxDifferenceNote(side: "venta" | "compra", b: FxDiffBreakdown | null): FxDiffNote | null {
  if (!b || Math.abs(b.total) < 0.01) return null;
  const up = b.total > 0;
  const type: DocType = side === "venta" ? (up ? "nota_debito_venta" : "nota_credito_venta") : up ? "nota_debito_compra" : "nota_credito_compra";
  return { type, net: Math.abs(b.net), vat: Math.abs(b.vat), total: Math.abs(b.total), vatRate: b.vatRate };
}

// ───────────────────────────────────────────── Compatibilidad (vista previa de saldos en dólares)

export interface SettlementInput {
  side: "venta" | "compra";
  totalArs: number;
  pendingArs: number;
  invoiceRate: number;
  usdPaid: number;
  paymentRate: number;
  vatBases: { rate: number; base: number }[];
}

export interface SettlementNoteLine {
  rate: number;
  net: number;
  vat: number;
}

export interface Settlement {
  usdValue: number;
  usdPending: number;
  arsToSettle: number;
  difference: number;
  note: { type: DocType; lines: SettlementNoteLine[]; net: number; vat: number; total: number } | null;
}

/** Splits a VAT-included amount across the invoice VAT rates; the total is exact. */
export function splitByVat(gross: number, bases: { rate: number; base: number }[]): SettlementNoteLine[] {
  const valid = bases.filter((b) => b.base > 0);
  if (!valid.length) return gross > 0 ? [{ rate: 0, net: r2(gross), vat: 0 }] : [];
  const weights = valid.map((b) => b.base * (1 + b.rate / 100));
  const sum = weights.reduce((s, w) => s + w, 0);
  let left = r2(gross);
  return valid
    .map((b, i) => {
      const g = i === valid.length - 1 ? left : r2((gross * weights[i]) / sum);
      left = r2(left - g);
      const net = r2(g / (1 + b.rate / 100));
      return { rate: b.rate, net, vat: r2(g - net) };
    })
    .filter((l) => l.net + l.vat > 0);
}

/**
 * Dólares pendientes de una factura en pesos y pesos para cancelarlos al TC del pago.
 * La nota sigue la lógica nueva (neto × diferencia de TC + IVA 21 %).
 */
export function fxSettlement(i: SettlementInput): Settlement | null {
  if (!(i.invoiceRate > 0) || !(i.paymentRate > 0)) return null;
  const usdValue = i.totalArs / i.invoiceRate;
  const usdPending = Math.max(0, usdValue - i.usdPaid);
  const arsToSettle = r2(usdPending * i.paymentRate);
  const difference = r2(arsToSettle - i.pendingArs);
  const b = fxDifference({
    side: i.side,
    originRate: i.invoiceRate,
    destRate: i.paymentRate,
    usdGross: usdPending,
  });
  const note0 = fxDifferenceNote(i.side, b);
  const note = note0 ? { type: note0.type, lines: [{ rate: note0.vatRate, net: note0.net, vat: note0.vat }], net: note0.net, vat: note0.vat, total: note0.total } : null;
  return { usdValue: r2(usdValue), usdPending: r2(usdPending), arsToSettle, difference: b ? b.total : difference, note };
}

/** Dollars cancelled by a list of applications (pesos applied ÷ rate of each payment). */
export function usdCancelled(apps: { amount: number; paymentRate: number | null }[], invoiceRate: number): number {
  return apps.reduce((s, a) => s + a.amount / (a.paymentRate && a.paymentRate > 0 ? a.paymentRate : invoiceRate), 0);
}
