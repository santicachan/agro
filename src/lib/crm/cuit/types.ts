import type { TaxCondition } from "@/lib/crm/documents";

export interface CuitPerson {
  cuit: string;
  name: string | null;
  legalForm: string | null;
  province: string | null;
  city: string | null;
  address: string | null;
  activity: string | null;
  taxCondition: TaxCondition | null;
  adminEmail: string | null;
  adminPhone: string | null;
  purchasesEmail: string | null;
  purchasesPhone: string | null;
  source: string;
}

export interface CuitLookupOk {
  ok: true;
  person: CuitPerson;
}

export interface CuitLookupErr {
  ok: false;
  error: string;
}

export type CuitLookupResult = CuitLookupOk | CuitLookupErr;

export interface CuitProvider {
  id: string;
  /** Short label shown in the UI when data is filled. */
  label: string;
  available(): boolean;
  lookup(cuit: string): Promise<CuitLookupResult>;
}
