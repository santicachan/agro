import Link from "next/link";
import { redirect } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert } from "@/components/ui/misc";
import { guestSession } from "@/lib/crm/portal";
import { portalSignOut } from "@/lib/crm/portal-actions";
import { PortalLoginForm } from "./login-form";

export const dynamic = "force-dynamic";

export default async function PortalHome({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const sp = await searchParams;
  const session = await guestSession();
  if (!session) {
    return (
      <Card className="mx-auto max-w-md">
        <CardHeader>
          <CardTitle>Entrar a mi cuenta</CardTitle>
          <CardDescription>Para clientes invitados por su proveedor. Te mandamos un link a tu email.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {sp.error ? <Alert tone="error">El link venció o ya se usó. Pedí uno nuevo con tu email o a tu proveedor.</Alert> : null}
          <PortalLoginForm />
        </CardContent>
      </Card>
    );
  }
  if (session.access.length === 1) redirect(`/portal/${session.access[0].party_id}`);
  const ids = session.access.map((a) => a.party_id);
  const { data: parties } = ids.length ? await session.supabase.from("parties").select("id, name").in("id", ids) : { data: [] };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Mis cuentas</CardTitle>
        <CardDescription>{session.user.email}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {!ids.length ? <p className="text-muted-foreground">Tu email no tiene invitaciones activas. Pedile acceso a tu proveedor.</p> : null}
        {(parties ?? []).map((p) => (
          <Button key={p.id} asChild variant="outline" className="w-full justify-start">
            <Link href={`/portal/${p.id}`}>{p.name}</Link>
          </Button>
        ))}
        <form action={portalSignOut}>
          <Button variant="ghost" size="sm">Salir</Button>
        </form>
      </CardContent>
    </Card>
  );
}
