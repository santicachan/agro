import Link from "next/link";
import { MessageCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/misc";
import { PublicPlanCards } from "@/components/billing/plan-cards";
import { MARKETING_PLANS, RECONCILED_ACCOUNT_LABEL } from "@/lib/billing/plans";
import { buildMetadata, jsonLd } from "@/lib/seo";
import { salesWhatsapp, site } from "@/lib/site";

export const metadata = buildMetadata({
  title: "Planes y precios",
  description: `Planes de ${site.name} en USD/mes: Freemium gratis, Marketplace para publicar, y CRM con cuenta en blanco, gestión y Marmolada.`,
  path: "/planes",
});

const contactHref = `https://wa.me/${salesWhatsapp}?text=${encodeURIComponent(`Hola, quiero conocer los planes de ${site.name}.`)}`;

export default function PlanesPage() {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={jsonLd({
          "@context": "https://schema.org",
          "@type": "Product",
          name: `${site.name} gestión agro`,
          offers: MARKETING_PLANS.map((p) => ({ "@type": "Offer", name: p.name, price: p.priceUsdMonth, priceCurrency: "USD" })),
        })}
      />
      <PageHeader
        title="Planes y precios, en USD por mes"
        description="Empezá gratis. Publicá en el marketplace cuando lo necesites. El CRM incluye todo lo del Marketplace."
      />
      <PublicPlanCards
        action={(p) => (
          <div className="flex w-full flex-col gap-2">
            <Button asChild className="w-full" variant={p.highlight ? "default" : "outline"}>
              <Link href="/ingresar">{p.id === "freemium" ? "Empezar gratis" : "Empezar"}</Link>
            </Button>
            {p.id !== "freemium" ? (
              <Button asChild className="w-full" variant="ghost">
                <a href={contactHref} target="_blank" rel="noopener noreferrer">
                  <MessageCircle /> Contactar
                </a>
              </Button>
            ) : null}
          </div>
        )}
      />

      <section className="mt-12">
        <Card>
          <CardHeader>
            <CardTitle>El CRM, en claro</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-muted-foreground">
            <p>
              Es un CRM único que trabaja con tres cuentas: una <strong className="text-foreground">en blanco</strong> (operaciones
              formales), una de <strong className="text-foreground">gestión</strong> (operaciones internas) y una{" "}
              <strong className="text-foreground">{RECONCILED_ACCOUNT_LABEL}</strong> que muestra lado a lado los saldos de las dos,
              sin mezclar los movimientos.
            </p>
            <p>
              Podés invitar a tus clientes por email para que, desde un portal, vean los movimientos de las facturas de gestión
              (con fecha y hora) y la conciliación de sus cuentas. El administrador decide si el invitado solo consulta o también
              puede cargar observaciones en esos movimientos. Cada empresa crea su propia cuenta de administrador; los invitados
              solo ven lo que les compartís.
            </p>
            <p className="text-sm">
              Los precios son informativos. Todavía no hay cobro online: para activar un plan, empezá una cuenta o escribinos por
              WhatsApp.
            </p>
          </CardContent>
        </Card>
      </section>
    </>
  );
}
