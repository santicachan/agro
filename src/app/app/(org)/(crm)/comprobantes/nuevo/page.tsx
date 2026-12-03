import { DocumentForm } from "@/components/crm/document-form";
import { PaymentForm } from "@/components/crm/payment-form";
import { PageHeader } from "@/components/ui/misc";
import { requireCrm } from "@/lib/auth";
import { DOC_TYPES, documentLabel, type DocType } from "@/lib/crm/documents";
import { parseLedger } from "@/lib/crm/ledger";
import { associableDocuments, chequesInPortfolio, listParties, openItems } from "@/lib/crm/queries";
import { officialRate } from "@/lib/fx/official";
import { PAYMENT_METHODS } from "@/lib/crm/payloads";

export const metadata = { title: "Nuevo comprobante" };

export default async function NewDocumentPage({ searchParams }: { searchParams: Promise<{ tipo?: string; party?: string; origen?: string; cuenta?: string; saldar?: string; medio?: string; canje?: string }> }) {
  const sp = await searchParams;
  const ledger = parseLedger(sp.cuenta);
  const gestion = ledger === "gestion";
  const type = (sp.tipo && sp.tipo in DOC_TYPES ? sp.tipo : "factura_venta") as DocType;
  const ctx = await requireCrm();
  const side = DOC_TYPES[type].side;
  const [parties, bcra] = await Promise.all([
    listParties(ctx, side === "venta" ? "customer" : "supplier"),
    ctx.org.base_currency === "ARS" ? officialRate(ctx.supabase, new Date().toISOString().slice(0, 10)) : Promise.resolve(null),
  ]);
  // Official BCRA rate (Com. A 3500); the forms refresh it when the date changes.
  const usdRate = bcra?.rate ?? null;
  const partyOptions = parties.map((p) => ({ id: p.id, name: p.name }));

  if (type === "recibo" || type === "orden_pago") {
    const [items, portfolio, { data: banks }, { data: swapRows }] = await Promise.all([
      sp.party ? openItems(ctx, sp.party, side, ledger) : Promise.resolve([]),
      type === "orden_pago" ? chequesInPortfolio(ctx) : Promise.resolve([]),
      ctx.supabase.from("bank_accounts").select("id, holder, bank, alias, number, currency").eq("org_id", ctx.org.id).eq("active", true).order("holder"),
      sp.party
        ? ctx.supabase.from("grain_swaps").select("id, kind, crop, description, tons, unit, price_usd_t, status").eq("org_id", ctx.org.id).eq("party_id", sp.party).neq("status", "cumplido").order("created_at", { ascending: false })
        : Promise.resolve({ data: [] as { id: string; kind: string | null; crop: string | null; description: string | null; tons: number; unit: string | null; price_usd_t: number; status: string }[] }),
    ]);
    const bankAccounts = (banks ?? []).map((b) => ({ id: b.id, label: [b.holder, b.bank, b.alias ?? b.number, b.currency !== "ARS" ? b.currency : null].filter(Boolean).join(" · ") }));
    const swaps = (swapRows ?? []).map((w) => ({ id: w.id, label: `${w.description ?? w.crop ?? w.kind ?? "Canje"} · ${Number(w.tons)} ${w.unit ?? "t"} a USD ${Number(w.price_usd_t)}` }));
    const medio = (PAYMENT_METHODS as readonly string[]).includes(sp.medio ?? "") ? (sp.medio as (typeof PAYMENT_METHODS)[number]) : undefined;
    return (
      <>
        <PageHeader
          title={`${type === "recibo" ? "Nuevo recibo (cobro)" : "Nueva orden de pago"}${gestion ? " · Gestión" : ""}`}
          description={gestion ? "Cuenta Gestión: operación interna, no va a los libros contables." : undefined}
        />
        <PaymentForm
          key={`${sp.party ?? "none"}-${ledger}`}
          ledger={ledger}
          type={type}
          parties={partyOptions}
          partyId={sp.party}
          openItems={items}
          portfolio={portfolio.map((c) => ({ ...c, amount: Number(c.amount) }))}
          baseCurrency={ctx.org.base_currency}
          usdRate={usdRate}
          settleId={sp.saldar}
          bankAccounts={bankAccounts}
          swaps={swaps}
          initialMethod={medio}
          initialSwapId={sp.canje}
        />
      </>
    );
  }

  if (type === "canje") return null;
  const isNote = type.startsWith("nota_");
  const associable = isNote && sp.party ? await associableDocuments(ctx, sp.party, side, ledger) : [];
  const title = gestion
    ? type.startsWith("factura")
      ? `Nueva ${documentLabel(type, null, "gestion")} X`
      : `Nuevo: ${DOC_TYPES[type].label} X (Gestión)`
    : `Nuevo: ${DOC_TYPES[type].label}`;

  return (
    <>
      <PageHeader
        title={title}
        description={
          gestion
            ? "Cuenta Gestión: comprobante interno con letra X. No se envía a ARCA ni aparece en los libros contables."
            : DOC_TYPES[type].fiscal
              ? "La letra (A/B/C) se asigna automáticamente según la condición de IVA."
              : undefined
        }
      />
      <DocumentForm
        key={`${sp.party ?? ""}-${sp.origen ?? ""}-${ledger}`}
        ledger={ledger}
        type={type}
        parties={partyOptions}
        partyId={sp.party}
        baseCurrency={ctx.org.base_currency}
        vatRates={ctx.region.vatRates}
        usdRate={usdRate}
        associable={associable.map((a) => ({ ...a, fx_rate: Number(a.fx_rate), total: Number(a.total), pending: Number(a.pending) }))}
        sourceId={sp.origen}
      />
    </>
  );
}
