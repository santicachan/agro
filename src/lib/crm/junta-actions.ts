"use server";

import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireCrm } from "@/lib/auth";
import { friendlyDbError } from "@/lib/billing/plans";
import { createAdminClient } from "@/lib/supabase/server";
import { officialRate } from "@/lib/fx/official";
import { runOcr, ocrConfig } from "./import/ocr/provider";
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_MIME, DOCS_BUCKET, guessInvoiceFields, type InvoiceOcrGuess } from "./attachments";
import { emailProviderConfigured, sendTemplate } from "./notify";
import { guestInviteEmail } from "./email-templates";
import { site } from "@/lib/site";

export interface SimpleState {
  error?: string;
  ok?: boolean;
  message?: string;
  link?: string;
}

const trimmed = z.string().trim();
const optional = trimmed.optional().transform((v) => (v ? v : null));

// ─────────────────────────────────────────────── Adjuntos (factura de compra)
export async function uploadDocumentAttachment(
  formData: FormData,
): Promise<{ error?: string; path?: string; name?: string; ocr?: InvoiceOcrGuess | null; ocrMessage?: string }> {
  const { supabase, org, role } = await requireCrm();
  if (role === "viewer") return { error: "Tu usuario es de solo lectura" };
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Elegí una foto o un PDF" };
  if (file.size > ATTACHMENT_MAX_BYTES) return { error: "El archivo pesa más de 4 MB. Probá con una foto más chica o un PDF." };
  const mime = file.type || "application/octet-stream";
  if (!ATTACHMENT_MIME.includes(mime)) return { error: "Formato no admitido: usá JPG, PNG, WEBP, HEIC o PDF" };
  const safe = file.name.normalize("NFD").replace(/[^\w.-]+/g, "_").slice(-80) || "factura";
  const path = `${org.id}/${new Date().toISOString().slice(0, 7)}/${randomUUID()}-${safe}`;
  const buffer = Buffer.from(await file.arrayBuffer());
  const { error } = await supabase.storage.from(DOCS_BUCKET).upload(path, buffer, { contentType: mime, upsert: false });
  if (error) return { error: `No se pudo guardar el adjunto: ${error.message}` };
  let ocr: InvoiceOcrGuess | null = null;
  let ocrMessage: string | undefined;
  if (ocrConfig().configured) {
    const r = await runOcr({ buffer, mime, fileName: file.name });
    if (r.text) ocr = guessInvoiceFields(r.text);
    ocrMessage = r.message;
  } else ocrMessage = "Lectura automática (OCR) no configurada: completá los datos a mano.";
  return { path, name: file.name, ocr, ocrMessage };
}

// ─────────────────────────────────────────────── Tipo de cambio BCRA
export async function refreshBcraRate(): Promise<{ rate?: number; date?: string; error?: string }> {
  const { supabase } = await requireCrm();
  const r = await officialRate(supabase, new Date().toISOString().slice(0, 10));
  revalidatePath("/app");
  return r ? { rate: r.rate, date: r.date } : { error: "El BCRA no respondió y no hay una cotización guardada" };
}

// ─────────────────────────────────────────────── Cuentas bancarias
const bankSchema = z.object({
  id: optional,
  holder: trimmed.min(1, "Indicá el titular"),
  bank: optional,
  account_type: optional,
  number: optional,
  cbu: optional.refine((v) => !v || /^\d{22}$/.test(v), "El CBU/CVU tiene 22 dígitos"),
  alias: optional,
  currency: z.enum(["ARS", "USD"]).default("ARS"),
  notes: optional,
});

export async function saveBankAccount(_: SimpleState, formData: FormData): Promise<SimpleState> {
  const { supabase, org, role } = await requireCrm();
  if (!["owner", "admin"].includes(role)) return { error: "Solo el dueño o un administrador carga cuentas bancarias" };
  const parsed = bankSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const { id, ...data } = parsed.data;
  const { error } = id
    ? await supabase.from("bank_accounts").update(data).eq("id", id).eq("org_id", org.id)
    : await supabase.from("bank_accounts").insert({ ...data, org_id: org.id });
  if (error) return { error: friendlyDbError(error.message) };
  revalidatePath("/app/configuracion");
  return { ok: true, message: "Cuenta guardada" };
}

export async function toggleBankAccount(formData: FormData) {
  const { supabase, org } = await requireCrm();
  const id = String(formData.get("id"));
  const active = formData.get("active") === "true";
  await supabase.from("bank_accounts").update({ active }).eq("id", id).eq("org_id", org.id);
  revalidatePath("/app/configuracion");
}

// ─────────────────────────────────────────────── Invitados (portal de clientes)
async function appOrigin() {
  const h = await headers();
  return (process.env.NEXT_PUBLIC_SITE_URL || h.get("origin") || `https://${h.get("host")}`).replace(/\/$/, "");
}

/**
 * One-time sign-in link for a guest, generated with the service role (no email is
 * sent by Supabase). The link lands on /auth/confirm, which verifies the token on
 * the server and opens the portal.
 */
async function guestSignInLink(email: string, partyId: string): Promise<{ link?: string; error?: string }> {
  const admin = createAdminClient();
  if (!admin) return { error: "Falta SUPABASE_SERVICE_ROLE_KEY en el servidor" };
  let res = await admin.auth.admin.generateLink({ type: "magiclink", email });
  if (res.error) res = await admin.auth.admin.generateLink({ type: "invite", email });
  const props = res.data?.properties;
  if (res.error || !props?.hashed_token) return { error: res.error?.message ?? "No se pudo generar el link" };
  const type = props.verification_type ?? "magiclink";
  const origin = await appOrigin();
  return { link: `${origin}/auth/confirm?token_hash=${encodeURIComponent(props.hashed_token)}&type=${encodeURIComponent(type)}&next=${encodeURIComponent(`/portal/${partyId}`)}` };
}

const inviteSchema = z.object({
  partyId: z.uuid(),
  email: z.email("Email inválido"),
  canEdit: z.string().optional(),
});

export async function inviteGuest(_: SimpleState, formData: FormData): Promise<SimpleState> {
  const { supabase, org, role, user } = await requireCrm();
  if (!["owner", "admin"].includes(role)) return { error: "Solo el dueño o un administrador puede invitar clientes" };
  const parsed = inviteSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const { partyId, canEdit } = parsed.data;
  const email = parsed.data.email.toLowerCase();
  const { data: party } = await supabase.from("parties").select("id, name").eq("id", partyId).eq("org_id", org.id).single();
  if (!party) return { error: "Cliente inexistente" };
  const { data: existing } = await supabase.from("party_guests").select("id").eq("party_id", partyId).ilike("email", email).maybeSingle();
  const row = { org_id: org.id, party_id: partyId, email, can_edit: canEdit === "on", revoked_at: null, invited_by: user.id };
  const { error } = existing ? await supabase.from("party_guests").update(row).eq("id", existing.id) : await supabase.from("party_guests").insert(row);
  if (error) return { error: friendlyDbError(error.message) };
  const { link, error: linkError } = await guestSignInLink(email, partyId);
  revalidatePath(`/app/clientes/${partyId}`);
  if (!link) return { ok: true, message: `Invitación guardada, pero no se pudo generar el link de ingreso (${linkError}). El invitado puede entrar desde ${site.url}/portal con su email.` };
  // The copyable link is always returned, whether or not the email went out.
  if (emailProviderConfigured()) {
    const sent = await sendTemplate(email, guestInviteEmail({ orgName: org.name, partyName: party.name, link }));
    if (sent.ok) return { ok: true, message: `Invitación enviada por mail a ${email}. Igual podés copiar el link si preferís mandarlo por WhatsApp.`, link };
    return {
      ok: true,
      message: "Invitación guardada, pero el mail no se pudo enviar. Copiá este link y mandáselo por WhatsApp (sirve una vez y vence en 1 hora).",
      link,
    };
  }
  return {
    ok: true,
    message: "Invitación guardada. No hay proveedor de email configurado: copiá este link y mandáselo por WhatsApp (sirve una vez y vence en 1 hora).",
    link,
  };
}

export async function newGuestLink(_: SimpleState, formData: FormData): Promise<SimpleState> {
  const { supabase, org, role } = await requireCrm();
  if (!["owner", "admin"].includes(role)) return { error: "Solo el dueño o un administrador" };
  const id = String(formData.get("id"));
  const { data: g } = await supabase.from("party_guests").select("email, party_id").eq("id", id).eq("org_id", org.id).is("revoked_at", null).single();
  if (!g) return { error: "Invitación inexistente o revocada" };
  const { link, error } = await guestSignInLink(g.email, g.party_id);
  return link ? { ok: true, link, message: "Link nuevo (sirve una vez, vence en 1 hora):" } : { error };
}

export async function updateGuest(formData: FormData) {
  const { supabase, org, role } = await requireCrm();
  if (!["owner", "admin"].includes(role)) return;
  const id = String(formData.get("id"));
  const action = String(formData.get("action"));
  const patch =
    action === "grant_edit" ? { can_edit: true } : action === "revoke_edit" ? { can_edit: false } : action === "revoke" ? { revoked_at: new Date().toISOString() } : action === "toggle_notify" ? null : null;
  if (action === "toggle_notify") {
    const { data: g } = await supabase.from("party_guests").select("notify").eq("id", id).eq("org_id", org.id).single();
    if (g) await supabase.from("party_guests").update({ notify: !g.notify }).eq("id", id).eq("org_id", org.id);
  } else if (patch) await supabase.from("party_guests").update(patch).eq("id", id).eq("org_id", org.id);
  const { data } = await supabase.from("party_guests").select("party_id").eq("id", id).single();
  if (data) revalidatePath(`/app/clientes/${data.party_id}`);
}
