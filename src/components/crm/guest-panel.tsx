"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { Alert } from "@/components/ui/misc";
import { inviteGuest, newGuestLink, type SimpleState } from "@/lib/crm/junta-actions";

function LinkBox({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-2 sm:flex-row">
      <Input readOnly value={link} aria-label="Link de ingreso" onFocus={(e) => e.currentTarget.select()} />
      <Button
        type="button"
        variant="secondary"
        onClick={async () => {
          await navigator.clipboard.writeText(link);
          setCopied(true);
        }}
      >
        {copied ? "Copiado" : "Copiar link"}
      </Button>
    </div>
  );
}

export function GuestInviteForm({ partyId }: { partyId: string }) {
  const [state, action, pending] = useActionState<SimpleState, FormData>(inviteGuest, {});
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="partyId" value={partyId} />
      <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
        <Field label="Email del cliente invitado" htmlFor="guestEmail">
          <Input id="guestEmail" name="email" type="email" required placeholder="cliente@empresa.com" />
        </Field>
        <Button type="submit" disabled={pending}>
          {pending ? "Invitando…" : "Invitar"}
        </Button>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="canEdit" className="size-5 accent-[var(--primary)]" /> Puede modificar (editar observaciones de sus movimientos de Gestión)
      </label>
      {state.error ? <Alert tone="error">{state.error}</Alert> : null}
      {state.message ? <Alert>{state.message}</Alert> : null}
      {state.link ? <LinkBox link={state.link} /> : null}
    </form>
  );
}

export function GuestLinkButton({ id }: { id: string }) {
  const [state, action, pending] = useActionState<SimpleState, FormData>(newGuestLink, {});
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="id" value={id} />
      <Button type="submit" size="sm" variant="ghost" disabled={pending}>
        {pending ? "Generando…" : "Link de ingreso nuevo"}
      </Button>
      {state.error ? <Alert tone="error">{state.error}</Alert> : null}
      {state.link ? <LinkBox link={state.link} /> : null}
    </form>
  );
}
