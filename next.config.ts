import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // pdfkit reads its font metrics (.afm) from node_modules at runtime; keep it unbundled.
  serverExternalPackages: ["pdfkit", "exceljs"],
  outputFileTracingIncludes: {
    "/app/libros/descargar": ["./node_modules/pdfkit/js/data/**/*", "./node_modules/pdfkit/js/standard-fonts/**/*"],
  },
  experimental: {
    // Marketplace photos go through a server action. Vercel caps request bodies
    // at ~4.5 MB, so keep the limit below that (see README: signed uploads TODO).
    serverActions: { bodySizeLimit: "4mb" },
  },
  // Canonical host is calculagrox.vercel.app. Old hosts 308 (path and query
  // preserved) so auth email links and bookmarks still land. /api stays
  // reachable on every host (cron, webhooks).
  async redirects() {
    const target = process.env.CANONICAL_ORIGIN ?? "https://calculagrox.vercel.app";
    const legacyHosts = ["campagrox.vercel.app", "agrojc.vercel.app"];
    return legacyHosts.map((host) => ({
      source: "/:path((?!api/).*)",
      has: [{ type: "host", value: host }],
      destination: `${target}/:path`,
      permanent: true,
    }));
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
        ],
      },
    ];
  },
};

export default nextConfig;
