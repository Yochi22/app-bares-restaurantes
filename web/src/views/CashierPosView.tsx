import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, BellRing, Calculator, Users, Plus, Printer, ReceiptText, Trash2 } from "lucide-react";
import { AlertsStrip } from "@/components/AlertsStrip";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { AppShell } from "@/components/AppShell";
import { PAY_METHOD_CURRENCY } from "@/lib/labels";
import { bsMinorToUsdMinor, formatBs, formatMinor, formatRate, usdMinorToBsMinor } from "@/lib/money";
import { SplitDialog } from "@/components/SplitDialog";
import { useAlertNotifications } from "@/lib/notify";
import { shareTag } from "@/lib/shares";
import { formatRateDate, isRateStale, todayCaracas } from "@/lib/rate";
import { useStore } from "@/lib/store";
import { toastAlert, toastSuccess } from "@/lib/swal";
import { hasServer, request } from "@/lib/sync";
import type { PayMethod, Payment } from "@/lib/types";
import { cn } from "@/lib/utils";

const methodOptions: { id: PayMethod; label: string }[] = [
  { id: "pago_movil", label: "Pago Móvil (Bs.)" },
  { id: "punto_venta", label: "Punto de Venta (Bs.)" },
  { id: "efectivo_bs", label: "Efectivo Bs." },
  { id: "efectivo_divisas", label: "Efectivo USD" },
  { id: "zelle", label: "Zelle (USD)" },
  { id: "usdt", label: "USDT" },
];

interface PayLine {
  method: PayMethod;
  amount: string;
  reference: string;
  /** Cuenta del local que recibió el Pago Móvil. */
  accountId?: string;
}

/** Los números de la referencia, sin espacios ni guiones. */
const refDigits = (text: string) => text.replace(/[\s-]/g, "");

export default function CashierPosView() {
  const orders = useStore((s) => s.orders);
  const mesas = useStore((s) => s.mesas);
  const alerts = useStore((s) => s.alerts);
  const payOrder = useStore((s) => s.payOrder);
  const rate = useStore((s) => s.rate);
  const rateMicro = rate && rate.bsPerUsdMicro > 0 ? rate.bsPerUsdMicro : null;
  const rateStale = isRateStale(rate);
  const settings = useStore((s) => s.settings);
  const fiscal = settings?.fiscal;
  const igtfRate = fiscal?.enabled && fiscal.igtfEnabled ? fiscal.igtfBps : 0;
  const [paying, setPaying] = useState(false);

  // La caja también oye y ve los llamados: no dependen del celular del mesero.
  useAlertNotifications();

  const openOrders = Object.values(orders).filter((o) => o.status === "open");
  const [selectedTableId, setSelectedTableId] = useState("");
  const [payLines, setPayLines] = useState<PayLine[]>([{ method: "zelle", amount: "", reference: "" }]);

  const activeOrder = openOrders.find((o) => o.tableId === selectedTableId) ?? openOrders[0];
  const activeMesa = activeOrder ? mesas.find((m) => m.id === activeOrder.tableId) : undefined;

  const liveItems = useMemo(() => (activeOrder?.items ?? []).filter((i) => i.status !== "voided"), [activeOrder]);
  // Qué parte se cobra: null = toda la mesa (y se cierra).
  const [part, setPart] = useState<{ orderId: string; ids: string[] } | null>(null);
  const partIds = part && part.orderId === activeOrder?.id ? new Set(part.ids) : null;
  const chosen = partIds ? liveItems.filter((i) => partIds.has(i.id)) : liveItems;
  const gross = chosen.reduce((a, i) => a + i.unitPriceMinor * i.qty, 0);
  const restMinor = liveItems.reduce((a, i) => a + i.unitPriceMinor * i.qty, 0) - gross;

  const guests = activeOrder?.guests ?? [];
  const people = [...guests, ...(guests.length > 0 ? [{ id: "", name: "Sin asignar" }] : [])]
    .map((g) => {
      const items = liveItems.filter((i) => (i.guestId ?? "") === g.id);
      return { id: g.id, name: g.name, ids: items.map((i) => i.id), dueMinor: items.reduce((a, i) => a + i.unitPriceMinor * i.qty, 0) };
    })
    .filter((g) => g.ids.length > 0);
  const nameOf = (id?: string) => guests.find((g) => g.id === id)?.name;
  const billCalls = alerts.filter((a) => a.type === "bill_request" && (a.status === "pending" || a.status === "acknowledged"));
  const askedFor = (guestId: string) =>
    billCalls.some((a) => a.tableId === activeOrder?.tableId && a.scope === "mine" && a.guestId === guestId);

  const [splitOpen, setSplitOpen] = useState(false);
  const unpaidGuests = guests.filter((g) => !g.paidAt);
  const doSplit = async (guestIds: string[], extra: number) => {
    const out = await request("order.split", { tableId: activeOrder!.tableId, guestIds, extra });
    if (!out.ok) return void toastAlert(out.error ?? "No se pudo dividir");
    setSplitOpen(false);
    choose(null);
    toastSuccess(`Cuenta dividida entre ${guestIds.length + extra}`);
  };
  const undoSplit = async () => {
    const out = await request("order.unsplit", { tableId: activeOrder!.tableId });
    if (out.ok) choose(null);
    else toastAlert(out.error ?? "No se pudo deshacer");
  };

  // Al cambiar lo que se cobra, los montos tecleados ya no valen.
  const choose = (ids: string[] | null) => {
    setPart(ids && activeOrder ? { orderId: activeOrder.id, ids } : null);
    setPayLines((ls) => ls.map((l) => ({ ...l, amount: "" })));
  };
  const toggle = (ids: string[]) => {
    const next = new Set(partIds ?? []);
    const all = ids.every((id) => next.has(id));
    ids.forEach((id) => (all ? next.delete(id) : next.add(id)));
    choose(next.size > 0 ? [...next] : null);
  };

  /** Monto tecleado → USD (centavos): la moneda canónica de la cuenta. */
  const toUsdMinor = (line: PayLine): number => {
    const minor = Math.round((Number(line.amount.replace(",", ".")) || 0) * 100);
    if (PAY_METHOD_CURRENCY[line.method] !== "VES") return minor;
    return rateMicro ? bsMinorToUsdMinor(minor, rateMicro) : 0;
  };

  const igtfOf = (foreignMinor: number) => Math.round((Math.min(foreignMinor, gross) * igtfRate) / 10_000);
  const foreignPaid = payLines.reduce((a, l) => (PAY_METHOD_CURRENCY[l.method] === "VES" ? a : a + toUsdMinor(l)), 0);
  const igtf = igtfOf(foreignPaid);
  const total = gross + igtf;
  const paidMinor = payLines.reduce((a, l) => a + toUsdMinor(l), 0);
  const remaining = total - paidMinor;
  const change = paidMinor > total ? paidMinor - total : 0;
  // Cobrar en bolívares sin tasa del día sería inventarse el precio: se bloquea.
  const missingRate = payLines.some((l) => PAY_METHOD_CURRENCY[l.method] === "VES" && !rateMicro);
  const accounts = settings?.mobileAccounts ?? [];
  // Con una sola cuenta no hay nada que elegir.
  const accountOf = (l: PayLine) => (accounts.length === 1 ? accounts[0] : accounts.find((a) => a.id === l.accountId));
  /** Qué le falta a un Pago Móvil para poder buscarlo después en el banco. */
  const mobileMissing = (l: PayLine): string | null => {
    if (l.method !== "pago_movil") return null;
    if (accounts.length > 0 && !accountOf(l)) return "Elige a qué cuenta llegó el pago móvil.";
    return /^\d{4,20}$/.test(refDigits(l.reference)) ? null : "Escribe la referencia del pago móvil (mínimo 4 números).";
  };
  const missingMobile = payLines.filter((l) => toUsdMinor(l) > 0).map(mobileMissing).find(Boolean);
  const canPay = total > 0 && paidMinor >= total && !missingRate && !missingMobile;

  const setLine = (index: number, patch: Partial<PayLine>) =>
    setPayLines((ls) => ls.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  const addLine = () => setPayLines((ls) => [...ls, { method: "zelle", amount: "", reference: "" }]);
  const removeLine = (index: number) => setPayLines((ls) => ls.filter((_, i) => i !== index));

  /** "Cubrir resto": rellena la línea con lo que falta, en SU moneda. */
  const fillRest = (index: number) => {
    const others = payLines.reduce((a, l, i) => (i === index ? a : a + toUsdMinor(l)), 0);
    const currency = PAY_METHOD_CURRENCY[payLines[index].method];
    const foreignOthers = payLines.reduce(
      (a, l, i) => (i === index || PAY_METHOD_CURRENCY[l.method] === "VES" ? a : a + toUsdMinor(l)),
      0,
    );
    let restUsd = Math.max(0, gross + igtfOf(foreignOthers) - others);
    if (currency !== "VES") {
      for (let k = 0; k < 4; k++) restUsd = Math.max(0, gross + igtfOf(foreignOthers + restUsd) - others);
    }
    const value = currency === "VES" && rateMicro ? usdMinorToBsMinor(restUsd, rateMicro) / 100 : restUsd / 100;
    setLine(index, { amount: value.toFixed(2) });
  };

  const doPay = async () => {
    if (!activeOrder || !canPay || paying) return;
    const payments = payLines
      .filter((l) => toUsdMinor(l) > 0)
      .map((l): Omit<Payment, "id"> & { accountId?: string } => {
        const originalMinor = Math.round((Number(l.amount.replace(",", ".")) || 0) * 100);
        const amountMinor = toUsdMinor(l);
        if (PAY_METHOD_CURRENCY[l.method] === "VES" && rate) {
          return {
            method: l.method,
            amountMinor,
            currency: "VES",
            originalMinor,
            fxRateMicro: rate.bsPerUsdMicro,
            fxDate: rate.date,
            reference: l.reference || "—",
            accountId: l.method === "pago_movil" ? accountOf(l)?.id : undefined,
          };
        }
        return { method: l.method, amountMinor, currency: "USD", reference: l.reference || "—" };
      });
    if (!hasServer()) {
      payOrder(activeOrder.tableId, payments);
      setPayLines([{ method: "zelle", amount: "", reference: "" }]);
      toastSuccess("Cuenta cobrada");
      return;
    }
    setPaying(true);
    const out = await request("order.pay", {
      tableId: activeOrder.tableId,
      payments,
      itemIds: partIds ? chosen.map((i) => i.id) : undefined,
    });
    setPaying(false);
    if (!out.ok) {
      toastAlert(out.error ?? "No se pudo cobrar");
      return;
    }
    setPayLines([{ method: "zelle", amount: "", reference: "" }]);
    setPart(null);
    // Un cobro parcial es una venta aparte: se toma la última cobrada de esa mesa.
    const doc = Object.values(useStore.getState().orders)
      .filter((o) => o.tableId === activeOrder.tableId && o.document)
      .sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0))[0]?.document;
    toastSuccess(doc ? `${doc.type === "factura" ? "Factura" : "Nota"} ${doc.series}-${doc.number}` : "Cuenta cobrada");
  };

  const closeSettled = async () => {
    if (!activeOrder) return;
    const out = await request("table.close", { tableId: activeOrder.tableId });
    if (out.ok) toastSuccess("Mesa cerrada");
    else toastAlert(out.error ?? "No se pudo cerrar la mesa");
  };

  const recent = Object.values(orders)
    .filter((o) => o.status === "closed" && o.document)
    .sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0))
    .slice(0, 6);

  const reprint = async (orderId: string) => {
    const out = await request("order.reprint", { orderId });
    if (out.ok) toastSuccess("Enviado a la impresora");
    else toastAlert(out.error ?? "No se pudo reimprimir");
  };

  const recentCard = recent.length > 0 && (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle>Últimos cobros</CardTitle>
        <Link to="/caja/corte" className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline">
          <Calculator className="h-3.5 w-3.5" /> Corte de caja
        </Link>
      </CardHeader>
      <CardContent className="divide-y p-0">
        {recent.map((o) => {
          const d = o.document!;
          return (
            <div key={o.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {d.tableLabel} <span className="num text-xs text-muted-foreground">{d.series}-{d.number}</span>
                </p>
                <p className="text-[11px] text-muted-foreground">
                  {d.type === "factura"
                    ? d.fiscalStatus === "issued"
                      ? `Factura · control ${d.controlNumber ?? "en impresora"}`
                      : d.fiscalStatus === "error"
                        ? `Factura sin emitir: ${d.fiscalError ?? "error"}`
                        : "Factura · enviando…"
                    : "Nota de consumo"}
                </p>
              </div>
              <span className="num">{formatMinor(d.totalMinor)}</span>
              <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => reprint(o.id)} aria-label="Reimprimir">
                <Printer className="h-4 w-4" />
              </Button>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );

  if (openOrders.length === 0) {
    return (
      <AppShell>
        <AlertsStrip />
        <div className="flex min-h-[60vh] flex-col items-center justify-center text-center">
          <p className="text-muted-foreground">No hay cuentas abiertas. Activa una mesa desde la pantalla de Salón.</p>
          <Link to="/caja/corte" className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-emerald-700 hover:underline">
            <Calculator className="h-4 w-4" /> Corte de caja
          </Link>
        </div>
        {recent.length > 0 && <div className="mx-auto max-w-md">{recentCard}</div>}
      </AppShell>
    );
  }

  return (
    <AppShell>
      <AlertsStrip />
      <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
        <section className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {openOrders.map((o) => {
              const mesa = mesas.find((m) => m.id === o.tableId);
              const isActive = activeOrder?.id === o.id;
              return (
                <button
                  key={o.id}
                  onClick={() => {
                    setSelectedTableId(o.tableId);
                    if (o.id !== activeOrder?.id) choose(null);
                  }}
                  className={`rounded-xl border px-4 py-2 text-sm font-medium transition-colors ${
                    isActive ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-accent"
                  }`}
                >
                  {billCalls.some((a) => a.tableId === o.tableId) && (
                    <BellRing className="mr-1 inline h-3.5 w-3.5 text-amber-500" aria-label="Pidió la cuenta" />
                  )}
                  {mesa?.label ?? o.tableId}
                  {mesa?.waiter && (
                    <span className="ml-1 text-[11px] font-normal opacity-70">· {mesa.waiter}</span>
                  )}
                </button>
              );
            })}
          </div>

          <section className="ticket rounded-t-xl border-x border-t px-6 pt-5 shadow-sm">
            <div className="mb-4 flex items-end justify-between">
              <div>
                <p className="eyebrow">{activeMesa?.waiter ? `Atiende ${activeMesa.waiter}` : "Sin mesero asignado"}</p>
                <h2 className="display mt-1 text-2xl">{activeMesa?.label}</h2>
              </div>
              <span className="num text-xs text-muted-foreground">{activeOrder?.id}</span>
            </div>
            {people.length > 0 && (
              <div className="mb-4">
                <p className="mb-1.5 text-xs text-muted-foreground">¿Qué se cobra ahora?</p>
                <div className="flex flex-wrap gap-2">
                  <PartChip active={!partIds} onClick={() => choose(null)} label="Toda la mesa" />
                  {people.map((g) => (
                    <PartChip
                      key={g.id || "none"}
                      active={!!partIds && g.ids.every((id) => partIds.has(id))}
                      onClick={() => toggle(g.ids)}
                      label={g.name}
                      amount={formatMinor(g.dueMinor)}
                      asked={!!g.id && askedFor(g.id)}
                    />
                  ))}
                </div>
              </div>
            )}
            {liveItems.length > 0 && hasServer() && (
              <div className="mb-4 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => setSplitOpen(true)}>
                  <Users className="h-4 w-4" /> Dividir en partes iguales
                </Button>
                {liveItems.some((i) => i.share) && (
                  <Button size="sm" variant="ghost" onClick={() => void undoSplit()}>
                    Deshacer división
                  </Button>
                )}
              </div>
            )}
            <div className="space-y-2">
              {liveItems.map((i) => (
                <label
                  key={i.id}
                  className={cn("flex cursor-pointer items-baseline gap-3 text-sm", partIds && !partIds.has(i.id) && "opacity-40")}
                >
                  <input
                    type="checkbox"
                    className="h-4 w-4 shrink-0 self-center accent-emerald-600"
                    checked={partIds?.has(i.id) ?? false}
                    onChange={() => toggle([i.id])}
                    aria-label={`Cobrar aparte ${i.name}`}
                  />
                  <span className="num w-7 text-muted-foreground">{i.qty}×</span>
                  <span className="flex-1">
                    {i.name}
                    {shareTag(i)}
                    {nameOf(i.guestId) && <span className="ml-1.5 text-xs text-muted-foreground">{nameOf(i.guestId)}</span>}
                  </span>
                  <span className="num">{formatMinor(i.unitPriceMinor * i.qty)}</span>
                </label>
              ))}
              {(activeOrder?.paid ?? []).map((x) => (
                <div key={x.orderId} className="flex items-baseline gap-3 text-sm text-emerald-700">
                  <span className="flex-1">
                    ✓ {x.names.join(", ") || "Parte"} pagó <span className="num text-xs opacity-70">{x.number}</span>
                  </span>
                  <span className="num">{formatMinor(x.totalMinor)}</span>
                </div>
              ))}
              <div className="rule-dashed flex items-center justify-between pt-3 font-semibold">
                <span>
                  {partIds ? "Parte a cobrar" : "Total"}
                  {partIds && <span className="block text-xs font-normal text-muted-foreground">Quedan {formatMinor(restMinor)} en la mesa</span>}
                </span>
                <span className="text-right">
                  <span className="num text-3xl">{formatMinor(total)}</span>
                  {rateMicro && (
                    <span className="block font-mono text-xs text-muted-foreground">
                      {formatBs(usdMinorToBsMinor(total, rateMicro))}
                    </span>
                  )}
                </span>
              </div>
            </div>
          </section>
        </section>

        <section className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Cobro combinado</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {!rateMicro ? (
                <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <p>
                    No hay tasa del día: la caja solo acepta divisas.{" "}
                    <Link to="/admin" className="font-semibold underline">
                      Cárgala en Gerencia
                    </Link>
                    .
                  </p>
                </div>
              ) : (
                <div
                  className={cn(
                    "rounded-xl border p-3 text-xs",
                    rateStale
                      ? "border-amber-200 bg-amber-50 text-amber-900"
                      : "border-emerald-200 bg-emerald-50 text-emerald-800",
                  )}
                >
                  <p className="font-semibold">Tasa del día: Bs. {formatRate(rate!.bsPerUsdMicro)} por USD</p>
                  <p className="opacity-80">
                    {rateStale
                      ? `Ojo: es la tasa del ${formatRateDate(rate!.date)}, no la de hoy. Confírmala antes de cobrar en bolívares.`
                      : `Cargada hoy${rate!.updatedBy ? ` por ${rate!.updatedBy}` : ""}. Cada cobro en Bs. guarda esta tasa.`}
                  </p>
                </div>
              )}

              {payLines.map((line, i) => {
                const currency = PAY_METHOD_CURRENCY[line.method];
                const lineUsd = toUsdMinor(line);
                return (
                  <div key={i} className="space-y-2 rounded-xl border p-3">
                  <div className="flex items-center gap-2">
                    <select
                      className="h-9 flex-1 rounded-lg border border-input bg-background px-2 text-sm"
                      value={line.method}
                      onChange={(e) => setLine(i, { method: e.target.value as PayMethod, reference: "", accountId: undefined })}
                    >
                      {methodOptions.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                    </select>
                    {payLines.length > 1 && (
                      <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => removeLine(i)}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1">
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        inputMode="decimal"
                        className="pr-12 font-mono"
                        placeholder={currency === "VES" ? "Monto en Bs." : "Monto en USD"}
                        value={line.amount}
                        onChange={(e) => setLine(i, { amount: e.target.value })}
                      />
                      <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[11px] font-semibold text-muted-foreground">
                        {currency === "VES" ? "Bs." : "USD"}
                      </span>
                    </div>
                    {line.method !== "pago_movil" && (
                      <Input placeholder="Ref." value={line.reference} onChange={(e) => setLine(i, { reference: e.target.value })} className="w-24" />
                    )}
                  </div>
                  {line.method === "pago_movil" && (
                    <div className="space-y-2">
                      {accounts.length > 0 ? (
                        <div role="radiogroup" aria-label="Cuenta que recibió el pago móvil" className="space-y-1">
                          <p className="text-xs font-semibold">¿A qué cuenta llegó?</p>
                          {accounts.map((a) => {
                            const on = accountOf(line)?.id === a.id;
                            return (
                              <button
                                key={a.id}
                                type="button"
                                role="radio"
                                aria-checked={on}
                                onClick={() => setLine(i, { accountId: a.id })}
                                className={cn(
                                  "flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-sm transition-colors",
                                  on ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-accent",
                                )}
                              >
                                <span className="min-w-0 truncate font-medium">{a.bank}</span>
                                <span className="num shrink-0 text-right text-xs opacity-80">
                                  {a.phone}
                                  {a.document && <span className="block">{a.document}</span>}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <p className="text-xs text-amber-700">Gerencia aún no ha cargado las cuentas de Pago Móvil (Ajustes).</p>
                      )}
                      <Input
                        inputMode="numeric"
                        className="font-mono"
                        placeholder="Referencia (obligatoria)"
                        aria-label="Referencia del pago móvil"
                        maxLength={24}
                        value={line.reference}
                        onChange={(e) => setLine(i, { reference: e.target.value.replace(/[^\d\s-]/g, "") })}
                      />
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-muted-foreground">
                      {currency === "VES"
                        ? lineUsd > 0
                          ? `≈ ${formatMinor(lineUsd)} con la tasa del día`
                          : "Se convierte con la tasa del día"
                        : lineUsd > 0
                          ? formatMinor(lineUsd)
                          : "En divisas"}
                    </span>
                    <button
                      type="button"
                      onClick={() => fillRest(i)}
                      className="rounded-md border px-2 py-1 font-medium text-muted-foreground transition-colors hover:bg-accent"
                    >
                      Cubrir resto
                    </button>
                  </div>
                  </div>
                );
              })}

              <Button variant="outline" size="sm" className="w-full" onClick={addLine}>
                <Plus className="h-4 w-4" /> Añadir pago
              </Button>

              <div className="space-y-1 rounded-xl bg-muted/50 p-3 text-sm">
                {igtf > 0 && (
                  <>
                    <div className="flex justify-between text-muted-foreground"><span>Consumo</span><span className="font-mono">{formatMinor(gross)}</span></div>
                    <div className="flex justify-between text-muted-foreground">
                      <span>IGTF {(igtfRate / 100).toFixed(0)} % (divisas)</span>
                      <span className="font-mono">{formatMinor(igtf)}</span>
                    </div>
                  </>
                )}
                <div className="flex justify-between">
                  <span>Total</span>
                  <span className="text-right">
                    <span className="font-mono font-semibold">{formatMinor(total)}</span>
                    {rateMicro && (
                      <span className="block font-mono text-[11px] text-muted-foreground">
                        {formatBs(usdMinorToBsMinor(total, rateMicro))}
                      </span>
                    )}
                  </span>
                </div>
                <div className="flex justify-between"><span>Pagado</span><span className="font-mono">{formatMinor(paidMinor)}</span></div>
                {remaining > 0 && (
                  <div className="flex justify-between text-amber-600">
                    <span>Pendiente</span>
                    <span className="text-right font-mono">
                      {formatMinor(remaining)}
                      {rateMicro && (
                        <span className="block text-[11px]">{formatBs(usdMinorToBsMinor(remaining, rateMicro))}</span>
                      )}
                    </span>
                  </div>
                )}
                {change > 0 && <div className="flex justify-between text-emerald-600"><span>Cambio</span><span className="font-mono">{formatMinor(change)}</span></div>}
              </div>

              <Button variant="brand" size="lg" className="w-full" disabled={!canPay || paying} onClick={doPay}>
                <ReceiptText className="h-4 w-4" /> {paying ? "Cobrando…" : `Cobrar ${formatMinor(total)}${partIds ? "" : " y cerrar mesa"}`}
              </Button>
              {liveItems.length === 0 && hasServer() && (
                <Button variant="outline" className="w-full" onClick={closeSettled}>
                  {(activeOrder?.paid?.length ?? 0) > 0 ? "Todo pagado: cerrar mesa" : "Sin consumo: cerrar mesa"}
                </Button>
              )}
              {missingMobile && !missingRate && <p className="text-center text-xs text-amber-700">{missingMobile}</p>}
              {missingRate && (
                <p className="text-center text-[11px] text-amber-700">
                  Cobrar en bolívares necesita la tasa del día (Gerencia → Tasa BCV).
                </p>
              )}
            </CardContent>
          </Card>

          <Card className="font-mono text-xs">
            <CardContent className="space-y-1 p-4">
              <p className="text-center font-semibold uppercase">{settings?.business.name ?? "BarraLAN"}</p>
              {settings?.business.rif && <p className="text-center">RIF {settings.business.rif}</p>}
              <p className="text-center">{fiscal?.enabled ? "Factura" : "Nota de Consumo"}</p>
              <div className="my-2 border-t border-dashed" />
              {chosen.map((i) => (
                <p key={i.id}>{i.qty}x {i.name}{shareTag(i)} ... {formatMinor(i.unitPriceMinor * i.qty)}</p>
              ))}
              <div className="my-2 border-t border-dashed" />
              {igtf > 0 && <p className="text-right">IGTF {formatMinor(igtf)}</p>}
              <p className="text-right font-semibold">TOTAL {formatMinor(total)}</p>
              {rateMicro && (
                <>
                  <p className="text-right">TOTAL {formatBs(usdMinorToBsMinor(total, rateMicro))}</p>
                  <p className="pt-1 text-center text-[10px]">
                    Tasa Bs. {formatRate(rateMicro)}/USD ·{" "}
                    {rate!.date === todayCaracas() ? "hoy" : formatRateDate(rate!.date)}
                  </p>
                </>
              )}
            </CardContent>
          </Card>
          {recentCard}
        </section>
      </div>
      <SplitDialog
        open={splitOpen}
        onOpenChange={setSplitOpen}
        title="Dividir en partes iguales"
        description="Cada parte queda a nombre de una persona y se cobra por separado."
        totalMinor={gross + restMinor}
        rateMicro={rateMicro}
        guests={unpaidGuests}
        initial={unpaidGuests.map((g) => g.id)}
        confirmLabel="Dividir"
        onConfirm={doSplit}
      />
    </AppShell>
  );
}

function PartChip({ active, onClick, label, amount, asked }: { active: boolean; onClick: () => void; label: string; amount?: string; asked?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "rounded-full border px-3 py-1.5 text-sm font-medium transition-colors",
        active ? "border-primary bg-primary text-primary-foreground" : asked ? "border-amber-400 bg-amber-50 text-amber-950" : "bg-card hover:bg-accent",
      )}
    >
      {asked && <BellRing className="mr-1 inline h-3.5 w-3.5" aria-label="Pidió su cuenta" />}
      {label}
      {amount && <span className="num ml-1.5 text-xs opacity-75">{amount}</span>}
    </button>
  );
}
