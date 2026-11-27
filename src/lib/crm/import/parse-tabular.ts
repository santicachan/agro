import ExcelJS from "exceljs";
import { cell, guessMapping, inferType, parseAmount, parseCurrency, parseDate, parseDocNumber } from "./columns";
import { MAX_IMPORT_ROWS, type ColumnMapping, type ImportCurrency, type ImportDocType, type ProposedMovement } from "./types";

export interface TabularParse {
  rows: ProposedMovement[];
  mapping: ColumnMapping;
  headers: string[];
  warnings: string[];
}

function newId() {
  return crypto.randomUUID();
}

function headerName(cell: ExcelJS.Cell, index: number) {
  const v = cell.value;
  const t = v == null ? "" : typeof v === "object" && v && "text" in v ? String((v as { text: string }).text) : String(v);
  return t.trim() || `Columna ${index + 1}`;
}

function cellValue(cell: ExcelJS.Cell): unknown {
  const v = cell.value;
  if (v == null) return null;
  if (v instanceof Date) return v;
  if (typeof v === "object" && v && "result" in v) return (v as { result: unknown }).result ?? v;
  if (typeof v === "object" && v && "text" in v) return (v as { text: string }).text;
  if (typeof v === "object" && v && "richText" in v) return (v as { richText: { text: string }[] }).richText.map((r) => r.text).join("");
  return v;
}

export function rowsFromObjects(objects: Record<string, unknown>[], mapping?: ColumnMapping): TabularParse {
  if (!objects.length) return { rows: [], mapping: {}, headers: [], warnings: ["El archivo no tiene filas."] };
  const headers = Object.keys(objects[0] ?? {});
  const map = mapping && Object.keys(mapping).length ? mapping : guessMapping(headers);
  const warnings: string[] = [];
  if (!map.date && !map.amount && !map.debit && !map.credit) {
    warnings.push("No pudimos reconocer las columnas. Revisá el mapeo o editá las filas a mano.");
  }
  const rows: ProposedMovement[] = [];
  for (const obj of objects.slice(0, MAX_IMPORT_ROWS)) {
    const date = parseDate(cell(obj, map.date));
    const typeRaw = String(cell(obj, map.type) ?? cell(obj, map.description) ?? "");
    let type: ImportDocType = inferType(typeRaw) ?? "factura_venta";
    const numRaw = String(cell(obj, map.number) ?? "");
    const parsedNum = parseDocNumber(numRaw);
    const posRaw = parseAmount(cell(obj, map.pointOfSale));
    const pointOfSale = posRaw && posRaw >= 1 ? Math.round(posRaw) : parsedNum.pointOfSale;
    const number = parsedNum.number;
    let amount = parseAmount(cell(obj, map.amount));
    const debit = parseAmount(cell(obj, map.debit));
    const credit = parseAmount(cell(obj, map.credit));
    if (amount == null) {
      if (debit != null || credit != null) amount = (debit ?? 0) - (credit ?? 0);
    }
    if (amount == null || amount === 0) {
      if (!date && !number && !typeRaw.trim()) continue;
    }
    if (amount == null) {
      warnings.push(`Fila sin importe (${date ?? "sin fecha"}). La salteamos.`);
      continue;
    }
    // Debe/haber: a positive amount is a debit (invoice). A credit-only amount becomes a receipt if type was defaulted.
    if (amount < 0) {
      amount = Math.abs(amount);
      if (type === "factura_venta") type = inferType(typeRaw) ?? "recibo";
    } else if (credit && !debit && !map.amount && type === "factura_venta" && !inferType(String(cell(obj, map.type) ?? ""))) {
      type = "recibo";
    }
    const currency: ImportCurrency = parseCurrency(cell(obj, map.currency)) ?? "ARS";
    const description = String(cell(obj, map.description) ?? typeRaw ?? "").trim();
    const rowWarnings: string[] = [];
    if (!date) rowWarnings.push("Falta la fecha o no se pudo interpretar.");
    rows.push({
      id: newId(),
      issueDate: date ?? "",
      type,
      pointOfSale,
      number,
      amount,
      currency,
      description,
      openingBalance: type === "apertura",
      warnings: rowWarnings,
    });
  }
  if (objects.length > MAX_IMPORT_ROWS) warnings.push(`Solo se cargaron las primeras ${MAX_IMPORT_ROWS} filas.`);
  if (!rows.length) warnings.push("No encontramos movimientos en el archivo.");
  return { rows, mapping: map, headers, warnings };
}

export async function parseWorkbookBuffer(buf: Buffer, fileName: string): Promise<TabularParse> {
  const wb = new ExcelJS.Workbook();
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".csv") || lower.endsWith(".txt")) {
    return parseCsv(buf.toString("utf8"));
  }
  // exceljs typings accept a stream or filename; Buffer works at runtime via load.
  await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
  const sheet = wb.worksheets.find((s) => (s.rowCount ?? 0) > 0) ?? wb.worksheets[0];
  if (!sheet) return { rows: [], mapping: {}, headers: [], warnings: ["El Excel no tiene hojas."] };
  const headerRow = sheet.getRow(1);
  const headers: string[] = [];
  headerRow.eachCell({ includeEmpty: true }, (c, col) => {
    headers[col - 1] = headerName(c, col - 1);
  });
  // If the first row looks like data (no textual header), invent columns.
  const usable = headers.filter(Boolean);
  if (!usable.length) return { rows: [], mapping: {}, headers: [], warnings: ["No hay encabezados en la primera fila."] };
  const objects: Record<string, unknown>[] = [];
  sheet.eachRow({ includeEmpty: false }, (row, n) => {
    if (n === 1) return;
    const obj: Record<string, unknown> = {};
    headers.forEach((h, i) => {
      if (!h) return;
      obj[h] = cellValue(row.getCell(i + 1));
    });
    if (Object.values(obj).some((v) => v != null && String(v).trim() !== "")) objects.push(obj);
  });
  return rowsFromObjects(objects);
}

export function parseCsv(text: string): TabularParse {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return { rows: [], mapping: {}, headers: [], warnings: ["El CSV está vacío."] };
  const delimiter = guessDelimiter(lines[0]);
  const table = lines.map((l) => splitCsv(l, delimiter));
  const headers = table[0].map((h, i) => h.trim() || `Columna ${i + 1}`);
  const objects = table.slice(1).map((cols) => {
    const obj: Record<string, unknown> = {};
    headers.forEach((h, i) => {
      obj[h] = cols[i] ?? "";
    });
    return obj;
  });
  return rowsFromObjects(objects);
}

function guessDelimiter(line: string) {
  const commas = (line.match(/,/g) ?? []).length;
  const semis = (line.match(/;/g) ?? []).length;
  const tabs = (line.match(/\t/g) ?? []).length;
  if (tabs > commas && tabs > semis) return "\t";
  return semis > commas ? ";" : ",";
}

function splitCsv(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (q && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else q = !q;
    } else if (ch === delimiter && !q) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}
