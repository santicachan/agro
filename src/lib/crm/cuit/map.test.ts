import { describe, expect, it } from "vitest";
import { isValidCuit } from "@/lib/crm/documents";
import { inferTaxCondition, pickString } from "./map";

describe("CUIT helpers", () => {
  it("validates the check digit", () => {
    expect(isValidCuit("20-12345678-6")).toBe(true);
    expect(isValidCuit("20123456786")).toBe(true);
    expect(isValidCuit("20-12345678-7")).toBe(false);
    expect(isValidCuit("123")).toBe(false);
  });
  it("picks strings and infers monotributo / RI", () => {
    expect(pickString({ razonSocial: "Campo SRL" }, ["nombre", "razonSocial"])).toBe("Campo SRL");
    expect(inferTaxCondition({ categoria: "IVA Responsable Inscripto" }, [])).toBe("RI");
    expect(inferTaxCondition({}, [{ idImpuesto: 20 }])).toBe("MONO");
  });
});
