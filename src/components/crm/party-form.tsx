"use client";

import { useActionState, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { Alert } from "@/components/ui/misc";
import { saveParty, type ActionState } from "@/lib/crm/actions";
import { searchCuit } from "@/lib/crm/cuit-actions";
import { sourceLabel } from "@/lib/crm/cuit/map";
import { TAX_CONDITIONS, formatCuit, isValidCuit, type TaxCondition } from "@/lib/crm/documents";
import type { PartyRow } from "@/lib/crm/queries";

type Fields = {
  name: string;
  tax_id: string;
  tax_condition: TaxCondition;
  email: string;
  phone: string;
  address: string;
  city: string;
  province: string;
  notes: string;
  legal_form: string;
  activity: string;
  admin_email: string;
  admin_phone: string;
  purchases_email: string;
  purchases_phone: string;
};

const empty = (party?: PartyRow | null): Fields => ({
  name: party?.name ?? "",
  tax_id: party?.tax_id ?? "",
  tax_condition: (party?.tax_condition as TaxCondition) ?? "RI",
  email: party?.email ?? "",
  phone: party?.phone ?? "",
  address: party?.address ?? "",
  city: party?.city ?? "",
  province: party?.province ?? "",
  notes: party?.notes ?? "",
  legal_form: party?.legal_form ?? "",
  activity: party?.activity ?? "",
  admin_email: party?.admin_email ?? "",
  admin_phone: party?.admin_phone ?? "",
  purchases_email: party?.purchases_email ?? "",
  purchases_phone: party?.purchases_phone ?? "",
});

export function PartyForm({ kind, party, taxIdLabel }: { kind: "customer" | "supplier"; party?: PartyRow | null; taxIdLabel: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(saveParty, {});
  const [fields, setFields] = useState(() => empty(party));
  const [lookupError, setLookupError] = useState<string>();
  const [lookupHint, setLookupHint] = useState<string>();
  const [searching, startSearch] = useTransition();
  const set = (patch: Partial<Fields>) => setFields((f) => ({ ...f, ...patch }));

  function buscar() {
    setLookupError(undefined);
    setLookupHint(undefined);
    const cuit = fields.tax_id;
    if (!isValidCuit(cuit)) {
      setLookupError("El CUIT no es válido. Revisá el número (incluye el dígito verificador).");
      return;
    }
    startSearch(async () => {
      const res = await searchCuit(cuit);
      if (!res.ok) {
        setLookupError(res.error);
        return;
      }
      const p = res.person;
      set({
        tax_id: p.cuit || formatCuit(cuit),
        name: p.name || fields.name,
        legal_form: p.legalForm || fields.legal_form,
        province: p.province || fields.province,
        city: p.city || fields.city,
        address: p.address || fields.address,
        activity: p.activity || fields.activity,
        tax_condition: p.taxCondition || fields.tax_condition,
        admin_email: p.adminEmail || fields.admin_email,
        admin_phone: p.adminPhone || fields.admin_phone,
        purchases_email: p.purchasesEmail || fields.purchases_email,
        purchases_phone: p.purchasesPhone || fields.purchases_phone,
      });
      setLookupHint(`Datos cargados desde ${sourceLabel(p.source)}. Revisalos y completá lo que falte a mano.`);
    });
  }

  return (
    <form action={action} className="space-y-4">
      {party ? <input type="hidden" name="id" value={party.id} /> : null}
      <input type="hidden" name="kind" value={party?.kind ?? kind} />
      {Object.entries(fields).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label={taxIdLabel}
          htmlFor="tax_id"
          hint={taxIdLabel === "CUIT" ? "Cargá el CUIT y tocá Buscar para completar razón social, tipo de sociedad, provincia, localidad y actividad." : undefined}
        >
          <div className="flex gap-2">
            <Input
              id="tax_id"
              inputMode="numeric"
              value={fields.tax_id}
              onChange={(e) => set({ tax_id: e.target.value })}
              onBlur={() => fields.tax_id && set({ tax_id: formatCuit(fields.tax_id) || fields.tax_id })}
            />
            {taxIdLabel === "CUIT" ? (
              <Button type="button" variant="secondary" className="shrink-0" onClick={buscar} disabled={searching}>
                {searching ? "Buscando…" : "Buscar"}
              </Button>
            ) : null}
          </div>
        </Field>
        <Field label="Condición IVA" htmlFor="tax_condition">
          <Select id="tax_condition" value={fields.tax_condition} onChange={(e) => set({ tax_condition: e.target.value as TaxCondition })}>
            {Object.entries(TAX_CONDITIONS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        </Field>
        {lookupError ? <div className="sm:col-span-2"><Alert tone="error">{lookupError}</Alert></div> : null}
        {lookupHint ? <p className="sm:col-span-2 text-sm text-muted-foreground">{lookupHint}</p> : null}

        <Field label="Nombre o razón social" htmlFor="name" className="sm:col-span-2">
          <Input id="name" required value={fields.name} onChange={(e) => set({ name: e.target.value })} autoFocus />
        </Field>
        <Field label="Tipo de sociedad" htmlFor="legal_form">
          <Input id="legal_form" value={fields.legal_form} onChange={(e) => set({ legal_form: e.target.value })} placeholder="Ej: SA, SRL, persona humana" />
        </Field>
        <Field label="Actividad principal" htmlFor="activity">
          <Input id="activity" value={fields.activity} onChange={(e) => set({ activity: e.target.value })} />
        </Field>
        <Field label="Provincia" htmlFor="province">
          <Input id="province" value={fields.province} onChange={(e) => set({ province: e.target.value })} />
        </Field>
        <Field label="Localidad" htmlFor="city">
          <Input id="city" value={fields.city} onChange={(e) => set({ city: e.target.value })} />
        </Field>
        <Field label="Dirección" htmlFor="address" className="sm:col-span-2">
          <Input id="address" value={fields.address} onChange={(e) => set({ address: e.target.value })} />
        </Field>

        <p className="sm:col-span-2 text-sm font-medium">Contacto general</p>
        <Field label="Teléfono / WhatsApp" htmlFor="phone">
          <Input id="phone" type="tel" value={fields.phone} onChange={(e) => set({ phone: e.target.value })} />
        </Field>
        <Field label="Email" htmlFor="email">
          <Input id="email" type="email" value={fields.email} onChange={(e) => set({ email: e.target.value })} />
        </Field>

        <p className="sm:col-span-2 text-sm font-medium">Contacto administración</p>
        <Field label="Teléfono administración" htmlFor="admin_phone">
          <Input id="admin_phone" type="tel" value={fields.admin_phone} onChange={(e) => set({ admin_phone: e.target.value })} />
        </Field>
        <Field label="Email administración" htmlFor="admin_email">
          <Input id="admin_email" type="email" value={fields.admin_email} onChange={(e) => set({ admin_email: e.target.value })} />
        </Field>

        <p className="sm:col-span-2 text-sm font-medium">Contacto compras</p>
        <Field label="Teléfono compras" htmlFor="purchases_phone">
          <Input id="purchases_phone" type="tel" value={fields.purchases_phone} onChange={(e) => set({ purchases_phone: e.target.value })} />
        </Field>
        <Field label="Email compras" htmlFor="purchases_email">
          <Input id="purchases_email" type="email" value={fields.purchases_email} onChange={(e) => set({ purchases_email: e.target.value })} />
        </Field>

        <Field label="Notas" htmlFor="notes" className="sm:col-span-2">
          <Textarea id="notes" value={fields.notes} onChange={(e) => set({ notes: e.target.value })} />
        </Field>
      </div>
      {state.error ? <Alert tone="error">{state.error}</Alert> : null}
      <Button type="submit" size="lg" className="w-full sm:w-auto" disabled={pending}>
        {pending ? "Guardando…" : "Guardar"}
      </Button>
    </form>
  );
}
