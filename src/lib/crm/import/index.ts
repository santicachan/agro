import { parseCsv, parseWorkbookBuffer, rowsFromObjects } from "./parse-tabular";
import { parseGestionWorkbook } from "./detect-gestion-sheet";
import { extractPdfText, looksLikeScannedPdf } from "./parse-pdf-text";
import { parseOcrText } from "./parse-ocr-text";
import { ocrConfig, runOcr } from "./ocr/provider";
import { MAX_IMPORT_BYTES, MAX_IMPORT_ROWS, type ParseResult, reconcile } from "./types";

const EXCEL = /\.(xlsx|xlsm|xls)$/i;
const CSV = /\.(csv|txt)$/i;
const PDF = /\.pdf$/i;
const IMAGE = /\.(png|jpe?g|webp|tif{1,2})$/i;

export async function parseImportBuffer(opts: {
  buffer: Buffer;
  fileName: string;
  mime?: string;
}): Promise<ParseResult> {
  const fileName = opts.fileName || "archivo";
  const mime = opts.mime || "";
  const ocr = ocrConfig();
  const ocrInfo = { configured: ocr.configured, provider: ocr.provider, message: ocr.message };
  if (opts.buffer.byteLength > MAX_IMPORT_BYTES) {
    return empty(fileName, "excel", ocrInfo, [`El archivo supera el máximo de ${MAX_IMPORT_BYTES / (1024 * 1024)} MB.`]);
  }

  if (EXCEL.test(fileName) || mime.includes("spreadsheet") || mime.includes("excel")) {
    const specialised = await parseGestionWorkbook(opts.buffer);
    if (specialised.detected) {
      const rows = specialised.rows.slice(0, MAX_IMPORT_ROWS);
      const warnings = [...specialised.warnings];
      if (specialised.rows.length > MAX_IMPORT_ROWS) warnings.push(`Solo se cargaron los primeros ${MAX_IMPORT_ROWS} movimientos.`);
      return {
        rows,
        mapping: {},
        headers: [],
        fileName,
        source: "gestion-sheet",
        ocr: ocrInfo,
        warnings,
        reconciliation: reconcile(rows, specialised.reconciliation.sheetDebe),
      };
    }
    const tabular = await parseWorkbookBuffer(opts.buffer, fileName);
    return fromTabular(fileName, "excel", ocrInfo, tabular);
  }

  if (CSV.test(fileName) || mime === "text/csv" || mime === "text/plain") {
    const tabular = parseCsv(opts.buffer.toString("utf8"));
    return fromTabular(fileName, "csv", ocrInfo, tabular);
  }

  if (PDF.test(fileName) || mime === "application/pdf") {
    const text = extractPdfText(opts.buffer);
    if (!looksLikeScannedPdf(text)) {
      const parsed = parseOcrText(text);
      const rows = parsed.rows.slice(0, MAX_IMPORT_ROWS);
      return {
        rows,
        mapping: {},
        headers: [],
        fileName,
        source: "pdf-text",
        ocr: ocrInfo,
        textPreview: text.slice(0, 2000),
        warnings: parsed.warnings,
        reconciliation: reconcile(rows, null),
      };
    }
    if (!ocr.configured) {
      return empty(fileName, "ocr", ocrInfo, [
        ocr.message || "OCR no configurado",
        "Este PDF parece escaneado y no tiene texto seleccionable. Configurá Document AI o cargá las filas a mano.",
      ]);
    }
    const ocrRes = await runOcr({ buffer: opts.buffer, mime: "application/pdf", fileName });
    return fromOcr(fileName, ocrRes);
  }

  if (IMAGE.test(fileName) || mime.startsWith("image/")) {
    if (!ocr.configured) {
      return empty(fileName, "ocr", ocrInfo, [
        ocr.message || "OCR no configurado",
        "Para leer fotos de facturas hay que conectar Google Document AI o Vision API. Mientras tanto, cargá las filas a mano o subí un Excel/CSV.",
      ]);
    }
    const ocrRes = await runOcr({ buffer: opts.buffer, mime: mime || "image/jpeg", fileName });
    return fromOcr(fileName, ocrRes);
  }

  return empty(fileName, "manual", ocrInfo, ["Formato no reconocido. Subí un Excel, CSV, PDF o una foto PNG/JPG."]);
}

function fromTabular(
  fileName: string,
  source: ParseResult["source"],
  ocr: ParseResult["ocr"],
  tabular: ReturnType<typeof rowsFromObjects>,
): ParseResult {
  return {
    rows: tabular.rows,
    mapping: tabular.mapping,
    headers: tabular.headers,
    fileName,
    source,
    ocr,
    warnings: tabular.warnings,
    reconciliation: reconcile(tabular.rows, null),
  };
}

function fromOcr(fileName: string, ocrRes: { configured: boolean; provider: ParseResult["ocr"]["provider"]; text: string; message?: string }): ParseResult {
  const ocr = { configured: ocrRes.configured, provider: ocrRes.provider, message: ocrRes.message };
  if (!ocrRes.text) {
    return empty(fileName, "ocr", ocr, [ocrRes.message || "El OCR no devolvió texto. Cargá las filas a mano."]);
  }
  const parsed = parseOcrText(ocrRes.text);
  const rows = parsed.rows.slice(0, MAX_IMPORT_ROWS);
  return {
    rows,
    mapping: {},
    headers: [],
    fileName,
    source: "ocr",
    ocr,
    textPreview: ocrRes.text.slice(0, 2000),
    warnings: [...(ocrRes.message ? [ocrRes.message] : []), ...parsed.warnings],
    reconciliation: reconcile(rows, null),
  };
}

function empty(fileName: string, source: ParseResult["source"], ocr: ParseResult["ocr"], warnings: string[]): ParseResult {
  return { rows: [], mapping: {}, headers: [], fileName, source, ocr, warnings, reconciliation: reconcile([], null) };
}

export { reconcile } from "./types";
export { containsProveedorLeak, parseGestionWorkbook, parseGestionGrid } from "./detect-gestion-sheet";
export { ocrConfig } from "./ocr/provider";
