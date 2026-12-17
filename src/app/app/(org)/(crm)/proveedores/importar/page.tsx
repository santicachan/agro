import Link from "next/link";
import { redirect } from "next/navigation";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/misc";
import { PartiesImportForm } from "@/components/crm/parties-import-form";
import { requireCrm } from "@/lib/auth";

export const metadata = { title: "Importar proveedores" };

export default async function Page() {
  const ctx = await requireCrm();
  if (!["owner", "admin", "member"].includes(ctx.role)) redirect("/app/proveedores");
  return (
    <>
      <PageHeader
        title="Importar proveedores"
        description={"Se cargan en " + ctx.org.name + ". Los que ya existen (mismo CUIT) no se modifican."}
        actions={
          <Button asChild variant="outline">
            <Link href="/app/proveedores">Volver a proveedores</Link>
          </Button>
        }
      />
      <PartiesImportForm kind="supplier" base="/app/proveedores" plural="Proveedores" />
    </>
  );
}
