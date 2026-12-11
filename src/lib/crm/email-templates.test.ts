import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_FROM_EMAIL, EMAIL_SITE_URL, canonicalLink, guestInviteEmail, guestMovementEmail, resolveFromEmail } from "./email-templates";

vi.mock("server-only", () => ({}));

describe("guest email templates", () => {
  it("invitation names the company, what the guest sees and links to calculagrox", () => {
    const m = guestInviteEmail({
      orgName: "JC Agroinsumos",
      partyName: "Cliente <b>",
      link: "https://campagrox.vercel.app/auth/confirm?token_hash=abc&type=magiclink&next=%2Fportal%2F1",
    });
    expect(m.subject).toBe("JC Agroinsumos te invitó a ver tu cuenta en Calculagrox");
    expect(m.html).toContain(`${EMAIL_SITE_URL}/auth/confirm?token_hash=abc&amp;type=magiclink&amp;next=%2Fportal%2F1`);
    expect(m.text).toContain(`${EMAIL_SITE_URL}/auth/confirm?token_hash=abc&type=magiclink&next=%2Fportal%2F1`);
    for (const body of [m.html, m.text]) {
      expect(body).toContain("JC Agroinsumos");
      expect(body).toContain("cuenta Gestión");
      expect(body).toContain("Marmolada");
      expect(body).not.toContain("campagrox.vercel.app");
      expect(body).not.toContain("CAMPAGROX");
    }
    expect(m.text).toContain("no podés crear movimientos nuevos");
    expect(m.html).toContain("Cliente &lt;b&gt;");
  });

  it("movement notice includes details and the portal link", () => {
    const m = guestMovementEmail({ orgName: "JC Agroinsumos", partyId: "p-1", label: "Factura de venta", number: "A 0001-00000012", amount: "$ 100,00", when: "11/12/2026 10:00" });
    expect(m.subject).toBe("JC Agroinsumos: nuevo movimiento en tu cuenta");
    expect(m.text).toContain("Factura de venta A 0001-00000012");
    expect(m.html).toContain(`${EMAIL_SITE_URL}/portal/p-1`);
    expect(m.text).toContain(`${EMAIL_SITE_URL}/portal/p-1`);
  });

  it("canonicalLink keeps relative paths on the canonical host", () => {
    expect(canonicalLink("/portal")).toBe(`${EMAIL_SITE_URL}/portal`);
  });

  it("sender prefers RESEND_FROM_EMAIL, then NOTIFY_FROM_EMAIL, then the default", () => {
    expect(resolveFromEmail({})).toBe(DEFAULT_FROM_EMAIL);
    expect(resolveFromEmail({ NOTIFY_FROM_EMAIL: "Viejo <a@x.com>" })).toBe("Viejo <a@x.com>");
    expect(resolveFromEmail({ RESEND_FROM_EMAIL: "Calculagrox <avisos@dominio.com>", NOTIFY_FROM_EMAIL: "Viejo <a@x.com>" })).toBe("Calculagrox <avisos@dominio.com>");
    expect(resolveFromEmail({ RESEND_FROM_EMAIL: "  " })).toBe(DEFAULT_FROM_EMAIL);
  });
});

describe("sendEmail via Resend", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("returns no_provider without RESEND_API_KEY", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const { sendEmail } = await import("./notify");
    expect(await sendEmail("a@b.c", "s", "<p>h</p>")).toEqual({ ok: false, error: "no_provider" });
  });

  it("sends with the default sender when only RESEND_API_KEY is set", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("RESEND_FROM_EMAIL", "");
    vi.stubEnv("NOTIFY_FROM_EMAIL", "");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { sendEmail } = await import("./notify");
    expect(await sendEmail("a@b.c", "s", "<p>h</p>", "h")).toEqual({ ok: true });
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.from).toBe(DEFAULT_FROM_EMAIL);
    expect(body.text).toBe("h");
  });

  it("reports and logs Resend errors without throwing", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ message: "domain not verified" }), { status: 403 })));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { sendTemplate } = await import("./notify");
    const r = await sendTemplate("a@b.c", { subject: "s", html: "<p>h</p>", text: "h" });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("HTTP 403");
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});
