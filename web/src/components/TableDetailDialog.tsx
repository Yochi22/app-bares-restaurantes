import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CheckCheck, CookingPot, Copy, DoorClosed, Plus, ReceiptText, RefreshCw, ShieldX, UserPlus, Users, Utensils } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ITEM_STATUS_LABEL, PAY_METHOD_LABEL, timeAgo } from "@/lib/labels";
import { formatBs, formatMinor, formatRate, usdMinorToBsMinor } from "@/lib/money";
import { formatRateDate } from "@/lib/rate";
import { groupShares } from "@/lib/shares";
import { matches } from "@/lib/text";
import { SplitDialog } from "@/components/SplitDialog";
import { hasServer, publicBaseUrl, request } from "@/lib/sync";
import { useStore } from "@/lib/store";
import { toastAlert, toastDone, toastSuccess } from "@/lib/swal";
import type { OrderItem } from "@/lib/types";
import { cn } from "@/lib/utils";

interface Props {
  /** Mesa abierta en el detalle; null = diálogo cerrado. */
  tableId: string | null;
  onOpenChange: (open: boolean) => void;
  /** Activar una mesa cerrada (el flujo vive en la pantalla de Salón). */
  onActivate: (tableId: string) => void;
}

/**
 * La cuenta de una mesa, en una sola pantalla: qué se pidió, qué falta servir,
 * qué ya salió y cuánto va. Se abre tocando la tarjeta de la mesa en Salón.
 */
export function TableDetailDialog({ tableId, onOpenChange, onActivate }: Props) {
  const navigate = useNavigate();
  const mesas = useStore((s) => s.mesas);
  const orders = useStore((s) => s.orders);
  const rate = useStore((s) => s.rate);
  const rateMicro = rate && rate.bsPerUsdMicro > 0 ? rate.bsPerUsdMicro : null;
  const session = useStore((s) => s.session);
  const setItemServed = useStore((s) => s.setItemServed);
  const serveAll = useStore((s) => s.serveAll);
  const voidItem = useStore((s) => s.voidItem);
  const rotateJoinCode = useStore((s) => s.rotateJoinCode);
  const assignTable = useStore((s) => s.assignTable);
  const addItem = useStore((s) => s.addItem);
  const assignItem = useStore((s) => s.assignItem);
  const closeTable = useStore((s) => s.closeTable);
  const products = useStore((s) => s.products);
  /** Persona a la que se le anota lo que toma el mesero ("" = sin asignar). */
  const [forGuest, setForGuest] = useState("");
  const [closing, setClosing] = useState<{ tableId: string; reason: string } | null>(null);
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState("");
  const [note, setNote] = useState("");
  /** null = cerrado; item null = toda la cuenta. */
  const [splitting, setSplitting] = useState<{ item: OrderItem | null } | null>(null);
  const menu = useMemo(() => {
    return products
      .filter((p) => p.active !== false && p.available)
      .filter((p) => matches(query, p.name, p.description))
      .slice(0, 40);
  }, [products, query]);

  const mesa = tableId ? mesas.find((m) => m.id === tableId) : undefined;
  const order = mesa ? orders[mesa.id] : undefined;
  const items = order?.items ?? [];
  const guests = order?.guests ?? [];
  const guestTarget = guests.some((g) => g.id === forGuest) ? forGuest : "";
  const isOpen = mesa?.status === "open";
  const canManage = session?.role === "manager" || session?.role === "admin";
  const canCharge = canManage || session?.role === "cashier";

  const active = items.filter((i) => i.status !== "voided");
  const units = (list: OrderItem[]) => groupShares(list).reduce((a, row) => a + row.qty, 0);
  const pending = active.filter((i) => i.status === "pending");
  const paidPending = (order?.paidItems ?? []).filter((i) => i.status === "pending");
  const served = active.filter((i) => i.status === "served");

  const totalMinor = active.reduce((acc, i) => acc + i.unitPriceMinor * i.qty, 0);
  const pendingMinor = pending.reduce((acc, i) => acc + i.unitPriceMinor * i.qty, 0);
  const servedMinor = totalMinor - pendingMinor;

  // Agrupado por ronda: así el mesero ve qué bandeja corresponde a qué pedido.
  const rounds = useMemo(() => {
    const map = new Map<number, OrderItem[]>();
    for (const item of items) {
      const round = item.round || 1;
      const list = map.get(round) ?? [];
      list.push(item);
      map.set(round, list);
    }
    return [...map.entries()].sort((a, b) => a[0] - b[0]);
  }, [items]);

  const people = [
    ...guests.map((g) => ({ id: g.id, name: g.name, paid: !!g.paidAt })),
    ...(guests.length > 0 && active.some((i) => !i.guestId) ? [{ id: "", name: "Sin asignar", paid: false }] : []),
  ].map((g) => ({
    ...g,
    dueMinor: active.filter((i) => (i.guestId ?? "") === g.id).reduce((acc, i) => acc + i.unitPriceMinor * i.qty, 0),
  }));

  // Sin deuda la cierra cualquiera; con consumo, caja o gerencia y con motivo.
  const isClosing = !!mesa && closing?.tableId === mesa.id;
  const owes = active.length > 0;
  const doClose = async () => {
    if (!mesa || !closing) return;
    const reason = closing.reason.trim();
    if (owes && reason.length < 3) return;
    if (hasServer()) {
      const out = await request("table.close", { tableId: mesa.id, reason });
      if (!out.ok) {
        toastAlert(out.error ?? "No se pudo cerrar la mesa");
        return;
      }
    } else {
      closeTable(mesa.id, reason);
    }
    setClosing(null);
    onOpenChange(false);
    toastDone(`${mesa.label} cerrada`);
  };

  const nameOf = (id?: string) => guests.find((g) => g.id === id)?.name ?? "sin asignar";
  const wholeMinor = (item: OrderItem) => (item.share ? item.share.unitPriceMinor * item.share.qty : item.unitPriceMinor * item.qty);
  const unpaidGuests = guests.filter((g) => !g.paidAt);
  const divided = active.some((i) => i.share);
  const doSplit = async (guestIds: string[], extra: number) => {
    const item = splitting?.item;
    const out = await request(item ? "item.split" : "order.split", { tableId: mesa!.id, itemId: item?.id, guestIds, extra });
    if (!out.ok) return void toastAlert(out.error ?? "No se pudo dividir");
    setSplitting(null);
    toastDone(`Dividido entre ${guestIds.length + extra}`);
  };
  const undo = async (shareId?: string) => {
    const out = await request(shareId ? "item.unsplit" : "order.unsplit", { tableId: mesa!.id, shareId });
    if (!out.ok) toastAlert(out.error ?? "No se pudo deshacer");
  };

  const copyLink = async () => {
    if (!mesa) return;
    const link = `${publicBaseUrl()}/m/${mesa.id}?k=${mesa.clientToken ?? ""}`;
    try {
      await navigator.clipboard.writeText(link);
      toastSuccess("Enlace del menú copiado");
    } catch {
      window.prompt("Copia el enlace del menú para esta mesa:", link);
    }
  };

  // Anular se resuelve DENTRO del diálogo: un SweetAlert encima de un diálogo
  // Radix no recibe toques ni teclado (el diálogo los atrapa).
  const [voiding, setVoiding] = useState<{ id: string; reason: string } | null>(null);
  const doVoid = (id: string, item: OrderItem, reason: string) => {
    if (reason.trim().length < 3) return;
    voidItem(id, item.id, reason.trim());
    setVoiding(null);
    toastDone(`${item.name} anulado`);
  };
  // Igual que el servidor: lo pendiente lo anula el mesero; lo servido, caja o gerencia.
  const canVoid = (item: OrderItem) => canCharge || item.status === "pending";

  return (
    <>
    <Dialog open={!!mesa} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            {mesa?.label ?? "Mesa"}
            <Badge variant={isOpen ? "success" : "secondary"}>{isOpen ? "Abierta" : "Cerrada"}</Badge>
            {isOpen && pending.length > 0 && <Badge variant="warning">{groupShares(pending).length} por servir</Badge>}
          </DialogTitle>
          <DialogDescription>
            {mesa?.zone} · {mesa?.capacity} pax
            {order ? ` · abierta ${timeAgo(order.openedAt)}` : ""}
            {isOpen && mesa?.joinCode ? ` · PIN ${mesa.joinCode}` : ""}
            {isOpen ? ` · ${mesa?.waiter ? `mesero: ${mesa.waiter}` : "sin mesero asignado"}` : ""}
          </DialogDescription>
        </DialogHeader>

        {/* Resumen: lo pedido, lo entregado y lo que va de cuenta. */}
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="rounded-xl border p-2">
            <p className="text-lg font-semibold">{units(active)}</p>
            <p className="text-[11px] text-muted-foreground">Pedidos</p>
          </div>
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-2">
            <p className="text-lg font-semibold text-emerald-700">{units(served)}</p>
            <p className="text-[11px] text-emerald-700/80">Servidos</p>
          </div>
          <div
            className={cn(
              "rounded-xl border p-2",
              pending.length > 0 ? "border-amber-200 bg-amber-50/60" : "opacity-70",
            )}
          >
            <p className={cn("text-lg font-semibold", pending.length > 0 && "text-amber-700")}>
              {units(pending)}
            </p>
            <p className={cn("text-[11px] text-muted-foreground", pending.length > 0 && "text-amber-700/80")}>
              Por servir
            </p>
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 rounded-xl bg-muted/50 p-3">
          <div>
            <p className="text-xs text-muted-foreground">
              {order?.status === "closed" ? "Cuenta cobrada" : "Total de la cuenta"}
            </p>
            <p className="font-mono text-xl font-semibold text-emerald-700">{formatMinor(totalMinor)}</p>
            {rateMicro && totalMinor > 0 && (
              <p className="font-mono text-xs text-muted-foreground">
                {formatBs(usdMinorToBsMinor(totalMinor, rateMicro))} · tasa {formatRate(rateMicro)}
                {rate!.date ? ` (${formatRateDate(rate!.date)})` : ""}
              </p>
            )}
          </div>
          <div className="text-right text-xs text-muted-foreground">
            <p>Servido: <span className="font-mono">{formatMinor(servedMinor)}</span></p>
            <p>Por servir: <span className="font-mono">{formatMinor(pendingMinor)}</span></p>
          </div>
        </div>

        {isOpen && (
          <div className="flex flex-wrap gap-2">
            {pending.length + paidPending.length > 0 && (
              <Button
                size="sm"
                onClick={() => {
                  serveAll(mesa!.id);
                  toastDone(`${mesa!.label}: todo servido`);
                }}
              >
                <CheckCheck className="h-4 w-4" /> Servir todo
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={copyLink}>
              <Copy className="h-4 w-4" /> Copiar enlace
            </Button>
            <Button
              size="sm"
              variant="outline"
              title="Genera un PIN nuevo sin sacar a quien ya entró"
              onClick={() => rotateJoinCode(mesa!.id)}
            >
              <RefreshCw className="h-4 w-4" /> Nuevo PIN
            </Button>
            {canCharge && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  onOpenChange(false);
                  navigate("/caja");
                }}
              >
                <ReceiptText className="h-4 w-4" /> Cobrar en Caja
              </Button>
            )}
            {session && (
              <Button
                size="sm"
                variant="outline"
                title="La mesa queda a tu nombre: el mesero la ve en “Mis mesas” y la auditoría guarda quién la tomó"
                onClick={() => {
                  const mine = mesa?.waiter === session.name;
                  assignTable(mesa!.id, mine ? "" : session.name);
                  toastDone(mine ? "Mesa liberada" : `Ahora atiendes ${mesa!.label}`);
                }}
              >
                <UserPlus className="h-4 w-4" /> {mesa?.waiter === session.name ? "Liberar mesa" : "Asignarme"}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
              onClick={() => setClosing(isClosing ? null : { tableId: mesa!.id, reason: "" })}
            >
              <DoorClosed className="h-4 w-4" /> Cerrar mesa
            </Button>
            {hasServer() && active.length > 0 && (
              <Button size="sm" variant="outline" onClick={() => setSplitting({ item: null })}>
                <Users className="h-4 w-4" /> Partes iguales
              </Button>
            )}
            {hasServer() && divided && (
              <Button size="sm" variant="ghost" onClick={() => void undo()}>
                Deshacer divisiones
              </Button>
            )}
          </div>
        )}

        {isOpen && isClosing && (
          <form
            className="space-y-2 rounded-xl border border-destructive/40 bg-destructive/5 p-3 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              void doClose();
            }}
          >
            {!owes ? (
              <p>La mesa no debe nada. Al cerrarla, el PIN deja de servir y queda libre.</p>
            ) : canCharge ? (
              <>
                <p>
                  <strong>Quedan {formatMinor(totalMinor)} sin cobrar.</strong> Si la cierras así, el consumo se anula y queda en la
                  auditoría a tu nombre.
                </p>
                <input
                  autoFocus
                  value={closing!.reason}
                  onChange={(e) => setClosing({ tableId: mesa!.id, reason: e.target.value.slice(0, 60) })}
                  placeholder="Motivo: se fueron sin pagar, cortesía…"
                  aria-label="Motivo para cerrar sin cobrar"
                  className="h-9 w-full rounded-md border bg-background px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </>
            ) : (
              <p>
                <strong>Quedan {formatMinor(totalMinor)} por cobrar.</strong> Pide a caja que cobre: la mesa se cierra sola al pagar. Solo caja o
                gerencia puede cerrarla sin cobro.
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setClosing(null)}>
                Volver
              </Button>
              {(!owes || canCharge) && (
                <Button type="submit" size="sm" variant="destructive" disabled={owes && closing!.reason.trim().length < 3}>
                  {owes ? "Cerrar sin cobrar" : "Cerrar mesa"}
                </Button>
              )}
            </div>
          </form>
        )}

        {isOpen && people.length > 0 && (
          <div className="rounded-xl border p-3">
            <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Personas · {mesa?.mode === "individual" ? "cuentas separadas" : "cuenta compartida"}
            </p>
            <ul className="space-y-1 text-sm">
              {people.map((g) => (
                <li key={g.id || "none"} className="flex justify-between gap-3">
                  <span className="truncate">{g.name}</span>
                  <span className={cn("font-mono", g.paid && g.dueMinor === 0 && "text-emerald-700")}>
                    {g.paid && g.dueMinor === 0 ? "✓ pagó" : formatMinor(g.dueMinor)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {isOpen && paidPending.length > 0 && (
          <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            <strong>Pagado, falta servir:</strong> {groupShares(paidPending).map((row) => `${row.qty}× ${row.item.name}`).join(", ")}
          </p>
        )}

        {items.length === 0 ? (
          <div className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
            <CookingPot className="mx-auto mb-2 h-5 w-5" />
            <p>Todavía no hay nada pedido en esta mesa.</p>
            <p className="mt-1 text-xs">
              {isOpen
                ? "Cuando el cliente confirme su ronda, aparece aquí."
                : "Activa la mesa para que el cliente pueda pedir."}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {rounds.map(([round, list]) => (
              <div key={round}>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Ronda {round}
                </p>
                <ul className="space-y-1.5">
                  {groupShares(list).map(({ key, item, qty, totalMinor: rowMinor, parts }) => (
                    <li
                      key={key}
                      className={cn("space-y-1.5 rounded-xl border p-2.5", item.status === "voided" && "opacity-60")}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className={cn("truncate text-sm font-medium", item.status === "voided" && "line-through")}>
                            {qty}× {item.name}
                          </p>
                          {item.note && <p className="text-sm font-semibold text-amber-700">✎ {item.note}</p>}
                          {parts.length > 0 && (
                            <p className="text-xs text-muted-foreground">
                              Dividido: {parts.map((x) => `${nameOf(x.guestId)} ${formatMinor(x.unitPriceMinor)}`).join(" · ")}
                            </p>
                          )}
                          <p className="text-[11px] text-muted-foreground">
                            {formatMinor(item.share?.unitPriceMinor ?? item.unitPriceMinor)} c/u
                            {item.status === "served" && item.servedAt ? ` · servido ${timeAgo(item.servedAt)}` : ""}
                          </p>
                        </div>
                        <span className="shrink-0 font-mono text-sm">
                          {formatMinor(rowMinor)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <Badge
                          variant={
                            item.status === "served"
                              ? "success"
                              : item.status === "voided"
                                ? "destructive"
                                : "warning"
                          }
                        >
                          {ITEM_STATUS_LABEL[item.status]}
                        </Badge>
                        {isOpen && guests.length > 0 && parts.length === 0 && item.status !== "voided" && (
                          <select
                            value={item.guestId ?? ""}
                            onChange={(e) => assignItem(mesa!.id, item.id, e.target.value)}
                            aria-label={`A quién se le cobra ${item.name}`}
                            className="h-7 min-w-0 max-w-[9rem] flex-1 rounded-md border bg-background px-1.5 text-xs"
                          >
                            <option value="">Sin asignar</option>
                            {guests.map((g) => (
                              <option key={g.id} value={g.id}>
                                {g.name}
                              </option>
                            ))}
                          </select>
                        )}
                        <div className="flex items-center gap-1">
                          {isOpen && hasServer() && item.status !== "voided" && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2"
                              onClick={() => (parts.length > 0 ? void undo(key) : setSplitting({ item }))}
                            >
                              {parts.length > 0 ? "Juntar" : "Dividir"}
                            </Button>
                          )}
                          {isOpen && item.status !== "voided" && (
                            <Button
                              size="sm"
                              variant={item.status === "pending" ? "outline" : "ghost"}
                              className="h-7"
                              onClick={() => {
                                const marking = item.status === "pending";
                                setItemServed(mesa!.id, item.id, marking);
                                toastDone(marking ? `${item.name} servido` : `${item.name} vuelve a preparación`);
                              }}
                            >
                              {item.status === "pending" ? (
                                <>
                                  <Utensils className="h-3.5 w-3.5" /> Servido
                                </>
                              ) : (
                                "↺ Devolver"
                              )}
                            </Button>
                          )}
                          {isOpen && canVoid(item) && item.status !== "voided" && (
                            <button
                              type="button"
                              aria-label={`Anular ${item.name}`}
                              title="Anular (queda en auditoría)"
                              onClick={() => setVoiding(voiding?.id === item.id ? null : { id: item.id, reason: "" })}
                              className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                            >
                              <ShieldX className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                      {voiding?.id === item.id && (
                        <form
                          className="mt-2 flex gap-2"
                          onSubmit={(e) => {
                            e.preventDefault();
                            doVoid(mesa!.id, item, voiding.reason);
                          }}
                        >
                          <input
                            autoFocus
                            value={voiding.reason}
                            onChange={(e) => setVoiding({ id: item.id, reason: e.target.value.slice(0, 60) })}
                            placeholder="Motivo: se derramó, el cliente se fue…"
                            aria-label={`Motivo para anular ${item.name}`}
                            className="h-9 flex-1 rounded-md border bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          />
                          <Button type="submit" size="sm" variant="destructive" className="h-9" disabled={voiding.reason.trim().length < 3}>
                            Anular
                          </Button>
                        </form>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}

        {order?.status === "closed" && (order.payments?.length ?? 0) > 0 && (
          <div className="rounded-xl border p-3">
            <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Pagos{order.closedAt ? ` · ${timeAgo(order.closedAt)}` : ""}
            </p>
            {order.payments!.map((p) => (
              <div key={p.id} className="flex justify-between text-sm">
                <span>
                  {PAY_METHOD_LABEL[p.method] ?? p.method}
                  {p.reference && p.reference !== "—" ? ` · ${p.reference}` : ""}
                  {p.account && <span className="block text-xs text-muted-foreground">a {p.account.label}</span>}
                </span>
                <span className="text-right font-mono">
                  {p.currency === "VES" && p.originalMinor ? formatBs(p.originalMinor) : formatMinor(p.amountMinor)}
                  {p.currency === "VES" && p.fxRateMicro ? (
                    <span className="block text-[10px] text-muted-foreground">
                      = {formatMinor(p.amountMinor)} @ {formatRate(p.fxRateMicro)}
                    </span>
                  ) : null}
                </span>
              </div>
            ))}
          </div>
        )}

        {isOpen && picking && (
          <div className="space-y-2 rounded-xl border p-3">
            {guests.length > 0 && (
              <select
                value={guestTarget}
                onChange={(e) => setForGuest(e.target.value)}
                aria-label="Para quién es el pedido"
                className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
              >
                <option value="">Para la mesa (sin asignar)</option>
                {guests.map((g) => (
                  <option key={g.id} value={g.id}>
                    Para {g.name}
                  </option>
                ))}
              </select>
            )}
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar producto"
              className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
            />
            <input
              value={note}
              onChange={(e) => setNote(e.target.value.slice(0, 80))}
              placeholder="Nota (antes de tocar el producto): sin cebolla…"
              aria-label="Nota para el próximo producto"
              className={cn("h-9 w-full rounded-lg border border-input bg-background px-3 text-sm", note.trim() && "border-amber-400 bg-amber-50 font-medium")}
            />
            <div className="grid max-h-64 grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3">
              {menu.map((p) => (
                <button
                  key={p.id}
                  onClick={() => {
                    addItem(mesa!.id, p.id, guestTarget, note);
                    setNote("");
                    toastSuccess(`${p.name} → ${mesa!.label}`);
                  }}
                  className="rounded-lg border px-3 py-2 text-left text-sm transition-colors hover:bg-emerald-50 active:scale-[0.98]"
                >
                  <span className="block truncate font-medium">{p.name}</span>
                  <span className="num text-xs text-muted-foreground">{formatMinor(p.priceMinor)}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-wrap justify-end gap-2">
          {isOpen && (
            <Button size="sm" variant={picking ? "secondary" : "outline"} onClick={() => setPicking((v) => !v)}>
              <Plus className="h-4 w-4" /> {picking ? "Listo" : "Tomar pedido"}
            </Button>
          )}
          {mesa && !isOpen && (
            <Button size="sm" onClick={() => onActivate(mesa.id)}>
              Activar mesa
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={() => onOpenChange(false)}>
            Volver al salón
          </Button>
        </div>
      </DialogContent>
    </Dialog>
      <SplitDialog
        open={!!splitting && isOpen}
        onOpenChange={(v) => !v && setSplitting(null)}
        title={splitting?.item ? `Dividir ${splitting.item.name}` : "Dividir la cuenta en partes iguales"}
        description="El total no cambia. Cada parte se cobra por separado en Caja."
        totalMinor={splitting?.item ? wholeMinor(splitting.item) : totalMinor}
        rateMicro={rateMicro}
        guests={unpaidGuests}
        initial={splitting?.item ? (splitting.item.guestId ? [splitting.item.guestId] : []) : unpaidGuests.map((g) => g.id)}
        confirmLabel="Dividir"
        onConfirm={doSplit}
      />
    </>
  );
}

