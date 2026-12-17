import { requireCrm } from "@/lib/auth";
import { buildPartiesCsv, buildTemplateCsv, type ExportParty, type PartyKind } from "@/lib/crm/parties-csv";
import { kindFilter } from "@/lib/crm/queries";

export const dynamic = "force-dynamic";

const slug = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "")
    .toLowerCase();

function csvResponse(body: string, filename: string) {
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="' + filename + '"',
      "Cache-Control": "no-store",
    },
  });
}

/** GET /app/{clientes|proveedores}/exportar[?plantilla=1] — CSV UTF-8 con BOM de todos los contactos del tipo en la organización activa. */
export async function exportParties(kind: PartyKind, req: Request) {
  const ctx = await requireCrm();
  const label = kind === "supplier" ? "proveedores" : "clientes";
  if (new URL(req.url).searchParams.get("plantilla") === "1") {
    return csvResponse(buildTemplateCsv(kind), "plantilla-" + label + ".csv");
  }
  const all: ExportParty[] = [];
  const page = 1000;
  for (let from = 0; ; from += page) {
    const { data, error } = await ctx.supabase
      .from("parties")
      .select("name, tax_id, tax_condition, email, phone, address, city, province, notes")
      .eq("org_id", ctx.org.id)
      .in("kind", kindFilter(kind))
      .order("name")
      .order("id")
      .range(from, from + page - 1);
    if (error) return new Response("No se pudo exportar: " + error.message, { status: 500 });
    all.push(...((data ?? []) as ExportParty[]));
    if (!data || data.length < page) break;
  }
  const date = new Date().toISOString().slice(0, 10);
  return csvResponse(buildPartiesCsv(all), label + "-" + (slug(ctx.org.name) || "organizacion") + "-" + date + ".csv");
}
