/**
 * Pure builders for the `create_document` RPC. Shared by the server actions and
 * the demo seed script so both produce exactly the same documents.
 */
import { DOC_TYPES, computeTotals, invoiceLetter, type DocType, type LineInput, type TaxCondition } from "./documents";
import { FX_DIFF_ACCOUNT, fxDifference, fxDifferenceNote } from "./fx-settlement";
import { ledgerLetter, type Ledger } from "./ledger";

export interface OrgInfo {
  id: string;
  base_currency: string;
  tax_condition: TaxCondition | null;
  arca_config?: { pointOfSale?: number } | null;
}

export interface PartyInfo {
  id: string;
  tax_condition: TaxCondition | null;
}

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function defaultPointOfSale(org: OrgInfo) {
  return Number(org.arca_config?.pointOfSale) || 1;
}

/**
 * Letter: sales use our condition as issuer; purchases use the supplier as issuer.
 * In the Gestión ledger every invoice/note is a "Factura X" (letter X).
 */
export function letterFor(type: DocType, org: OrgInfo, party: PartyInfo, ledger: Ledger = "blanco") {
  const meta = DOC_TYPES[type];
  if (meta.payment || type === "remito" || type === "canje") return null;
  const orgCond = (org.tax_condition ?? "RI") as TaxCondition;
  const partyCond = (party.tax_condition ?? "CF") as TaxCondition;
  const fiscal = meta.side === "venta" ? invoiceLetter(orgCond, partyCond) : invoiceLetter(partyCond === "CF" ? "MONO" : partyCond, orgCond);
  return ledgerLetter(ledger, fiscal);
}

export type LineRpcInput = LineInput & { unit?: string; productId?: string | null; lotNumber?: string | null; lotExpiry?: string | null };

export function linesToRpc(lines: LineRpcInput[]) {
  return lines.map((l) => {
    const net = r2(l.quantity * l.unitPrice);
    return {
      product_id: l.productId ?? null,
      description: l.description,
      quantity: l.quantity,
      unit: l.unit ?? "u",
      unit_price: l.unitPrice,
      vat_rate: l.vatRate,
      net,
      vat: r2((net * l.vatRate) / 100),
      lot_number: l.lotNumber || null,
      lot_expiry: l.lotExpiry || null,
    };
  });
}

export interface DocumentInput {
  type: DocType;
  issueDate: string;
  dueDate?: string | null;
  currency: string;
  fxRate: number;
  pointOfSale?: number;
  /** Supplier's own number for purchase documents. Sales are numbered automatically. */
  number?: number | null;
  otherTaxes?: number;
  notes?: string | null;
  sourceDocumentId?: string | null;
  lines: LineRpcInput[];
  /** How the document is paid (unified medio de pago) and the exact terms. */
  paymentMethod?: DocPaymentMethod | null;
  paymentTerms?: string | null;
  /** Purchase invoices: the issuer's invoice number as printed (free text). */
  issuerInvoiceNumber?: string | null;
  attachmentPath?: string | null;
  attachmentName?: string | null;
  /** Debit notes: required reason. */
  ndReason?: NdReason | null;
  ndReasonDetail?: string | null;
  bankAccountId?: string | null;
  /** For NC: cancel this amount (in the source invoice currency) of the source invoice. */
  applyToSource?: number | null;
  /** Blanco (formal) or Gestión (internal, Factura X). */
  ledger?: Ledger;
  /** Base currency per USD on the issue day, to show the account in dollars. */
  usdRate?: number | null;
  /** Official BCRA rate (Com. A 3500) of the issue day and the date it was published. */
  bcra?: { rate: number; date: string } | null;
  meta?: Record<string, unknown>;
  /**
   * When true, keep `number` even for sales (imports). Default is false: sales are
   * auto-numbered by the database trigger and any original number should go in meta.
   */
  preserveNumber?: boolean;
}

export function buildDocumentRpc(org: OrgInfo, party: PartyInfo, d: DocumentInput) {
  const totals = computeTotals(d.lines, d.otherTaxes ?? 0);
  const foreign = d.currency !== org.base_currency;
  const ledger = d.ledger ?? "blanco";
  return {
    p_doc: {
      org_id: org.id,
      party_id: party.id,
      type: d.type,
      ledger,
      letter: letterFor(d.type, org, party, ledger),
      point_of_sale: d.pointOfSale ?? (DOC_TYPES[d.type].side === "compra" ? 1 : defaultPointOfSale(org)),
      // Manual numbering: keep the number the user typed. The DB trigger only
      // auto-assigns when this is null (optional fallback until points of sale are configured).
      number: d.number ?? null,
      issue_date: d.issueDate,
      due_date: d.dueDate ?? null,
      currency: d.currency,
      fx_rate: foreign ? d.fxRate : 1,
      net: totals.net,
      vat: totals.vat,
      other_taxes: d.otherTaxes ?? 0,
      total: totals.total,
      status: "issued",
      source_document_id: d.sourceDocumentId ?? null,
      notes: d.notes ?? null,
      usd_rate: d.currency === "USD" ? d.fxRate : d.usdRate && d.usdRate > 0 ? d.usdRate : (d.bcra?.rate ?? null),
      bcra_rate: d.bcra?.rate ?? null,
      bcra_rate_date: d.bcra?.date ?? null,
      meta: d.meta ?? {},
      payment_method: d.paymentMethod ?? null,
      payment_terms: d.paymentTerms ?? null,
      issuer_invoice_number: d.issuerInvoiceNumber ?? null,
      attachment_path: d.attachmentPath ?? null,
      attachment_name: d.attachmentName ?? null,
      nd_reason: d.ndReason ?? null,
      nd_reason_detail: d.ndReasonDetail ?? null,
      bank_account_id: d.bankAccountId ?? null,
    },
    p_lines: linesToRpc(d.lines),
    p_payments: [],
    p_applications:
      d.sourceDocumentId && d.applyToSource && d.applyToSource > 0
        ? [{ invoice_document_id: d.sourceDocumentId, amount: r2(d.applyToSource), fx_rate: 1 }]
        : [],
    p_fx_notes: [],
  };
}

export interface InvoiceForPayment {
  id: string;
  type: DocType;
  letter: string | null;
  point_of_sale: number;
  number: number;
  currency: string;
  fx_rate: number;
  total: number;
  lines: { vat_rate: number; net: number }[];
  /** Pesos per USD of the invoice day (peso invoices priced in dollars). */
  usd_rate?: number | null;
  /** Pending in the invoice currency (needed to settle). */
  pending?: number | null;
  /** Dollars already cancelled by earlier payments. */
  usd_paid?: number | null;
}

/**
 * Unified medios de pago, the same list everywhere (facturar, cobrar, orden de pago).
 * "retencion" is only offered in cobros / órdenes de pago (withholdings).
 */
export const UNIFIED_PAYMENT_METHODS = ["contado", "efectivo", "cheque_30", "cheque_60", "cheque_90", "canje", "tarjeta"] as const;
export type UnifiedPaymentMethod = (typeof UNIFIED_PAYMENT_METHODS)[number];
/** Methods accepted for new cobros / pagos. */
export const PAYMENT_METHODS = [...UNIFIED_PAYMENT_METHODS, "retencion"] as const;
/** Old values still present in existing rows (shown, not offered). */
export const LEGACY_PAYMENT_METHODS = ["transferencia", "cheque", "echeq", "granos", "insumo", "vehiculo"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number] | (typeof LEGACY_PAYMENT_METHODS)[number];
export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  contado: "Contado",
  efectivo: "Efectivo",
  cheque_30: "Cheque 30 días",
  cheque_60: "Cheque 60 días",
  cheque_90: "Cheque 90 días",
  canje: "Canje",
  tarjeta: "Tarjeta / Nera",
  retencion: "Retención / percepción",
  transferencia: "Transferencia",
  cheque: "Cheque",
  echeq: "eCheq",
  granos: "Granos (canje)",
  insumo: "Insumo",
  vehiculo: "Vehículo",
};
/** Document-level "Tipo de pago": a unified method or a combination of several. */
export const DOC_PAYMENT_METHODS = [...UNIFIED_PAYMENT_METHODS, "mixto"] as const;
export type DocPaymentMethod = (typeof DOC_PAYMENT_METHODS)[number];
export const DOC_PAYMENT_METHOD_LABEL: Record<DocPaymentMethod, string> = {
  ...(Object.fromEntries(UNIFIED_PAYMENT_METHODS.map((m) => [m, PAYMENT_METHOD_LABEL[m]])) as Record<UnifiedPaymentMethod, string>),
  mixto: "Combinado (detallar abajo)",
};
export const CHEQUE_METHODS: readonly string[] = ["cheque", "echeq", "cheque_30", "cheque_60", "cheque_90"];
export const chequeDays = (m: string) => (m === "cheque_30" ? 30 : m === "cheque_60" ? 60 : m === "cheque_90" ? 90 : null);

export const WITHHOLDING_TYPES = ["iibb", "ganancias", "percepcion", "iva", "suss", "otra"] as const;
export type WithholdingType = (typeof WITHHOLDING_TYPES)[number];
export const WITHHOLDING_LABEL: Record<WithholdingType, string> = {
  iibb: "Retención IIBB",
  ganancias: "Retención Ganancias",
  percepcion: "Percepción",
  iva: "Retención IVA",
  suss: "Retención SUSS",
  otra: "Otra",
};

export const ND_REASONS = ["cheque_rechazado", "diferencia_cambio", "gastos_administrativos", "otros"] as const;
export type NdReason = (typeof ND_REASONS)[number];
export const ND_REASON_LABEL: Record<NdReason, string> = {
  cheque_rechazado: "Cheque rechazado",
  diferencia_cambio: "Diferencia de cambio",
  gastos_administrativos: "Gastos administrativos",
  otros: "Otros",
};

export interface PaymentItemInput {
  method: PaymentMethod;
  amount: number;
  reference?: string | null;
  /** Observación (required for canje: what is delivered). */
  notes?: string | null;
  withholdingType?: WithholdingType | null;
  withholdingNumber?: string | null;
  swapId?: string | null;
  bankAccountId?: string | null;
  chequeId?: string | null;
  cheque?: { bank: string; number: string; drawerName?: string | null; drawerTaxId?: string | null; paymentDate?: string | null; electronic?: boolean } | null;
}

export interface PaymentInput {
  type: "recibo" | "orden_pago";
  issueDate: string;
  /** Base currency per USD on the payment day (BCRA by default). */
  fxRate: number;
  /**
   * Currency the items are received/paid in. Dollars are converted to pesos at
   * `fxRate`: the receipt / payment order is always in the base currency.
   */
  currency?: string;
  ledger?: Ledger;
  notes?: string | null;
  items: PaymentItemInput[];
  /**
   * amount: pesos applied (or the invoice currency for legacy USD invoices).
   * settle: cancel the invoice's dollar value at `fxRate` and issue the ND/NC
   * for the exchange difference (amount is then computed here).
   */
  applications: { invoiceId: string; amount: number; settle?: boolean }[];
  autoFxNotes?: boolean;
  /** IVA sobre la diferencia de cambio (default 21). */
  fxVatRate?: number;
  number?: number | null;
  pointOfSale?: number;
  meta?: Record<string, unknown>;
}

/**
 * Receipt / payment order. For invoices in foreign currency cancelled at a
 * different exchange rate, it adds a debit (or credit) note per VAT rate that is
 * created and applied in the same transaction, so the invoice ends fully paid
 * and the cuenta corriente balances.
 */
/**
 * Pesos per unit of the invoice currency (applications.fx_rate). Receipts and
 * payment orders are always in the base currency, so a peso invoice → 1 and a
 * (legacy) USD invoice → the payment-day rate.
 */
export function applicationRate(invoiceCurrency: string, baseCurrency: string, fxRate: number) {
  return invoiceCurrency === baseCurrency ? 1 : fxRate;
}

const docLabel = (inv: InvoiceForPayment) => `${inv.letter ?? ""} ${String(inv.point_of_sale).padStart(5, "0")}-${String(inv.number).padStart(8, "0")}`.trim();

export function buildPaymentRpc(org: OrgInfo, party: PartyInfo, p: PaymentInput, invoices: InvoiceForPayment[]) {
  const side = p.type === "recibo" ? "venta" : "compra";
  const ledger = p.ledger ?? "blanco";
  const base = org.base_currency;
  const currency = p.currency ?? base;
  const inForeign = currency !== base;
  if (inForeign && !(p.fxRate > 0)) throw new Error("Falta el tipo de cambio del día del pago");
  // Dollars are pesified at the payment-day rate.
  const items = p.items.map((i) => ({ ...i, ars: inForeign ? r2(i.amount * p.fxRate) : r2(i.amount) }));
  const total = r2(items.reduce((s, i) => s + i.ars, 0));
  const paidForeign = r2(p.items.reduce((s, i) => s + i.amount, 0));
  const fxNotes: unknown[] = [];
  const fxUsd: Record<string, number> = {};
  let consumed = 0;
  const applications = p.applications.map((a) => {
    const inv = invoices.find((i) => i.id === a.invoiceId);
    if (!inv) throw new Error("Comprobante a cancelar inexistente");
    const foreign = inv.currency !== base;
    const isInvoice = inv.type === "factura_venta" || inv.type === "factura_compra" || inv.type === "nota_debito_venta" || inv.type === "nota_debito_compra";

    // Diferencia de cambio + IVA, en cada cobro/pago (parcial o total) de una factura en USD
    // o en pesos pactada a un TC.
    const originRate = foreign ? Number(inv.fx_rate) : Number(inv.usd_rate ?? 0);
    const pendingInv = Number(inv.pending ?? inv.total);
    const usdTracked = !foreign && originRate > 0 && isInvoice;
    const usdPending = usdTracked ? Math.max(0, Number(inv.total) / originRate - Number(inv.usd_paid ?? 0)) : 0;
    if ((foreign || usdTracked) && isInvoice && p.autoFxNotes !== false && originRate > 0 && p.fxRate > 0 && (a.settle || a.amount > 0)) {
      let usdGross: number;
      if (foreign) usdGross = Math.min(a.amount, pendingInv);
      else if (a.settle) usdGross = usdPending;
      else usdGross = Math.min(a.amount / p.fxRate, usdPending);
      usdGross = Math.max(0, usdGross);
      const b = fxDifference({
        side,
        originRate,
        destRate: p.fxRate,
        usdGross,
        vatRate: p.fxVatRate,
      });
      const note = fxDifferenceNote(side, b);
      const full = !foreign && usdGross >= usdPending - 0.005;
      if (note && b) {
        const debit = b.total > 0;
        // Factura en pesos: la ND la cobra el mismo recibo (modo liquidación); la NC se imputa a la factura.
        const link = usdTracked ? (debit ? { mode: "liquidacion" } : { apply: inv.id }) : {};
        fxNotes.push({
          ...("apply" in link ? { apply_to: link.apply } : {}),
          doc: {
            type: note.type,
            letter: letterFor(note.type, org, party, ledger),
            point_of_sale: side === "venta" ? inv.point_of_sale : 1,
            issue_date: p.issueDate,
            currency: base,
            fx_rate: 1,
            usd_rate: p.fxRate,
            net: note.net,
            vat: note.vat,
            total: note.total,
            status: "issued",
            source_document_id: inv.id,
            concept: "diferencia_cambio",
            meta: {
              ...("mode" in link ? { mode: link.mode } : {}),
              account: FX_DIFF_ACCOUNT,
              formula: "jc_v2",
              invoiceFx: originRate,
              paymentFx: p.fxRate,
              rateDiff: b.rateDiff,
              usdGross: b.usdGross,
              usdNet: b.usdNet,
              usdCancelled: b.usdNet,
              vatRate: b.vatRate,
              fxNet: Math.abs(b.net),
              fxVat: Math.abs(b.vat),
              pesified: b.pesified,
              partial: foreign ? usdGross < pendingInv - 0.005 : !full,
              invoiceCurrency: inv.currency,
            },
            notes: `Diferencia de cambio s/ ${docLabel(inv)}: USD ${b.usdNet} (neto) × (TC ${p.fxRate} − ${originRate}) + IVA ${b.vatRate}% · ${FX_DIFF_ACCOUNT}`,
          },
          lines: [
            {
              description: `Diferencia de cambio s/ ${docLabel(inv)} · USD ${b.usdNet} neto × (${p.fxRate} − ${originRate}) · ${FX_DIFF_ACCOUNT}`,
              quantity: 1,
              unit: "u",
              unit_price: note.net,
              vat_rate: note.vatRate,
              net: note.net,
              vat: note.vat,
            },
          ],
        });
      }
      if (usdTracked) {
        fxUsd[inv.id] = r2((fxUsd[inv.id] ?? 0) + usdGross);
        const debit = !!b && b.total > 0;
        // ND: la factura baja por su valor original (USD × TC origen). NC o sin diferencia: baja por los pesos cobrados;
        // si es el último cobro y quedan pesos, la NC los cancela.
        const applied = debit ? (full ? pendingInv : r2(usdGross * originRate)) : r2(usdGross * p.fxRate);
        consumed += r2(usdGross * p.fxRate);
        return { invoice_document_id: a.invoiceId, amount: r2(applied), fx_rate: 1 };
      }
      if (foreign) {
        const rate = applicationRate(inv.currency, base, p.fxRate);
        consumed += a.amount * rate;
        return { invoice_document_id: a.invoiceId, amount: r2(a.amount), fx_rate: rate };
      }
    }
    if (a.settle && !foreign) throw new Error(`El comprobante ${docLabel(inv)} no tiene tipo de cambio para liquidar la diferencia`);
    const rate = applicationRate(inv.currency, base, p.fxRate);
    consumed += a.amount * rate;
    return { invoice_document_id: a.invoiceId, amount: r2(a.amount), fx_rate: rate };
  });
  if (r2(consumed) > total + 0.01) {
    throw new Error(`Lo imputado (${r2(consumed)}) supera el total del ${p.type === "recibo" ? "cobro" : "pago"} en pesos (${total})`);
  }

  return {
    p_doc: {
      org_id: org.id,
      party_id: party.id,
      type: p.type,
      ledger,
      issue_date: p.issueDate,
      currency: base,
      fx_rate: 1,
      usd_rate: p.fxRate > 0 ? p.fxRate : null,
      total,
      status: "issued",
      notes: p.notes ?? null,
      point_of_sale: p.pointOfSale ?? 1,
      number: p.number ?? null,
      meta: { ...(inForeign ? { paidCurrency: currency, paidAmount: paidForeign, paymentFx: p.fxRate } : {}), ...(p.meta ?? {}), ...(Object.keys(fxUsd).length ? { fxUsd } : {}) },
    },
    p_lines: [],
    p_payments: items.map((i) => ({
      method: i.method,
      amount: i.ars,
      reference: i.reference ?? null,
      cheque_id: i.chequeId ?? null,
      currency: inForeign ? currency : null,
      fx_rate: inForeign ? p.fxRate : null,
      amount_currency: inForeign ? i.amount : null,
      notes: i.notes ?? null,
      withholding_type: i.method === "retencion" ? (i.withholdingType ?? null) : null,
      withholding_number: i.method === "retencion" ? (i.withholdingNumber ?? null) : null,
      swap_id: i.swapId ?? null,
      bank_account_id: i.bankAccountId ?? null,
      cheque: i.cheque
        ? {
            bank: i.cheque.bank,
            number: i.cheque.number,
            drawer_name: i.cheque.drawerName ?? null,
            drawer_tax_id: i.cheque.drawerTaxId ?? null,
            payment_date: i.cheque.paymentDate || null,
            electronic: i.cheque.electronic ?? false,
          }
        : undefined,
    })),
    p_applications: applications,
    p_fx_notes: fxNotes,
  };
}
