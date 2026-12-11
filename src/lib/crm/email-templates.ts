/**
 * Email templates for the guest portal (invitations and movement notices).
 * Pure module (no server-only) so it can be unit tested.
 */

/** Canonical public address used in every email link, whatever host served the request. */
export const EMAIL_SITE_URL = "https://calculagrox.vercel.app";
export const EMAIL_BRAND = "Calculagrox";
/** Used while no domain is verified in Resend (only delivers to the Resend account's own email). */
export const DEFAULT_FROM_EMAIL = `${EMAIL_BRAND} <onboarding@resend.dev>`;

export interface EmailContent {
  subject: string;
  html: string;
  text: string;
}

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Rewrites a link generated on any host (legacy domains, preview, localhost) to the canonical one. */
export function canonicalLink(link: string): string {
  try {
    const u = new URL(link, EMAIL_SITE_URL);
    return `${EMAIL_SITE_URL}${u.pathname}${u.search}${u.hash}`;
  } catch {
    return link;
  }
}

function layout(title: string, bodyHtml: string): string {
  return `<!doctype html><html lang="es-AR"><body style="margin:0;padding:0;background:#f5f6f4;font-family:Arial,Helvetica,sans-serif;color:#1f2937">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f6f4;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;padding:28px">
<tr><td style="font-size:20px;font-weight:bold;padding-bottom:16px">${EMAIL_BRAND}</td></tr>
<tr><td style="font-size:18px;font-weight:bold;padding-bottom:12px">${title}</td></tr>
<tr><td style="font-size:15px;line-height:1.55">${bodyHtml}</td></tr>
<tr><td style="font-size:12px;color:#6b7280;padding-top:24px;border-top:1px solid #e5e7eb">${EMAIL_BRAND} · <a href="${EMAIL_SITE_URL}" style="color:#6b7280">${EMAIL_SITE_URL.replace("https://", "")}</a></td></tr>
</table></td></tr></table></body></html>`;
}

function button(href: string, label: string): string {
  return `<p style="margin:24px 0"><a href="${esc(href)}" style="display:inline-block;background:#166534;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:8px">${esc(label)}</a></p>`;
}

export function guestInviteEmail(opts: { orgName: string; partyName?: string | null; link: string }): EmailContent {
  const org = opts.orgName.trim() || "Tu proveedor";
  const link = canonicalLink(opts.link);
  const portal = `${EMAIL_SITE_URL}/portal`;
  const account = opts.partyName?.trim() ? ` (${opts.partyName.trim()})` : "";
  const subject = `${org} te invitó a ver tu cuenta en ${EMAIL_BRAND}`;
  const html = layout(
    `${esc(org)} te invitó a ver tu cuenta`,
    `<p>Hola,</p>
<p><strong>${esc(org)}</strong> te dio acceso a tu cuenta${esc(account)} en el portal de clientes de ${EMAIL_BRAND}.</p>
<p><strong>Qué vas a ver:</strong> solo lo que ${esc(org)} comparte con vos: tu cuenta Gestión y la conciliación Marmolada, con la fecha y hora de cada movimiento.</p>
${button(link, "Entrar a mi cuenta")}
<p>Si el botón no funciona, copiá y pegá este link en tu navegador:<br><a href="${esc(link)}" style="word-break:break-all">${esc(link)}</a></p>
<p>El link sirve una sola vez y vence en 1 hora. Si venció, pedile uno nuevo a ${esc(org)} o entrá desde <a href="${portal}">${portal.replace("https://", "")}</a> con este email.</p>
<p>Desde el portal no podés crear movimientos nuevos: solo consultás lo que se comparte con vos.</p>
<p>Si no esperabas esta invitación, podés ignorar este mail.</p>
<p>Saludos,<br>${EMAIL_BRAND}</p>`,
  );
  const text = `Hola,

${org} te dio acceso a tu cuenta${account} en el portal de clientes de ${EMAIL_BRAND}.

Qué vas a ver: solo lo que ${org} comparte con vos: tu cuenta Gestión y la conciliación Marmolada, con la fecha y hora de cada movimiento.

Para entrar a tu cuenta, abrí este link:
${link}

El link sirve una sola vez y vence en 1 hora. Si venció, pedile uno nuevo a ${org} o entrá desde ${portal} con este email.

Desde el portal no podés crear movimientos nuevos: solo consultás lo que se comparte con vos.

Si no esperabas esta invitación, podés ignorar este mail.

Saludos,
${EMAIL_BRAND}
${EMAIL_SITE_URL}`;
  return { subject, html, text };
}

export function guestMovementEmail(opts: {
  orgName: string;
  partyId: string;
  label: string;
  number: string;
  amount: string;
  when: string;
}): EmailContent {
  const org = opts.orgName.trim() || "Tu proveedor";
  const link = `${EMAIL_SITE_URL}/portal/${encodeURIComponent(opts.partyId)}`;
  const subject = `${org}: nuevo movimiento en tu cuenta`;
  const html = layout(
    "Nuevo movimiento en tu cuenta",
    `<p>Hola,</p>
<p><strong>${esc(org)}</strong> registró un nuevo movimiento en tu cuenta Gestión:</p>
<ul>
<li>${esc(opts.label)} ${esc(opts.number)}</li>
<li>Importe: ${esc(opts.amount)}</li>
<li>Cargado el ${esc(opts.when)} (hora de Argentina)</li>
</ul>
${button(link, "Ver mi cuenta")}
<p>Si el botón no funciona, copiá y pegá este link:<br><a href="${esc(link)}" style="word-break:break-all">${esc(link)}</a></p>
<p>Recibís este aviso porque ${esc(org)} te invitó a su portal de clientes en ${EMAIL_BRAND}. Si no querés recibirlos, pedile a ${esc(org)} que pause los avisos.</p>
<p>Saludos,<br>${EMAIL_BRAND}</p>`,
  );
  const text = `Hola,

${org} registró un nuevo movimiento en tu cuenta Gestión:

- ${opts.label} ${opts.number}
- Importe: ${opts.amount}
- Cargado el ${opts.when} (hora de Argentina)

Para ver tu cuenta, abrí este link:
${link}

Recibís este aviso porque ${org} te invitó a su portal de clientes en ${EMAIL_BRAND}. Si no querés recibirlos, pedile a ${org} que pause los avisos.

Saludos,
${EMAIL_BRAND}
${EMAIL_SITE_URL}`;
  return { subject, html, text };
}

/** Sender: RESEND_FROM_EMAIL, then NOTIFY_FROM_EMAIL (legacy), then the Resend onboarding sender. */
export function resolveFromEmail(env: Record<string, string | undefined> = process.env): string {
  return env.RESEND_FROM_EMAIL?.trim() || env.NOTIFY_FROM_EMAIL?.trim() || DEFAULT_FROM_EMAIL;
}
