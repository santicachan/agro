import type { ImportDocType, ProposedMovement } from "./types";

export interface ExistingDoc {
  type: string;
  letter: string | null;
  point_of_sale: number;
  number: number | null;
  issue_date: string;
  total: number;
  party_id?: string;
}

export function letterForImport(type: ImportDocType): string | null {
  if (type === "recibo" || type === "orden_pago") return null;
  return "X";
}

export function movementKey(type: ImportDocType, pos: number | null, number: number | null): string | null {
  if (number == null || number < 1) return null;
  const letter = letterForImport(type) ?? "";
  const resolvedType = type === "apertura" ? "factura_venta" : type;
  return `${resolvedType}|${letter}|${pos ?? 1}|${number}`;
}

export function amountHash(date: string, amount: number, partyId: string): string {
  const n = Math.round(Math.abs(amount) * 100);
  return `${partyId}|${date}|${n}`;
}

export function applyDedupeWarnings(
  rows: ProposedMovement[],
  existing: ExistingDoc[],
  partyId: string,
): ProposedMovement[] {
  const existingKeys = new Set(
    existing.map((d) => movementKey((d.type as ImportDocType) || "factura_venta", d.point_of_sale, d.number)).filter(Boolean) as string[],
  );
  const existingHashes = new Set(existing.map((d) => amountHash(d.issue_date, Number(d.total), partyId)));
  const seenKeys = new Set<string>();
  const seenHashes = new Set<string>();

  return rows.map((row) => {
    const warnings = [...row.warnings];
    const type = row.type === "apertura" ? "factura_venta" : row.type;
    const key = movementKey(type, row.pointOfSale, row.number);
    const hash = amountHash(row.issueDate, row.amount, partyId);
    if (key) {
      if (existingKeys.has(key)) warnings.push("Ya existe un comprobante con este tipo, letra, punto de venta y número en Gestión.");
      if (seenKeys.has(key)) warnings.push("Este número se repite en el mismo lote.");
      seenKeys.add(key);
    }
    if (row.issueDate && row.amount) {
      if (existingHashes.has(hash)) warnings.push("Hay un movimiento de la misma fecha e importe para este cliente. Revisá que no esté duplicado.");
      if (seenHashes.has(hash)) warnings.push("Otra fila del lote tiene la misma fecha e importe.");
      seenHashes.add(hash);
    }
    return { ...row, warnings: unique(warnings) };
  });
}

function unique(xs: string[]) {
  return [...new Set(xs)];
}
