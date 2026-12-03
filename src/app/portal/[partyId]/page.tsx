import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/form";
import { Alert, Table, Td, Th } from "@/components/ui/misc";
import { DOC_TYPES, documentLabel, formatDocNumber, runningBalance, type DocType } from "@/lib/crm/documents";
import { PAYMENT_METHOD_LABEL, type PaymentMethod } from "@/lib/crm/payloads";
import { guestSession } from "@/lib/crm/portal";
import { portalSignOut, portalUpdateNotes } from "@/lib/crm/portal-actions";
import { formatDate, formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

const dt = (v: string) => new Intl.DateTimeFormat("es-AR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Argentina/Buenos_Aires" }).format(new Date(v));

export default async function PortalParty({ params, searchParams }: { params: Promise<{ partyId: string }>; searchParams: Promise<{ error?: string; ok?: string; ver?: string }> }) {
  const [{ partyId }, sp] = await Promise.all([params, searchParams]);
  const session = await guestSession();
  if (!session) redirect("/portal");
  const access = session.access.find((a) => a.party_id === partyId);
  if (!access) notFound();
  const { supabase } = session;
  const view = sp.ver === "marmolada" ? "marmolada" : "gestion";

  // RLS: a guest only reads Gestión documents of this party; Blanco only arrives as a total (guest_party_summary).
  const [{ data: summary }, { data: docs }, { data: events }] = await Promise.all([
    supabase.rpc("guest_party_summary", { p_party: partyId }),
    supabase
      .from("documents")
      .select("id, type, letter, point_of_sale, number, issue_date, due_date, currency, fx_rate, total, concept, ledger, notes, created_at, status, payment_method, payment_terms, payment_items(method, amount, notes)")
      .eq("party_id", partyId)
      .eq("ledger", "gestion")
      .in("status", ["issued", "authorized"])
      .order("issue_date")
      .order("created_at"),
    supabase.from("movement_events").select("id, kind, at, actor_email, document_id, detail").eq("party_id", partyId).order("at", { ascending: false }).limit(100),
  ]);
  const rows = (summary ?? []) as { ledger: string; balance: number; movements: number; org_name: string; party_name: string; base_currency: string }[];
  const head = rows[0];
  const cur = head?.base_currency ?? "ARS";
  const blanco = Number(rows.find((r) => r.ledger === "blanco")?.balance ?? 0);
  const gestion = Number(rows.find((r) => r.ledger === "gestion")?.balance ?? 0);
  const SIGN: Partial<Record<DocType, number>> = { factura_venta: 1, nota_debito_venta: 1, nota_credito_compra: 1, orden_pago: 1, nota_credito_venta: -1, recibo: -1, factura_compra: -1, nota_debito_compra: -1 };
  type Doc = { id: string; type: DocType; letter: string | null; point_of_sale: number; number: number; issue_date: string; currency: string; fx_rate: number; total: number; concept: string | null; ledger: string; notes: string | null; created_at: string; payment_method: string | null; payment_terms: string | null; payment_items: { method: string; amount: number; notes: string | null }[] };
  const lines = runningBalance(((docs ?? []) as Doc[]).map((d) => ({ ...d, amount: Math.round(Number(d.total) * Number(d.fx_rate) * (SIGN[d.type] ?? 0) * 100) / 100 })));
  const labels = new Map(((docs ?? []) as Doc[]).map((d) => [d.id, `${documentLabel(d.type, d.concept, d.ledger)} ${d.letter ?? ""} ${formatDocNumber(d.point_of_sale, d.number)}`]));

  return (
    <>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">{head?.party_name ?? "Mi cuenta"}</h1>
          <p className="text-sm text-muted-foreground">
            Cuenta con {head?.org_name ?? "tu proveedor"} · {access.can_edit ? "podés agregar observaciones" : "solo lectura"}
          </p>
        </div>
        <form action={portalSignOut}>
          <Button variant="ghost" size="sm">Salir</Button>
        </form>
      </div>
      {sp.error ? <Alert tone="error" className="mb-4">{sp.error}</Alert> : null}
      {sp.ok ? <Alert className="mb-4">Observación guardada.</Alert> : null}

      <nav className="mb-4 flex gap-1 rounded-xl border bg-muted/60 p-1" aria-label="Vista">
        {(["gestion", "marmolada"] as const).map((v) => (
          <Link
            key={v}
            href={`/portal/${partyId}${v === "marmolada" ? "?ver=marmolada" : ""}`}
            aria-current={view === v ? "page" : undefined}
            className={cn("flex h-11 flex-1 items-center justify-center rounded-lg text-sm font-semibold", view === v ? "bg-card shadow-sm ring-1 ring-border" : "text-muted-foreground")}
          >
            {v === "gestion" ? "Gestión" : "Marmolada"}
          </Link>
        ))}
      </nav>

      {view === "marmolada" ? (
        <Card>
          <CardHeader>
            <CardTitle>Marmolada</CardTitle>
            <CardDescription>Saldos de tus dos cuentas. Positivo: lo que debés; negativo: saldo a tu favor.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-4">
            <Stat label="Saldo Blanco" value={formatMoney(blanco, cur)} />
            <Stat label="Saldo Gestión" value={formatMoney(gestion, cur)} />
            <Stat label="Posición total" value={formatMoney(blanco + gestion, cur)} strong />
            <Stat label="Diferencia Blanco − Gestión" value={formatMoney(blanco - gestion, cur)} />
          </CardContent>
        </Card>
      ) : (
        <>
          <Card className="mb-4">
            <CardContent className="pt-5">
              <p className="text-sm text-muted-foreground">Saldo Gestión</p>
              <p className="text-3xl font-bold tabular">{formatMoney(gestion, cur)}</p>
            </CardContent>
          </Card>
          <Card className="mb-4">
            <CardHeader>
              <CardTitle>Movimientos</CardTitle>
            </CardHeader>
            <CardContent>
              {lines.length === 0 ? (
                <p className="text-muted-foreground">Sin movimientos.</p>
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <Th>Fecha</Th>
                      <Th>Comprobante</Th>
                      <Th className="text-right">Debe</Th>
                      <Th className="text-right">Haber</Th>
                      <Th className="text-right">Saldo</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((m) => (
                      <tr key={m.id}>
                        <Td className="whitespace-nowrap">
                          {formatDate(`${m.issue_date}T12:00:00`)}
                          <span className="block text-xs text-muted-foreground">cargado {dt(m.created_at)}</span>
                        </Td>
                        <Td>
                          <span className="font-medium">{labels.get(m.id)}</span>
                          {m.payment_items?.length ? (
                            <span className="block text-xs text-muted-foreground">
                              {m.payment_items.map((p) => `${PAYMENT_METHOD_LABEL[p.method as PaymentMethod] ?? p.method}${p.notes ? ` (${p.notes})` : ""}`).join(" · ")}
                            </span>
                          ) : null}
                          {m.notes ? <span className="block text-xs">{m.notes}</span> : null}
                          {access.can_edit ? (
                            <details className="mt-1 text-sm">
                              <summary className="cursor-pointer text-muted-foreground">Agregar / editar observación</summary>
                              <form action={portalUpdateNotes} className="mt-2 space-y-2">
                                <input type="hidden" name="document_id" value={m.id} />
                                <input type="hidden" name="party_id" value={partyId} />
                                <Textarea name="notes" defaultValue={m.notes ?? ""} maxLength={2000} />
                                <Button size="sm">Guardar</Button>
                              </form>
                            </details>
                          ) : null}
                        </Td>
                        <Td className="text-right">{m.amount > 0 ? formatMoney(m.amount, cur) : ""}</Td>
                        <Td className="text-right">{m.amount < 0 ? formatMoney(-m.amount, cur) : ""}</Td>
                        <Td className="text-right font-semibold">{DOC_TYPES[m.type]?.payment || m.amount ? formatMoney(m.balance, cur) : ""}</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </CardContent>
          </Card>
        </>
      )}

      <Card className="mt-4">
        <CardHeader>
          <CardTitle>Historial</CardTitle>
          <CardDescription>Cada alta o cambio en tu cuenta Gestión, con fecha y hora (Argentina).</CardDescription>
        </CardHeader>
        <CardContent>
          {(events ?? []).length === 0 ? (
            <p className="text-muted-foreground">Sin novedades.</p>
          ) : (
            <ul className="divide-y text-sm">
              {(events ?? []).map((e) => (
                <li key={e.id} className="flex flex-wrap justify-between gap-2 py-2">
                  <span>
                    {e.kind === "created" ? "Alta" : e.kind === "note_updated" ? "Observación editada" : "Cambio de estado"}: {labels.get(e.document_id ?? "") ?? "movimiento"}
                  </span>
                  <span className="text-muted-foreground">{dt(e.at)}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </>
  );
}

function Stat({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={cn("rounded-lg border p-3", strong && "border-primary bg-primary/5")}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={cn("tabular font-semibold", strong ? "text-2xl" : "text-xl")}>{value}</p>
    </div>
  );
}
