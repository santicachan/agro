"use server";

import { revalidatePath } from "next/cache";
import { requireCrm } from "@/lib/auth";
import { friendlyDbError } from "@/lib/billing/plans";
import { applyDedupeWarnings, type ExistingDoc } from "./import/dedupe";
import { parseImportBuffer } from "./import";
import { MAX_IMPORT_BYTES, MAX_IMPORT_ROWS, IMPORT_TYPES, type ImportCurrency, type ImportDocType, type ParseResult, type ProposedMovement, reconcile } from "./import/types";
import { officialRate } from "@/lib/fx/official";
import { buildDocumentRpc, buildPaymentRpc } from "./payloads";

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export async function parseImportFile(formData: FormData): Promise<ParseResult & { error?: string }> {
  const ctx = await requireCrm();
  if (ctx.role === "viewer") return emptyError("Tu rol solo permite ver, no importar.");
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return { ...blank(), error: "Elegí un archivo Excel, CSV, PDF o una foto PNG/JPG.", warnings: ["Elegí un archivo."], fileName: "" };
  }
  if (file.size > MAX_IMPORT_BYTES) return emptyError(`El archivo supera el máximo de ${MAX_IMPORT_BYTES / (1024 * 1024)} MB.`);
  const buffer = Buffer.from(await file.arrayBuffer());
  const result = await parseImportBuffer({ buffer, fileName: file.name, mime: file.type });
  const partyId = String(formData.get("partyId") ?? "");
  if (partyId) {
    const existing = await loadExisting(ctx, partyId);
    result.rows = applyDedupeWarnings(result.rows, existing, partyId);
  }
  result.reconciliation = reconcile(result.rows, result.reconciliation.sheetDebe);
  return result;
}

function blank(): ParseResult {
  return {
    rows: [],
    mapping: {},
    headers: [],
    fileName: "",
    source: "manual",
    ocr: { configured: false, provider: null },
    warnings: [],
    reconciliation: reconcile([], null),
  };
}

function emptyError(error: string): ParseResult & { error: string } {
  return { ...blank(), error, warnings: [error] };
}

async function loadExisting(ctx: Awaited<ReturnType<typeof requireCrm>>, partyId: string): Promise<ExistingDoc[]> {
  const { data } = await ctx.supabase
    .from("documents")
    .select("type, letter, point_of_sale, number, issue_date, total")
    .eq("org_id", ctx.org.id)
    .eq("party_id", partyId)
    .eq("ledger", "gestion")
    .neq("status", "cancelled")
    .neq("status", "draft");
  return (data ?? []) as ExistingDoc[];
}

export interface ConfirmImportInput {
  partyId?: string;
  party?: {
    name: string;
    tax_id?: string | null;
    tax_condition?: string | null;
    email?: string | null;
    phone?: string | null;
    address?: string | null;
    city?: string | null;
    province?: string | null;
    legal_form?: string | null;
    activity?: string | null;
    admin_email?: string | null;
    admin_phone?: string | null;
    purchases_email?: string | null;
    purchases_phone?: string | null;
  };
  note: string;
  fileName: string;
  rows: ProposedMovement[];
  sheetDebe?: number | null;
}

export async function confirmImport(input: ConfirmImportInput): Promise<{ error?: string; partyId?: string; created?: number; batchId?: string }> {
  const ctx = await requireCrm();
  const { supabase, org, user, role } = ctx;
  if (role === "viewer") return { error: "Tu rol solo permite ver, no importar." };
  const rows = (input.rows ?? []).filter((r) => IMPORT_TYPES.includes(r.type) && r.amount > 0);
  if (!rows.length) return { error: "No hay movimientos para importar. Revisá las filas." };
  if (rows.length > MAX_IMPORT_ROWS) return { error: `El lote no puede tener más de ${MAX_IMPORT_ROWS} movimientos.` };
  const missingDate = rows.find((r) => !ISO.test(r.issueDate));
  if (missingDate) return { error: "Todas las filas necesitan una fecha válida (AAAA-MM-DD)." };

  let partyId = input.partyId;
  if (!partyId) {
    const name = input.party?.name?.trim();
    if (!name) return { error: "El nombre del cliente es obligatorio." };
    const { data, error } = await supabase
      .from("parties")
      .insert({
        org_id: org.id,
        kind: "customer",
        name,
        tax_id: emptyToNull(input.party?.tax_id),
        tax_condition: input.party?.tax_condition || "RI",
        email: emptyToNull(input.party?.email),
        phone: emptyToNull(input.party?.phone),
        address: emptyToNull(input.party?.address),
        city: emptyToNull(input.party?.city),
        province: emptyToNull(input.party?.province),
        legal_form: emptyToNull(input.party?.legal_form),
        activity: emptyToNull(input.party?.activity),
        admin_email: emptyToNull(input.party?.admin_email),
        admin_phone: emptyToNull(input.party?.admin_phone),
        purchases_email: emptyToNull(input.party?.purchases_email),
        purchases_phone: emptyToNull(input.party?.purchases_phone),
      })
      .select("id, tax_condition")
      .single();
    if (error || !data) return { error: friendlyDbError(error?.message ?? "No se pudo crear el cliente.") };
    partyId = data.id;
  }
  if (!partyId) return { error: "El cliente es obligatorio." };

  const { data: party } = await supabase.from("parties").select("id, tax_condition").eq("id", partyId).eq("org_id", org.id).single();
  if (!party) return { error: "Cliente inexistente." };

  const existing = await loadExisting(ctx, partyId);
  const warned = applyDedupeWarnings(rows, existing, partyId);

  const { data: batch, error: batchErr } = await supabase
    .from("import_batches")
    .insert({
      org_id: org.id,
      party_id: partyId,
      note: input.note?.trim() || null,
      file_name: input.fileName || null,
      created_by: user.id,
      status: "confirmed",
    })
    .select("id")
    .single();
  if (batchErr || !batch) return { error: friendlyDbError(batchErr?.message ?? "No se pudo guardar el lote.") };

  let created = 0;
  for (const row of warned) {
    const note = joinNotes(input.note, movementNote(row));
    const meta: Record<string, unknown> = {
      import_batch_id: batch.id,
      original_number: row.number ?? null,
      original_ref: row.originalRef ?? null,
      opening_balance: row.type === "apertura" || row.openingBalance ? true : undefined,
      fx_rate: row.fxRate ?? null,
      usd_amount: row.usdAmount ?? null,
    };
    const type = row.type === "apertura" ? "factura_venta" : row.type;
    const bcra = await officialRate(supabase, row.issueDate);
    if (type === "recibo" || type === "orden_pago") {
      const { error } = await supabase.rpc(
        "create_document",
        buildPaymentRpc(
          org,
          party,
          {
            type,
            issueDate: row.issueDate,
            fxRate: row.fxRate && row.fxRate > 0 ? row.fxRate : (bcra?.rate ?? 1),
            currency: row.currency,
            ledger: "gestion",
            notes: note,
            number: row.number ?? null,
            pointOfSale: row.pointOfSale ?? 1,
            meta,
            items: [{ method: "transferencia", amount: row.amount, reference: row.beneficiary || row.description || null }],
            applications: [],
          },
          [],
        ),
      );
      if (error) return { error: `Se cargaron ${created} de ${warned.length}. ${friendlyDbError(error.message)}`, partyId, created, batchId: batch.id };
    } else {
      const lines = (row.lines?.length ? row.lines : [{ description: row.description || labelFor(type), quantity: 1, unitPrice: row.amount, total: row.amount }]).map((l) => ({
        description: lineDescription(l.description, l.notes),
        quantity: l.quantity > 0 ? l.quantity : 1,
        unitPrice: l.unitPrice,
        vatRate: 0,
      }));
      const { error } = await supabase.rpc(
        "create_document",
        buildDocumentRpc(org, party, {
          type,
          issueDate: row.issueDate,
          currency: (row.currency as ImportCurrency) || org.base_currency,
          fxRate: row.currency === "USD" ? row.fxRate || 1 : 1,
          usdRate: row.fxRate ?? null,
          pointOfSale: row.pointOfSale ?? undefined,
          number: row.number ?? null,
          notes: note,
          ledger: "gestion",
          meta,
          bcra,
          lines,
        }),
      );
      if (error) return { error: `Se cargaron ${created} de ${warned.length}. ${friendlyDbError(error.message)}`, partyId, created, batchId: batch.id };
    }
    created++;
  }

  revalidatePath("/app/clientes");
  revalidatePath(`/app/clientes/${partyId}`);
  revalidatePath("/app/comprobantes");
  revalidatePath("/app/cuentas");
  return { partyId, created, batchId: batch.id };
}

function emptyToNull(v?: string | null) {
  const s = v?.trim();
  return s ? s : null;
}

function joinNotes(...parts: (string | null | undefined)[]) {
  const s = parts.map((p) => p?.trim()).filter(Boolean).join("\n\n");
  return s || null;
}

function movementNote(row: ProposedMovement) {
  const bits: string[] = [];
  if (row.beneficiary) bits.push(row.beneficiary);
  if (row.fxRate) bits.push(`TC ${row.fxRate}`);
  if (row.usdAmount) bits.push(`USD ${row.usdAmount}`);
  if (row.originalRef && !row.lines?.some((l) => l.notes === row.originalRef)) bits.push(row.originalRef);
  return bits.join(" · ");
}

function lineDescription(description: string, notes?: string) {
  return notes ? `${description} (${notes})` : description;
}

function labelFor(type: ImportDocType) {
  if (type === "apertura") return "Saldo de apertura";
  return "Movimiento importado";
}

export type { ImportDocType, ProposedMovement, ParseResult };
