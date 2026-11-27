import { describe, expect, it } from "vitest";
import { isValidCuit } from "@/lib/crm/documents";
import { emptyPerson, inferLegalForm, inferTaxCondition, mergePersons, pickString, sourceLabel } from "./map";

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
    expect(
      inferTaxCondition(
        {
          situacion_fiscal: { iva: "Responsable Inscripto", monotributo: "No adherido" },
          codigos_crudos: { iva: "AC", monotributo: "NI", actividad_monotributo: "00" },
        },
        [],
      ),
    ).toBe("RI");
    expect(inferTaxCondition({ situacion_fiscal: { monotributo: "Categoría C", iva: "No inscripto" } }, [])).toBe("MONO");
  });
  it("forces Persona física for prefixes 20/23/24/27", () => {
    expect(inferLegalForm("20339615897", "JURIDICA")).toBe("Persona física");
    expect(inferLegalForm("23339615890", null)).toBe("Persona física");
    expect(inferLegalForm("27-11111111-8", "Monotributista")).toBe("Persona física");
    expect(inferLegalForm("30546689979", "Persona Jurídica")).toBe("Persona jurídica");
    expect(inferLegalForm("30546689979", "SOC. RESPONSABILIDAD LIMITADA")).toBe("SOC. RESPONSABILIDAD LIMITADA");
  });
  it("merges partial results and labels sources", () => {
    const a = emptyPerson("20123456786", "cuitalizer");
    a.name = "JUAN PEREZ";
    const b = emptyPerson("20123456786", "consultacuit");
    b.taxCondition = "RI";
    const m = mergePersons(a, b);
    expect(m.name).toBe("JUAN PEREZ");
    expect(m.legalForm).toBe("Persona física");
    expect(m.taxCondition).toBe("RI");
    expect(m.source).toBe("cuitalizer+consultacuit");
    expect(sourceLabel(m.source)).toContain("Cuitalizer");
    expect(sourceLabel(m.source)).toContain("ConsultaCUIT");
  });
});
