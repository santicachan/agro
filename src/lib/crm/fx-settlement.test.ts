import { describe, expect, it } from "vitest";
import { FX_DIFF_ACCOUNT, fxDifference, fxDifferenceNote, fxSettlement, splitByVat, usdCancelled } from "./fx-settlement";

const bases = [{ rate: 21, base: 1_000_000 }, { rate: 10.5, base: 500_000 }];
const total = 1_000_000 * 1.21 + 500_000 * 1.105; // 1.762.500

describe("diferencia de cambio + IVA (lógica JC)", () => {
  it("ejemplo numérico: USD 1.210 con IVA, TC 1.000 → 1.100", () => {
    // Factura USD 1.210 (neto 1.000 + IVA 21 %) a TC 1.000. Cobro a TC 1.100.
    const b = fxDifference({ side: "venta", originRate: 1000, destRate: 1100, usdGross: 1210 })!;
    expect(b.rateDiff).toBe(100); // 1. Diferencia cotización
    expect(b.usdNet).toBe(1000); // USD a cancelar neto
    expect(b.net).toBe(100_000); // 2. Neto
    expect(b.vat).toBe(21_000); // 3. IVA 21 %
    expect(b.total).toBe(121_000); // 4. Total → DEUDORES DIF.CAMBIO
    expect(b.pesified).toBe(1_121_000); // 5. 1.000 × 1.100 + 21.000
    expect(b.cashArs).toBe(1_331_000);
    expect(fxDifferenceNote("venta", b)).toMatchObject({ type: "nota_debito_venta", net: 100_000, vat: 21_000, total: 121_000 });
    expect(FX_DIFF_ACCOUNT).toBe("DEUDORES DIF.CAMBIO");
  });

  it("cobro parcial: solo los USD que cancela ese cobro", () => {
    const b = fxDifference({ side: "venta", originRate: 1000, destRate: 1100, usdGross: 605 })!;
    expect(b.usdNet).toBe(500);
    expect(b.net).toBe(50_000);
    expect(b.vat).toBe(10_500);
    expect(b.total).toBe(60_500);
  });

  it("NC cuando baja el dólar (a favor del cliente)", () => {
    const b = fxDifference({ side: "venta", originRate: 1500, destRate: 1450, usdGross: 1210 })!;
    expect(b.rateDiff).toBe(-50);
    expect(b.net).toBe(-50_000);
    expect(b.vat).toBe(-10_500);
    expect(b.total).toBe(-60_500);
    expect(fxDifferenceNote("venta", b)).toMatchObject({ type: "nota_credito_venta", total: 60_500 });
  });

  it("compras: se espeja (sube → ND de compra, baja → NC de compra)", () => {
    const up = fxDifference({ side: "compra", originRate: 1500, destRate: 1550, usdGross: 1210 })!;
    expect(fxDifferenceNote("compra", up)?.type).toBe("nota_debito_compra");
    const down = fxDifference({ side: "compra", originRate: 1500, destRate: 1450, usdGross: 1210 })!;
    expect(fxDifferenceNote("compra", down)?.type).toBe("nota_credito_compra");
  });

  it("alícuota de IVA configurable", () => {
    const b = fxDifference({ side: "venta", originRate: 1000, destRate: 1100, usdGross: 1210, vatRate: 10.5 })!;
    expect(b.usdNet).toBeCloseTo(1095.0226, 4);
    expect(b.vat).toBeCloseTo(b.net * 0.105, 1);
    expect(b.total).toBe(121_000);
  });

  it("sin diferencia no hay nota", () => {
    const b = fxDifference({ side: "venta", originRate: 1000, destRate: 1000, usdGross: 1210 })!;
    expect(fxDifferenceNote("venta", b)).toBeNull();
  });
});

describe("vista previa de liquidación", () => {
  it("ND when the peso weakened", () => {
    const s = fxSettlement({ side: "venta", totalArs: total, pendingArs: total, invoiceRate: 1500, usdPaid: 0, paymentRate: 1550, vatBases: bases })!;
    expect(s.usdValue).toBe(1175);
    expect(s.arsToSettle).toBe(1_821_250);
    expect(s.difference).toBe(58_750);
    expect(s.note).toMatchObject({ type: "nota_debito_venta", total: 58_750, net: 48_553.72, vat: 10_196.28 });
  });

  it("NC when the peso got stronger, after a partial payment", () => {
    const usdPaid = usdCancelled([{ amount: 800_000, paymentRate: 1600 }], 1500);
    expect(usdPaid).toBe(500);
    const s = fxSettlement({ side: "compra", totalArs: total, pendingArs: total - 800_000, invoiceRate: 1500, usdPaid, paymentRate: 1450, vatBases: bases })!;
    expect(s.usdPending).toBe(675);
    expect(s.arsToSettle).toBe(978_750);
    expect(s.difference).toBe(-33_750);
    expect(s.note?.type).toBe("nota_credito_compra");
  });

  it("no note without difference", () => {
    const s = fxSettlement({ side: "venta", totalArs: 121_000, pendingArs: 121_000, invoiceRate: 1000, usdPaid: 0, paymentRate: 1000, vatBases: [{ rate: 21, base: 100_000 }] })!;
    expect(s.note).toBeNull();
  });

  it("splits by VAT keeping the exact total", () => {
    const lines = splitByVat(100, bases);
    expect(lines.reduce((s, l) => s + l.net + l.vat, 0)).toBeCloseTo(100, 2);
  });
});
