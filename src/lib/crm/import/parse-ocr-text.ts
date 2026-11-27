import { inferType, parseAmount, parseDate, parseDocNumber } from "./columns";
import type { ImportCurrency, ImportDocType, ProposedMovement } from "./types";

function newId() {
  return crypto.randomUUID();
}

const LINE = /^(.{0,80}?)(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{2}-\d{2})(.{0,80}?)$/;

/**
 * Turns raw OCR / PDF text into candidate movements.
 * First tries statement-like lines (date + amount on the same line);
 * if none are found, extracts a single invoice from the whole text.
 */
export function parseOcrText(text: string): { rows: ProposedMovement[]; warnings: string[] } {
  const cleaned = text.replace(/\r/g, "").replace(/[ \t]+/g, " ").trim();
  if (!cleaned) return { rows: [], warnings: ["No hay texto para interpretar."] };
  const lineRows = parseStatementLines(cleaned);
  if (lineRows.length >= 1) return { rows: lineRows, warnings: lineRows.length === 1 ? [] : [] };
  const single = parseSingleDocument(cleaned);
  return single ? { rows: [single], warnings: [] } : { rows: [], warnings: ["No pudimos detectar fechas e importes. Cargá las filas a mano."] };
}

function parseStatementLines(text: string): ProposedMovement[] {
  const rows: ProposedMovement[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const dateMatch = line.match(/(\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4})/);
    if (!dateMatch) continue;
    const date = parseDate(dateMatch[1]);
    if (!date) continue;
    const amounts = [...line.matchAll(/-?\s*\$?\s*(\d{1,3}(?:[.\s]\d{3})*(?:,\d{1,2})|\d+(?:[.,]\d{2}))/g)]
      .map((m) => parseAmount(m[1]))
      .filter((n): n is number => n != null && n !== 0);
    if (!amounts.length) continue;
    const amount = amounts[amounts.length - 1]!;
    const type = inferType(line) ?? (/\b(cobro|pago|recibo)\b/i.test(line) ? "recibo" : "factura_venta");
    const num = parseDocNumber(line);
    // Skip header-ish lines with a date but no document cue and a tiny number.
    if (amounts.length === 0) continue;
    rows.push({
      id: newId(),
      issueDate: date,
      type,
      pointOfSale: num.pointOfSale,
      number: num.number && num.number > 0 ? num.number : null,
      amount: Math.abs(amount),
      currency: detectCurrency(line),
      description: line.slice(0, 180),
      openingBalance: type === "apertura",
      warnings: [],
    });
  }
  return dedupeConsecutive(rows);
}

function parseSingleDocument(text: string): ProposedMovement | null {
  const dateMatch = text.match(/(\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4})/);
  const date = dateMatch ? parseDate(dateMatch[1]) : null;
  const totalCue = text.match(/(?:total|importe|monto)\s*[:$]?\s*\$?\s*([\d.]+,\d{2}|[\d,]+.\d{2}|\d+)/i);
  const amount = totalCue
    ? parseAmount(totalCue[1])
    : [...text.matchAll(/\$\s*([\d.]+,\d{2}|[\d,]+.\d{2})/g)].map((m) => parseAmount(m[1])).filter((n): n is number => n != null).pop() ?? null;
  if (!date && amount == null) return null;
  const type: ImportDocType = inferType(text) ?? "factura_venta";
  const numBlock = text.match(/(?:pto\.?\s*vta\.?|punto de venta|pv)\s*[:.]?\s*(\d{1,5}).{0,20}?(?:n[úu]m(?:ero)?|n[°º]|nro)\s*[:.]?\s*(\d{1,8})/i)
    ?? text.match(/(\d{1,5})\s*-\s*(\d{4,8})/);
  const num = numBlock ? { pointOfSale: Number(numBlock[1]), number: Number(numBlock[2]) } : parseDocNumber(text);
  const warnings: string[] = [];
  if (!date) warnings.push("No encontramos la fecha con certeza.");
  if (amount == null) warnings.push("No encontramos el importe con certeza.");
  if (amount == null && !date) return null;
  return {
    id: newId(),
    issueDate: date ?? "",
    type,
    pointOfSale: num.pointOfSale,
    number: num.number,
    amount: Math.abs(amount ?? 0),
    currency: detectCurrency(text),
    description: firstMeaningfulLine(text),
    openingBalance: type === "apertura",
    warnings,
  };
}

function detectCurrency(text: string): ImportCurrency {
  if (/\bUSD\b|U\$S|US\$|d[oó]lar/i.test(text)) return "USD";
  if (/\bBRL\b|reales?/i.test(text)) return "BRL";
  return "ARS";
}

function firstMeaningfulLine(text: string) {
  return text.split("\n").map((l) => l.trim()).find((l) => l.length > 3)?.slice(0, 180) ?? "";
}

function dedupeConsecutive(rows: ProposedMovement[]) {
  const out: ProposedMovement[] = [];
  for (const r of rows) {
    const prev = out[out.length - 1];
    if (prev && prev.issueDate === r.issueDate && prev.amount === r.amount && prev.type === r.type) continue;
    out.push(r);
  }
  return out;
}

export const __test = { parseStatementLines, parseSingleDocument, LINE };
