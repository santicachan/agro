"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";
import { Alert } from "@/components/ui/misc";
import { saveBankAccount, type SimpleState } from "@/lib/crm/junta-actions";

export function BankAccountForm() {
  const [state, action, pending] = useActionState<SimpleState, FormData>(saveBankAccount, {});
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-2">
      <Field label="Titular" htmlFor="holder">
        <Input id="holder" name="holder" required placeholder="Ej: Juan" />
      </Field>
      <Field label="Banco" htmlFor="bank">
        <Input id="bank" name="bank" />
      </Field>
      <Field label="Tipo de cuenta" htmlFor="account_type">
        <Select id="account_type" name="account_type" defaultValue="">
          <option value="">—</option>
          <option value="CA">Caja de ahorro</option>
          <option value="CC">Cuenta corriente</option>
          <option value="Billetera">Billetera virtual</option>
        </Select>
      </Field>
      <Field label="Moneda" htmlFor="bcurrency">
        <Select id="bcurrency" name="currency" defaultValue="ARS">
          <option value="ARS">Pesos</option>
          <option value="USD">Dólares</option>
        </Select>
      </Field>
      <Field label="Número de cuenta" htmlFor="bnumber">
        <Input id="bnumber" name="number" />
      </Field>
      <Field label="CBU / CVU" htmlFor="cbu">
        <Input id="cbu" name="cbu" inputMode="numeric" maxLength={22} />
      </Field>
      <Field label="Alias" htmlFor="alias">
        <Input id="alias" name="alias" />
      </Field>
      <Field label="Notas" htmlFor="bnotes">
        <Input id="bnotes" name="notes" />
      </Field>
      <div className="sm:col-span-2">
        {state.error ? <Alert tone="error" className="mb-2">{state.error}</Alert> : null}
        {state.message ? <Alert className="mb-2">{state.message}</Alert> : null}
        <Button type="submit" disabled={pending}>
          {pending ? "Guardando…" : "Agregar cuenta"}
        </Button>
      </div>
    </form>
  );
}
