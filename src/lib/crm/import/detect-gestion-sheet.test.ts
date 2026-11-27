import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { containsProveedorLeak, parseGestionWorkbook } from "./detect-gestion-sheet";
import { isOmittedHeader } from "./columns";

async function buildSheet(customize?: (ws: ExcelJS.Worksheet) => void) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Cuenta");
  ws.getCell("A1").value = "Cuenta corriente Gestión — Cliente Demo";
  // Products (left) and payments (right), with PROVEEDOR in the middle — must be ignored.
  const headers = ["CANTIDAD", "PRODUCTO", "PRECIO", "TOTAL", "FECHA", "PROVEEDOR", "ENTREGAS", "", "FECHA", "MONTO", "TC", "USD", "BENEFICIARIO"];
  headers.forEach((h, i) => {
    ws.getCell(2, i + 1).value = h;
  });
  // Two product lines on the same date → one factura with two lines.
  const row3 = [10, "Glifosato 20 L", 15000, 150000, new Date(2026, 0, 5), "Agro Insumos SA", "Campo Norte", "", new Date(2026, 0, 20), 80000, 1200, 66.67, "E-cheq Banco Nación"];
  const row4 = [5, "Semilla soja", 20000, 100000, new Date(2026, 0, 5), "Agro Insumos SA", "", "", new Date(2026, 1, 1), 50000, "", "", "Transferencia"];
  row3.forEach((v, i) => {
    ws.getCell(3, i + 1).value = v;
  });
  row4.forEach((v, i) => {
    ws.getCell(4, i + 1).value = v;
  });
  ws.getCell(5, 1).value = "TOTAL";
  ws.getCell(5, 4).value = 250000;
  ws.getCell(5, 9).value = "TOTAL";
  ws.getCell(5, 10).value = 130000;
  ws.getCell(6, 1).value = "DEBE";
  ws.getCell(6, 2).value = 120000;
  customize?.(ws);
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  return buf;
}

describe("detecteur de planilla Gestión típica", () => {
  it("reconoce productos y pagos lado a lado, agrupa por fecha y lee el DEBE", async () => {
    const parsed = await parseGestionWorkbook(await buildSheet());
    expect(parsed.detected).toBe(true);
    expect(parsed.productsHeaderRow).toBe(1);
    expect(parsed.paymentsHeaderRow).toBe(1);
    const sales = parsed.rows.filter((r) => r.type === "factura_venta");
    const payments = parsed.rows.filter((r) => r.type === "recibo");
    expect(sales).toHaveLength(1);
    expect(sales[0].issueDate).toBe("2026-01-05");
    expect(sales[0].amount).toBe(250000);
    expect(sales[0].lines).toHaveLength(2);
    expect(sales[0].lines?.map((l) => l.description)).toEqual(["Glifosato 20 L", "Semilla soja"]);
    expect(sales[0].lines?.[0].quantity).toBe(10);
    expect(sales[0].lines?.[0].unitPrice).toBe(15000);
    expect(sales[0].lines?.[0].notes).toBe("Campo Norte");
    expect(payments).toHaveLength(2);
    expect(payments[0].amount).toBe(80000);
    expect(payments[0].fxRate).toBe(1200);
    expect(payments[0].usdAmount).toBe(66.67);
    expect(payments[0].beneficiary).toMatch(/E-cheq/i);
    expect(payments[1].amount).toBe(50000);
    expect(parsed.reconciliation.sheetDebe).toBe(120000);
    expect(parsed.reconciliation.computedBalance).toBe(120000);
    expect(parsed.reconciliation.mismatch).toBe(false);
  });

  it("nunca guarda ni expone la columna PROVEEDOR", async () => {
    expect(isOmittedHeader("Proveedor")).toBe(true);
    expect(isOmittedHeader("PROVEEDORES")).toBe(true);
    const parsed = await parseGestionWorkbook(await buildSheet());
    expect(containsProveedorLeak(parsed.rows)).toBe(false);
    const blob = JSON.stringify(parsed.rows);
    expect(blob).not.toMatch(/Agro Insumos SA/);
    expect(blob.toLowerCase()).not.toMatch(/"proveedor"/);
  });

  it("avisa si el DEBE de la planilla no cierra con el saldo calculado", async () => {
    const parsed = await parseGestionWorkbook(
      await buildSheet((ws) => {
        ws.getCell(6, 2).value = 999999;
      }),
    );
    expect(parsed.reconciliation.mismatch).toBe(true);
    expect(parsed.warnings.some((w) => /no coincide/i.test(w))).toBe(true);
  });

  it("salta filas de total y no las convierte en facturas", async () => {
    const parsed = await parseGestionWorkbook(await buildSheet());
    expect(parsed.rows.some((r) => /total/i.test(r.description))).toBe(false);
  });
});
