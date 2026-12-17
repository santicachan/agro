import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";
import { EmptyState, PageHeader, Table, Td, Th } from "@/components/ui/misc";
import { CsvDownload } from "@/components/crm/csv-download";
import { requireCrm } from "@/lib/auth";
import { DOC_TYPES, formatDocNumber, type DocType, type Letter } from "@/lib/crm/documents";
import { FX_DIFF_ACCOUNT } from "@/lib/crm/fx-settlement";
import { formatDate, formatMoney, formatNumber } from "@/lib/format";

export const metadata = { title: "DEUDORES DIF.CAMBIO" };

interface Row {
  id: string;
  type: DocType;
  letter: Letter | null;
  point_of_sale: number;
  number: number;
  issue_date: string;
  net: number;
  vat: number;
  total: number;
  ledger: string | null;
  party_id: string;
  meta: Record<string, unknown> | null;
  parties: { name: string } | null;
  source: { id: string; type: DocType; letter: Letter | null; point_of_sale: number; number: number } | null;
}

const isDate = (v?: string) => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);
const num = (n: number) => n.toFixed(2).replace(".", ",");

export default async function FxDiffReportPage({ searchParams }: { searchParams: Promise<{ parte?: string; desde?: string; hasta?: string; lado?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireCrm();
  const cur = ctx.org.base_currency;
  let query = ctx.supabase
    .from("documents")
    .select(
      "id, type, letter, point_of_sale, number, issue_date, net, vat, total, ledger, party_id, meta, parties(name), source:documents!documents_source_document_id_fkey(id, type, letter, point_of_sale, number)",
    )
    .eq("org_id", ctx.org.id)
    .eq("concept", "diferencia_cambio")
    .neq("status", "cancelled")
    .order("issue_date", { ascending: false })
    .limit(2000);
  if (sp.parte) query = query.eq("party_id", sp.parte);
  if (isDate(sp.desde)) query = query.gte("issue_date", sp.desde!);
  if (isDate(sp.hasta)) query = query.lte("issue_date", sp.hasta!);
  if (sp.lado === "venta") query = query.in("type", ["nota_debito_venta", "nota_credito_venta"]);
  if (sp.lado === "compra") query = query.in("type", ["nota_debito_compra", "nota_credito_compra"]);
  const [{ data }, { data: partyData }] = await Promise.all([
    query,
    ctx.supabase.from("parties").select("id, name").eq("org_id", ctx.org.id).order("name").limit(5000),
  ]);
  const rows = ((data ?? []) as unknown as Row[]).map((r) => ({ ...r, net: Number(r.net), vat: Number(r.vat), total: Number(r.total) }));
  const sum = (k: "net" | "vat" | "total") => rows.reduce((s, r) => s + (r.type.startsWith("nota_credito") ? -r[k] : r[k]), 0);
  const label = (d: { type: DocType; letter: Letter | null; point_of_sale: number; number: number }) => `${DOC_TYPES[d.type].short} ${d.letter ?? ""} ${formatDocNumber(d.point_of_sale, d.number)}`.replace(/\s+/g, " ");
  const csv: (string | number)[][] = [
    ["Fecha", "Cliente/Proveedor", "Comprobante", "Tipo", "Factura origen", "Cuenta", "TC origen", "TC destino", "USD neto", "Neto", "IVA", "Total", "Libro"],
    ...rows.map((r) => {
      const m = (r.meta ?? {}) as Record<string, unknown>;
      const sign = r.type.startsWith("nota_credito") ? -1 : 1;
      return [
        r.issue_date,
        r.parties?.name ?? "",
        label(r),
        r.type.startsWith("nota_debito") ? "Nota de débito" : "Nota de crédito",
        r.source ? label(r.source) : "",
        FX_DIFF_ACCOUNT,
        m.invoiceFx != null ? num(Number(m.invoiceFx)) : "",
        m.paymentFx != null ? num(Number(m.paymentFx)) : "",
        m.usdNet != null ? num(Number(m.usdNet)) : "",
        num(sign * r.net),
        num(sign * r.vat),
        num(sign * r.total),
        r.ledger === "gestion" ? "Gestión" : "Blanco",
      ];
    }),
  ];

  return (
    <>
      <PageHeader
        title={FX_DIFF_ACCOUNT}
        description="Notas de débito y crédito por diferencia de cambio + IVA. Las notas de crédito restan."
        actions={
          <Button asChild variant="outline">
            <Link href="/app/cuentas">Cuentas corrientes</Link>
          </Button>
        }
      />
      <form className="mb-4 grid gap-3 sm:grid-cols-5 sm:items-end" method="get">
        <Field label="Cliente / proveedor" htmlFor="parte">
          <Select id="parte" name="parte" defaultValue={sp.parte ?? ""}>
            <option value="">Todos</option>
            {((partyData ?? []) as { id: string; name: string }[]).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Desde" htmlFor="desde">
          <Input id="desde" name="desde" type="date" defaultValue={sp.desde ?? ""} />
        </Field>
        <Field label="Hasta" htmlFor="hasta">
          <Input id="hasta" name="hasta" type="date" defaultValue={sp.hasta ?? ""} />
        </Field>
        <Field label="Tipo" htmlFor="lado">
          <Select id="lado" name="lado" defaultValue={sp.lado ?? ""}>
            <option value="">Ventas y compras</option>
            <option value="venta">Ventas (clientes)</option>
            <option value="compra">Compras (proveedores)</option>
          </Select>
        </Field>
        <div className="flex gap-2">
          <Button type="submit" variant="secondary">
            Filtrar
          </Button>
          <CsvDownload filename={`deudores-dif-cambio-${new Date().toISOString().slice(0, 10)}.csv`} rows={csv} />
        </div>
      </form>
      {rows.length === 0 ? (
        <EmptyState title="Sin notas por diferencia de cambio" description="Se generan al cobrar o pagar facturas en USD (o en pesos pactadas a un TC) a otra cotización." />
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>Fecha</Th>
              <Th>Cliente / proveedor</Th>
              <Th>Comprobante</Th>
              <Th>Factura origen</Th>
              <Th>TC origen → destino</Th>
              <Th className="text-right">Neto</Th>
              <Th className="text-right">IVA</Th>
              <Th className="text-right">Total</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const m = (r.meta ?? {}) as Record<string, unknown>;
              const sign = r.type.startsWith("nota_credito") ? -1 : 1;
              return (
                <tr key={r.id}>
                  <Td>{formatDate(`${r.issue_date}T12:00:00`)}</Td>
                  <Td>{r.parties?.name ?? "—"}</Td>
                  <Td>
                    <Link href={`/app/comprobantes/${r.id}`} className="text-primary hover:underline">
                      {label(r)}
                    </Link>
                    {r.ledger === "gestion" ? <span className="ml-1 text-xs text-muted-foreground">Gestión</span> : null}
                  </Td>
                  <Td>
                    {r.source ? (
                      <Link href={`/app/comprobantes/${r.source.id}`} className="hover:underline">
                        {label(r.source)}
                      </Link>
                    ) : (
                      "—"
                    )}
                  </Td>
                  <Td className="tabular">{m.invoiceFx != null ? `${formatNumber(Number(m.invoiceFx), 2)} → ${formatNumber(Number(m.paymentFx), 2)}` : "—"}</Td>
                  <Td className="text-right tabular">{formatMoney(sign * r.net, cur)}</Td>
                  <Td className="text-right tabular">{formatMoney(sign * r.vat, cur)}</Td>
                  <Td className="text-right tabular">{formatMoney(sign * r.total, cur)}</Td>
                </tr>
              );
            })}
            <tr className="font-semibold">
              <Td colSpan={5}>Total ({rows.length} notas)</Td>
              <Td className="text-right tabular">{formatMoney(sum("net"), cur)}</Td>
              <Td className="text-right tabular">{formatMoney(sum("vat"), cur)}</Td>
              <Td className="text-right tabular">{formatMoney(sum("total"), cur)}</Td>
            </tr>
          </tbody>
        </Table>
      )}
    </>
  );
}
