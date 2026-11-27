import { notFound } from "next/navigation";
import { ImportAccountForm } from "@/components/crm/import-account-form";
import { PageHeader } from "@/components/ui/misc";
import { requireCrm } from "@/lib/auth";
import { getParty } from "@/lib/crm/queries";

export const metadata = { title: "Importar cuenta existente" };

export default async function ImportExistingClientPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireCrm();
  const party = await getParty(ctx, id);
  if (!party || party.kind === "supplier") notFound();
  return (
    <>
      <PageHeader
        title={`Importar cuenta existente · ${party.name}`}
        description="Solo Gestión. Los movimientos se revisan y se confirman antes de cargarlos."
      />
      <ImportAccountForm party={party} taxIdLabel={ctx.region.taxIdLabel} />
    </>
  );
}
