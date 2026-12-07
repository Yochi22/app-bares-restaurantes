import { useEffect, useState } from "react";
import { Bell, CheckCircle2, Hand } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ALERT_LABEL, ALERT_STATUS_LABEL, timeAgo } from "@/lib/labels";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";

/**
 * Tablero de llamados de mesa, compartido por salón, caja y gerencia: el mismo
 * aviso se ve igual en todas las pantallas y siempre en español.
 */
export function AlertsStrip({ className }: { className?: string }) {
  const alerts = useStore((s) => s.alerts);
  const mesas = useStore((s) => s.mesas);
  const acknowledgeAlert = useStore((s) => s.acknowledgeAlert);
  const resolveAlert = useStore((s) => s.resolveAlert);

  // “hace 3 min” se refresca solo aunque no llegue ningún cambio del servidor.
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setTick((n) => n + 1), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const open = alerts
    .filter((a) => a.status === "pending" || a.status === "acknowledged")
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === "pending" ? -1 : 1;
      return b.createdAt - a.createdAt;
    });

  if (open.length === 0) return null;

  return (
    <section className={cn("mb-6", className)}>
      <h2 className="mb-3 flex items-center gap-2 font-semibold">
        <Bell className="h-4 w-4 text-amber-500" /> Avisos de mesas
        <Badge variant="warning">{open.length}</Badge>
      </h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {open.map((a) => {
          const mesa = mesas.find((m) => m.id === a.tableId);
          const pending = a.status === "pending";
          return (
            <Card key={a.id} className={cn(pending ? "border-amber-300 bg-amber-50/60" : "border-sky-200 bg-sky-50/50")}>
              <CardContent className="flex items-center justify-between gap-3 p-4">
                <div className="min-w-0">
                  <p className="truncate font-semibold">{mesa?.label ?? "Mesa"}</p>
                  <p className="text-sm text-muted-foreground">{ALERT_LABEL[a.type]}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {ALERT_STATUS_LABEL[a.status]} · {timeAgo(a.createdAt)}
                  </p>
                </div>
                <div className="flex shrink-0 flex-col gap-1.5">
                  {pending && (
                    <Button size="sm" variant="outline" onClick={() => acknowledgeAlert(a.id)}>
                      <Hand className="h-4 w-4" /> Atender
                    </Button>
                  )}
                  <Button size="sm" onClick={() => resolveAlert(a.id)}>
                    <CheckCircle2 className="h-4 w-4" /> Listo
                  </Button>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </section>
  );
}
