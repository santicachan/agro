import Link from "next/link";
import { ImportAccountForm } from "@/components/crm/import-account-form";
import { PageHeader } from "@/components/ui/misc";
import { requireCrm } from "@/lib/auth";

export const metadata = { title: "Importar cuenta existente" };

export default async function ImportNewClientPage() {
  const ctx = await requireCrm();
  return (
    <>
      <PageHeader
        title="Nuevo cliente · Importar cuenta existente"
        description="Solo Gestión. Cargás el cliente y la cuenta histórica; revisás los movimientos y confirmás."
        actions={
          <Link href="/app/clientes/nuevo" className="text-sm text-primary hover:underline">
            Cargar el cliente sin importar
          </Link>
        }
      />
      <ImportAccountForm taxIdLabel={ctx.region.taxIdLabel} />
    </>
  );
}
