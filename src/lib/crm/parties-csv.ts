import { formatCuit, isValidCuit, type TaxCondition } from "@/lib/crm/documents";

/**
 * Importar / Exportar contactos (clientes y proveedores) en CSV/XLSX.
 * Lógica pura (sin acceso a la base) para poder testearla.
 */

export type PartyKind = "customer" | "supplier";

export const MAX_PARTY_IMPORT_ROWS = 5000;
export const MAX_PARTY_IMPORT_BYTES = 4 * 1024 * 1024;

export const EXPORT_HEADERS = ["Nombre", "Código", "CUIT", "Condición IVA", "Email", "Teléfono", "Dirección", "Localidad", "Provincia", "Notas"] as const;

export type PartyField = "name" | "code" | "cuit" | "taxCondition" | "email" | "phone" | "address" | "city" | "province" | "notes";

export interface ParsedTable {
  headers: string[];
  /** Una fila por registro de datos; line = número de fila en el archivo (la cabecera es la fila 1). */
  rows: { line: number; cells: string[] }[];
  warnings: string[];
}

// ─────────────────────────────────────────── CSV

/** Decodifica UTF-8; si no es UTF-8 válido (Excel "CSV" ANSI), usa Windows-1252. */
export function decodeText(buf: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder("windows-1252").decode(buf);
  }
}

export function detectDelimiter(text: string): string {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  const sep = lines[0]?.trim().match(/^sep=(.)$/i);
  if (sep) return sep[1];
  const firstLine = lines[0] ?? "";
  const counts: Record<string, number> = { ";": 0, ",": 0, "\t": 0 };
  let q = false;
  for (const ch of firstLine) {
    if (ch === '"') q = !q;
    else if (!q && ch in counts) counts[ch]++;
  }
  if (counts["\t"] > counts[";"] && counts["\t"] > counts[","]) return "\t";
  return counts[";"] >= counts[","] && counts[";"] > 0 ? ";" : ",";
}

/** Parser CSV según RFC 4180: comillas, "" escapadas, saltos de línea dentro de comillas. */
export function parseCsvTable(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, "");
  const delim = detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cur += '"';
          i++;
        } else q = false;
      } else cur += ch;
      continue;
    }
    if (ch === '"' && cur === "") q = true;
    else if (ch === delim) {
      row.push(cur);
      cur = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cur);
      rows.push(row);
      row = [];
      cur = "";
    } else cur += ch;
  }
  if (cur !== "" || row.length) {
    row.push(cur);
    rows.push(row);
  }
  return rows;
}

function tableFromMatrix(matrix: string[][]): ParsedTable {
  const warnings: string[] = [];
  // Saltea líneas vacías o "sep=;" (que agrega Excel) antes de la cabecera.
  let start = 0;
  while (start < matrix.length && (matrix[start].every((c) => !c.trim()) || /^sep=.*;?$/i.test(matrix[start].join("").trim()))) start++;
  if (start >= matrix.length) return { headers: [], rows: [], warnings: ["El archivo está vacío."] };
  const seen = new Map<string, number>();
  const headers = matrix[start].map((h, i) => {
    let name = h.trim() || "Columna " + (i + 1);
    const n = seen.get(name.toLowerCase()) ?? 0;
    seen.set(name.toLowerCase(), n + 1);
    if (n) name = name + " (" + (n + 1) + ")";
    return name;
  });
  const rows: ParsedTable["rows"] = [];
  for (let i = start + 1; i < matrix.length; i++) {
    const cells = matrix[i].map((c) => c.trim());
    if (cells.every((c) => !c)) continue;
    rows.push({ line: i + 1, cells });
  }
  if (rows.length > MAX_PARTY_IMPORT_ROWS) warnings.push("El archivo tiene " + rows.length + " filas; el máximo por importación es " + MAX_PARTY_IMPORT_ROWS + ".");
  return { headers, rows, warnings };
}

export function parseCsvParties(buf: Uint8Array): ParsedTable {
  return tableFromMatrix(parseCsvTable(decodeText(buf)));
}

function excelCellText(v: unknown): string {
  if (v == null) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("result" in o) return excelCellText(o.result);
    if ("richText" in o) return (o.richText as { text: string }[]).map((r) => r.text).join("");
    if ("text" in o) return excelCellText(o.text);
    if ("error" in o) return "";
    return String(v);
  }
  if (typeof v === "number") return Number.isInteger(v) ? v.toFixed(0) : String(v);
  return String(v);
}

export async function parseXlsxParties(buf: Uint8Array): Promise<ParsedTable> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(buf) as unknown as ArrayBuffer);
  const ws = wb.worksheets.find((w) => w.rowCount > 0) ?? wb.worksheets[0];
  if (!ws) return { headers: [], rows: [], warnings: ["El Excel no tiene hojas."] };
  const matrix: string[][] = [];
  const width = ws.columnCount;
  for (let r = 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const cells: string[] = [];
    for (let c = 1; c <= width; c++) cells.push(excelCellText(row.getCell(c).value));
    matrix.push(cells);
  }
  return tableFromMatrix(matrix);
}

export async function parsePartiesFile(buf: Uint8Array, fileName: string): Promise<ParsedTable> {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".xlsx")) return parseXlsxParties(buf);
  if (lower.endsWith(".xls")) return { headers: [], rows: [], warnings: ["El formato .xls (Excel 97-2003) no está soportado. Guardalo como .xlsx o .csv."] };
  if (lower.endsWith(".csv") || lower.endsWith(".txt")) return parseCsvParties(buf);
  // Sin extensión conocida: si empieza con la firma ZIP es un xlsx.
  if (buf[0] === 0x50 && buf[1] === 0x4b) return parseXlsxParties(buf);
  return parseCsvParties(buf);
}

// ─────────────────────────────────────────── Mapeo de columnas

export function normalizeHeader(h: string): string {
  return h
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const ALIASES: Record<PartyField, string[]> = {
  name: ["nombre", "razon social", "nombre razon social", "denominacion", "nombre y apellido", "apellido y nombre", "cliente", "proveedor", "nombre cliente", "nombre proveedor", "name", "company"],
  code: ["codigo", "cod", "code", "codigo cliente", "codigo proveedor", "cod cliente", "cod proveedor", "nro cliente", "nro proveedor"],
  cuit: ["cuit", "cuil", "cuit cuil", "nro ident trib", "nro de ident trib", "n ident trib", "nro identificacion tributaria", "numero de identificacion tributaria", "numero identificacion tributaria", "identificacion tributaria", "nro ident tributaria", "nro cuit", "tax id"],
  taxCondition: ["condicion iva", "condicion frente al iva", "condicion ante el iva", "condicion fiscal", "iva", "situacion iva", "categoria iva"],
  email: ["email", "e mail", "mail", "correo", "correo electronico"],
  phone: ["telefono", "tel", "celular", "telefono celular", "phone", "movil"],
  address: ["direccion", "domicilio", "calle", "address"],
  city: ["localidad", "ciudad", "city"],
  province: ["provincia", "province", "estado"],
  notes: ["notas", "nota", "observaciones", "observacion", "comentarios", "notes"],
};

export type PartyMapping = Partial<Record<PartyField, string>>;

export function guessPartyMapping(headers: string[]): PartyMapping {
  const map: PartyMapping = {};
  const norm = headers.map((h) => ({ h, n: normalizeHeader(h) }));
  const used = new Set<string>();
  const fields = Object.keys(ALIASES) as PartyField[];
  // Primero coincidencias exactas, después "empieza con" (p. ej. "CUIT / CUIL").
  for (const pass of ["exact", "prefix"] as const) {
    for (const f of fields) {
      if (map[f]) continue;
      const hit = norm.find(({ h, n }) => {
        if (used.has(h)) return false;
        return ALIASES[f].some((a) => (pass === "exact" ? n === a : n.startsWith(a + " ") || n.endsWith(" " + a)));
      });
      if (hit) {
        map[f] = hit.h;
        used.add(hit.h);
      }
    }
  }
  return map;
}

// ─────────────────────────────────────────── Condición IVA y notas

export function parseTaxCondition(raw: string | null | undefined): TaxCondition | null {
  const n = normalizeHeader(raw ?? "");
  if (!n) return null;
  if (["ri", "responsable inscripto", "iva responsable inscripto", "responsable inscripta", "resp inscripto", "r i"].includes(n)) return "RI";
  if (n.includes("monotrib")) return "MONO";
  if (n === "mono" || n === "mt") return "MONO";
  if (n.includes("exento") || n === "ex" || n.includes("no alcanzado")) return "EX";
  if (n.includes("consumidor final") || n === "cf") return "CF";
  if (n.includes("responsable inscripto")) return "RI";
  return null;
}

const TAX_LABEL: Record<string, string> = { RI: "Responsable Inscripto", MONO: "Monotributista", EX: "Exento", CF: "Consumidor Final" };
export const taxConditionLabel = (c: string | null | undefined) => (c ? TAX_LABEL[c] ?? c : "");

const CODE_LINE = /^\s*c[oó]digo\s*:\s*(.*?)\s*$/i;

/** Separa "Código: X" de las notas. */
export function splitCodeFromNotes(notes: string | null | undefined): { code: string; notes: string } {
  if (!notes) return { code: "", notes: "" };
  const lines = notes.split(/\r?\n/);
  let code = "";
  const rest: string[] = [];
  for (const l of lines) {
    const m = l.match(CODE_LINE);
    if (m && !code) code = m[1];
    else rest.push(l);
  }
  return { code, notes: rest.join("\n").trim() };
}

export function buildNotes(code: string | null | undefined, notes: string | null | undefined): string | null {
  const c = code?.trim();
  const n = notes?.trim();
  const parts = [c ? "Código: " + c : "", n ?? ""].filter(Boolean);
  return parts.length ? parts.join("\n") : null;
}

export const digitsOf = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");
const normName = (s: string) => normalizeHeader(s);

// ─────────────────────────────────────────── Clasificación (vista previa)

export type RowStatus = "new" | "invalid_cuit" | "dup_existing" | "dup_file" | "no_name";

export interface PreviewRow {
  line: number;
  status: RowStatus;
  reason?: string;
  name: string;
  code: string;
  cuit: string;
  taxCondition: TaxCondition;
  email: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  province: string | null;
  notes: string | null;
}

export interface ExistingParty {
  name: string;
  tax_id: string | null;
  kind: string;
}

export interface PreviewResult {
  headers: string[];
  mapping: PartyMapping;
  rows: PreviewRow[];
  counts: { total: number; new: number; invalidCuit: number; dupExisting: number; dupFile: number; noName: number };
  warnings: string[];
  error?: string;
}

export function classifyParties(table: ParsedTable, existing: ExistingParty[], mappingOverride?: PartyMapping): PreviewResult {
  const mapping = mappingOverride && Object.keys(mappingOverride).length ? mappingOverride : guessPartyMapping(table.headers);
  const warnings = [...table.warnings];
  const empty = { total: 0, new: 0, invalidCuit: 0, dupExisting: 0, dupFile: 0, noName: 0 };
  if (!mapping.name) {
    return { headers: table.headers, mapping, rows: [], counts: empty, warnings, error: "No encontramos la columna de nombre (Nombre o Razón social). Revisá la primera fila del archivo." };
  }
  if (!mapping.cuit) {
    return { headers: table.headers, mapping, rows: [], counts: empty, warnings, error: "No encontramos la columna de CUIT (CUIT o Nro. Ident. trib.). Revisá la primera fila del archivo." };
  }
  const idx = (f: PartyField) => (mapping[f] ? table.headers.indexOf(mapping[f]!) : -1);
  const col = Object.fromEntries((Object.keys(ALIASES) as PartyField[]).map((f) => [f, idx(f)])) as Record<PartyField, number>;
  const get = (cells: string[], f: PartyField) => (col[f] >= 0 ? (cells[col[f]] ?? "").trim() : "");

  const existingByCuit = new Map<string, ExistingParty>();
  const existingNoCuitNames = new Set<string>();
  for (const e of existing) {
    const d = digitsOf(e.tax_id);
    if (d) existingByCuit.set(d, e);
    else existingNoCuitNames.add(normName(e.name));
  }
  const seenCuit = new Map<string, number>();
  const seenName = new Map<string, number>();

  const rows: PreviewRow[] = [];
  const limited = table.rows.slice(0, MAX_PARTY_IMPORT_ROWS);
  for (const { line, cells } of limited) {
    const name = get(cells, "name");
    const cuitRaw = get(cells, "cuit");
    const code = get(cells, "code");
    const notesRaw = get(cells, "notes");
    const split = splitCodeFromNotes(notesRaw);
    const taxRaw = get(cells, "taxCondition");
    const tax = parseTaxCondition(taxRaw) ?? "RI";
    const opt = (f: PartyField) => get(cells, f) || null;
    const row: PreviewRow = {
      line,
      status: "new",
      name,
      code: code || split.code,
      cuit: cuitRaw,
      taxCondition: tax,
      email: opt("email"),
      phone: opt("phone"),
      address: opt("address"),
      city: opt("city"),
      province: opt("province"),
      notes: buildNotes(code || split.code, split.notes),
    };
    if (taxRaw && !parseTaxCondition(taxRaw)) warnings.push("Fila " + line + ": condición IVA \"" + taxRaw + "\" no reconocida; se usa Responsable Inscripto.");

    const d = digitsOf(cuitRaw);
    if (!name) {
      row.status = "no_name";
      row.reason = "Sin nombre";
    } else if (!d) {
      row.status = "invalid_cuit";
      row.reason = "Sin CUIT";
    } else if (!isValidCuit(d)) {
      row.status = "invalid_cuit";
      row.reason = d.length !== 11 ? "CUIT con " + d.length + " dígitos" : "Dígito verificador incorrecto";
    } else {
      row.cuit = formatCuit(d);
      const ex = existingByCuit.get(d);
      if (ex) {
        row.status = "dup_existing";
        row.reason = "Ya existe en la organización: " + ex.name + (ex.kind === "customer" ? " (cliente)" : ex.kind === "supplier" ? " (proveedor)" : "");
      } else if (seenCuit.has(d)) {
        row.status = "dup_file";
        row.reason = "Repetido en el archivo (fila " + seenCuit.get(d) + ")";
      } else {
        seenCuit.set(d, line);
      }
    }
    if (row.status === "new" && existingNoCuitNames.has(normName(name))) {
      warnings.push("Fila " + line + ": ya hay un contacto con el mismo nombre y sin CUIT (" + name + "). Se carga igual; revisalo.");
    }
    if (row.status === "new" && seenName.has(normName(name))) {
      warnings.push("Fila " + line + ": mismo nombre que la fila " + seenName.get(normName(name)) + " pero con otro CUIT.");
    }
    if (row.status === "new") seenName.set(normName(name), line);
    rows.push(row);
  }
  const counts = {
    total: rows.length,
    new: rows.filter((r) => r.status === "new").length,
    invalidCuit: rows.filter((r) => r.status === "invalid_cuit").length,
    dupExisting: rows.filter((r) => r.status === "dup_existing").length,
    dupFile: rows.filter((r) => r.status === "dup_file").length,
    noName: rows.filter((r) => r.status === "no_name").length,
  };
  return { headers: table.headers, mapping, rows, counts, warnings };
}

// ─────────────────────────────────────────── Exportar

function csvCell(v: string | null | undefined, delim: string): string {
  let s = v ?? "";
  // Evita inyección de fórmulas al abrir en Excel.
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+([.,]\d+)?$/.test(s)) s = "'" + s;
  if (s.includes(delim) || /["\r\n]/.test(s) || s !== s.trim()) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}

export interface ExportParty {
  name: string;
  tax_id: string | null;
  tax_condition: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  province: string | null;
  notes: string | null;
}

/** CSV UTF-8 con BOM y separador ";" (el que usa Excel en español/Argentina). */
export function buildPartiesCsv(parties: ExportParty[], delim = ";"): string {
  const lines = [EXPORT_HEADERS.map((h) => csvCell(h, delim)).join(delim)];
  for (const p of parties) {
    const { code, notes } = splitCodeFromNotes(p.notes);
    const vals = [p.name, code, p.tax_id ?? "", taxConditionLabel(p.tax_condition), p.email, p.phone, p.address, p.city, p.province, notes];
    lines.push(vals.map((v) => csvCell(v, delim)).join(delim));
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

export function buildTemplateCsv(kind: PartyKind, delim = ";"): string {
  const example =
    kind === "supplier"
      ? ["EJEMPLO AGROINSUMOS S.A.", "EJE001", "30-71234567-1", "Responsable Inscripto", "ventas@ejemplo.com", "341 555-0000", "Ruta 9 km 300", "Rosario", "Santa Fe", ""]
      : ["PEREZ JUAN", "PER001", "20-12345678-6", "Responsable Inscripto", "juan@ejemplo.com", "341 555-0000", "San Martín 123", "Rosario", "Santa Fe", ""];
  // Fila de ejemplo con CUIT válido; el usuario la borra antes de importar.
  return "\uFEFF" + [EXPORT_HEADERS.join(delim), example.map((v) => csvCell(v, delim)).join(delim)].join("\r\n") + "\r\n";
}
