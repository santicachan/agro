import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { clearCuitCache } from "./cache";
import { mapConsultaCuit } from "./consultacuit";
import { mapCuitalizer } from "./cuitalizer";
import { CUIT_LOOKUP_UNAVAILABLE } from "./errors";
import { mapIndicadores } from "./indicadores";
import { lookupCuit } from "./lookup";
import { redactCuitLookup } from "./redact";

const FIX_DIR = fileURLToPath(new URL("./fixtures", import.meta.url));
const FIX = (name: string) =>
  JSON.parse(readFileSync(join(FIX_DIR, name), "utf8")) as Record<string, unknown>;

const PHYSICAL = "20123456786";
const COMPANY = "30546689979";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("CUIT mappers (recorded fixtures)", () => {
  it("maps Cuitalizer consultar (razón social, forma, provincia, localidad, actividad)", () => {
    const person = mapCuitalizer("30712345671", FIX("cuitalizer-ok.json").data as Record<string, unknown>);
    expect(person.name).toBe("LOGISTICA EJEMPLO SRL");
    expect(person.legalForm).toBe("SOC. RESPONSABILIDAD LIMITADA");
    expect(person.province).toBe("CORDOBA");
    expect(person.city).toBe("CORDOBA");
    expect(person.activity).toMatch(/TRANSPORTE AUTOMOTOR/);
    expect(person.address).toBe("AV. COLON 1500");
    expect(person.source).toBe("cuitalizer");
  });

  it("maps Indicadores empresa ficha", () => {
    const person = mapIndicadores("30712345671", FIX("indicadores-empresa-ok.json"));
    expect(person.name).toBe("LOGISTICA EJEMPLO SRL");
    expect(person.legalForm).toBe("SOCIEDAD DE RESPONSABILIDAD LIMITADA");
    expect(person.province).toBe("CORDOBA");
    expect(person.city).toBe("CORDOBA");
    expect(person.activity).toMatch(/TRANSPORTE AUTOMOTOR/);
    expect(person.address).toBe("AV. COLON 1500");
  });

  it("maps the real Indicadores persona shape (string domicilio + actividad, condicion)", () => {
    const person = mapIndicadores(PHYSICAL, FIX("indicadores-persona-real.json"));
    expect(person.name).toBe("Juan Perez");
    expect(person.legalForm).toBe("Persona física");
    expect(person.province).toBe("SANTA FE");
    expect(person.city).toBe("ROSARIO NORTE");
    expect(person.address).toBe("CALLE FALSA 123 Piso:4 Dpto:6");
    expect(person.activity).toMatch(/FERTILIZANTES/);
    expect(person.taxCondition).toBe("RI");
  });

  it("maps Indicadores persona ficha and forces Persona física on 20- CUITs", () => {
    const person = mapIndicadores(PHYSICAL, FIX("indicadores-persona-ok.json"));
    expect(person.name).toBe("JUAN PEREZ");
    expect(person.legalForm).toBe("Persona física");
    expect(person.province).toBe("SANTA FE");
    expect(person.city).toBe("ROSARIO");
    expect(person.activity).toBe("Cultivo de soja");
    expect(person.taxCondition).toBe("RI");
  });

  it("maps a Cuitalizer persona-física response (redacted real shape: formaJuridica null, two domicilios)", () => {
    const person = mapCuitalizer(PHYSICAL, FIX("cuitalizer-persona-ok.json").data as Record<string, unknown>);
    expect(person.name).toBe("JUAN PEREZ");
    expect(person.legalForm).toBe("Persona física");
    expect(person.province).toBe("PROVINCIA");
    expect(person.city).toBe("CIUDAD EJEMPLO");
    expect(person.activity).toBe("CULTIVO DE SOJA");
    expect(person.address).toBe("CALLE FALSA 123");
    expect(person.source).toBe("cuitalizer");
  });

  it("maps ConsultaCUIT name and tipo, without provincia/localidad/actividad", () => {
    const person = mapConsultaCuit(PHYSICAL, FIX("consultacuit-ok.json"));
    expect(person.name).toBe("JUAN PEREZ");
    expect(person.legalForm).toBe("Persona física");
    expect(person.province).toBeNull();
    expect(person.city).toBeNull();
    expect(person.activity).toBeNull();
    expect(person.taxCondition).toBe("RI");
    expect(person.source).toBe("consultacuit");
  });

  it("maps ConsultaCUIT company tipo as Persona jurídica when no forma social is given", () => {
    const person = mapConsultaCuit(COMPANY, FIX("consultacuit-ypf.json"));
    expect(person.name).toBe("YPF SOCIEDAD ANONIMA");
    expect(person.legalForm).toBe("Persona jurídica");
  });
});

describe("lookupCuit waterfall", () => {
  beforeEach(() => {
    clearCuitCache();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    delete process.env.CUITALIZER_API_KEY;
    delete process.env.INDICADORES_API_KEY;
    delete process.env.CUIT_PROVIDER;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    delete process.env.CUITALIZER_API_KEY;
    delete process.env.INDICADORES_API_KEY;
    delete process.env.CUIT_PROVIDER;
    clearCuitCache();
  });

  it("rejects an invalid check digit without calling the network", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await lookupCuit("20-12345678-7");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/dígito verificador/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uses ConsultaCUIT as last fallback when no API keys are set", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        expect(url).toContain("consultacuit.fluxorhub.com");
        return jsonResponse(FIX("consultacuit-ok.json"));
      }),
    );
    const res = await lookupCuit("20-12345678-6");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.person.name).toBe("JUAN PEREZ");
      expect(res.person.legalForm).toBe("Persona física");
      expect(res.person.source).toBe("consultacuit");
    }
  });

  it("prefers Indicadores.ar and does not call later sources when it fills every field + IVA", async () => {
    process.env.CUITALIZER_API_KEY = "ctlz_test";
    process.env.INDICADORES_API_KEY = "ind_test";
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("indicadores.ar")) {
        expect((init?.headers as Record<string, string>)["api-key"]).toBe("ind_test");
        return jsonResponse(FIX("indicadores-persona-real.json"));
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const res = await lookupCuit(PHYSICAL);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.person.source).toBe("indicadores");
      expect(res.person.taxCondition).toBe("RI");
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to Cuitalizer when Indicadores fails, and to it alone when the key is missing", async () => {
    process.env.CUITALIZER_API_KEY = "ctlz_test";
    process.env.INDICADORES_API_KEY = "ind_test";
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("indicadores.ar")) return jsonResponse(FIX("indicadores-no-credits.json"), 402);
      if (url.includes("cuitalizer.com.ar")) return jsonResponse(FIX("cuitalizer-ok.json"));
      if (url.includes("consultacuit.fluxorhub.com")) return jsonResponse(FIX("consultacuit-ypf.json"));
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const res = await lookupCuit(COMPANY);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.person.name).toBe("LOGISTICA EJEMPLO SRL");
      expect(res.person.source.startsWith("cuitalizer")).toBe(true);
    }
    expect(fetchMock.mock.calls[0][0]).toContain("indicadores.ar");
  });

  it("falls back when Cuitalizer has no credits and never surfaces the upstream 402 text", async () => {
    process.env.CUITALIZER_API_KEY = "ctlz_test";
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("cuitalizer.com.ar")) return jsonResponse(FIX("cuitalizer-no-credits.json"), 402);
      if (url.includes("consultacuit.fluxorhub.com")) return jsonResponse(FIX("consultacuit-ok.json"));
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const res = await lookupCuit(PHYSICAL);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.person.source).toBe("consultacuit");
      expect(res.person.name).toBe("JUAN PEREZ");
    }
    const blob = JSON.stringify(res);
    expect(blob).not.toMatch(/créditos|402|Sistema desactualizado|fuera de soporte/i);
  });

  it("merges a partial primary with a later source", async () => {
    process.env.CUITALIZER_API_KEY = "ctlz_test";
    const partial = {
      success: true,
      data: { cuit: PHYSICAL, razonSocial: "JUAN PEREZ", tipoPersona: "FISICA" },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("cuitalizer.com.ar")) return jsonResponse(partial);
        if (url.includes("consultacuit.fluxorhub.com")) return jsonResponse(FIX("consultacuit-ok.json"));
        throw new Error(`unexpected fetch ${url}`);
      }),
    );
    const res = await lookupCuit(PHYSICAL);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.person.name).toBe("JUAN PEREZ");
      expect(res.person.legalForm).toBe("Persona física");
      expect(res.person.taxCondition).toBe("RI");
      expect(res.person.source).toBe("cuitalizer+consultacuit");
    }
  });

  it("returns the exact Spanish message when every source fails, without upstream text", async () => {
    process.env.CUITALIZER_API_KEY = "ctlz_test";
    process.env.INDICADORES_API_KEY = "ind_test";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("cuitalizer.com.ar")) return jsonResponse(FIX("cuitalizer-unauth.json"), 401);
        if (url.includes("indicadores.ar")) return jsonResponse(FIX("indicadores-no-credits.json"), 402);
        if (url.includes("consultacuit.fluxorhub.com")) return jsonResponse({ encontrado: false }, 404);
        if (url.includes("tangofactura")) return jsonResponse(FIX("tangofactura-deprecated.json"));
        return jsonResponse({ errorMessage: "Sistema desactualizado o fuera de soporte" }, 500);
      }),
    );
    const res = await lookupCuit(PHYSICAL);
    expect(res).toEqual({ ok: false, error: CUIT_LOOKUP_UNAVAILABLE });
    expect(JSON.stringify(res)).not.toMatch(/Sistema desactualizado|fuera de soporte|creditos_insuficientes|No autorizado/i);
  });

  it("redacts the name from a successful lookup for preview probes", () => {
    const redacted = redactCuitLookup({
      ok: true,
      person: {
        cuit: "20-12345678-6",
        name: "JUAN PEREZ",
        legalForm: "Persona física",
        province: "SANTA FE",
        city: "ROSARIO",
        address: "CALLE FALSA 123",
        activity: "Cultivo de soja",
        taxCondition: "RI",
        adminEmail: null,
        adminPhone: null,
        purchasesEmail: null,
        purchasesPhone: null,
        source: "indicadores",
      },
    });
    expect(JSON.stringify(redacted)).not.toMatch(/JUAN PEREZ|CALLE FALSA/);
    expect(redacted.ok).toBe(true);
    if (redacted.ok) {
      expect(redacted.filled.name).toBe(true);
      expect(redacted.filled.activity).toBe(true);
      expect(redacted.legalForm).toBe("Persona física");
    }
  });
});
