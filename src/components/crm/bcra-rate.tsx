"use client";

import { useState, useTransition } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { refreshBcraRate } from "@/lib/crm/junta-actions";
import { formatNumber } from "@/lib/format";

/** Official BCRA rate (Com. A 3500), visible on the dashboard and refreshable on demand. */
export function BcraRateCard({ initial }: { initial: { rate: number; date: string } | null }) {
  const [rate, setRate] = useState(initial);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  return (
    <div className="mb-6 flex flex-col gap-3 rounded-xl border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <p className="text-sm text-muted-foreground">Dólar oficial BCRA (Com. A 3500)</p>
        <p className="text-2xl font-bold tabular">{rate ? `$ ${formatNumber(rate.rate, 4)}` : "Sin dato"}</p>
        <p className="text-xs text-muted-foreground">
          {rate ? `Publicado para el ${new Date(`${rate.date}T12:00:00`).toLocaleDateString("es-AR")}. Es el que usan los comprobantes por defecto.` : "El BCRA no respondió."}
          {error ? ` ${error}` : ""}
        </p>
      </div>
      <Button
        variant="outline"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await refreshBcraRate();
            if (r.rate && r.date) {
              setRate({ rate: r.rate, date: r.date });
              setError(undefined);
            } else setError(r.error);
          })
        }
      >
        <RefreshCw className={pending ? "animate-spin" : undefined} /> {pending ? "Actualizando…" : "Actualizar"}
      </Button>
    </div>
  );
}
