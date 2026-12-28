import { useEffect, useState } from "react";
import { Bell, BellRing, CheckCircle2, Hand, Store, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { formatMinor } from "@/lib/money";
import { ALERT_LABEL, ALERT_STATUS_LABEL, timeAgo } from "@/lib/labels";
import { perPerson } from "@/lib/shares";
import { useSoundBlocked, unlockAudio } from "@/lib/sound";
import { useStore } from "@/lib/store";
import { toastDone } from "@/lib/swal";
import { request } from "@/lib/sync";
import { cn } from "@/lib/utils";

/**
 * Tablero de llamados de mesa, compartido por salón, caja y gerencia: el mismo
 * aviso se ve igual en todas las pantallas y siempre en español.
 */
export function AlertsStrip({ className }: { className?: string }) {
  const alerts = useStore((s) => s.alerts);
  const mesas = useStore((s) => s.mesas);
  const orders = useStore((s) => s.orders);
  const acknowledgeAlert = useStore((s) => s.acknowledgeAlert);
  const resolveAlert = useStore((s) => s.resolveAlert);

  const soundBlocked = useSoundBlocked();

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
      if (!!a.escalatedAt !== !!b.escalatedAt) return a.escalatedAt ? -1 : 1;
      return b.createdAt - a.createdAt;
    });

  // El navegador no deja sonar nada hasta que alguien toca la pantalla: se dice claro.
  const soundNotice = soundBlocked && (
    <button
      type="button"
      onClick={() => void unlockAudio()}
      className="mb-4 flex w-full items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-left text-sm font-semibold text-amber-950"
    >
      <BellRing className="h-5 w-5 shrink-0" /> Los avisos están en silencio. Toca aquí para que suenen.
    </button>
  );

  if (open.length === 0) return soundNotice || null;

  return (
    <section className={cn("mb-6", className)}>
      {soundNotice}
      <h2 className="mb-3 flex items-center gap-2 font-semibold">
        <Bell className="h-4 w-4 text-amber-500" /> Avisos de mesas
        <Badge variant="warning">{open.length}</Badge>
      </h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {open.map((a) => {
          const mesa = mesas.find((m) => m.id === a.tableId);
          const pending = a.status === "pending";
          const bill = a.type === "bill_request";
          const mine = a.scope === "mine" && !!a.guestId;
          const due = (orders[a.tableId]?.items ?? [])
            .filter((i) => i.status !== "voided" && (!mine || i.guestId === a.guestId))
            .reduce((acc, i) => acc + i.unitPriceMinor * i.qty, 0);
          const late = pending && !!a.escalatedAt;
          const parts = a.split ? a.split.guestIds.length + a.split.extra : 0;
          return (
            <Card key={a.id} className={cn(late ? "border-2 border-red-500 bg-red-50" : pending ? "border-amber-300 bg-amber-50/60" : "border-sky-200 bg-sky-50/50")}>
              <CardContent className="flex flex-col gap-3 p-4">
                <div className="min-w-0">
                  <p className="truncate font-semibold">{mesa?.label ?? "Mesa"}{a.guestName ? ` · ${a.guestName}` : ""}</p>
                  <p className="text-sm text-muted-foreground">
                    {ALERT_LABEL[a.type]}
                    {bill && <span className="font-medium text-foreground"> · {mine ? "solo su parte" : "toda la mesa"} {formatMinor(due)}</span>}
                    {parts > 1 && <span className="block font-medium text-foreground">{a.split!.done ? `Ya dividida entre ${parts}` : `Entre ${parts}: ${formatMinor(perPerson(due, parts))} c/u`}</span>}
                  </p>
                  <p className={cn("mt-0.5 text-xs text-muted-foreground", late && "font-bold text-red-700")}>
                    {late && <BellRing className="mr-1 inline h-3.5 w-3.5 animate-bounce motion-reduce:animate-none" />}
                    {late ? "¡Nadie ha respondido! " : ""}
                    {!pending && a.reply === "cashier" ? "Va a pasar por caja" : ALERT_STATUS_LABEL[a.status]}
                    {!pending && a.by ? ` (${a.by})` : ""} · {timeAgo(a.createdAt)}
                  </p>
                </div>
                <div className="flex w-full flex-wrap gap-1.5 [&>button]:flex-1">
                  {parts > 1 && !a.split!.done && (
                    <Button
                      size="sm"
                      onClick={async () => {
                        const out = await request("order.split", { tableId: a.tableId, guestIds: a.split!.guestIds, extra: a.split!.extra });
                        if (out.ok) toastDone(`Cuenta dividida entre ${parts}`);
                      }}
                    >
                      <Users className="h-4 w-4" /> Dividir entre {parts}
                    </Button>
                  )}
                  {pending && (
                    <Button size="sm" variant="outline" onClick={() => acknowledgeAlert(a.id)}>
                      <Hand className="h-4 w-4" /> {bill ? "Voy a la mesa" : "Atender"}
                    </Button>
                  )}
                  {pending && bill && (
                    <Button size="sm" variant="outline" onClick={() => acknowledgeAlert(a.id, "cashier")}>
                      <Store className="h-4 w-4" /> Que pase por caja
                    </Button>
                  )}
                  {/* La cuenta pedida primero se contesta: el cliente está esperando respuesta. */}
                  {!(pending && bill) && (
                    <Button size="sm" onClick={() => resolveAlert(a.id)}>
                      <CheckCircle2 className="h-4 w-4" /> Listo
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </section>
  );
}
