"use server";

import { requireCrm } from "@/lib/auth";
import { lookupCuit } from "./cuit/lookup";
import type { CuitLookupResult } from "./cuit/types";

export async function searchCuit(cuit: string): Promise<CuitLookupResult> {
  await requireCrm();
  return lookupCuit(cuit);
}
