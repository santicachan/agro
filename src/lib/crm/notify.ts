import "server-only";
import { DOC_TYPES, documentLabel, formatDocNumber, type DocType } from "./documents";
import { formatMoney } from "@/lib/format";
import type { OrgContext } from "@/lib/auth";
import { guestMovementEmail, resolveFromEmail, type EmailContent } from "./email-templates";

export { resolveFromEmail } from "./email-templates";

/**
 * Email provider: Resend (https://resend.com) when RESEND_API_KEY is set.
 * Sender: RESEND_FROM_EMAIL, then NOTIFY_FROM_EMAIL (legacy), then
 * "Calculagrox <onboarding@resend.dev>". Without the key nothing is sent and the
 * notification is recorded as "no_provider" in guest_notifications (so the admin
 * sees it was not delivered).
 */
export function emailProviderConfigured() {
  return Boolean(process.env.RESEND_API_KEY?.trim());
}

export async function sendEmail(
  to: string,
  subject: string,
  html: string,
  text?: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!emailProviderConfigured()) return { ok: false, error: "no_provider" };
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY!.trim()}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: resolveFromEmail(), to: [to], subject, html, ...(text ? { text } : {}) }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      // Resend returns { name, message } on error. Never log the key or the recipient.
      const detail = await res.text().catch(() => "");
      const error = `HTTP ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`;
      console.error(`[email] Resend rechazó el envío (${error})`);
      return { ok: false, error };
    }
    return { ok: true };
  } catch (e) {
    const error = (e as Error).message.slice(0, 200);
    console.error(`[email] No se pudo contactar a Resend (${error})`);
    return { ok: false, error };
  }
}

/** Sends a rendered template. Never throws. */
export async function sendTemplate(to: string, mail: EmailContent) {
  try {
    return await sendEmail(to, mail.subject, mail.html, mail.text);
  } catch (e) {
    const error = (e as Error).message.slice(0, 200);
    console.error(`[email] Error inesperado al enviar (${error})`);
    return { ok: false, error };
  }
}

/** Emails every active guest of the document's party when a Gestión movement is created. */
export async function notifyGuestsOfDocument(supabase: OrgContext["supabase"], org: OrgContext["org"], documentId: string) {
  const { data: doc } = await supabase
    .from("documents")
    .select("id, party_id, type, letter, point_of_sale, number, total, currency, ledger, concept, issue_date, created_at, parties(name)")
    .eq("id", documentId)
    .eq("org_id", org.id)
    .single();
  if (!doc || doc.ledger !== "gestion") return;
  const { data: guests } = await supabase.from("party_guests").select("id, email").eq("party_id", doc.party_id).eq("notify", true).is("revoked_at", null);
  if (!guests?.length) return;
  const label = documentLabel(doc.type as DocType, doc.concept, doc.ledger);
  const num = DOC_TYPES[doc.type as DocType]?.payment ? formatDocNumber(doc.point_of_sale, doc.number) : `${doc.letter ?? ""} ${formatDocNumber(doc.point_of_sale, doc.number)}`.trim();
  const when = new Intl.DateTimeFormat("es-AR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Argentina/Buenos_Aires" }).format(new Date(doc.created_at));
  const mail = guestMovementEmail({
    orgName: org.name,
    partyId: doc.party_id,
    label,
    number: num,
    amount: formatMoney(Number(doc.total), doc.currency),
    when,
  });
  for (const g of guests) {
    const r = await sendTemplate(g.email, mail);
    await supabase.from("guest_notifications").insert({
      org_id: org.id,
      guest_id: g.id,
      document_id: doc.id,
      email: g.email,
      status: r.ok ? "sent" : r.error === "no_provider" ? "no_provider" : "failed",
      error: r.ok || r.error === "no_provider" ? null : r.error,
    });
  }
}
