import { CheckCheck, CookingPot, Utensils } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { groupShares, type ItemRow } from "@/lib/shares";
import { useStore } from "@/lib/store";
import { toastDone } from "@/lib/swal";
import { cn } from "@/lib/utils";

/**
 * Lo que el mesero tiene que llevar a las mesas. Cada ítem pasa de
 * “En preparación” a “Servido” con un toque; el cliente lo ve al instante en
 * su celular. Es el único lugar donde se cambia ese estado.
 */
export function ServiceBoard({ className }: { className?: string }) {
  const mesas = useStore((s) => s.mesas);
  const orders = useStore((s) => s.orders);
  const setItemServed = useStore((s) => s.setItemServed);
  const serveAll = useStore((s) => s.serveAll);

  const rows = mesas
    .filter((m) => m.status === "open")
    .map((m) => {
      // Lo que ya se pagó y no ha salido también hay que llevarlo.
      const items = [...(orders[m.id]?.items ?? []), ...(orders[m.id]?.paidItems ?? [])];
      return {
        mesa: m,
        namesOf: (row: ItemRow) =>
          [...new Set((row.parts.length ? row.parts : [row.item]).map((i) => orders[m.id]?.guests?.find((g) => g.id === i.guestId)?.name).filter(Boolean))].join(", "),
        pending: groupShares(items.filter((i) => i.status === "pending")),
        served: groupShares(items.filter((i) => i.status === "served")),
      };
    })
    .filter((r) => r.pending.length > 0);

  const totalPending = rows.reduce((acc, r) => acc + r.pending.length, 0);

  return (
    <section className={cn("mb-6", className)}>
      <h2 className="mb-3 flex items-center gap-2 font-semibold">
        <CookingPot className="h-4 w-4 text-emerald-600" /> Por servir
        <span className="text-sm font-normal text-muted-foreground">
          ({totalPending} {totalPending === 1 ? "ítem" : "ítems"})
        </span>
      </h2>

      {rows.length === 0 ? (
        <Card>
          <CardContent className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
            <CheckCheck className="h-4 w-4 text-emerald-600" />
            Todo servido. Los pedidos nuevos aparecen aquí solos.
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {rows.map(({ mesa, namesOf, pending, served }) => (
            <Card key={mesa.id} className="border-emerald-200">
              <CardContent className="space-y-2 p-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-semibold">{mesa.label}</p>
                  <Badge variant="warning">{pending.length} por servir</Badge>
                </div>

                <ul className="space-y-1.5">
                  {pending.map(({ key, item, qty, ...row }) => (
                    <li key={key} className="flex items-center justify-between gap-2 rounded-lg border bg-card px-2 py-1.5">
                      <span className="min-w-0 text-sm">
                        <span className="font-mono text-xs text-muted-foreground">{qty}×</span> {item.name}
                        <span className="ml-1 text-[11px] text-muted-foreground">
                          {namesOf({ key, item, qty, ...row }) ? `para ${namesOf({ key, item, qty, ...row })}` : `ronda ${item.round}`}
                        </span>
                        {item.note && <span className="block font-semibold text-amber-700">✎ {item.note}</span>}
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        className="shrink-0"
                        onClick={() => {
                          setItemServed(mesa.id, item.id, true);
                          toastDone(`${item.name} servido`);
                        }}
                      >
                        <Utensils className="h-3.5 w-3.5" /> Servido
                      </Button>
                    </li>
                  ))}
                </ul>

                <div className="flex items-center justify-between gap-2 pt-1">
                  <span className="text-xs text-muted-foreground">
                    {served.length > 0 ? `${served.length} ya servidos` : "Nada servido aún"}
                  </span>
                  <Button
                    size="sm"
                    onClick={() => {
                      serveAll(mesa.id);
                      toastDone(`${mesa.label}: todo servido`);
                    }}
                  >
                    <CheckCheck className="h-4 w-4" /> Servir todo
                  </Button>
                </div>

                {served.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1 border-t pt-2">
                    <span className="text-[11px] text-muted-foreground">Servidos:</span>
                    {served.map(({ key, item, qty }) => (
                      <button
                        key={key}
                        type="button"
                        title="Devolver a preparación"
                        onClick={() => setItemServed(mesa.id, item.id, false)}
                        className="rounded-full border bg-muted px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent"
                      >
                        {qty}× {item.name} ↺
                      </button>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </section>
  );
}
