/**
 * Supplier invoice number as printed ("A 0003-00001234", "3-1234", "00031234"…).
 * Returns punto de venta + número for the IVA books, or null when it can't be split.
 */
export function parseIssuerInvoiceNumber(raw: string | null | undefined): { pointOfSale: number; number: number } | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  const m = s.match(/(\d{1,5})\s*[-/ ]\s*(\d{1,8})\s*$/);
  if (m) {
    const pointOfSale = Number(m[1]);
    const number = Number(m[2]);
    if (pointOfSale >= 1 && pointOfSale <= 99999 && number >= 1) return { pointOfSale, number };
  }
  const digits = s.replace(/\D/g, "");
  // 13 digits = PV (5) + número (8) without separator.
  if (digits.length === 13) {
    const pointOfSale = Number(digits.slice(0, 5));
    const number = Number(digits.slice(5));
    if (pointOfSale >= 1 && number >= 1) return { pointOfSale, number };
  }
  return null;
}
