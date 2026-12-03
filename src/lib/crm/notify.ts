import "server-only";
import { DOC_TYPES, documentLabel, formatDocNumber, type DocType } from "./documents";
import { formatMoney } from "@/lib/format";
import { absoluteUrl, site } from "@/lib/site";
import type { OrgContext } from "@/lib/auth";

/**
 * Email provider: Resend (https://resend.com) when RESEND_API_KEY and NOTIFY_FROM_EMAIL
 * are set. Without them nothing is sent and the notification is recorded as
 * "no_provider" in guest_notifications (so the admin sees it was not delivered).
 */
export function emailProviderConfigured() {
  return Boolean(process.env.RESEND_API_KEY?.trim() && process.env.NOTIFY_FROM_EMAIL?.trim());
}

export async function sendEmail(to: string, subject: string, html: string): Promise<{ ok: boolean; error?: string }> {
  if (!emailProviderConfigured()) return { ok: false, error: "no_provider" };
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY!.trim()}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: process.env.NOTIFY_FROM_EMAIL!.trim(), to: [to], subject, html }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message.slice(0, 200) };
  }
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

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
  const link = absoluteUrl(`/portal/${doc.party_id}`);
  const subject = `${org.name}: nuevo movimiento en tu cuenta (${label})`;
  const html = `<p>Hola,</p><p><strong>${esc(org.name)}</strong> registró un movimiento en tu cuenta Gestión:</p>
<ul><li>${esc(label)} ${esc(num)}</li><li>Importe: ${esc(formatMoney(Number(doc.total), doc.currency))}</li><li>Cargado el ${esc(when)} (hora de Argentina)</li></ul>
<p><a href="${link}">Ver mi cuenta en ${esc(site.name)}</a></p>`;
  for (const g of guests) {
    const r = await sendEmail(g.email, subject, html);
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
