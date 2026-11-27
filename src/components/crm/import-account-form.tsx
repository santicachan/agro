"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Plus, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/misc";
import { searchCuit } from "@/lib/crm/cuit-actions";
import { confirmImport, parseImportFile } from "@/lib/crm/import-actions";
import { IMPORT_TYPE_LABEL, IMPORT_TYPES, type ImportDocType, type ParseResult, type ProposedLine, type ProposedMovement, reconcile } from "@/lib/crm/import/types";
import { isValidCuit } from "@/lib/crm/documents";
import { formatMoney } from "@/lib/format";
import type { PartyRow } from "@/lib/crm/queries";

const emptyRow = (): ProposedMovement => ({
  id: crypto.randomUUID(),
  issueDate: "",
  type: "factura_venta",
  pointOfSale: null,
  number: null,
  amount: 0,
  currency: "ARS",
  description: "",
  warnings: [],
  lines: [{ description: "", quantity: 1, unitPrice: 0, total: 0 }],
});

export function ImportAccountForm({ party, taxIdLabel }: { party?: PartyRow | null; taxIdLabel: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [hint, setHint] = useState<string>();
  const [note, setNote] = useState("");
  const [fileName, setFileName] = useState("");
  const [parsed, setParsed] = useState<ParseResult | null>(null);
  const [rows, setRows] = useState<ProposedMovement[]>([]);
  const [name, setName] = useState(party?.name ?? "");
  const [taxId, setTaxId] = useState(party?.tax_id ?? "");
  const [searching, startSearch] = useTransition();

  const sheetDebe = parsed?.reconciliation.sheetDebe ?? null;
  const rec = useMemo(() => reconcile(rows, sheetDebe), [rows, sheetDebe]);

  function onParse(formData: FormData) {
    setError(undefined);
    if (party?.id) formData.set("partyId", party.id);
    start(async () => {
      const res = await parseImportFile(formData);
      if (res.error && !res.rows.length && res.source !== "ocr") {
        setError(res.error);
        setParsed(res);
        setRows([]);
        return;
      }
      setParsed(res);
      setFileName(res.fileName);
      setRows(res.rows.length ? res.rows : []);
      if (res.ocr.message && (res.source === "ocr" || res.source === "manual") && !res.rows.length) {
        setHint(res.ocr.message);
      } else {
        setHint(res.warnings[0]);
      }
    });
  }

  function updateRow(id: string, patch: Partial<ProposedMovement>) {
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch, amount: patch.amount ?? amountOf({ ...r, ...patch }) } : r)));
  }

  function confirm() {
    setError(undefined);
    if (!party && !name.trim()) {
      setError("El nombre del cliente es obligatorio.");
      return;
    }
    start(async () => {
      const res = await confirmImport({
        partyId: party?.id,
        party: party
          ? undefined
          : { name: name.trim(), tax_id: taxId || null },
        note,
        fileName,
        rows,
        sheetDebe,
      });
      if (res.error && !res.partyId) {
        setError(res.error);
        return;
      }
      if (res.error) setError(res.error);
      if (res.partyId) router.push(`/app/clientes/${res.partyId}?cuenta=gestion`);
    });
  }

  return (
    <div className="space-y-6">
      {!party ? (
        <Card>
          <CardHeader>
            <CardTitle>Cliente</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
            <Field label={taxIdLabel} htmlFor="import_cuit">
              <div className="flex gap-2">
                <Input id="import_cuit" inputMode="numeric" value={taxId} onChange={(e) => setTaxId(e.target.value)} />
                {taxIdLabel === "CUIT" ? (
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={searching}
                    onClick={() => {
                      setError(undefined);
                      if (!isValidCuit(taxId)) {
                        setError("El CUIT no es válido. Revisá el número (incluye el dígito verificador).");
                        return;
                      }
                      startSearch(async () => {
                        const res = await searchCuit(taxId);
                        if (!res.ok) {
                          setError(res.error);
                          return;
                        }
                        setTaxId(res.person.cuit);
                        if (res.person.name) setName(res.person.name);
                        setHint("Datos del padrón cargados. Completá lo que falte a mano si hace falta.");
                      });
                    }}
                  >
                    {searching ? "Buscando…" : "Buscar"}
                  </Button>
                ) : null}
              </div>
            </Field>
            <div className="sm:col-span-2">
              <Field label="Nombre o razón social" htmlFor="import_name">
                <Input id="import_name" required value={name} onChange={(e) => setName(e.target.value)} />
              </Field>
            </div>
          </CardContent>
        </Card>
      ) : (
        <p className="text-muted-foreground">
          Vas a importar la cuenta de Gestión de <strong className="text-foreground">{party.name}</strong>.
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Importar cuenta existente (Gestión)</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Subí el Excel de la cuenta de este cliente (productos y pagos), un CSV, un PDF o una foto del comprobante. Todo se carga en Gestión (Factura X / recibos). Revisá las filas antes de confirmar. La columna PROVEEDOR del Excel se ignora: es interna y no se guarda.
          </p>
          <form
            action={onParse}
            className="space-y-4"
            onSubmit={(e) => {
              const file = (e.currentTarget.elements.namedItem("file") as HTMLInputElement | null)?.files?.[0];
              if (file) setFileName(file.name);
            }}
          >
            <Field label="Archivo" htmlFor="file" hint="Excel, CSV, PDF o PNG/JPG. Máximo 20 MB.">
              <Input id="file" name="file" type="file" accept=".xlsx,.xlsm,.xls,.csv,.txt,.pdf,.png,.jpg,.jpeg,.webp" required />
            </Field>
            <Button type="submit" variant="secondary" disabled={pending}>
              <Upload /> {pending ? "Leyendo…" : "Leer archivo"}
            </Button>
          </form>
          <Field
            label="Nota del caso (queda en el lote y en cada comprobante)"
            htmlFor="import_note"
            hint="Explicá el caso particular de este cliente y cómo es la cuenta."
          >
            <Textarea id="import_note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ej: cuenta histórica armada a mano, pagos con e-cheq, saldo que veníamos arrastrando…" />
          </Field>
        </CardContent>
      </Card>

      {parsed?.ocr.message && !parsed.ocr.configured ? <Alert tone="warning">{parsed.ocr.message}</Alert> : null}
      {parsed?.warnings.map((w) => (
        <Alert key={w} tone={w.includes("no coincide") ? "warning" : "info"}>
          {w}
        </Alert>
      ))}
      {hint && !parsed?.warnings.includes(hint) ? <Alert tone="info">{hint}</Alert> : null}
      {error ? <Alert tone="error">{error}</Alert> : null}

      {parsed ? (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Revisión</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-4">
                <Kpi label="Ventas / débitos" value={formatMoney(rec.salesTotal, "ARS")} />
                <Kpi label="Pagos / créditos" value={formatMoney(rec.paymentsTotal, "ARS")} />
                <Kpi label="Saldo calculado" value={formatMoney(rec.computedBalance, "ARS")} />
                <Kpi
                  label="DEBE de la planilla"
                  value={rec.sheetDebe == null ? "No figura" : formatMoney(rec.sheetDebe, "ARS")}
                  warn={rec.mismatch}
                />
              </div>
              {rec.mismatch ? (
                <Alert tone="warning">El saldo calculado no coincide con el DEBE de la planilla. Podés corregir las filas antes de confirmar.</Alert>
              ) : null}

              <div className="space-y-3">
                {rows.map((row) => (
                  <RowEditor key={row.id} row={row} onChange={(patch) => updateRow(row.id, patch)} onRemove={() => setRows((rs) => rs.filter((r) => r.id !== row.id))} />
                ))}
              </div>
              <Button type="button" variant="outline" onClick={() => setRows((rs) => [...rs, emptyRow()])}>
                <Plus /> Agregar movimiento
              </Button>
            </CardContent>
          </Card>
          <div className="flex flex-col gap-3 sm:flex-row sm:justify-end">
            <Button size="lg" onClick={confirm} disabled={pending || !rows.length}>
              {pending ? "Cargando…" : `Confirmar e importar ${rows.length} movimiento${rows.length === 1 ? "" : "s"}`}
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}

function amountOf(row: ProposedMovement) {
  if (row.lines?.length) return row.lines.reduce((s, l) => s + (l.total || l.quantity * l.unitPrice), 0);
  return row.amount;
}

function RowEditor({
  row,
  onChange,
  onRemove,
}: {
  row: ProposedMovement;
  onChange: (patch: Partial<ProposedMovement>) => void;
  onRemove: () => void;
}) {
  return (
    <div className="space-y-3 rounded-xl border p-3">
      <div className="grid gap-3 sm:grid-cols-6 sm:items-end">
        <Field label="Fecha" htmlFor={`d-${row.id}`}>
          <Input id={`d-${row.id}`} type="date" value={row.issueDate} onChange={(e) => onChange({ issueDate: e.target.value })} />
        </Field>
        <Field label="Tipo" htmlFor={`t-${row.id}`} className="sm:col-span-2">
          <Select id={`t-${row.id}`} value={row.type} onChange={(e) => onChange({ type: e.target.value as ImportDocType })}>
            {IMPORT_TYPES.map((t) => (
              <option key={t} value={t}>
                {IMPORT_TYPE_LABEL[t]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Pto. vta." htmlFor={`p-${row.id}`}>
          <Input id={`p-${row.id}`} type="number" min={1} value={row.pointOfSale ?? ""} onChange={(e) => onChange({ pointOfSale: e.target.value ? Number(e.target.value) : null })} />
        </Field>
        <Field label="Número" htmlFor={`n-${row.id}`} hint="Manual. Vacío = siguiente.">
          <Input id={`n-${row.id}`} type="number" min={1} value={row.number ?? ""} onChange={(e) => onChange({ number: e.target.value ? Number(e.target.value) : null })} />
        </Field>
        <div className="flex items-end justify-between gap-2">
          <Field label="Importe" htmlFor={`a-${row.id}`} className="flex-1">
            <Input
              id={`a-${row.id}`}
              type="number"
              step="any"
              value={row.amount}
              onChange={(e) => onChange({ amount: Number(e.target.value) || 0, lines: undefined })}
            />
          </Field>
          <Button type="button" variant="ghost" size="icon" aria-label="Quitar" onClick={onRemove}>
            <Trash2 />
          </Button>
        </div>
      </div>
      <Field label="Descripción / beneficiario" htmlFor={`desc-${row.id}`}>
        <Input
          id={`desc-${row.id}`}
          value={row.beneficiary || row.description}
          onChange={(e) => onChange(row.type === "recibo" || row.type === "orden_pago" ? { beneficiary: e.target.value, description: e.target.value } : { description: e.target.value })}
        />
      </Field>
      {row.type === "recibo" || row.type === "orden_pago" ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Tipo de cambio" htmlFor={`tc-${row.id}`}>
            <Input id={`tc-${row.id}`} type="number" step="any" value={row.fxRate ?? ""} onChange={(e) => onChange({ fxRate: e.target.value ? Number(e.target.value) : null })} />
          </Field>
          <Field label="USD" htmlFor={`usd-${row.id}`}>
            <Input id={`usd-${row.id}`} type="number" step="any" value={row.usdAmount ?? ""} onChange={(e) => onChange({ usdAmount: e.target.value ? Number(e.target.value) : null })} />
          </Field>
        </div>
      ) : null}
      {row.lines?.length ? (
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">Renglones (producto, cantidad, precio). La columna PROVEEDOR no se importa.</p>
          {row.lines.map((l, i) => (
            <div key={i} className="grid gap-2 sm:grid-cols-[2fr_90px_110px_110px]">
              <Input
                value={l.description}
                placeholder="Producto"
                onChange={(e) => onChange({ lines: patchLine(row.lines!, i, { description: e.target.value }) })}
              />
              <Input
                type="number"
                step="any"
                value={l.quantity}
                onChange={(e) => onChange({ lines: patchLine(row.lines!, i, { quantity: Number(e.target.value) || 0 }) })}
              />
              <Input
                type="number"
                step="any"
                value={l.unitPrice}
                onChange={(e) => onChange({ lines: patchLine(row.lines!, i, { unitPrice: Number(e.target.value) || 0 }) })}
              />
              <Input type="number" step="any" value={l.total} onChange={(e) => onChange({ lines: patchLine(row.lines!, i, { total: Number(e.target.value) || 0 }) })} />
            </div>
          ))}
        </div>
      ) : null}
      {row.warnings.length ? <p className="text-xs text-destructive">{row.warnings.join(" ")}</p> : null}
    </div>
  );
}

function patchLine(lines: ProposedLine[], i: number, patch: Partial<ProposedLine>): ProposedLine[] {
  return lines.map((l, j) => {
    if (j !== i) return l;
    const next = { ...l, ...patch };
    if (patch.quantity != null || patch.unitPrice != null) next.total = Math.round((next.quantity * next.unitPrice + Number.EPSILON) * 100) / 100;
    return next;
  });
}

function Kpi({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className={`rounded-lg border p-3 ${warn ? "border-destructive bg-destructive/5" : ""}`}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-lg font-semibold tabular">{value}</p>
    </div>
  );
}
