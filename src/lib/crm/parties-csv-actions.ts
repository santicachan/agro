"use server";

import { revalidatePath } from "next/cache";
import { requireCrm, type OrgContext } from "@/lib/auth";
import { friendlyDbError } from "@/lib/billing/plans";
import {
  MAX_PARTY_IMPORT_BYTES,
  MAX_PARTY_IMPORT_ROWS,
  classifyParties,
  parsePartiesFile,
  type ExistingParty,
  type PartyKind,
  type PreviewResult,
} from "./parties-csv";

const KINDS: PartyKind[] = ["customer", "supplier"];
const isKind = (v: unknown): v is PartyKind => typeof v === "string" && (KINDS as string[]).includes(v);


function fail(error: string): PreviewResult {
  return { headers: [], mapping: {}, rows: [], counts: { total: 0, new: 0, invalidCuit: 0, dupExisting: 0, dupFile: 0, noName: 0 }, warnings: [], error };
}

/** Todos los contactos de la organización activa (paginado, sin el límite de 1000 de PostgREST). */
async function loadExisting(ctx: OrgContext): Promise<ExistingParty[]> {
  const out: ExistingParty[] = [];
  const page = 1000;
  for (let from = 0; ; from += page) {
    const { data, error } = await ctx.supabase.from("parties").select("name, tax_id, kind").eq("org_id", ctx.org.id).order("id").range(from, from + page - 1);
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as ExistingParty[]));
    if (!data || data.length < page) break;
  }
  return out;
}

async function analyze(formData: FormData): Promise<{ kind: PartyKind; preview: PreviewResult; ctx: OrgContext }> {
  const ctx = await requireCrm();
  const kind = formData.get("kind");
  if (!isKind(kind)) return { kind: "customer", preview: fail("Tipo de contacto inválido."), ctx };
  if (!["owner", "admin", "member"].includes(ctx.role)) return { kind, preview: fail("Tu rol solo permite ver, no importar."), ctx };
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { kind, preview: fail("Elegí un archivo CSV o Excel (.xlsx)."), ctx };
  if (file.size > MAX_PARTY_IMPORT_BYTES) return { kind, preview: fail("El archivo supera el máximo de 4 MB."), ctx };
  try {
    const table = await parsePartiesFile(new Uint8Array(await file.arrayBuffer()), file.name);
    if (table.rows.length > MAX_PARTY_IMPORT_ROWS) return { kind, preview: fail(table.warnings[0] ?? "Demasiadas filas."), ctx };
    if (!table.headers.length) return { kind, preview: fail(table.warnings[0] ?? "El archivo está vacío."), ctx };
    const existing = await loadExisting(ctx);
    return { kind, preview: classifyParties(table, existing), ctx };
  } catch (e) {
    return { kind, preview: fail("No pudimos leer el archivo. ¿Es un CSV o un Excel (.xlsx)? " + (e instanceof Error ? e.message : "")), ctx };
  }
}

/** Lee el archivo y devuelve la vista previa clasificada. No escribe nada. */
export async function previewPartiesImport(formData: FormData): Promise<PreviewResult> {
  return (await analyze(formData)).preview;
}

export interface ImportSummary {
  error?: string;
  inserted: number;
  preview?: PreviewResult;
}

/**
 * Vuelve a leer y clasificar el archivo en el servidor (no confía en la vista previa del navegador)
 * e inserta solo las filas nuevas en la organización activa, con el cliente del usuario (RLS aplica).
 */
export async function confirmPartiesImport(formData: FormData): Promise<ImportSummary> {
  const { kind, preview, ctx } = await analyze(formData);
  if (preview.error) return { error: preview.error, inserted: 0, preview };
  const rows = preview.rows.filter((r) => r.status === "new");
  if (!rows.length) return { error: "No hay filas nuevas para importar.", inserted: 0, preview };
  const payload = rows.map((r) => ({
    org_id: ctx.org.id,
    kind,
    name: r.name,
    tax_id: r.cuit,
    tax_condition: r.taxCondition,
    email: r.email,
    phone: r.phone,
    address: r.address,
    city: r.city,
    province: r.province,
    notes: r.notes,
  }));
  let inserted = 0;
  for (let i = 0; i < payload.length; i += 500) {
    const chunk = payload.slice(i, i + 500);
    const { data, error } = await ctx.supabase.from("parties").insert(chunk).select("id");
    if (error) {
      return { error: "Se cargaron " + inserted + " de " + payload.length + ". " + friendlyDbError(error.message), inserted, preview };
    }
    inserted += data?.length ?? chunk.length;
  }
  revalidatePath("/app/clientes");
  revalidatePath("/app/proveedores");
  revalidatePath("/app/cuentas");
  return { inserted, preview };
}
