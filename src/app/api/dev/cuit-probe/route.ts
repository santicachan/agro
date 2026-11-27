import { NextResponse } from "next/server";
import { lookupCuit } from "@/lib/crm/cuit/lookup";
import { redactCuitLookup } from "@/lib/crm/cuit/redact";

/**
 * Preview/dev only. Lets us verify the lookup from a Vercel serverless
 * context without weakening production auth or exposing names.
 */
export async function GET(request: Request) {
  if (process.env.VERCEL_ENV === "production") {
    return new NextResponse(null, { status: 404 });
  }
  const cuit = new URL(request.url).searchParams.get("cuit") ?? "";
  const result = await lookupCuit(cuit);
  return NextResponse.json(redactCuitLookup(result));
}
