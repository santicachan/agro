import { describe, expect, it } from "vitest";
import { ARCA_FILES, buildArcaFile, buyerDoc, cbteCode } from "./arca-txt";
import type { BookDocument } from "./books";

const doc = (o: Partial<BookDocument>): BookDocument => ({
  id: "d1",
  type: "factura_venta",
  letter: "A",
  point_of_sale: 3,
  number: 125,
  issue_date: "2026-11-05",
  currency: "ARS",
  fx_rate: 1,
  net: 1000,
  vat: 210,
  other_taxes: 0,
  total: 1210,
  status: "authorized",
  cae: null,
  cae_due: null,
  concept: null,
  meta: null,
  notes: null,
  source_document_id: null,
  party: { name: "Agrícola Núñez SA", tax_id: "30-71234567-8", tax_condition: "RI" },
  lines: [{ vat_rate: 21, net: 1000, vat: 210 }],
  ...o,
});

const width = (id: string) => ARCA_FILES.find((f) => f.id === id)!.width;
const rows = (s: string) => s.split("\r\n").filter(Boolean);

describe("ARCA Libro IVA Digital", () => {
  it("codes", () => {
    expect(cbteCode("factura_venta", "A")).toBe("001");
    expect(cbteCode("nota_credito_venta", "B")).toBe("008");
    expect(cbteCode("nota_debito_compra", "C")).toBe("012");
    expect(cbteCode("factura_venta", "X")).toBeNull();
    expect(buyerDoc("20-33961589-7")).toEqual({ code: "80", id: "20339615897" });
    expect(buyerDoc("12345678").code).toBe("96");
    expect(buyerDoc(null)).toEqual({ code: "99", id: "0" });
  });

  it("every record has the exact fixed width and CRLF", () => {
    const docs = [
      doc({}),
      doc({ id: "d2", lines: [{ vat_rate: 21, net: 500, vat: 105 }, { vat_rate: 10.5, net: 500, vat: 52.5 }] }),
      doc({ id: "d3", type: "factura_compra", letter: "A" }),
      doc({ id: "d4", type: "factura_compra", letter: "C", total: 900, lines: [{ vat_rate: 0, net: 900, vat: 0 }] }),
    ];
    for (const f of ARCA_FILES) {
      const r = buildArcaFile(f.id, docs);
      expect(r.content.endsWith("\r\n")).toBe(true);
      for (const line of rows(r.content)) expect(line.length, f.id).toBe(width(f.id));
    }
    expect(rows(buildArcaFile("arca-ventas-alicuotas", docs).content)).toHaveLength(3);
    expect(rows(buildArcaFile("arca-compras-alicuotas", docs).content)).toHaveLength(1);
  });

  it("ventas CBTE fields", () => {
    const line = rows(buildArcaFile("arca-ventas-cbte", [doc({})]).content)[0];
    expect(line.slice(0, 8)).toBe("20261105");
    expect(line.slice(8, 11)).toBe("001");
    expect(line.slice(11, 16)).toBe("00003");
    expect(line.slice(16, 36)).toBe("00000000000000000125");
    expect(line.slice(56, 58)).toBe("80");
    expect(line.slice(78, 108)).toBe("Agricola Nunez SA".padEnd(30));
    expect(line.slice(108, 123)).toBe("000000000121000");
    expect(line.slice(228, 231)).toBe("PES");
    expect(line.slice(231, 241)).toBe("0001000000");
    expect(line.slice(241, 242)).toBe("1");
  });

  it("USD rate and skipped letters", () => {
    const line = rows(buildArcaFile("arca-ventas-cbte", [doc({ currency: "USD", fx_rate: 1050.5 })]).content)[0];
    expect(line.slice(228, 241)).toBe("DOL1050500000");
    const r = buildArcaFile("arca-ventas-cbte", [doc({ letter: "X" })]);
    expect(r.count).toBe(0);
    expect(r.skipped).toHaveLength(1);
  });

  it("compras CBTE credit fiscal", () => {
    const line = rows(buildArcaFile("arca-compras-cbte", [doc({ type: "factura_compra" })]).content)[0];
    // crédito fiscal computable sits after moneda(3)+tc(10)+cant(1)+op(1), right after the 8 amounts.
    const start = 8 + 3 + 5 + 20 + 16 + 2 + 20 + 30 + 15 * 8 + 3 + 10 + 1 + 1;
    expect(line.slice(start, start + 15)).toBe("000000000021000");
  });
});
