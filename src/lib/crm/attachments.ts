/** Private bucket for purchase-invoice photos / PDFs. Objects live under "<org_id>/...". */
export const DOCS_BUCKET = "campagrox-docs";
export const ATTACHMENT_MIME = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "application/pdf"];
export const ATTACHMENT_MAX_BYTES = 4 * 1024 * 1024;

export interface InvoiceOcrGuess {
  cuit?: string;
  issuerInvoiceNumber?: string;
  issueDate?: string;
  total?: number;
}

/** Best-effort fields from the OCR text of an Argentine invoice. Everything stays editable. */
export function guessInvoiceFields(text: string): InvoiceOcrGuess {
  const out: InvoiceOcrGuess = {};
  const cuit = text.match(/\b(2[0347]|3[0347])[-\s]?(\d{8})[-\s]?(\d)\b/);
  if (cuit) out.cuit = `${cuit[1]}-${cuit[2]}-${cuit[3]}`;
  const num = text.match(/(?:n[°ºo.]*|comp\.?\s*nro\.?|n[uú]mero)\s*:?\s*(\d{4,5})\s*-\s*(\d{8})/i) ?? text.match(/\b(\d{4,5})-(\d{8})\b/);
  if (num) out.issuerInvoiceNumber = `${num[1].padStart(5, "0")}-${num[2]}`;
  const date = text.match(/fecha(?:\s+de\s+emisi[oó]n)?\s*:?\s*(\d{2})\/(\d{2})\/(\d{4})/i) ?? text.match(/\b(\d{2})\/(\d{2})\/(20\d{2})\b/);
  if (date) out.issueDate = `${date[3]}-${date[2]}-${date[1]}`;
  const total = text.match(/importe\s+total\s*:?\s*\$?\s*([\d.]+,\d{2})/i) ?? text.match(/\btotal\s*:?\s*\$?\s*([\d.]+,\d{2})/i);
  if (total) out.total = Number(total[1].replace(/\./g, "").replace(",", "."));
  return out;
}
