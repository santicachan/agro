/**
 * Detector for the typical per-client Gestión spreadsheet:
 *   - a PRODUCTS block: CANTIDAD, PRODUCTO, PRECIO, TOTAL, FECHA, [PROVEEDOR], ENTREGAS
 *   - a PAYMENTS block, often side-by-side: FECHA, MONTO, TC, USD, BENEFICIARIO
 *   - totals rows and a DEBE saldo
 *
 * PROVEEDOR is internal and is always omitted: it is not stored, mapped or shown.
 */
import ExcelJS from "exceljs";
import { isOmittedHeader, normalizeHeader, parseAmount, parseDate } from "./columns";
import { type ProposedLine, type ProposedMovement, type Reconciliation, reconcile, round2 } from "./types";

export interface GestionSheetParse {
  detected: boolean;
  rows: ProposedMovement[];
  reconciliation: Reconciliation;
  warnings: string[];
  productsHeaderRow: number | null;
  paymentsHeaderRow: number | null;
}

type Field =
  | "cantidad"
  | "producto"
  | "precio"
  | "total"
  | "fecha"
  | "entregas"
  | "monto"
  | "tc"
  | "usd"
  | "beneficiario"
  | "omit";

const PRODUCT_FIELDS = new Set<Field>(["cantidad", "producto", "precio", "total", "fecha", "entregas"]);
const PAYMENT_FIELDS = new Set<Field>(["fecha", "monto", "tc", "usd", "beneficiario"]);

const FIELD_ALIASES: Record<Exclude<Field, "omit">, string[]> = {
  cantidad: ["cantidad", "cant", "qty", "quantity", "unidades"],
  producto: ["producto", "productos", "articulo", "item", "insumo", "descripcion", "detalle"],
  precio: ["precio", "precio unitario", "p unitario", "pu", "unitario", "p unit"],
  total: ["total", "importe", "subtotal", "importe total"],
  fecha: ["fecha", "date", "emision", "fec", "dia"],
  entregas: ["entregas", "entrega", "entregado"],
  monto: ["monto", "importe", "pesos", "ars", "pago", "pagos"],
  tc: ["tc", "t c", "tipo de cambio", "cambio", "fx", "cotizacion"],
  usd: ["usd", "u s s", "dolares", "dolar", "u s"],
  beneficiario: ["beneficiario", "benef", "destinatario", "medio", "forma", "forma de pago", "cobrado por"],
};

function classifyHeader(raw: string): Field | null {
  if (isOmittedHeader(raw)) return "omit";
  const n = normalizeHeader(raw);
  if (!n) return null;
  for (const [field, aliases] of Object.entries(FIELD_ALIASES) as [Exclude<Field, "omit">, string[]][]) {
    if (aliases.some((a) => n === a || n.startsWith(a + " ") || n.endsWith(" " + a))) return field;
  }
  return null;
}

function isTotalsLabel(raw: unknown): boolean {
  const n = normalizeHeader(String(raw ?? ""));
  if (!n) return false;
  return /^(totales?|subtotales?|suma|sumas|debe|haber|saldo|saldo debe|saldo deudor)$/.test(n) || /^total\b/.test(n);
}

function isDebeLabel(raw: unknown): boolean {
  const n = normalizeHeader(String(raw ?? ""));
  return n === "debe" || n === "saldo debe" || n === "saldo deudor" || n === "deuda" || n.endsWith(" debe");
}

function newId() {
  return crypto.randomUUID();
}

function cellText(v: unknown): string {
  if (v == null) return "";
  if (v instanceof Date) return "";
  if (typeof v === "object" && v && "text" in v) return String((v as { text: string }).text);
  if (typeof v === "object" && v && "richText" in v) return (v as { richText: { text: string }[] }).richText.map((r) => r.text).join("");
  if (typeof v === "object" && v && "result" in v) return cellText((v as { result: unknown }).result);
  return String(v);
}

function cellRaw(v: unknown): unknown {
  if (v == null) return null;
  if (typeof v === "object" && v && "result" in v) return cellRaw((v as { result: unknown }).result);
  if (typeof v === "object" && v && "text" in v) return (v as { text: string }).text;
  if (typeof v === "object" && v && "richText" in v) return (v as { richText: { text: string }[] }).richText.map((r) => r.text).join("");
  if (typeof v === "object" && v && "hyperlink" in v && "text" in (v as { text?: string })) return (v as { text?: string }).text;
  return v;
}

type Grid = unknown[][];

function sheetToGrid(sheet: ExcelJS.Worksheet): Grid {
  const rows = Math.max(sheet.rowCount, 1);
  const cols = Math.max(sheet.columnCount, 1);
  const grid: Grid = Array.from({ length: rows }, () => Array.from({ length: cols }, () => null));
  sheet.eachRow({ includeEmpty: true }, (row, r) => {
    row.eachCell({ includeEmpty: true }, (cell, c) => {
      grid[r - 1][c - 1] = cellRaw(cell.value);
    });
  });
  const merges = ((sheet.model as { merges?: string[] } | undefined)?.merges ?? []) as string[];
  for (const range of merges) {
    const [a, b] = range.split(":");
    if (!a || !b) continue;
    const start = sheet.getCell(a);
    const end = sheet.getCell(b);
    const v = cellRaw(start.value);
    const r0 = Number(start.row);
    const r1 = Number(end.row);
    const c0 = Number(start.col);
    const c1 = Number(end.col);
    if (!r0 || !r1 || !c0 || !c1) continue;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        if (!grid[r - 1]) grid[r - 1] = [];
        if (grid[r - 1][c - 1] == null) grid[r - 1][c - 1] = v;
      }
    }
  }
  return grid;
}

interface Block {
  kind: "products" | "payments";
  headerRow: number;
  cols: Partial<Record<Field, number>>;
  minCol: number;
  maxCol: number;
}

function clusterHeaders(row: unknown[]): { start: number; end: number; fields: { col: number; field: Field }[] }[] {
  const hits: { col: number; field: Field }[] = [];
  row.forEach((v, col) => {
    const label = cellText(v);
    if (!label) return;
    const field = classifyHeader(label);
    if (field) hits.push({ col, field });
  });
  if (!hits.length) return [];
  const raw: { start: number; end: number; fields: { col: number; field: Field }[] }[] = [];
  let current = { start: hits[0].col, end: hits[0].col, fields: [hits[0]] };
  for (const h of hits.slice(1)) {
    if (h.col - current.end <= 2) {
      current.end = h.col;
      current.fields.push(h);
    } else {
      raw.push(current);
      current = { start: h.col, end: h.col, fields: [h] };
    }
  }
  raw.push(current);
  return raw.flatMap(splitMixedCluster);
}

const PAYMENT_ONLY: Field[] = ["monto", "tc", "usd", "beneficiario"];
const PRODUCT_ONLY: Field[] = ["cantidad", "producto", "precio", "entregas", "omit"];

/** Side-by-side blocks often sit in the same row with a single blank column. */
function splitMixedCluster(cluster: { start: number; end: number; fields: { col: number; field: Field }[] }) {
  const fields = cluster.fields;
  const hasProduct = fields.some((f) => PRODUCT_ONLY.includes(f.field));
  const hasPayment = fields.some((f) => PAYMENT_ONLY.includes(f.field));
  if (!hasProduct || !hasPayment) return [cluster];
  let seenFecha = false;
  let cut = -1;
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i].field;
    if (field === "fecha") {
      if (seenFecha) {
        cut = i;
        break;
      }
      seenFecha = true;
    } else if (PAYMENT_ONLY.includes(field) && hasProduct) {
      cut = i;
      break;
    }
  }
  if (cut < 1) return [cluster];
  const left = fields.slice(0, cut);
  const right = fields.slice(cut);
  return [
    { start: left[0].col, end: left[left.length - 1].col, fields: left },
    { start: right[0].col, end: right[right.length - 1].col, fields: right },
  ];
}

function blockFromCluster(headerRow: number, cluster: ReturnType<typeof clusterHeaders>[number]): Block | null {
  const cols: Partial<Record<Field, number>> = {};
  for (const { col, field } of cluster.fields) {
    if (field === "omit") continue; // PROVEEDOR dropped
    if (cols[field] == null) cols[field] = col;
  }
  const productHits = Object.keys(cols).filter((k) => PRODUCT_FIELDS.has(k as Field)).length;
  const paymentHits = Object.keys(cols).filter((k) => PAYMENT_FIELDS.has(k as Field)).length;
  const hasProduct = cols.producto != null || cols.cantidad != null;
  const hasProductMoney = cols.precio != null || cols.total != null;
  const hasPaymentMoney = cols.monto != null || cols.usd != null;
  const looksProducts = hasProduct && (hasProductMoney || cols.fecha != null) && productHits >= 3;
  const looksPayments = hasPaymentMoney && (cols.fecha != null || cols.beneficiario != null || cols.tc != null) && paymentHits >= 2;
  if (looksProducts && !looksPayments) return { kind: "products", headerRow, cols, minCol: cluster.start, maxCol: cluster.end };
  if (looksPayments && !looksProducts) return { kind: "payments", headerRow, cols, minCol: cluster.start, maxCol: cluster.end };
  if (looksProducts && looksPayments) {
    // Prefer products if it has cantidad+producto, else payments.
    if (cols.cantidad != null && cols.producto != null) return { kind: "products", headerRow, cols, minCol: cluster.start, maxCol: cluster.end };
    return { kind: "payments", headerRow, cols, minCol: cluster.start, maxCol: cluster.end };
  }
  return null;
}

function findBlocks(grid: Grid): Block[] {
  const found: Block[] = [];
  grid.forEach((row, r) => {
    for (const cluster of clusterHeaders(row)) {
      const block = blockFromCluster(r, cluster);
      if (!block) continue;
      // Keep the first block of each kind (top-most header).
      if (found.some((b) => b.kind === block.kind)) continue;
      found.push(block);
    }
  });
  return found;
}

function rowEmptyInBlock(grid: Grid, r: number, block: Block) {
  for (let c = block.minCol; c <= block.maxCol && c < (grid[r]?.length ?? 0); c++) {
    const v = grid[r][c];
    if (v != null && String(v).trim() !== "") return false;
  }
  return true;
}

function readUntilGap(grid: Grid, block: Block, visitor: (r: number) => "take" | "skip" | "stop") {
  let gaps = 0;
  for (let r = block.headerRow + 1; r < grid.length; r++) {
    if (rowEmptyInBlock(grid, r, block)) {
      gaps++;
      if (gaps >= 3) break;
      continue;
    }
    gaps = 0;
    const action = visitor(r);
    if (action === "stop") break;
  }
}

function get(grid: Grid, r: number, col: number | undefined): unknown {
  if (col == null) return null;
  return grid[r]?.[col] ?? null;
}

interface ProductRow {
  date: string;
  line: ProposedLine;
  warning?: string;
}

function readProducts(grid: Grid, block: Block): { items: ProductRow[]; warnings: string[] } {
  const items: ProductRow[] = [];
  const warnings: string[] = [];
  readUntilGap(grid, block, (r) => {
    const cells = (block.maxCol >= block.minCol ? grid[r]?.slice(block.minCol, block.maxCol + 1) : []) ?? [];
    if (cells.some((v) => isTotalsLabel(v) || isDebeLabel(v))) return "skip";
    const product = cellText(get(grid, r, block.cols.producto)).trim();
    const qty = parseAmount(get(grid, r, block.cols.cantidad));
    const price = parseAmount(get(grid, r, block.cols.precio));
    const total = parseAmount(get(grid, r, block.cols.total));
    const date = parseDate(get(grid, r, block.cols.fecha));
    const entregas = cellText(get(grid, r, block.cols.entregas)).trim();
    // Explicitly ignore any leftover value under a PROVEEDOR header (already unmapped).
    if (isTotalsLabel(product)) return "skip";
    if (!product && qty == null && price == null && total == null) return "skip";
    if (!product && (qty == null || (price == null && total == null))) return "skip";
    const quantity = qty != null && qty !== 0 ? qty : 1;
    const unitPrice = price != null ? price : quantity ? round2((total ?? 0) / quantity) : (total ?? 0);
    const lineTotal = total != null ? total : round2(quantity * unitPrice);
    if (!lineTotal && !product) return "skip";
    items.push({
      date: date ?? "",
      line: {
        description: product || "Producto",
        quantity,
        unitPrice,
        total: lineTotal,
        notes: entregas || undefined,
      },
      warning: date ? undefined : "Falta la fecha o no se pudo interpretar.",
    });
    return "take";
  });
  return { items, warnings };
}

interface PaymentRow {
  date: string;
  amount: number;
  fxRate: number | null;
  usdAmount: number | null;
  beneficiary: string;
  warning?: string;
}

function readPayments(grid: Grid, block: Block): PaymentRow[] {
  const items: PaymentRow[] = [];
  readUntilGap(grid, block, (r) => {
    const cells = grid[r]?.slice(block.minCol, block.maxCol + 1) ?? [];
    if (cells.some((v) => isTotalsLabel(v) && parseAmount(v) == null)) {
      // A "TOTAL" label in the payments block: skip the totals row but keep reading.
      if (cells.some((v) => isTotalsLabel(v))) return "skip";
    }
    if (cells.some((v) => isDebeLabel(v))) return "skip";
    if (cells.some((v) => isTotalsLabel(v))) return "skip";
    const date = parseDate(get(grid, r, block.cols.fecha));
    const monto = parseAmount(get(grid, r, block.cols.monto));
    const usd = parseAmount(get(grid, r, block.cols.usd));
    const tc = parseAmount(get(grid, r, block.cols.tc));
    const beneficiary = cellText(get(grid, r, block.cols.beneficiario)).trim();
    if (monto == null && usd == null) return "skip";
    const amount = monto != null ? Math.abs(monto) : tc && usd != null ? round2(Math.abs(usd) * tc) : Math.abs(usd ?? 0);
    if (!amount) return "skip";
    items.push({
      date: date ?? "",
      amount,
      fxRate: tc,
      usdAmount: usd,
      beneficiary,
      warning: date ? undefined : "Falta la fecha o no se pudo interpretar.",
    });
    return "take";
  });
  return items;
}

function findSheetDebe(grid: Grid): number | null {
  let last: number | null = null;
  for (let r = 0; r < grid.length; r++) {
    const row = grid[r] ?? [];
    for (let c = 0; c < row.length; c++) {
      if (!isDebeLabel(row[c])) continue;
      const candidates = [row[c + 1], row[c - 1], grid[r + 1]?.[c], grid[r + 1]?.[c + 1], grid[r]?.[c]];
      for (const cand of candidates) {
        const n = parseAmount(cand);
        if (n != null) {
          last = n;
          break;
        }
      }
    }
  }
  return last;
}

function groupProducts(items: ProductRow[]): ProposedMovement[] {
  const groups = new Map<string, ProductRow[]>();
  const order: string[] = [];
  for (const item of items) {
    const key = item.date || `__row_${order.length}_${item.line.description}`;
    if (!groups.has(key)) {
      groups.set(key, []);
      order.push(key);
    }
    groups.get(key)!.push(item);
  }
  return order.map((key) => {
    const group = groups.get(key)!;
    const date = group[0].date;
    const lines = group.map((g) => g.line);
    const amount = round2(lines.reduce((s, l) => s + l.total, 0));
    const warnings = [...new Set(group.map((g) => g.warning).filter(Boolean) as string[])];
    const entregas = [...new Set(lines.map((l) => l.notes).filter(Boolean) as string[])];
    return {
      id: newId(),
      issueDate: date,
      type: "factura_venta" as const,
      pointOfSale: null,
      number: null,
      amount,
      currency: "ARS" as const,
      description: lines.length === 1 ? lines[0].description : `${lines.length} productos`,
      warnings,
      lines,
      originalRef: entregas.length ? entregas.join(", ") : undefined,
    };
  });
}

function paymentsToRows(items: PaymentRow[]): ProposedMovement[] {
  return items.map((p) => ({
    id: newId(),
    issueDate: p.date,
    type: "recibo" as const,
    pointOfSale: null,
    number: null,
    amount: p.amount,
    currency: "ARS" as const,
    description: p.beneficiary || "Pago",
    warnings: p.warning ? [p.warning] : [],
    fxRate: p.fxRate,
    usdAmount: p.usdAmount,
    beneficiary: p.beneficiary || undefined,
  }));
}

export function parseGestionGrid(grid: Grid): GestionSheetParse {
  const blocks = findBlocks(grid);
  const products = blocks.find((b) => b.kind === "products");
  const payments = blocks.find((b) => b.kind === "payments");
  if (!products && !payments) {
    return {
      detected: false,
      rows: [],
      reconciliation: reconcile([], findSheetDebe(grid)),
      warnings: [],
      productsHeaderRow: null,
      paymentsHeaderRow: null,
    };
  }
  const warnings: string[] = [];
  const productRows = products ? readProducts(grid, products).items : [];
  const paymentRows = payments ? readPayments(grid, payments) : [];
  if (products && !productRows.length) warnings.push("Encontramos el bloque de productos pero no había renglones para importar.");
  if (payments && !paymentRows.length) warnings.push("Encontramos el bloque de pagos pero no había renglones para importar.");
  const rows = [...groupProducts(productRows), ...paymentsToRows(paymentRows)];
  const sheetDebe = findSheetDebe(grid);
  const reconciliation = reconcile(rows, sheetDebe);
  if (reconciliation.mismatch && sheetDebe != null) {
    warnings.push(
      `El saldo calculado (${reconciliation.computedBalance}) no coincide con el DEBE de la planilla (${sheetDebe}). Revisá las filas antes de confirmar.`,
    );
  }
  return {
    detected: true,
    rows,
    reconciliation,
    warnings,
    productsHeaderRow: products?.headerRow ?? null,
    paymentsHeaderRow: payments?.headerRow ?? null,
  };
}

export async function parseGestionWorkbook(buf: Buffer): Promise<GestionSheetParse> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
  const sheet = wb.worksheets.find((s) => (s.rowCount ?? 0) > 0) ?? wb.worksheets[0];
  if (!sheet) {
    return { detected: false, rows: [], reconciliation: reconcile([], null), warnings: ["El Excel no tiene hojas."], productsHeaderRow: null, paymentsHeaderRow: null };
  }
  return parseGestionGrid(sheetToGrid(sheet));
}

/** Assert a movement never carries the omitted PROVEEDOR field. Used by tests. */
export function containsProveedorLeak(value: unknown): boolean {
  if (value == null) return false;
  if (typeof value === "string") {
    const n = normalizeHeader(value);
    // Only flag the exact column name, not a product that happens to mention a vendor.
    return n === "proveedor" || n === "proveedores";
  }
  if (Array.isArray(value)) return value.some(containsProveedorLeak);
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isOmittedHeader(k) || normalizeHeader(k) === "proveedor") return true;
      if (containsProveedorLeak(v)) return true;
    }
  }
  return false;
}
