"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { Alert } from "@/components/ui/misc";
import { portalSignIn, type PortalState } from "@/lib/crm/portal-actions";

export function PortalLoginForm() {
  const [state, action, pending] = useActionState<PortalState, FormData>(portalSignIn, {});
  return (
    <form action={action} className="space-y-4">
      <Field label="Tu email" htmlFor="email">
        <Input id="email" name="email" type="email" autoComplete="email" required />
      </Field>
      {state.error ? <Alert tone="error">{state.error}</Alert> : null}
      {state.message ? <Alert>{state.message}</Alert> : null}
      <Button type="submit" size="lg" className="w-full" disabled={pending}>
        {pending ? "Un momento…" : "Enviarme el link para entrar"}
      </Button>
    </form>
  );
}
