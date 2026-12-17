"use client";

import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Download, FileSpreadsheet, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, Badge, Table, Td, Th } from "@/components/ui/misc";
import { confirmPartiesImport, previewPartiesImport, type ImportSummary } from "@/lib/crm/parties-csv-actions";
import type { PartyKind, PreviewResult, RowStatus } from "@/lib/crm/parties-csv";

const STATUS: Record<RowStatus, { label: string; variant: "success" | "secondary" | "destructive" | "outline" | "default" }> = {
  new: { label: "Nuevo", variant: "success" },
  invalid_cuit: { label: "CUIT inválido", variant: "destructive" },
  dup_existing: { label: "Ya cargado", variant: "secondary" },
  dup_file: { label: "Repetido", variant: "secondary" },
  no_name: { label: "Sin nombre", variant: "destructive" },
};

const FIELD_LABEL: Record<string, string> = {
  name: "Nombre",
  code: "Código",
  cuit: "CUIT",
  taxCondition: "Condición IVA",
  email: "Email",
  phone: "Teléfono",
  address: "Dirección",
  city: "Localidad",
  province: "Provincia",
  notes: "Notas",
};

export function PartiesImportForm({ kind, base, plural }: { kind: PartyKind; base: string; plural: string }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [result, setResult] = useState<ImportSummary | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [pending, start] = useTransition();

  const fd = () => {
    const f = new FormData();
    f.set("kind", kind);
    if (file) f.set("file", file);
    return f;
  };

  const onPreview = () =>
    start(async () => {
      setResult(null);
      setPreview(await previewPartiesImport(fd()));
    });

  const onConfirm = () =>
    start(async () => {
      const r = await confirmPartiesImport(fd());
      setResult(r);
      if (r.preview) setPreview(r.preview);
      router.refresh();
    });

  const reset = () => {
    setFile(null);
    setPreview(null);
    setResult(null);
    if (inputRef.current) inputRef.current.value = "";
  };

  const skipped = preview?.rows.filter((r) => r.status !== "new") ?? [];
  const done = result && !result.error;

  return (
    <div className="space-y-4">
      {!done ? (
        <Card>
          <CardHeader>
            <CardTitle>1. Elegí el archivo</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Subí un CSV (separado por coma o punto y coma) o un Excel (.xlsx). La primera fila tiene que tener los títulos de las columnas:{" "}
              <strong>Nombre</strong> (o Razón social), <strong>Código</strong> y <strong>CUIT</strong> (o Nro. Ident. trib.). También se reconocen Email, Teléfono,
              Dirección, Localidad, Provincia, Condición IVA y Notas.
            </p>
            <a href={base + "/exportar?plantilla=1"} className="inline-flex items-center gap-2 text-sm font-semibold text-primary hover:underline" download>
              <Download className="size-4" /> Descargar plantilla CSV
            </a>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <input
                ref={inputRef}
                type="file"
                accept=".csv,.txt,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                aria-label="Archivo de contactos"
                onChange={(e) => {
                  setFile(e.target.files?.[0] ?? null);
                  setPreview(null);
                  setResult(null);
                }}
                className="block w-full text-sm file:mr-3 file:rounded-lg file:border file:bg-card file:px-4 file:py-2 file:font-semibold"
              />
              <Button type="button" onClick={onPreview} disabled={!file || pending}>
                <Upload /> {pending && !preview ? "Leyendo…" : "Ver vista previa"}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {preview?.error ? <Alert tone="error">{preview.error}</Alert> : null}

      {preview && !preview.error ? (
        <Card>
          <CardHeader>
            <CardTitle>{done ? "Resultado de la importación" : "2. Revisá la vista previa"}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {done ? (
              <Alert>
                Se importaron <strong>{result.inserted}</strong> {plural.toLowerCase()} nuevos.
              </Alert>
            ) : null}
            {result?.error ? <Alert tone="error">{result.error}</Alert> : null}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              <Stat label="Filas leídas" value={preview.counts.total} />
              <Stat label={done ? "Importados" : "Nuevos"} value={done ? result.inserted : preview.counts.new} tone="text-primary" />
              <Stat label="CUIT inválido" value={preview.counts.invalidCuit} tone="text-destructive" />
              <Stat label="Ya cargados" value={preview.counts.dupExisting} />
              <Stat label="Repetidos en el archivo" value={preview.counts.dupFile} />
            </div>
            {preview.counts.noName ? <p className="text-sm text-muted-foreground">{preview.counts.noName} fila(s) sin nombre, salteadas.</p> : null}
            <p className="text-xs text-muted-foreground">
              Columnas detectadas:{" "}
              {Object.entries(preview.mapping)
                .map(([f, h]) => FIELD_LABEL[f] + " ← " + h)
                .join(" · ")}
            </p>
            {preview.warnings.length ? (
              <Alert tone="warning">
                <ul className="list-disc pl-4">
                  {preview.warnings.slice(0, 10).map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                  {preview.warnings.length > 10 ? <li>…y {preview.warnings.length - 10} avisos más.</li> : null}
                </ul>
              </Alert>
            ) : null}

            {skipped.length ? (
              <div>
                <h3 className="mb-2 font-semibold">Filas salteadas ({skipped.length})</h3>
                <Table>
                  <thead>
                    <tr>
                      <Th>Fila</Th>
                      <Th>Nombre</Th>
                      <Th>CUIT</Th>
                      <Th>Motivo</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {skipped.map((r) => (
                      <tr key={r.line}>
                        <Td>{r.line}</Td>
                        <Td>{r.name || "—"}</Td>
                        <Td className="whitespace-nowrap">{r.cuit || "—"}</Td>
                        <Td>
                          <Badge variant={STATUS[r.status].variant}>{STATUS[r.status].label}</Badge> <span className="text-sm">{r.reason}</span>
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            ) : null}

            {!done && preview.counts.new ? (
              <div>
                <h3 className="mb-2 font-semibold">Se van a cargar ({preview.counts.new})</h3>
                <Table>
                  <thead>
                    <tr>
                      <Th>Fila</Th>
                      <Th>Nombre</Th>
                      <Th>Código</Th>
                      <Th>CUIT</Th>
                      <Th>Condición IVA</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.rows
                      .filter((r) => r.status === "new")
                      .slice(0, showAll ? undefined : 50)
                      .map((r) => (
                        <tr key={r.line}>
                          <Td>{r.line}</Td>
                          <Td>{r.name}</Td>
                          <Td>{r.code || "—"}</Td>
                          <Td className="whitespace-nowrap">{r.cuit}</Td>
                          <Td>{r.taxCondition}</Td>
                        </tr>
                      ))}
                  </tbody>
                </Table>
                {preview.counts.new > 50 && !showAll ? (
                  <Button type="button" variant="ghost" size="sm" className="mt-2" onClick={() => setShowAll(true)}>
                    Ver las {preview.counts.new}
                  </Button>
                ) : null}
              </div>
            ) : null}

            <div className="flex flex-wrap gap-2">
              {!done ? (
                <Button type="button" size="lg" onClick={onConfirm} disabled={pending || preview.counts.new === 0}>
                  <FileSpreadsheet /> {pending ? "Importando…" : "Confirmar e importar " + preview.counts.new}
                </Button>
              ) : (
                <Button asChild size="lg">
                  <Link href={base}>Ver {plural.toLowerCase()}</Link>
                </Button>
              )}
              <Button type="button" variant="outline" onClick={reset} disabled={pending}>
                {done ? "Importar otro archivo" : "Elegir otro archivo"}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <div className="rounded-lg border bg-card p-3">
      <p className={"text-2xl font-bold tabular " + (tone ?? "")}>{value}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}
