"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { Alert, Badge } from "@/components/ui/misc";
import { createPayment, getOfficialRate, type PaymentPayload } from "@/lib/crm/actions";
import { FX_DIFF_ACCOUNT, FX_DIFF_VAT_DEFAULT, fxDifference, fxDifferenceNote, type FxDiffBreakdown } from "@/lib/crm/fx-settlement";
import { DOC_TYPES, formatDocNumber, type DocType, type Letter } from "@/lib/crm/documents";
import type { Ledger } from "@/lib/crm/ledger";
import { CHEQUE_METHODS, PAYMENT_METHODS, PAYMENT_METHOD_LABEL, WITHHOLDING_LABEL, WITHHOLDING_TYPES, chequeDays, type WithholdingType } from "@/lib/crm/payloads";
import { formatDate, formatMoney, formatNumber } from "@/lib/format";
import { LedgerSwitch } from "./ledger-switch";

type Method = (typeof PAYMENT_METHODS)[number];
const METHODS: { value: Method; label: string }[] = PAYMENT_METHODS.map((value) => ({ value, label: PAYMENT_METHOD_LABEL[value] }));
const REFERENCE_HINT: Partial<Record<Method, string>> = {
  contado: "Nº de transferencia / operación",
  tarjeta: "Nº de cupón / lote",
  retencion: "Nº de certificado",
  canje: "Ej: CP 123",
};
const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

interface Item {
  method: Method;
  amount: string;
  reference: string;
  notes: string;
  withholdingType: WithholdingType | "";
  withholdingNumber: string;
  bankAccountId: string;
  swapId: string;
  electronic: boolean;
  chequeId: string;
  bank: string;
  number: string;
  drawerName: string;
  paymentDate: string;
}

interface OpenItem {
  id: string;
  type: DocType;
  letter: Letter | null;
  point_of_sale: number;
  number: number;
  issue_date: string;
  currency: string;
  fx_rate: number;
  total: number;
  pending: number;
  vat?: number;
  /** Rate of the invoice day (peso invoices priced in dollars). */
  usd_rate?: number | null;
  /** Dollars already cancelled. */
  usd_paid?: number | null;
}

const newItem = (method: Method = "contado", swapId = ""): Item => ({
  method,
  amount: "",
  reference: "",
  notes: "",
  withholdingType: "",
  withholdingNumber: "",
  bankAccountId: "",
  swapId,
  electronic: false,
  chequeId: "",
  bank: "",
  number: "",
  drawerName: "",
  paymentDate: "",
});

export interface BankAccountOption {
  id: string;
  label: string;
}
export interface SwapOption {
  id: string;
  label: string;
}

export function PaymentForm({
  type,
  parties,
  partyId,
  openItems,
  portfolio,
  baseCurrency,
  usdRate,
  ledger = "blanco",
  settleId,
  bankAccounts = [],
  swaps = [],
  initialMethod,
  initialSwapId,
}: {
  type: "recibo" | "orden_pago";
  parties: { id: string; name: string }[];
  partyId?: string;
  openItems: OpenItem[];
  portfolio: { id: string; bank: string; number: string; amount: number; payment_date: string; currency?: string | null }[];
  baseCurrency: string;
  usdRate: number | null;
  ledger?: Ledger;
  /** Invoice to settle (preselected, from "Cobrar y saldar"). */
  settleId?: string;
  bankAccounts?: BankAccountOption[];
  swaps?: SwapOption[];
  initialMethod?: Method;
  initialSwapId?: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [issueDate, setIssueDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [fxRate, setFxRate] = useState(String(usdRate ?? ""));
  const fxTouched = useRef(false);
  const [fxSource, setFxSource] = useState<string | null>(usdRate ? "BCRA" : null);
  const [currency, setCurrency] = useState(baseCurrency);
  const payInBase = currency === baseCurrency;
  const [notes, setNotes] = useState("");
  const [docPos, setDocPos] = useState("");
  const [docNumber, setDocNumber] = useState("");
  const [items, setItems] = useState<Item[]>([newItem(initialMethod ?? "contado", initialSwapId ?? "")]);
  const [applied, setApplied] = useState<Record<string, string>>(() => {
    const o = settleId ? openItems.find((x) => x.id === settleId) : undefined;
    return o ? { [o.id]: String(o.pending) } : {};
  });
  const [settle, setSettle] = useState<Record<string, boolean>>(() => (settleId ? { [settleId]: true } : {}));
  const [fxVat, setFxVat] = useState(String(FX_DIFF_VAT_DEFAULT));
  const fxVatRate = fxVat.trim() !== "" && Number(fxVat) >= 0 ? Number(fxVat) : FX_DIFF_VAT_DEFAULT;
  const side: "venta" | "compra" = type === "recibo" ? "venta" : "compra";
  const r2 = (n: number) => Math.round(n * 100) / 100;
  /** Factura en pesos pactada a un TC, o factura en USD. */
  const originOf = (o: OpenItem) => (o.currency === baseCurrency ? (o.usd_rate ?? 0) : o.currency === "USD" ? o.fx_rate : 0);
  const usdPendingOf = (o: OpenItem) => Math.max(0, o.total / (o.usd_rate || 1) - (o.usd_paid ?? 0));
  const fx = Number(fxRate) || 1;

  // Official BCRA rate of the payment day (unless typed by hand).
  useEffect(() => {
    if (fxTouched.current || baseCurrency === "USD") return;
    let alive = true;
    getOfficialRate(issueDate).then((r) => {
      if (!alive || fxTouched.current || !r) return;
      setFxRate(String(r.rate));
      setFxSource(`BCRA Com. A 3500 del ${formatDate(`${r.date}T12:00:00`)}`);
    });
    return () => {
      alive = false;
    };
  }, [issueDate, baseCurrency]);

  // Everything is cancelled in pesos: dollars are converted at the payment-day rate.
  const paid = items.reduce((s, i) => s + (Number(i.amount) || 0), 0);
  const paidBase = payInBase ? paid : Math.round(paid * fx * 100) / 100;
  const appliedRows = openItems
    .filter((o) => applied[o.id] !== undefined)
    .map((o) => {
      const amount = Number(applied[o.id]) || 0;
      const foreign = o.currency !== baseCurrency;
      const origin = originOf(o);
      const isInvoiceDoc = ["factura_venta", "factura_compra", "nota_debito_venta", "nota_debito_compra"].includes(o.type);
      let usdGross = 0;
      let base: number;
      if (!foreign && settle[o.id] && o.usd_rate) {
        usdGross = usdPendingOf(o);
        base = r2(usdGross * fx);
      } else {
        base = amount * (foreign ? fx : 1);
        if (!foreign && o.usd_rate) usdGross = fx > 0 ? Math.min(amount / fx, usdPendingOf(o)) : 0;
        else if (foreign) usdGross = Math.min(amount, o.pending);
      }
      const fxb: FxDiffBreakdown | null =
        origin > 0 && isInvoiceDoc && usdGross > 0
          ? fxDifference({ side, originRate: origin, destRate: fx, usdGross, vatRate: fxVatRate })
          : null;
      const settlement = !foreign && settle[o.id] && o.usd_rate ? { arsToSettle: base } : null;
      return { o, amount, base, fxb, note: fxDifferenceNote(side, fxb), settlement };
    });
  const appliedBase = appliedRows.reduce((s, r) => s + r.base, 0);
  const onAccount = Math.round((paidBase - appliedBase) * 100) / 100;
  const updateItem = (i: number, patch: Partial<Item>) => setItems((xs) => xs.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  function submit() {
    setError(undefined);
    const payload: PaymentPayload = {
      type,
      partyId: partyId ?? "",
      issueDate,
      fxRate: Number(fxRate) > 0 ? Number(fxRate) : undefined,
      currency: currency as PaymentPayload["currency"],
      ledger,
      notes: notes || undefined,
      pointOfSale: docPos ? Number(docPos) : undefined,
      number: docNumber ? Number(docNumber) : undefined,
      items: items.map((i) => ({
        method: i.method,
        amount: Number(i.amount),
        reference: i.reference || undefined,
        notes: i.notes || undefined,
        withholdingType: i.method === "retencion" && i.withholdingType ? i.withholdingType : undefined,
        withholdingNumber: i.method === "retencion" ? i.withholdingNumber || undefined : undefined,
        bankAccountId: i.bankAccountId || undefined,
        swapId: i.method === "canje" ? i.swapId || undefined : undefined,
        chequeId: i.chequeId || undefined,
        cheque:
          CHEQUE_METHODS.includes(i.method) && !i.chequeId
            ? { bank: i.bank, number: i.number, drawerName: i.drawerName || undefined, paymentDate: i.paymentDate || undefined, electronic: i.electronic }
            : undefined,
      })),
      applications: appliedRows
        .filter((r) => r.settlement || r.amount > 0)
        .map((r) => (r.settlement ? { invoiceId: r.o.id, amount: 0, settle: true } : { invoiceId: r.o.id, amount: r.amount })),
      fxVatRate,
    };
    start(async () => {
      const res = await createPayment(payload);
      if (res.error) setError(res.error);
      else if (res.id) router.push(`/app/comprobantes/${res.id}`);
    });
  }

  return (
    <div className="space-y-6">
      <LedgerSwitch type={type} ledger={ledger} partyId={partyId} />
      <Card>
        <CardContent className="grid gap-4 pt-5 sm:grid-cols-2">
          <Field label={type === "recibo" ? "Cliente" : "Proveedor"} htmlFor="party" className="sm:col-span-2">
            <Select
              id="party"
              value={partyId ?? ""}
              onChange={(e) => router.push(`/app/comprobantes/nuevo?tipo=${type}&party=${e.target.value}${ledger === "gestion" ? "&cuenta=gestion" : ""}`)}
            >
              <option value="">Elegí…</option>
              {parties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Fecha" htmlFor="date">
            <Input id="date" type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />
          </Field>
          <Field label="Punto de venta" htmlFor="docPos" hint="Si lo dejás vacío usamos 1.">
            <Input id="docPos" type="number" inputMode="numeric" min={1} max={99999} value={docPos} onChange={(e) => setDocPos(e.target.value)} />
          </Field>
          <Field label="Número" htmlFor="docNumber" hint="Numeración manual. Si lo dejás vacío, se asigna el siguiente.">
            <Input id="docNumber" type="number" inputMode="numeric" min={1} value={docNumber} onChange={(e) => setDocNumber(e.target.value)} />
          </Field>
          {baseCurrency !== "USD" ? (
            <Field label="IVA sobre diferencia de cambio (%)" htmlFor="fxVat" hint="Por defecto 21 %. Se aplica a la ND/NC por diferencia de cambio.">
              <Input id="fxVat" type="number" inputMode="decimal" step="any" min={0} max={100} value={fxVat} onChange={(e) => setFxVat(e.target.value)} />
            </Field>
          ) : null}
          {baseCurrency !== "USD" ? (
            <Field label="Moneda del pago" htmlFor="payCurrency" hint={payInBase ? undefined : "Los dólares se pasan a pesos al tipo de cambio del día del pago y cancelan facturas en pesos."}>
              <Select id="payCurrency" value={currency} onChange={(e) => setCurrency(e.target.value)}>
                <option value={baseCurrency}>{baseCurrency === "ARS" ? "Pesos (ARS)" : baseCurrency}</option>
                <option value="USD">Dólares (USD)</option>
              </Select>
            </Field>
          ) : null}
          {baseCurrency !== "USD" ? (
            <Field
              label={`Tipo de cambio del pago (${baseCurrency}/USD)`}
              htmlFor="fx"
              hint={fxSource ? `Oficial ${fxSource}. Podés corregirlo.` : "Pesifica los dólares y calcula la diferencia de cambio."}
            >
              <Input
                id="fx"
                type="number"
                inputMode="decimal"
                step="any"
                value={fxRate}
                onChange={(e) => {
                  fxTouched.current = true;
                  setFxSource(null);
                  setFxRate(e.target.value);
                }}
              />
            </Field>
          ) : null}
        </CardContent>
      </Card>

      {partyId ? (
        <Card>
          <CardHeader>
            <CardTitle>Comprobantes pendientes</CardTitle>
            <CardDescription>Marcá lo que se cancela con este {type === "recibo" ? "cobro" : "pago"}.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {openItems.length === 0 ? <p className="text-muted-foreground">No hay comprobantes pendientes: quedará como pago a cuenta.</p> : null}
            {openItems.map((o) => {
              const checked = applied[o.id] !== undefined;
              const row = appliedRows.find((r) => r.o.id === o.id);
              return (
                <label key={o.id} className="flex flex-wrap items-center gap-3 rounded-lg border p-3">
                  <input
                    type="checkbox"
                    className="size-6 accent-[var(--primary)]"
                    checked={checked}
                    onChange={(e) =>
                      setApplied((a) => {
                        const next = { ...a };
                        if (e.target.checked) {
                          const free = Math.max(0, paidBase - appliedBase);
                          if (o.currency === baseCurrency && o.usd_rate && fx > 0) {
                            // Pesos al TC del pago para cancelar los dólares pendientes.
                            const due = r2(usdPendingOf(o) * fx);
                            next[o.id] = String(free > 0 ? Math.min(due, r2(free)) : due);
                          } else next[o.id] = String(o.currency === baseCurrency && free > 0 ? Math.min(o.pending, Math.round(free * 100) / 100) : o.pending);
                        } else delete next[o.id];
                        return next;
                      })
                    }
                  />
                  <div className="min-w-40 flex-1">
                    <p className="font-medium">
                      {DOC_TYPES[o.type].short} {o.letter} {formatDocNumber(o.point_of_sale, o.number)}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {formatDate(`${o.issue_date}T12:00:00`)} · pendiente {formatMoney(o.pending, o.currency)}
                      {o.currency !== baseCurrency ? ` (TC ${o.fx_rate})` : ""}
                      {o.currency === baseCurrency && o.usd_rate ? ` · USD ${formatNumber(Math.max(0, o.total / o.usd_rate - (o.usd_paid ?? 0)), 2)} pendientes (TC factura ${formatNumber(o.usd_rate, 2)})` : ""}
                    </p>
                    {checked && o.currency === baseCurrency && o.usd_rate ? (
                      <span
                        role="checkbox"
                        aria-checked={!!settle[o.id]}
                        tabIndex={0}
                        className="mt-1 flex cursor-pointer items-center gap-2 text-sm"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setSettle((x) => ({ ...x, [o.id]: !x[o.id] }));
                        }}
                        onKeyDown={(e) => {
                          if (e.key === " " || e.key === "Enter") {
                            e.preventDefault();
                            setSettle((x) => ({ ...x, [o.id]: !x[o.id] }));
                          }
                        }}
                      >
                        <input type="checkbox" tabIndex={-1} aria-hidden className="pointer-events-none size-5 accent-[var(--primary)]" checked={!!settle[o.id]} readOnly />
                        Cancelar todos los dólares pendientes (pesos al TC del pago)
                      </span>
                    ) : null}
                  </div>
                  {checked && row?.settlement ? (
                    <div className="text-right text-sm tabular">
                      <p>Cancela {formatMoney(row.settlement.arsToSettle, baseCurrency)}</p>
                      {row.note ? (
                        <Badge variant="accent">
                          {row.note.type.startsWith("nota_debito") ? "ND" : "NC"} dif. cambio {formatMoney(row.note.total, baseCurrency)}
                        </Badge>
                      ) : (
                        <span className="text-muted-foreground">Sin diferencia</span>
                      )}
                    </div>
                  ) : checked ? (
                    <Input
                      aria-label="Importe a cancelar"
                      className="w-40"
                      type="number"
                      inputMode="decimal"
                      step="any"
                      value={applied[o.id]}
                      onChange={(e) => setApplied((a) => ({ ...a, [o.id]: e.target.value }))}
                    />
                  ) : null}
                  {checked && row?.fxb && !row.settlement ? (
                    <div className="text-right text-sm tabular">
                      <p>Cancela {formatMoney(row.base, baseCurrency)}</p>
                      {row.note ? (
                        <Badge variant="accent">
                          {row.note.type.startsWith("nota_debito") ? "ND" : "NC"} dif. cambio {formatMoney(row.note.total, baseCurrency)}
                        </Badge>
                      ) : (
                        <span className="text-muted-foreground">Sin diferencia</span>
                      )}
                    </div>
                  ) : null}
                  {checked && row?.fxb ? (
                    <div className="w-full rounded-md bg-secondary p-3 text-sm tabular" data-testid="fx-breakdown">
                      <p className="mb-1 font-medium">Diferencia de cambio + IVA · {DOC_TYPES[o.type].short} {o.letter} {formatDocNumber(o.point_of_sale, o.number)}</p>
                      <ol className="list-decimal space-y-0.5 pl-5">
                        <li>Diferencia cotización = {formatNumber(row.fxb.destRate, 2)} − {formatNumber(row.fxb.originRate, 2)} = <strong>{formatNumber(row.fxb.rateDiff, 2)}</strong></li>
                        <li>Diferencia de cambio (neto) = {formatNumber(row.fxb.rateDiff, 2)} × USD {formatNumber(row.fxb.usdNet, 2)} (neto) = <strong>{formatMoney(row.fxb.net, baseCurrency)}</strong></li>
                        <li>IVA diferencia de cambio = {formatMoney(row.fxb.net, baseCurrency)} × {formatNumber(row.fxb.vatRate, 2)}% = <strong>{formatMoney(row.fxb.vat, baseCurrency)}</strong></li>
                        <li>
                          Total diferencia de cambio = <strong>{formatMoney(row.fxb.total, baseCurrency)}</strong> → {FX_DIFF_ACCOUNT}
                          {row.note ? (
                            <>
                              {" "}
                              · se emite <strong>{row.note.type.startsWith("nota_debito") ? "Nota de débito" : "Nota de crédito"}</strong>
                              {side === "venta" ? (row.fxb.total > 0 ? " (a favor de la empresa)" : " (a favor del cliente)") : ""}
                            </>
                          ) : (
                            " · sin diferencia, no se emite nota"
                          )}
                        </li>
                        <li>Pesos a cotización destino + IVA DC = USD {formatNumber(row.fxb.usdNet, 2)} × {formatNumber(row.fxb.destRate, 2)} + {formatMoney(row.fxb.vat, baseCurrency)} = <strong>{formatMoney(row.fxb.pesified, baseCurrency)}</strong></li>
                      </ol>
                      <p className="mt-1 text-xs text-muted-foreground">
                        USD cancelados con IVA: {formatNumber(row.fxb.usdGross, 2)} · pesos a cobrar/pagar por esta factura al TC destino: {formatMoney(row.fxb.cashArs, baseCurrency)}
                      </p>
                    </div>
                  ) : null}
                </label>
              );
            })}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Medios de pago</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {items.map((it, i) => (
            <div key={i} className="space-y-3 rounded-lg border p-3">
              <div className="grid gap-3 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end">
                <Field label="Medio" htmlFor={`m${i}`}>
                  <Select id={`m${i}`} value={it.method} onChange={(e) => updateItem(i, { method: e.target.value as Method, chequeId: "" })}>
                    {METHODS.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label={`Importe (${currency})`}
                  htmlFor={`a${i}`}
                  hint={!payInBase && Number(it.amount) > 0 ? `= ${formatMoney(Number(it.amount) * fx, baseCurrency)}` : undefined}
                >
                  <Input id={`a${i}`} type="number" inputMode="decimal" step="any" value={it.amount} onChange={(e) => updateItem(i, { amount: e.target.value })} />
                </Field>
                <Field label="Referencia" htmlFor={`r${i}`}>
                  <Input id={`r${i}`} value={it.reference} onChange={(e) => updateItem(i, { reference: e.target.value })} placeholder={REFERENCE_HINT[it.method] ?? "Nº de operación"} />
                </Field>
                <Button type="button" variant="ghost" size="icon" aria-label="Quitar" disabled={items.length === 1} onClick={() => setItems((xs) => xs.filter((_, j) => j !== i))}>
                  <Trash2 />
                </Button>
              </div>
              {it.method === "canje" ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Observación del canje (obligatoria)" htmlFor={`cn${i}`} className={swaps.length ? undefined : "sm:col-span-2"} hint="Qué se entrega: grano, cantidad, precio pactado.">
                    <Input id={`cn${i}`} value={it.notes} onChange={(e) => updateItem(i, { notes: e.target.value })} placeholder="Ej: 30 t de soja a USD 300/t" />
                  </Field>
                  {swaps.length ? (
                    <Field label="Canje registrado (opcional)" htmlFor={`sw${i}`}>
                      <Select id={`sw${i}`} value={it.swapId} onChange={(e) => updateItem(i, { swapId: e.target.value })}>
                        <option value="">Ninguno</option>
                        {swaps.map((sw) => (
                          <option key={sw.id} value={sw.id}>
                            {sw.label}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  ) : null}
                </div>
              ) : null}
              {it.method === "retencion" ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Tipo" htmlFor={`wt${i}`}>
                    <Select id={`wt${i}`} value={it.withholdingType} onChange={(e) => updateItem(i, { withholdingType: e.target.value as WithholdingType | "" })}>
                      <option value="">Elegí…</option>
                      {WITHHOLDING_TYPES.map((w) => (
                        <option key={w} value={w}>
                          {WITHHOLDING_LABEL[w]}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Número de certificado" htmlFor={`wn${i}`}>
                    <Input id={`wn${i}`} value={it.withholdingNumber} onChange={(e) => updateItem(i, { withholdingNumber: e.target.value })} />
                  </Field>
                </div>
              ) : null}
              {bankAccounts.length && it.method !== "canje" && it.method !== "retencion" ? (
                <Field label={type === "recibo" ? "Cuenta bancaria destino" : "Cuenta bancaria origen"} htmlFor={`ba${i}`}>
                  <Select id={`ba${i}`} value={it.bankAccountId} onChange={(e) => updateItem(i, { bankAccountId: e.target.value })}>
                    <option value="">Sin cuenta</option>
                    {bankAccounts.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.label}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : null}
              {CHEQUE_METHODS.includes(it.method) ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  {type === "orden_pago" && portfolio.some((c) => (c.currency ?? baseCurrency) === currency) ? (
                    <Field label="Endosar cheque de cartera" htmlFor={`cq${i}`} className="sm:col-span-2">
                      <Select
                        id={`cq${i}`}
                        value={it.chequeId}
                        onChange={(e) => {
                          const c = portfolio.find((p) => p.id === e.target.value);
                          updateItem(i, { chequeId: e.target.value, amount: c ? String(c.amount) : it.amount });
                        }}
                      >
                        <option value="">No, emitir cheque propio</option>
                        {portfolio
                          .filter((c) => (c.currency ?? baseCurrency) === currency)
                          .map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.bank} #{c.number} — {formatMoney(c.amount, c.currency ?? baseCurrency)} — vence {formatDate(`${c.payment_date}T12:00:00`)}
                            </option>
                          ))}
                      </Select>
                    </Field>
                  ) : null}
                  {!it.chequeId ? (
                    <>
                      <Field label="Banco" htmlFor={`b${i}`}>
                        <Input id={`b${i}`} value={it.bank} onChange={(e) => updateItem(i, { bank: e.target.value })} />
                      </Field>
                      <Field label="Número" htmlFor={`n${i}`}>
                        <Input id={`n${i}`} value={it.number} onChange={(e) => updateItem(i, { number: e.target.value })} />
                      </Field>
                      <Field label="Librador" htmlFor={`l${i}`}>
                        <Input id={`l${i}`} value={it.drawerName} onChange={(e) => updateItem(i, { drawerName: e.target.value })} />
                      </Field>
                      <Field
                        label="Fecha de pago"
                        htmlFor={`f${i}`}
                        hint={chequeDays(it.method) ? `Si la dejás vacía: ${formatDate(`${addDays(issueDate, chequeDays(it.method)!)}T12:00:00`)} (${chequeDays(it.method)} días).` : undefined}
                      >
                        <Input id={`f${i}`} type="date" value={it.paymentDate} onChange={(e) => updateItem(i, { paymentDate: e.target.value })} />
                      </Field>
                      <label className="flex items-center gap-2 text-sm sm:col-span-2">
                        <input type="checkbox" className="size-5 accent-[var(--primary)]" checked={it.electronic} onChange={(e) => updateItem(i, { electronic: e.target.checked })} />
                        Es eCheq (cheque electrónico)
                      </label>
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>
          ))}
          <Button type="button" variant="outline" onClick={() => setItems((xs) => [...xs, newItem()])}>
            <Plus /> Otro medio de pago
          </Button>
          <Field label="Observaciones" htmlFor="notes">
            <Textarea id="notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </CardContent>
      </Card>

      <Card className="sticky bottom-20 lg:bottom-4">
        <CardContent className="flex flex-col gap-3 pt-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-sm tabular">
            <p>Cancelado: {formatMoney(appliedBase, baseCurrency)}</p>
            {onAccount > 0.009 ? <p className="text-muted-foreground">Queda a cuenta: {formatMoney(onAccount, baseCurrency)}</p> : null}
            {onAccount < -0.009 ? <p className="text-destructive">Falta cubrir: {formatMoney(-onAccount, baseCurrency)}</p> : null}
            <p className="text-2xl font-bold">
              {formatMoney(paid, currency)}
              {!payInBase ? <span className="ml-2 text-base font-normal text-muted-foreground">= {formatMoney(paidBase, baseCurrency)}</span> : null}
            </p>
          </div>
          <Button size="lg" onClick={submit} disabled={pending || !partyId || paid <= 0}>
            {pending ? "Guardando…" : type === "recibo" ? "Emitir recibo" : "Emitir orden de pago"}
          </Button>
        </CardContent>
        {error ? (
          <div className="px-5 pb-5">
            <Alert tone="error">{error}</Alert>
          </div>
        ) : null}
      </Card>
    </div>
  );
}
