import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { isValidCuit } from "@/lib/crm/documents";
import {
  buildPartiesCsv,
  buildTemplateCsv,
  classifyParties,
  decodeText,
  detectDelimiter,
  guessPartyMapping,
  parseCsvParties,
  parseCsvTable,
  parsePartiesFile,
  parseTaxCondition,
  splitCodeFromNotes,
  type ExistingParty,
} from "./parties-csv";

const enc = (s: string) => new TextEncoder().encode(s);
const existing: ExistingParty[] = [
  { name: "GOMEZ JORGE GONZALO", tax_id: "20-33491583-3", kind: "customer" },
  { name: "SIN CUIT SA", tax_id: null, kind: "supplier" },
];

describe("CSV parsing", () => {
  it("detects comma, semicolon and tab", () => {
    expect(detectDelimiter("Nombre,Código,CUIT")).toBe(",");
    expect(detectDelimiter("Nombre;Código;CUIT")).toBe(";");
    expect(detectDelimiter("Nombre\tCódigo\tCUIT")).toBe("\t");
  });

  it("handles quotes, escaped quotes, delimiters and newlines inside quotes, BOM and CRLF", () => {
    const csv = '\uFEFFNombre;Notas\r\n"PEREZ; JUAN";"dijo ""hola""\notra línea"\r\n\r\nACME;\r\n';
    expect(parseCsvTable(csv)).toEqual([
      ["Nombre", "Notas"],
      ["PEREZ; JUAN", 'dijo "hola"\notra línea'],
      [""],
      ["ACME", ""],
    ]);
  });

  it("skips sep= line and empty lines, keeps file line numbers", () => {
    const t = parseCsvParties(enc("sep=;\nNombre;CUIT\n\nA;20123456786\n"));
    expect(t.headers).toEqual(["Nombre", "CUIT"]);
    expect(t.rows).toEqual([{ line: 4, cells: ["A", "20123456786"] }]);
  });

  it("decodes Windows-1252 when not valid UTF-8", () => {
    const latin = new Uint8Array([0x43, 0xd3, 0x44, 0x49, 0x47, 0x4f]); // CÓDIGO in cp1252
    expect(decodeText(latin)).toBe("CÓDIGO");
    expect(decodeText(enc("CÓDIGO"))).toBe("CÓDIGO");
  });

  it("reads xlsx with numeric CUITs", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Proveedores");
    ws.addRow(["Nombre", "Código", "Nro. Ident. trib."]);
    ws.addRow(["ACME SA", "ACM", 30708596864]);
    const buf = new Uint8Array(await wb.xlsx.writeBuffer());
    const t = await parsePartiesFile(buf, "proveedores.xlsx");
    expect(t.headers).toEqual(["Nombre", "Código", "Nro. Ident. trib."]);
    expect(t.rows[0].cells).toEqual(["ACME SA", "ACM", "30708596864"]);
  });
});

describe("header mapping", () => {
  it("maps flexible header names", () => {
    expect(guessPartyMapping(["Razón social", "Codigo", "Nro. Ident. trib."])).toEqual({ name: "Razón social", code: "Codigo", cuit: "Nro. Ident. trib." });
    expect(guessPartyMapping(["NOMBRE", "CUIT/CUIL", "Condición IVA", "E-mail", "Teléfono", "Domicilio", "Localidad", "Provincia", "Observaciones"])).toEqual({
      name: "NOMBRE",
      cuit: "CUIT/CUIL",
      taxCondition: "Condición IVA",
      email: "E-mail",
      phone: "Teléfono",
      address: "Domicilio",
      city: "Localidad",
      province: "Provincia",
      notes: "Observaciones",
    });
  });

  it("maps tax conditions", () => {
    expect(parseTaxCondition("Responsable Inscripto")).toBe("RI");
    expect(parseTaxCondition("Monotributista")).toBe("MONO");
    expect(parseTaxCondition("Exento")).toBe("EX");
    expect(parseTaxCondition("Consumidor Final")).toBe("CF");
    expect(parseTaxCondition("otra")).toBeNull();
  });
});

describe("classification", () => {
  const csv = [
    "Nombre;Código;Nro. Ident. trib.;Condición IVA;Notas",
    "ABRA DE SOL SRL;ABRA;30-70859686-4;;",
    "GOMEZ JORGE GONZALO;GONZALO;20334915833;;",
    "MAL DIGITO;X;30-70859686-5;;",
    "CORTO;Y;1234;;",
    "SIN CUIT;Z;;;",
    "ABRA REPETIDO;ABRA2;30708596864;;",
    ";W;30718461541;;",
    "MONO SA;M;33716360429;Monotributo;cliente viejo",
  ].join("\n");

  it("validates check digit and classifies new, invalid, duplicates", () => {
    expect(isValidCuit("30-70859686-4")).toBe(true);
    const p = classifyParties(parseCsvParties(enc(csv)), existing);
    expect(p.error).toBeUndefined();
    expect(p.counts).toEqual({ total: 8, new: 2, invalidCuit: 3, dupExisting: 1, dupFile: 1, noName: 1 });
    const byLine = Object.fromEntries(p.rows.map((r) => [r.line, r]));
    expect(byLine[2]).toMatchObject({ status: "new", cuit: "30-70859686-4", taxCondition: "RI", notes: "Código: ABRA" });
    expect(byLine[3].status).toBe("dup_existing");
    expect(byLine[4]).toMatchObject({ status: "invalid_cuit", reason: "Dígito verificador incorrecto" });
    expect(byLine[6]).toMatchObject({ status: "invalid_cuit", reason: "Sin CUIT" });
    expect(byLine[7]).toMatchObject({ status: "dup_file", reason: "Repetido en el archivo (fila 2)" });
    expect(byLine[8].status).toBe("no_name");
    expect(byLine[9]).toMatchObject({ status: "new", taxCondition: "MONO", notes: "Código: M\ncliente viejo" });
  });

  it("errors when name or CUIT column is missing", () => {
    expect(classifyParties(parseCsvParties(enc("Nombre;Código\nA;1")), []).error).toMatch(/CUIT/);
    expect(classifyParties(parseCsvParties(enc("CUIT\n20123456786")), []).error).toMatch(/nombre/);
  });

  it("treats existing CUITs stored without dashes as duplicates", () => {
    const p = classifyParties(parseCsvParties(enc("Nombre,CUIT\nX,30708596864")), [{ name: "ABRA", tax_id: "30708596864", kind: "supplier" }]);
    expect(p.counts.dupExisting).toBe(1);
  });
});

describe("export", () => {
  it("writes BOM, semicolons, extracts Código from notes and escapes", () => {
    const csv = buildPartiesCsv([
      { name: 'PEREZ; "JUAN"', tax_id: "20-33491583-3", tax_condition: "RI", email: null, phone: null, address: null, city: "Rosario", province: null, notes: "Código: GONZALO\nnota" },
      { name: "=SUM(A1)", tax_id: null, tax_condition: null, email: null, phone: null, address: null, city: null, province: null, notes: null },
    ]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const lines = csv.slice(1).split("\r\n");
    expect(lines[0]).toBe("Nombre;Código;CUIT;Condición IVA;Email;Teléfono;Dirección;Localidad;Provincia;Notas");
    expect(lines[1]).toBe('"PEREZ; ""JUAN""";GONZALO;20-33491583-3;Responsable Inscripto;;;;Rosario;;nota');
    expect(lines[2]).toBe("'=SUM(A1);;;;;;;;;");
  });

  it("round-trips export -> import", () => {
    const csv = buildPartiesCsv([{ name: "ACME", tax_id: "30-70859686-4", tax_condition: "RI", email: "a@b.c", phone: null, address: null, city: null, province: null, notes: "Código: ACM" }]);
    const p = classifyParties(parseCsvParties(enc(csv)), []);
    expect(p.rows[0]).toMatchObject({ status: "new", name: "ACME", code: "ACM", cuit: "30-70859686-4", email: "a@b.c", notes: "Código: ACM" });
  });

  it("template has the headers and a valid example CUIT", () => {
    const t = buildTemplateCsv("supplier");
    const p = classifyParties(parseCsvParties(enc(t)), []);
    expect(p.error).toBeUndefined();
    expect(p.counts.new).toBe(1);
    expect(splitCodeFromNotes("Código: ACM\notra")).toEqual({ code: "ACM", notes: "otra" });
  });
});
