import { describe, expect, it } from "vitest";
import { guessInvoiceFields } from "./attachments";

describe("guessInvoiceFields", () => {
  it("reads CUIT, number, date and total from OCR text", () => {
    const g = guessInvoiceFields("FACTURA A\nPunto de Venta: 0003 Comp. Nro: 0003-00001234\nFecha de Emisión: 02/12/2026\nCUIT: 30-71234567-9\nImporte Total: $ 121.000,50");
    expect(g).toEqual({ cuit: "30-71234567-9", issuerInvoiceNumber: "00003-00001234", issueDate: "2026-12-02", total: 121000.5 });
  });
});
