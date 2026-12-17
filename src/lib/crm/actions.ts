"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireCrm } from "@/lib/auth";
import { friendlyDbError } from "@/lib/billing/plans";
import { arcaPreflight, buildFECAERequest, getEInvoicingProvider, isArcaConfigured, type ArcaDocument } from "./arca";
import { computeTotals, formatCuit, isValidCuit } from "./documents";
import { chequeAdjustment } from "./cheque-adjustments";
import { FX_DIFF_ACCOUNT, fxDifference, fxSettlement } from "./fx-settlement";
import { CHEQUE_METHODS, DOC_PAYMENT_METHODS, ND_REASONS, PAYMENT_METHODS, WITHHOLDING_TYPES, buildDocumentRpc, buildPaymentRpc, letterFor } from "./payloads";
import { parseIssuerInvoiceNumber } from "./issuer-number";
import { notifyGuestsOfDocument } from "./notify";
import { usdSettlementInfo } from "./queries";
import { officialRate } from "@/lib/fx/official";

export interface ActionState {
  error?: string;
  ok?: boolean;
}

const trimmed = z.string().trim();
const optional = trimmed.optional().transform((v) => (v ? v : null));

// ─────────────────────────────────────────────── Parties
const partySchema = z.object({
  id: optional,
  kind: z.enum(["customer", "supplier", "both"]),
  name: trimmed.min(1, "El nombre es obligatorio"),
  tax_id: optional,
  tax_condition: z.enum(["RI", "MONO", "EX", "CF"]).default("RI"),
  email: optional,
  phone: optional,
  address: optional,
  city: optional,
  province: optional,
  notes: optional,
  legal_form: optional,
  activity: optional,
  admin_email: optional,
  admin_phone: optional,
  purchases_email: optional,
  purchases_phone: optional,
});

export async function saveParty(_: ActionState, formData: FormData): Promise<ActionState> {
  const { supabase, org } = await requireCrm();
  const parsed = partySchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const { id, ...data } = parsed.data;
  const query = id
    ? supabase.from("parties").update(data).eq("id", id).eq("org_id", org.id).select("id").single()
    : supabase.from("parties").insert({ ...data, org_id: org.id }).select("id").single();
  const { data: row, error } = await query;
  if (error) return { error: friendlyDbError(error.message) };
  const base = data.kind === "supplier" ? "/app/proveedores" : "/app/clientes";
  revalidatePath(base);
  redirect(`${base}/${row.id}`);
}

// ─────────────────────────────────────────────── Documents (remitos, facturas, NC/ND)
const lineSchema = z.object({
  description: trimmed.min(1, "Cada renglón necesita una descripción"),
  quantity: z.coerce.number().positive("La cantidad debe ser mayor a 0"),
  unit: trimmed.default("u"),
  unitPrice: z.coerce.number().min(0),
  vatRate: z.coerce.number().min(0),
  productId: optional,
  lotNumber: optional,
  lotExpiry: optional.refine((v) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v), "Vencimiento de lote inválido"),
});

const documentSchema = z.object({
  type: z.enum(["remito", "factura_venta", "nota_credito_venta", "nota_debito_venta", "factura_compra", "nota_credito_compra", "nota_debito_compra"]),
  partyId: z.uuid("Elegí un cliente o proveedor"),
  issueDate: trimmed.regex(/^\d{4}-\d{2}-\d{2}$/),
  dueDate: optional,
  currency: z.enum(["ARS", "USD", "BRL"]),
  fxRate: z.coerce.number().positive(),
  pointOfSale: z.coerce.number().int().min(1).max(99999).optional(),
  number: z.coerce.number().int().min(1).max(99999999).optional(),
  otherTaxes: z.coerce.number().min(0).default(0),
  notes: optional,
  sourceDocumentId: optional,
  ledger: z.enum(["blanco", "gestion"]).default("blanco"),
  usdRate: z.coerce.number().positive().optional(),
  paymentMethod: z.enum(DOC_PAYMENT_METHODS).optional(),
  paymentTerms: optional,
  issuerInvoiceNumber: optional,
  attachmentPath: optional,
  attachmentName: optional,
  ndReason: z.enum(ND_REASONS).optional(),
  ndReasonDetail: optional,
  lines: z.array(lineSchema).min(1, "Agregá al menos un renglón"),
});

export type DocumentPayload = z.input<typeof documentSchema>;

const NOTE_TYPES = ["nota_credito_venta", "nota_debito_venta", "nota_credito_compra", "nota_debito_compra"];

export async function createDocument(payload: DocumentPayload): Promise<ActionState & { id?: string }> {
  const { supabase, org } = await requireCrm();
  const parsed = documentSchema.safeParse(payload);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const d = parsed.data;
  const isDebitNote = d.type === "nota_debito_venta" || d.type === "nota_debito_compra";
  if (isDebitNote && !d.ndReason) return { error: "Elegí el motivo de la nota de débito" };
  if (isDebitNote && d.ndReason === "otros" && !d.ndReasonDetail) return { error: "Describí el motivo de la nota de débito" };
  if (d.paymentMethod === "canje" && !d.paymentTerms) return { error: "En canje, detallá qué se entrega en las observaciones del tipo de pago" };
  if (d.paymentMethod === "mixto" && !d.paymentTerms) return { error: "Detallá cómo se combina el pago" };
  // Purchases: the issuer's own number, free text. Parse "0003-00001234" into PV + número for the IVA books.
  if (d.type.endsWith("_compra") && d.issuerInvoiceNumber) {
    const parsedNumber = parseIssuerInvoiceNumber(d.issuerInvoiceNumber);
    if (parsedNumber) {
      d.pointOfSale = parsedNumber.pointOfSale;
      d.number = parsedNumber.number;
    } else if (d.ledger === "blanco" && d.type === "factura_compra") {
      return { error: "Escribí el número de factura del emisor como figura en el papel, ej. 0003-00001234 (lo necesita el Libro IVA Compras)" };
    }
  }
  if (d.attachmentPath && !d.attachmentPath.startsWith(`${org.id}/`)) return { error: "Adjunto inválido" };

  const { data: party } = await supabase.from("parties").select("id, tax_condition").eq("id", d.partyId).eq("org_id", org.id).single();
  if (!party) return { error: "Cliente/proveedor inexistente" };

  let applyToSource: number | null = null;
  if (d.sourceDocumentId && NOTE_TYPES.includes(d.type)) {
    const { data: src } = await supabase.from("documents").select("currency, party_id, ledger").eq("id", d.sourceDocumentId).eq("org_id", org.id).single();
    if (!src || src.party_id !== d.partyId) return { error: "El comprobante asociado no corresponde a este cliente/proveedor" };
    if ((src.ledger ?? "blanco") !== d.ledger) return { error: "El comprobante asociado es de otra cuenta (Blanco / Gestión)" };
    if (src.currency !== d.currency) return { error: `La nota tiene que estar en la misma moneda que el comprobante asociado (${src.currency})` };
    // A credit note cancels (part of) the associated invoice.
    if (d.type.startsWith("nota_credito")) {
      const { data: bal } = await supabase.from("document_balances").select("pending").eq("id", d.sourceDocumentId).single();
      const total = computeTotals(d.lines, d.otherTaxes).total;
      applyToSource = Math.min(total, Number(bal?.pending ?? 0));
    }
  }

  // Official BCRA rate (Com. A 3500) of the issue day, stored on every document.
  const bcra = await officialRate(supabase, d.issueDate);
  const { data: id, error } = await supabase.rpc(
    "create_document",
    buildDocumentRpc(org, party, {
      bcra,
      type: d.type,
      issueDate: d.issueDate,
      dueDate: d.dueDate,
      currency: d.currency,
      fxRate: d.fxRate,
      pointOfSale: d.pointOfSale,
      number: d.number,
      otherTaxes: d.otherTaxes,
      notes: d.notes,
      sourceDocumentId: d.sourceDocumentId,
      applyToSource,
      ledger: d.ledger,
      usdRate: d.usdRate ?? null,
      lines: d.lines,
      paymentMethod: d.paymentMethod ?? null,
      paymentTerms: d.paymentTerms,
      issuerInvoiceNumber: d.issuerInvoiceNumber,
      attachmentPath: d.attachmentPath,
      attachmentName: d.attachmentName,
      ndReason: isDebitNote ? (d.ndReason ?? null) : null,
      ndReasonDetail: isDebitNote ? d.ndReasonDetail : null,
    }),
  );
  if (error) return { error: friendlyDbError(error.message) };
  await notifyGuestsOfDocument(supabase, org, id as string).catch(() => undefined);
  revalidatePath("/app/comprobantes");
  revalidatePath("/app/cuentas");
  return { ok: true, id: id as string };
}

type LineRow = { description: string; quantity: number; unit: string; unit_price: number; vat_rate: number; product_id: string | null };
const rowsToLines = (rows: LineRow[]) =>
  rows.map((l) => ({ description: l.description, quantity: Number(l.quantity), unit: l.unit, unitPrice: Number(l.unit_price), vatRate: Number(l.vat_rate), productId: l.product_id ?? undefined }));

async function copyDocument(sourceId: string, from: "remito" | "factura_venta", to: "remito" | "factura_venta") {
  const { supabase, org } = await requireCrm();
  const { data: src } = await supabase.from("documents").select("*, document_lines(*)").eq("id", sourceId).eq("org_id", org.id).eq("type", from).single();
  if (!src) redirect("/app/comprobantes");
  const res = await createDocument({
    type: to,
    partyId: src.party_id,
    issueDate: new Date().toISOString().slice(0, 10),
    currency: src.currency,
    fxRate: Number(src.fx_rate),
    pointOfSale: src.point_of_sale,
    sourceDocumentId: src.id,
    ledger: src.ledger === "gestion" ? "gestion" : "blanco",
    notes: src.notes ?? undefined,
    lines: rowsToLines(src.document_lines as LineRow[]),
  });
  if (res.error || !res.id) redirect(`/app/comprobantes/${sourceId}?error=${encodeURIComponent(res.error ?? "error")}`);
  redirect(`/app/comprobantes/${res.id}`);
}

/** Remito → Factura: copies lines and links the invoice to the delivery note. */
export async function invoiceFromRemito(remitoId: string) {
  return copyDocument(remitoId, "remito", "factura_venta");
}

/** Factura → Remito: delivery note for an invoice, linked to it. */
export async function remitoFromInvoice(invoiceId: string) {
  return copyDocument(invoiceId, "factura_venta", "remito");
}

/**
 * "Autorizar en ARCA": validates everything ARCA would check, prepares and stores
 * the FECAESolicitar request, and calls the e-invoicing provider. Until the
 * certificate is loaded the document stays "listo para ARCA" and nothing is faked.
 */
export async function authorizeWithArca(documentId: string) {
  const { supabase, org } = await requireCrm();
  const { data: doc } = await supabase.from("documents").select("*, parties(tax_id, tax_condition), document_lines(*)").eq("id", documentId).eq("org_id", org.id).single();
  if (!doc) redirect("/app/comprobantes");
  if (doc.status === "authorized") redirect(`/app/comprobantes/${documentId}`);
  const back = (q: string) => redirect(`/app/comprobantes/${documentId}?${q}`);
  if (doc.ledger === "gestion") back(`error=${encodeURIComponent("Los comprobantes de Gestión (Factura X) son internos y no se envían a ARCA.")}`);

  const lines = (doc.document_lines as { quantity: number; unit_price: number; vat_rate: number; description: string }[]).map((l) => ({
    description: l.description,
    quantity: Number(l.quantity),
    unitPrice: Number(l.unit_price),
    vatRate: Number(l.vat_rate),
  }));
  const totals = computeTotals(lines, Number(doc.other_taxes));
  const party = doc.parties as { tax_id: string | null; tax_condition: string | null } | null;
  const configuredPos = Number((org.arca_config as { pointOfSale?: number } | null)?.pointOfSale) || null;
  const errors = arcaPreflight({
    type: doc.type,
    letter: doc.letter,
    pointOfSale: doc.point_of_sale,
    issueDate: doc.issue_date,
    issuerCuit: org.tax_id,
    receiverCuit: party?.tax_id ?? null,
    receiverCondition: party?.tax_condition ?? null,
    vatRates: totals.vatByRate.map((v) => v.rate),
    total: Number(doc.total),
    configuredPointOfSale: configuredPos,
  });
  if (errors.length) back(`arca_errors=${encodeURIComponent(JSON.stringify(errors))}`);

  // Associated invoice is mandatory for credit/debit notes.
  let associated: ArcaDocument["associated"];
  if (doc.source_document_id && doc.type !== "factura_venta") {
    const { data: src } = await supabase.from("documents").select("type, letter, point_of_sale, number, issue_date").eq("id", doc.source_document_id).single();
    if (src?.letter && ["factura_venta", "nota_debito_venta", "nota_credito_venta"].includes(src.type)) {
      associated = [{ type: src.type, letter: src.letter, pointOfSale: src.point_of_sale, number: src.number, cuit: org.tax_id ?? "", date: src.issue_date }];
    }
  }
  const arcaDoc: ArcaDocument = {
    type: doc.type,
    letter: doc.letter,
    pointOfSale: doc.point_of_sale,
    number: doc.number,
    issueDate: doc.issue_date,
    receiverTaxId: party?.tax_id ?? null,
    currency: doc.currency,
    fxRate: Number(doc.fx_rate),
    net: Number(doc.net),
    vat: Number(doc.vat),
    otherTaxes: Number(doc.other_taxes),
    total: Number(doc.total),
    vatByRate: totals.vatByRate,
    associated,
  };
  const request = buildFECAERequest(arcaDoc);
  const preparedAt = new Date().toISOString();

  if (!isArcaConfigured()) {
    await supabase.from("documents").update({ arca_response: { status: "ready", preparedAt, request } }).eq("id", documentId);
    revalidatePath(`/app/comprobantes/${documentId}`);
    back("arca=listo");
  }
  // redirect() throws, so it must stay outside try/catch.
  let outcome = "arca=ok";
  try {
    const result = await getEInvoicingProvider().authorize(arcaDoc, org.tax_id ?? "");
    const { error } = await supabase
      .from("documents")
      .update({ cae: result.cae, cae_due: result.caeDue, arca_response: { status: "authorized", preparedAt, request, response: result.raw }, status: "authorized" })
      .eq("id", documentId);
    if (error) outcome = `error=${encodeURIComponent(friendlyDbError(error.message))}`;
  } catch (e) {
    await supabase.from("documents").update({ arca_response: { status: "rejected", preparedAt, request, error: (e as Error).message } }).eq("id", documentId);
    outcome = `error=${encodeURIComponent((e as Error).message)}`;
  }
  revalidatePath(`/app/comprobantes/${documentId}`);
  back(outcome);
}

// ─────────────────────────────────────────────── Payments (recibos / órdenes de pago)
const paymentSchema = z.object({
  type: z.enum(["recibo", "orden_pago"]),
  partyId: z.uuid("Elegí un cliente o proveedor"),
  issueDate: trimmed.regex(/^\d{4}-\d{2}-\d{2}$/),
  /** Pesos per USD on the payment day; defaults to the official BCRA rate. */
  fxRate: z.coerce.number().positive().optional(),
  currency: z.enum(["ARS", "USD", "BRL"]).optional(),
  ledger: z.enum(["blanco", "gestion"]).default("blanco"),
  notes: optional,
  pointOfSale: z.coerce.number().int().min(1).max(99999).optional(),
  number: z.coerce.number().int().min(1).max(99999999).optional(),
  items: z
    .array(
      z.object({
        method: z.enum(PAYMENT_METHODS),
        amount: z.coerce.number().positive("Cada medio de pago necesita un importe"),
        reference: optional,
        notes: optional,
        withholdingType: z.enum(WITHHOLDING_TYPES).optional(),
        withholdingNumber: optional,
        swapId: optional,
        bankAccountId: optional,
        chequeId: optional,
        cheque: z
          .object({
            bank: trimmed.min(1, "Banco del cheque"),
            number: trimmed.min(1, "Número del cheque"),
            drawerName: optional,
            drawerTaxId: optional,
            // Cheque 30/60/90: if empty, the payment date is the receipt date + 30/60/90 days.
            paymentDate: optional.refine((v) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v), "Fecha de pago del cheque"),
            electronic: z.boolean().optional(),
          })
          .optional(),
      }),
    )
    .min(1, "Agregá al menos un medio de pago"),
  applications: z
    .array(z.object({ invoiceId: z.uuid(), amount: z.coerce.number().nonnegative(), settle: z.boolean().optional() }))
    .default([])
    .refine((xs) => xs.every((a) => a.settle || a.amount > 0), "Indicá el importe a cancelar"),
  /** Generate ND/NC for exchange differences on foreign-currency invoices. */
  autoFxNotes: z.boolean().default(true),
  /** IVA sobre la diferencia de cambio (default 21 %). */
  fxVatRate: z.coerce.number().min(0).max(100).optional(),
});

export type PaymentPayload = z.input<typeof paymentSchema>;

export async function createPayment(payload: PaymentPayload): Promise<ActionState & { id?: string }> {
  const ctx = await requireCrm();
  const { supabase, org } = ctx;
  const parsed = paymentSchema.safeParse(payload);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const p = parsed.data;
  for (const it of p.items) {
    if (CHEQUE_METHODS.includes(it.method) && !it.chequeId && !it.cheque) return { error: "Completá los datos del cheque" };
    if (it.method === "canje" && !it.notes) return { error: "En el canje, escribí en la observación qué se entrega (ej. 30 t de soja)" };
    if (it.method === "retencion" && !it.withholdingType) return { error: "Indicá el tipo de retención (IIBB, Ganancias, Percepción…)" };
  }
  const { data: party } = await supabase.from("parties").select("id, tax_condition").eq("id", p.partyId).eq("org_id", org.id).single();
  if (!party) return { error: "Cliente/proveedor inexistente" };

  const ids = p.applications.map((a) => a.invoiceId);
  const { data: invoices } = ids.length
    ? await supabase.from("documents").select("id, type, letter, point_of_sale, number, currency, fx_rate, total, party_id, ledger, document_lines(vat_rate, net)").in("id", ids).eq("org_id", org.id)
    : { data: [] as never[] };
  const [{ data: balances }, usdInfo] = await Promise.all([
    ids.length ? supabase.from("document_balances").select("id, pending").in("id", ids) : Promise.resolve({ data: [] as { id: string; pending: number }[] }),
    usdSettlementInfo(ctx, ids),
  ]);
  if (p.applications.some((a) => !invoices?.some((i) => i.id === a.invoiceId && i.party_id === p.partyId))) return { error: "Comprobante a cancelar inexistente" };
  if (invoices?.some((i) => (i.ledger ?? "blanco") !== p.ledger)) return { error: "Solo se pueden cancelar comprobantes de la misma cuenta (Blanco / Gestión)" };
  if (p.currency && p.currency !== org.base_currency && p.currency !== "USD") return { error: "Moneda no admitida" };
  let fxRate = p.fxRate;
  if (!fxRate) fxRate = (await officialRate(supabase, p.issueDate))?.rate;
  if (!fxRate) {
    if (p.currency === "USD" || p.applications.some((a) => a.settle)) return { error: "No pudimos obtener el tipo de cambio del BCRA: ingresalo a mano" };
    fxRate = 1;
  }

  let args;
  try {
    args = buildPaymentRpc(
      org,
      party,
      { ...p, fxRate },
      (invoices ?? []).map((i) => ({
        ...i,
        fx_rate: Number(i.fx_rate),
        total: Number(i.total),
        lines: (i.document_lines ?? []).map((l: { vat_rate: number; net: number }) => ({ vat_rate: Number(l.vat_rate), net: Number(l.net) })),
        pending: Number(balances?.find((b) => b.id === i.id)?.pending ?? i.total),
        usd_rate: usdInfo.get(i.id)?.usd_rate ?? null,
        usd_paid: usdInfo.get(i.id)?.usd_paid ?? 0,
      })),
    );
  } catch (e) {
    return { error: (e as Error).message };
  }
  const { data: id, error } = await supabase.rpc("create_document", args);
  if (error) return { error: friendlyDbError(error.message) };
  await notifyGuestsOfDocument(supabase, org, id as string).catch(() => undefined);
  revalidatePath("/app/comprobantes");
  revalidatePath("/app/cheques");
  revalidatePath("/app/cuentas");
  return { ok: true, id: id as string };
}

// ─────────────────────────────────────────────── Cheques
const CHEQUE_TRANSITIONS: Record<string, { to: string; dateField: string }[]> = {
  en_cartera: [{ to: "depositado", dateField: "deposited_at" }],
  depositado: [{ to: "acreditado", dateField: "credited_at" }],
  emitido: [{ to: "debitado", dateField: "credited_at" }],
  endosado: [{ to: "acreditado", dateField: "credited_at" }],
};

export async function updateChequeStatus(formData: FormData) {
  const { supabase, org } = await requireCrm();
  const id = String(formData.get("id"));
  const status = String(formData.get("status"));
  const { data: cheque } = await supabase.from("cheques").select("status").eq("id", id).eq("org_id", org.id).single();
  const t = cheque ? CHEQUE_TRANSITIONS[cheque.status]?.find((x) => x.to === status) : null;
  if (t) await supabase.from("cheques").update({ status, [t.dateField]: new Date().toISOString().slice(0, 10) }).eq("id", id);
  revalidatePath("/app/cheques");
}

const isoDate = (v: FormDataEntryValue | null) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

/**
 * Rejected cheque: re-opens the debt dated on the collection day (fecha de cobro)
 * with a debit note, in the same ledger as the original receipt (see reject_cheque
 * in SQL). Bank fees and the exchange difference are billed next, from
 * "Notas por cheques rechazados".
 */
export async function rejectCheque(formData: FormData) {
  const { supabase, org } = await requireCrm();
  const id = String(formData.get("id"));
  const fee = Math.max(0, Number(formData.get("fee")) || 0);
  const reason = String(formData.get("reason") ?? "").trim() || null;
  const { data: cheque } = await supabase.from("cheques").select("id, payment_date").eq("id", id).eq("org_id", org.id).single();
  if (!cheque) redirect("/app/cheques");
  const collectionDate = isoDate(formData.get("date")) ?? cheque.payment_date ?? new Date().toISOString().slice(0, 10);
  const { error } = await supabase.rpc("reject_cheque", { p_cheque: id, p_fee: fee, p_fee_vat_rate: 21, p_reason: reason, p_date: collectionDate });
  revalidatePath("/app/cheques");
  revalidatePath("/app/cuentas");
  if (error) redirect(`/app/cheques?ver=todos&error=${encodeURIComponent(friendlyDbError(error.message))}`);
  redirect(`/app/cheques/notas?cheque=${id}&rechazado=1`);
}

/**
 * Notas por cheque rechazado: bills the bank fees plus the exchange difference
 * between the invoice day and the collection day. A higher rate on the collection
 * day → Nota de débito; lower → Nota de crédito. Fees always go in a debit note.
 */
const chequeNoteSchema = z.object({
  id: z.uuid(),
  fee: z.coerce.number().min(0).default(0),
  feeVatRate: z.coerce.number().min(0).max(27).default(21),
  base: z.coerce.number().min(0).default(0),
  invoiceFx: z.coerce.number().min(0).default(0),
  collectionFx: z.coerce.number().min(0).default(0),
  diffVatRate: z.coerce.number().min(0).max(27).default(21),
  date: trimmed.regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha de cobro"),
});

export async function createChequeNotes(formData: FormData) {
  const { supabase, org } = await requireCrm();
  const parsed = chequeNoteSchema.safeParse(Object.fromEntries(formData));
  const id = String(formData.get("id") ?? "");
  const back = (q: string) => redirect(`/app/cheques/notas?cheque=${id}&${q}`);
  if (!parsed.success) back(`error=${encodeURIComponent(parsed.error.issues[0]?.message ?? "Datos inválidos")}`);
  const f = parsed.data!;
  const { data: cheque } = await supabase
    .from("cheques")
    .select("id, bank, number, amount, currency, status, received_from, delivered_to, received_document_id, delivered_document_id, rejection_document_id, supplier_debit_document_id")
    .eq("id", f.id)
    .eq("org_id", org.id)
    .single();
  if (!cheque || cheque.status !== "rechazado") back(`error=${encodeURIComponent("Solo se generan notas para cheques rechazados")}`);
  const c = cheque!;
  const partyId = c.received_from ?? c.delivered_to;
  const side = c.received_from ? "venta" : "compra";
  const sourceId = c.received_from ? (c.rejection_document_id ?? c.received_document_id) : (c.supplier_debit_document_id ?? c.delivered_document_id);
  const { data: party } = await supabase.from("parties").select("id, tax_condition").eq("id", partyId).eq("org_id", org.id).single();
  const { data: src } = sourceId ? await supabase.from("documents").select("id, ledger, point_of_sale").eq("id", sourceId).single() : { data: null };
  if (!party) back(`error=${encodeURIComponent("Cliente/proveedor inexistente")}`);
  const ledger = src?.ledger === "gestion" ? "gestion" : "blanco";

  const plan = chequeAdjustment({
    side,
    fee: f.fee,
    feeVatRate: ledger === "gestion" ? 0 : f.feeVatRate,
    base: f.base,
    invoiceFx: f.invoiceFx,
    collectionFx: f.collectionFx,
    diffVatRate: ledger === "gestion" ? 0 : f.diffVatRate,
  });
  if (!plan.notes.length) back(`error=${encodeURIComponent("No hay importes para facturar: cargá gastos bancarios o tipos de cambio distintos.")}`);

  const label = `${c.bank} Nº ${c.number}`;
  const created: string[] = [];
  for (const n of plan.notes) {
    const { data: docId, error } = await supabase.rpc("create_document", {
      p_doc: {
        org_id: org.id,
        party_id: party!.id,
        type: n.type,
        ledger,
        letter: letterFor(n.type, org, party!, ledger),
        point_of_sale: side === "venta" ? (src?.point_of_sale ?? 1) : 1,
        issue_date: f.date,
        due_date: f.date,
        currency: org.base_currency,
        fx_rate: 1,
        usd_rate: f.collectionFx > 0 ? f.collectionFx : null,
        net: n.net,
        vat: n.vat,
        total: n.total,
        status: "issued",
        source_document_id: sourceId ?? null,
        concept: n.concept,
        meta: { chequeId: c.id, bank: c.bank, number: c.number, invoiceFx: f.invoiceFx || null, paymentFx: f.collectionFx || null, collectionFx: f.collectionFx || null, base: f.base, fee: f.fee, collectionDate: f.date },
        notes: `${n.concept === "diferencia_cambio" ? "Diferencia de cambio" : "Gastos bancarios"} por cheque rechazado ${label}`,
      },
      p_lines: n.lines.map((l) => ({ description: `${l.description} — cheque ${label}`, quantity: 1, unit: "u", unit_price: l.net, vat_rate: l.vatRate, net: l.net, vat: l.vat })),
    });
    if (error) back(`error=${encodeURIComponent(friendlyDbError(error.message))}`);
    created.push(docId as string);
  }
  revalidatePath("/app/cheques");
  revalidatePath("/app/cuentas");
  redirect(created.length === 1 ? `/app/comprobantes/${created[0]}?cheque=nota` : `/app/cheques/notas?cheque=${c.id}&ok=${created.length}`);
}

// ─────────────────────────────────────────────── Configuración (empresa + ARCA)
const settingsSchema = z.object({
  name: trimmed.min(2, "Nombre de la empresa"),
  tax_id: trimmed.refine((v) => !v || isValidCuit(v), "El CUIT no es válido"),
  tax_condition: z.enum(["RI", "MONO", "EX"]),
  pointOfSale: z.coerce.number().int().min(1, "Punto de venta entre 1 y 99999").max(99999),
  environment: z.enum(["homologacion", "produccion"]),
});

export async function saveSettings(_: ActionState, formData: FormData): Promise<ActionState> {
  const { supabase, org, role } = await requireCrm();
  if (!["owner", "admin"].includes(role)) return { error: "Solo el dueño o un administrador puede cambiar la configuración." };
  const parsed = settingsSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const s = parsed.data;
  const { error } = await supabase
    .from("organizations")
    .update({
      name: s.name,
      tax_id: s.tax_id ? formatCuit(s.tax_id) : null,
      tax_condition: s.tax_condition,
      arca_config: { ...(org.arca_config ?? {}), pointOfSale: s.pointOfSale, environment: s.environment },
    })
    .eq("id", org.id);
  if (error) return { error: friendlyDbError(error.message) };
  revalidatePath("/app", "layout");
  return { ok: true };
}

// ─────────────────────────────────────────────── Canje
const swapSchema = z
  .object({
    partyId: z.uuid("Elegí un cliente"),
    kind: z.enum(["granos", "camioneta", "insumos"]).default("granos"),
    crop: z.enum(["soja", "maiz", "trigo", "girasol", "sorgo", "cebada"]).optional(),
    description: optional,
    unit: trimmed.default("t"),
    tons: z.coerce.number().positive("La cantidad debe ser mayor a 0"),
    priceUsdT: z.coerce.number().positive("Precio mayor a 0"),
    referencePriceSource: optional,
    deliveryFrom: optional,
    deliveryTo: optional,
  })
  .refine((s) => s.kind !== "granos" || !!s.crop, { message: "Elegí el grano" })
  .refine((s) => s.kind === "granos" || !!s.description, { message: "Describí la camioneta o los insumos del canje" });

export async function createSwap(_: ActionState, formData: FormData): Promise<ActionState> {
  const { supabase, org } = await requireCrm();
  const parsed = swapSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const s = parsed.data;
  const { error } = await supabase.from("grain_swaps").insert({
    org_id: org.id,
    party_id: s.partyId,
    kind: s.kind,
    crop: s.kind === "granos" ? s.crop : null,
    description: s.description,
    unit: s.kind === "granos" ? "t" : s.kind === "camioneta" ? "u" : s.unit || "u",
    tons: s.tons,
    price_usd_t: s.priceUsdT,
    reference_price_source: s.kind === "granos" ? s.referencePriceSource : null,
    delivery_from: s.deliveryFrom,
    delivery_to: s.deliveryTo,
  });
  if (error) return { error: friendlyDbError(error.message) };
  revalidatePath("/app/canjes");
  redirect("/app/canjes");
}

export async function registerSwapDelivery(formData: FormData) {
  const { supabase, org } = await requireCrm();
  const id = String(formData.get("id"));
  const tons = Number(formData.get("tons"));
  if (!(tons > 0)) return;
  const { data: swap } = await supabase.from("grain_swaps").select("tons, delivered_tons").eq("id", id).eq("org_id", org.id).single();
  if (!swap) return;
  const delivered = Math.min(Number(swap.tons), Number(swap.delivered_tons) + tons);
  await supabase
    .from("grain_swaps")
    .update({ delivered_tons: delivered, status: delivered >= Number(swap.tons) ? "cumplido" : "parcial" })
    .eq("id", id);
  revalidatePath("/app/canjes");
}

// ─────────────────────────────────────────────── Tipo de cambio oficial y liquidación
/** Official BCRA rate (Com. A 3500) of a day, for the forms. */
export async function getOfficialRate(date: string): Promise<{ date: string; rate: number } | null> {
  const { supabase } = await requireCrm();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  return officialRate(supabase, date);
}

/**
 * Settles the exchange difference of a peso invoice whose dollar value is already
 * fully cancelled but still shows pesos pending: issues the Nota de crédito (or
 * de débito) for that differential and applies it to the invoice.
 */
export async function settleFxDifference(formData: FormData) {
  const ctx = await requireCrm();
  const { supabase, org } = ctx;
  const id = String(formData.get("id"));
  const back = (q: string) => redirect(`/app/comprobantes/${id}?${q}`);
  const { data: inv } = await supabase
    .from("documents")
    .select("id, type, letter, point_of_sale, number, currency, total, party_id, ledger, document_lines(vat_rate, net)")
    .eq("id", id)
    .eq("org_id", org.id)
    .single();
  if (!inv || inv.currency !== org.base_currency || !["factura_venta", "factura_compra", "nota_debito_venta", "nota_debito_compra"].includes(inv.type)) back("error=" + encodeURIComponent("Solo se liquidan facturas en pesos"));
  const [{ data: bal }, info, { data: party }] = await Promise.all([
    supabase.from("document_balances").select("pending").eq("id", id).single(),
    usdSettlementInfo(ctx, [id]),
    supabase.from("parties").select("id, tax_condition").eq("id", inv!.party_id).single(),
  ]);
  const today = new Date().toISOString().slice(0, 10);
  const rate = Number(formData.get("rate")) || (await officialRate(supabase, today))?.rate;
  const byRate = new Map<number, number>();
  for (const l of (inv!.document_lines ?? []) as { vat_rate: number; net: number }[]) byRate.set(Number(l.vat_rate), (byRate.get(Number(l.vat_rate)) ?? 0) + Number(l.net));
  const side = inv!.type.endsWith("venta") ? "venta" : "compra";
  const s = rate
    ? fxSettlement({
        side,
        totalArs: Number(inv!.total),
        pendingArs: Number(bal?.pending ?? 0),
        invoiceRate: Number(info.get(id)?.usd_rate),
        usdPaid: Number(info.get(id)?.usd_paid ?? 0),
        paymentRate: rate,
        vatBases: [...byRate].map(([r, b]) => ({ rate: r, base: b })),
      })
    : null;
  if (!s || !party) back("error=" + encodeURIComponent("Falta el tipo de cambio para liquidar la diferencia"));
  if (s!.usdPending > 0.01) back("error=" + encodeURIComponent(`Quedan USD ${s!.usdPending} por cancelar: registralos con un cobro/pago marcando “Saldar con diferencia de cambio”.`));
  if (!s!.note || s!.difference >= 0) back("error=" + encodeURIComponent("No hay diferencia de cambio para liquidar"));
  const note = s!.note!;
  const fxb = fxDifference({ side, originRate: Number(info.get(id)?.usd_rate), destRate: rate!, usdGross: s!.usdPending });
  const label = `${inv!.letter ?? ""} ${String(inv!.point_of_sale).padStart(5, "0")}-${String(inv!.number).padStart(8, "0")}`.trim();
  const ledger = inv!.ledger === "gestion" ? "gestion" : "blanco";
  const { error } = await supabase.rpc("create_document", {
    p_doc: {
      org_id: org.id,
      party_id: inv!.party_id,
      type: note.type,
      ledger,
      letter: letterFor(note.type, org, party!, ledger),
      point_of_sale: side === "venta" ? inv!.point_of_sale : 1,
      issue_date: today,
      currency: org.base_currency,
      fx_rate: 1,
      usd_rate: rate,
      net: note.net,
      vat: note.vat,
      total: note.total,
      status: "issued",
      source_document_id: id,
      concept: "diferencia_cambio",
      meta: {
        mode: "liquidacion",
        account: FX_DIFF_ACCOUNT,
        formula: "jc_v2",
        invoiceFx: info.get(id)?.usd_rate,
        paymentFx: rate,
        rateDiff: fxb?.rateDiff,
        usdGross: fxb?.usdGross,
        usdNet: fxb?.usdNet,
        vatRate: fxb?.vatRate ?? 21,
        pesified: fxb?.pesified,
        pendingArs: Number(bal?.pending ?? 0),
      },
      notes: `Diferencia de cambio s/ ${label}: saldo en pesos sin deuda en dólares`,
    },
    p_lines: note.lines.map((l) => ({ description: `Diferencia de cambio s/ ${label} (IVA ${l.rate}%)`, quantity: 1, unit: "u", unit_price: l.net, vat_rate: l.rate, net: l.net, vat: l.vat })),
    p_payments: [],
    p_applications: [{ invoice_document_id: id, amount: note.total, fx_rate: 1 }],
    p_fx_notes: [],
  });
  if (error) back("error=" + encodeURIComponent(friendlyDbError(error.message)));
  revalidatePath("/app/comprobantes");
  revalidatePath("/app/cuentas");
  back("liquidado=1");
}
