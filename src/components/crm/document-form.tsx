"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Camera, Paperclip, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/misc";
import { createDocument, getOfficialRate, type DocumentPayload } from "@/lib/crm/actions";
import { uploadDocumentAttachment } from "@/lib/crm/junta-actions";
import { DOC_PAYMENT_METHODS, DOC_PAYMENT_METHOD_LABEL, ND_REASONS, ND_REASON_LABEL, type DocPaymentMethod, type NdReason } from "@/lib/crm/payloads";
import { DOC_TYPES, computeTotals, documentLabel, formatDocNumber, type DocType } from "@/lib/crm/documents";
import type { Ledger } from "@/lib/crm/ledger";
import { LedgerSwitch } from "./ledger-switch";
import { formatDate, formatMoney } from "@/lib/format";

export interface Associable {
  id: string;
  type: DocType;
  letter: string | null;
  point_of_sale: number;
  number: number;
  issue_date: string;
  currency: string;
  fx_rate: number;
  total: number;
  /** Still unpaid (invoice currency). */
  pending?: number;
}

const NOTE_TYPES: DocType[] = ["nota_credito_venta", "nota_debito_venta", "nota_credito_compra", "nota_debito_compra"];

interface Line {
  description: string;
  quantity: string;
  unit: string;
  unitPrice: string;
  vatRate: string;
  lotNumber: string;
  lotExpiry: string;
}

const emptyLine = (vat: number): Line => ({ description: "", quantity: "1", unit: "u", unitPrice: "", vatRate: String(vat), lotNumber: "", lotExpiry: "" });

/** Phone photos are resized to ≤1800 px JPEG before upload (keeps them under the 4 MB limit). */
async function shrinkImage(file: File): Promise<File> {
  if (!file.type.startsWith("image/") || file.type === "image/heic" || file.type === "image/heif" || file.size < 900_000) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.82));
    return blob ? new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" }) : file;
  } catch {
    return file;
  }
}
const UNITS = ["u", "kg", "t", "qq", "L", "ha", "bolsa"];

export function DocumentForm({
  type,
  parties,
  partyId,
  baseCurrency,
  vatRates,
  usdRate,
  associable = [],
  sourceId,
  ledger = "blanco",
}: {
  type: DocType;
  parties: { id: string; name: string }[];
  partyId?: string;
  baseCurrency: string;
  vatRates: number[];
  usdRate: number | null;
  associable?: Associable[];
  sourceId?: string;
  ledger?: Ledger;
}) {
  const isNote = NOTE_TYPES.includes(type);
  const gestion = ledger === "gestion";
  // ARCA requires the associated invoice; internal Gestión notes don't.
  const requiresSource = !gestion && (type === "nota_credito_venta" || type === "nota_debito_venta");
  const initialSource = associable.find((a) => a.id === sourceId);
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const defaultVat = vatRates.includes(21) ? 21 : vatRates.at(-1) ?? 0;
  const [party, setParty] = useState(partyId ?? "");
  const [source, setSource] = useState(initialSource?.id ?? "");
  const [currency, setCurrency] = useState(initialSource?.currency ?? baseCurrency);
  const [fxRate, setFxRate] = useState(String(initialSource && initialSource.currency !== baseCurrency ? (usdRate ?? initialSource.fx_rate) : (usdRate ?? "")));
  const [issueDate, setIssueDate] = useState(() => new Date().toISOString().slice(0, 10));
  const fxTouched = useRef(false);
  const [fxSource, setFxSource] = useState<string | null>(null);
  // Official BCRA rate (Com. A 3500) of the issue day.
  useEffect(() => {
    if (fxTouched.current || baseCurrency === "USD") return;
    let alive = true;
    getOfficialRate(issueDate).then((r) => {
      if (!alive || fxTouched.current || !r) return;
      setFxRate(String(r.rate));
      setFxSource(`BCRA Com. A 3500 del ${new Date(`${r.date}T12:00:00`).toLocaleDateString("es-AR")}`);
    });
    return () => {
      alive = false;
    };
  }, [issueDate, baseCurrency]);
  const [dueDate, setDueDate] = useState("");
  const isPurchase = DOC_TYPES[type].side === "compra";
  const [docPos, setDocPos] = useState("");
  const [docNumber, setDocNumber] = useState("");
  const [issuerNumber, setIssuerNumber] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<DocPaymentMethod | "">("");
  const [paymentTerms, setPaymentTerms] = useState("");
  const [ndReason, setNdReason] = useState<NdReason | "">("");
  const [ndDetail, setNdDetail] = useState("");
  const [attachment, setAttachment] = useState<{ path: string; name: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadMsg, setUploadMsg] = useState<string>();
  const isDebitNote = type === "nota_debito_venta" || type === "nota_debito_compra";
  const showPaymentType = type === "factura_venta" || type === "factura_compra" || type === "remito";
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<Line[]>([emptyLine(defaultVat)]);

  const parsedLines = lines.map((l) => ({
    description: l.description,
    quantity: Number(l.quantity) || 0,
    unit: l.unit,
    unitPrice: Number(l.unitPrice) || 0,
    vatRate: Number(l.vatRate) || 0,
    lotNumber: l.lotNumber || undefined,
    lotExpiry: l.lotExpiry || undefined,
  }));
  const totals = computeTotals(parsedLines);
  const update = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  async function onFile(f: File | undefined) {
    if (!f) return;
    setUploadMsg(undefined);
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append("file", await shrinkImage(f));
      const res = await uploadDocumentAttachment(fd);
      if (res.error || !res.path) {
        setUploadMsg(res.error ?? "No se pudo subir el archivo");
        return;
      }
      setAttachment({ path: res.path, name: res.name ?? f.name });
      const o = res.ocr;
      if (o) {
        if (o.issuerInvoiceNumber && !issuerNumber) setIssuerNumber(o.issuerInvoiceNumber);
        if (o.issueDate) setIssueDate(o.issueDate);
        setUploadMsg(`Leímos la factura${o.total ? ` (total ${formatMoney(o.total, currency)})` : ""}${o.cuit ? `, CUIT ${o.cuit}` : ""}: revisá los datos.`);
      } else setUploadMsg(res.ocrMessage);
    } finally {
      setUploading(false);
    }
  }

  function submit() {
    setError(undefined);
    const payload: DocumentPayload = {
      type: type as DocumentPayload["type"],
      partyId: party,
      issueDate,
      dueDate: dueDate || undefined,
      currency: currency as DocumentPayload["currency"],
      fxRate: currency === baseCurrency ? 1 : Number(fxRate),
      notes: notes || undefined,
      sourceDocumentId: source || undefined,
      ledger,
      usdRate: Number(fxRate) > 0 ? Number(fxRate) : undefined,
      ...(docPos && !isPurchase ? { pointOfSale: Number(docPos) } : {}),
      ...(docNumber && !isPurchase ? { number: Number(docNumber) } : {}),
      ...(isPurchase && issuerNumber ? { issuerInvoiceNumber: issuerNumber } : {}),
      ...(showPaymentType && paymentMethod ? { paymentMethod } : {}),
      ...(showPaymentType && paymentTerms ? { paymentTerms } : {}),
      ...(isDebitNote && ndReason ? { ndReason, ndReasonDetail: ndDetail || undefined } : {}),
      ...(attachment ? { attachmentPath: attachment.path, attachmentName: attachment.name } : {}),
      lines: parsedLines,
    };
    start(async () => {
      const res = await createDocument(payload);
      if (res.error) setError(res.error);
      else if (res.id) router.push(`/app/comprobantes/${res.id}`);
    });
  }

  return (
    <div className="space-y-6">
      <LedgerSwitch type={type} ledger={ledger} partyId={party || undefined} />
      <Card>
        <CardContent className="grid gap-4 pt-5 sm:grid-cols-2">
          <Field label={DOC_TYPES[type].side === "venta" ? "Cliente" : "Proveedor"} htmlFor="party" className="sm:col-span-2">
            <Select
              id="party"
              value={party}
              onChange={(e) => {
                setParty(e.target.value);
                // Notes need the party's invoices to associate: reload with the new party.
                if (isNote) router.push(`/app/comprobantes/nuevo?tipo=${type}&party=${e.target.value}${gestion ? "&cuenta=gestion" : ""}`);
              }}
              required
            >
              <option value="">Elegí…</option>
              {parties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          {isPurchase ? (
            <Field
              label="Número de factura del emisor"
              htmlFor="issuerNumber"
              hint={gestion ? "Como figura en el comprobante del proveedor." : "Como figura en el papel, ej. 0003-00001234 (lo usa el Libro IVA Compras)."}
            >
              <Input id="issuerNumber" value={issuerNumber} onChange={(e) => setIssuerNumber(e.target.value)} placeholder="0003-00001234" autoComplete="off" />
            </Field>
          ) : (
            <>
              <Field label="Punto de venta" htmlFor="docPos" hint="Hasta configurar los puntos de venta, lo cargás a mano. Si lo dejás vacío usamos el de la empresa (o 1).">
                <Input id="docPos" type="number" inputMode="numeric" min={1} max={99999} value={docPos} onChange={(e) => setDocPos(e.target.value)} />
              </Field>
              {showPaymentType ? (
                <Field label="Tipo de pago" htmlFor="paymentMethod" hint="Cómo se paga este comprobante.">
                  <Select id="paymentMethod" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value as DocPaymentMethod | "")}>
                    <option value="">Sin indicar</option>
                    {DOC_PAYMENT_METHODS.map((m) => (
                      <option key={m} value={m}>
                        {DOC_PAYMENT_METHOD_LABEL[m]}
                      </option>
                    ))}
                  </Select>
                </Field>
              ) : null}
              <Field label="Número de comprobante" htmlFor="docNumber" hint="Numeración manual. Si lo dejás vacío, el sistema asigna el siguiente número de esa serie.">
                <Input id="docNumber" type="number" inputMode="numeric" min={1} value={docNumber} onChange={(e) => setDocNumber(e.target.value)} />
              </Field>
            </>
          )}
          {isPurchase && showPaymentType ? (
            <Field label="Tipo de pago" htmlFor="paymentMethod" hint="Cómo se le paga al proveedor.">
              <Select id="paymentMethod" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value as DocPaymentMethod | "")}>
                <option value="">Sin indicar</option>
                {DOC_PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {DOC_PAYMENT_METHOD_LABEL[m]}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          {showPaymentType && paymentMethod ? (
            <Field
              label={paymentMethod === "canje" ? "Detalle del canje (obligatorio)" : paymentMethod === "mixto" ? "Cómo se combina (obligatorio)" : "Detalle del pago"}
              htmlFor="paymentTerms"
              className="sm:col-span-2"
              hint={
                paymentMethod === "canje"
                  ? "Qué se entrega, cantidad y precio pactado. Ej: 30 t de soja a USD 300/t, entrega en marzo."
                  : "Ej: 50% contado y 50% cheque a 30 días · Tarjeta Nera en 3 cuotas."
              }
            >
              <Input id="paymentTerms" value={paymentTerms} onChange={(e) => setPaymentTerms(e.target.value)} />
            </Field>
          ) : null}
          {isNote && party ? (
            <Field
              label={requiresSource ? "Aplicar a factura (obligatorio para ARCA)" : "Aplicar a factura pendiente"}
              htmlFor="source"
              className="sm:col-span-2"
              hint={type.startsWith("nota_credito") ? "La nota de crédito descuenta del saldo pendiente de esa factura." : "La nota de débito queda vinculada a esa factura."}
            >
              <Select
                id="source"
                value={source}
                onChange={(e) => {
                  setSource(e.target.value);
                  const a = associable.find((x) => x.id === e.target.value);
                  if (a) setCurrency(a.currency);
                }}
              >
                <option value="">{associable.length ? "Elegí la factura…" : "Este cliente no tiene facturas para asociar"}</option>
                {associable.some((a) => (a.pending ?? 0) > 0.005) ? (
                  <optgroup label="Pendientes de pago">
                    {associable
                      .filter((a) => (a.pending ?? 0) > 0.005)
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {DOC_TYPES[a.type].short} {a.letter ?? ""} {formatDocNumber(a.point_of_sale, a.number)} · {formatDate(`${a.issue_date}T12:00:00`)} · debe {formatMoney(Number(a.pending), a.currency)} de {formatMoney(Number(a.total), a.currency)}
                        </option>
                      ))}
                  </optgroup>
                ) : null}
                {associable.some((a) => (a.pending ?? 0) <= 0.005) ? (
                  <optgroup label="Ya pagadas">
                    {associable
                      .filter((a) => (a.pending ?? 0) <= 0.005)
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {DOC_TYPES[a.type].short} {a.letter ?? ""} {formatDocNumber(a.point_of_sale, a.number)} · {formatDate(`${a.issue_date}T12:00:00`)} · {formatMoney(Number(a.total), a.currency)}
                        </option>
                      ))}
                  </optgroup>
                ) : null}
              </Select>
            </Field>
          ) : null}
          {isDebitNote ? (
            <>
              <Field label="Motivo de la nota de débito (obligatorio)" htmlFor="ndReason">
                <Select id="ndReason" value={ndReason} onChange={(e) => setNdReason(e.target.value as NdReason | "")} required>
                  <option value="">Elegí el motivo…</option>
                  {ND_REASONS.map((r) => (
                    <option key={r} value={r}>
                      {ND_REASON_LABEL[r]}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={ndReason === "otros" ? "Descripción del motivo (obligatoria)" : "Descripción del motivo"} htmlFor="ndDetail">
                <Input id="ndDetail" value={ndDetail} onChange={(e) => setNdDetail(e.target.value)} placeholder={ndReason === "otros" ? "Ej: flete no facturado" : "Opcional"} />
              </Field>
            </>
          ) : null}
          <Field label="Fecha" htmlFor="issueDate">
            <Input id="issueDate" type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />
          </Field>
          <Field label="Vencimiento" htmlFor="dueDate">
            <Input id="dueDate" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </Field>
          <Field label="Moneda" htmlFor="currency">
            <Select id="currency" value={currency} onChange={(e) => setCurrency(e.target.value)} disabled={Boolean(source)}>
              <option value={baseCurrency}>{baseCurrency}</option>
              {baseCurrency !== "USD" ? <option value="USD">USD</option> : null}
            </Select>
          </Field>
          {baseCurrency !== "USD" ? (
            <Field
              label={`Tipo de cambio (${baseCurrency} por USD)`}
              htmlFor="fx"
              hint={`${fxSource ? `Oficial ${fxSource}.` : "Tipo de cambio oficial del BCRA del día de emisión."} Queda registrado en el comprobante.`}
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

      {isPurchase ? (
        <Card>
          <CardHeader>
            <CardTitle>Foto o PDF de la factura</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-1 gap-2 sm:flex">
              <label className="inline-flex h-12 cursor-pointer items-center justify-center gap-2 rounded-lg bg-primary px-4 font-medium text-primary-foreground">
                <Camera className="size-5" aria-hidden /> Sacar foto
                <input type="file" accept="image/*" capture="environment" className="sr-only" disabled={uploading} onChange={(e) => onFile(e.target.files?.[0])} />
              </label>
              <label className="inline-flex h-12 cursor-pointer items-center justify-center gap-2 rounded-lg border px-4 font-medium">
                <Paperclip className="size-5" aria-hidden /> Subir archivo
                <input type="file" accept="image/*,application/pdf" className="sr-only" disabled={uploading} onChange={(e) => onFile(e.target.files?.[0])} />
              </label>
            </div>
            {uploading ? <p className="text-sm text-muted-foreground">Subiendo…</p> : null}
            {attachment ? (
              <p className="text-sm">
                Adjunto: <strong>{attachment.name}</strong>{" "}
                <button type="button" className="text-muted-foreground underline" onClick={() => setAttachment(null)}>
                  Quitar
                </button>
              </p>
            ) : null}
            {uploadMsg ? <p className="text-sm text-muted-foreground">{uploadMsg}</p> : null}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Detalle</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {lines.map((l, i) => (
            <div key={i} className="grid gap-3 rounded-lg border p-3 sm:grid-cols-[2fr_90px_90px_120px_100px_auto] sm:items-end">
              <Field label="Descripción" htmlFor={`d${i}`}>
                <Input id={`d${i}`} value={l.description} onChange={(e) => update(i, { description: e.target.value })} placeholder="Ej: Glifosato 20 L" />
              </Field>
              <Field label="Cantidad" htmlFor={`q${i}`}>
                <Input id={`q${i}`} type="number" inputMode="decimal" step="any" value={l.quantity} onChange={(e) => update(i, { quantity: e.target.value })} />
              </Field>
              <Field label="Unidad" htmlFor={`u${i}`}>
                <Select id={`u${i}`} value={l.unit} onChange={(e) => update(i, { unit: e.target.value })}>
                  {UNITS.map((u) => (
                    <option key={u}>{u}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Precio unit. (sin IVA)" htmlFor={`p${i}`}>
                <Input id={`p${i}`} type="number" inputMode="decimal" step="any" value={l.unitPrice} onChange={(e) => update(i, { unitPrice: e.target.value })} />
              </Field>
              <Field label="IVA %" htmlFor={`v${i}`}>
                <Select id={`v${i}`} value={l.vatRate} onChange={(e) => update(i, { vatRate: e.target.value })}>
                  {vatRates.map((r) => (
                    <option key={r} value={r}>
                      {r}%
                    </option>
                  ))}
                </Select>
              </Field>
              <Button type="button" variant="ghost" size="icon" aria-label="Quitar renglón" disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>
                <Trash2 />
              </Button>
              <div className="grid gap-3 sm:col-span-6 sm:grid-cols-2">
                <Field label="Número de lote" htmlFor={`lot${i}`}>
                  <Input id={`lot${i}`} value={l.lotNumber} onChange={(e) => update(i, { lotNumber: e.target.value })} placeholder="Opcional" />
                </Field>
                <Field label="Vencimiento del lote" htmlFor={`lotx${i}`}>
                  <Input id={`lotx${i}`} type="date" value={l.lotExpiry} onChange={(e) => update(i, { lotExpiry: e.target.value })} />
                </Field>
              </div>
            </div>
          ))}
          <Button type="button" variant="outline" onClick={() => setLines((ls) => [...ls, emptyLine(defaultVat)])}>
            <Plus /> Agregar renglón
          </Button>
          <Field label="Observaciones" htmlFor="notes">
            <Textarea id="notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </CardContent>
      </Card>

      <Card className="sticky bottom-20 lg:bottom-4">
        <CardContent className="flex flex-col gap-3 pt-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-sm tabular">
            <p>
              Neto {formatMoney(totals.net, currency)} · IVA {formatMoney(totals.vat, currency)}
            </p>
            <p className="text-2xl font-bold">{formatMoney(totals.total, currency)}</p>
          </div>
          <Button size="lg" onClick={submit} disabled={
              pending ||
              uploading ||
              !party ||
              (requiresSource && !source) ||
              (type === "factura_compra" && !gestion && !issuerNumber) ||
              (isDebitNote && (!ndReason || (ndReason === "otros" && !ndDetail))) ||
              ((paymentMethod === "canje" || paymentMethod === "mixto") && !paymentTerms)
            }>
            {pending ? "Guardando…" : `Emitir ${gestion && type.startsWith("factura") ? `${documentLabel(type, null, "gestion").toLowerCase()} X` : DOC_TYPES[type].label.toLowerCase()}`}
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
