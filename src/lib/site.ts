/**
 * Brand configuration. White-label partners get their own deployment (own domain,
 * same codebase) and override these values through environment variables, which
 * keeps public pages fully static/ISR for SEO.
 */
/** Visible product name (titles, text logo, metadata). */
export const BRAND_NAME = "Calculagrox";

/** WhatsApp for sales / plan CTAs. No payment gateway is wired to these buttons. */
export const salesWhatsapp = process.env.NEXT_PUBLIC_SALES_WHATSAPP ?? "5493412816910";

export const site = {
  name: process.env.NEXT_PUBLIC_BRAND_NAME ?? BRAND_NAME,
  tagline: process.env.NEXT_PUBLIC_BRAND_TAGLINE ?? "Todo tu negocio del agro en un solo lugar",
  url: (
    process.env.NEXT_PUBLIC_SITE_URL ??
    (process.env.VERCEL_ENV === "production"
      ? "https://calculagrox.vercel.app"
      : process.env.VERCEL_PROJECT_PRODUCTION_URL
        ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
        : "http://localhost:3000")
  ).replace(/\/$/, ""),
  primaryColor: process.env.NEXT_PUBLIC_BRAND_COLOR ?? null,
  partnerSlug: process.env.NEXT_PUBLIC_PARTNER_SLUG ?? null,
  supportEmail: process.env.NEXT_PUBLIC_SUPPORT_EMAIL ?? "hola@campagrox.com",
  locale: "es_AR",
};

export const publicNav = [
  { href: "/precios", label: "Precios" },
  { href: "/calculadoras", label: "Calculadoras" },
  { href: "/marketplace", label: "Marketplace" },
  { href: "/blog", label: "Blog" },
  { href: "/planes", label: "Planes" },
];

export function absoluteUrl(path = "/") {
  return `${site.url}${path.startsWith("/") ? path : `/${path}`}`;
}
