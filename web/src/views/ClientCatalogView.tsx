import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  BellRing,
  Check,
  ChevronDown,
  ChevronRight,
  Info,
  Lock,
  Minus,
  Pencil,
  Plus,
  ReceiptText,
  Search,
  ShieldAlert,
  ShoppingBag,
  Store,
  Users,
  UtensilsCrossed,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { BrandMark } from "@/components/BrandMark";
import { ProductThumb } from "@/components/ProductThumb";
import { SplitDialog } from "@/components/SplitDialog";
import { formatBs, formatMinor, formatRate, usdMinorToBsMinor } from "@/lib/money";
import { formatRateDate, isRateStale } from "@/lib/rate";
import { groupShares, perPerson } from "@/lib/shares";
import { vibrate } from "@/lib/sound";
import { matches } from "@/lib/text";
import { useStore } from "@/lib/store";
import { useBusinessName } from "@/lib/branding";
import { myGuestId, newGuestKey, savedGuestName, saveGuestName } from "@/lib/guest";
import { adoptTableLink, getServerInfo, joinAsGuest, joinTableRemote, request, resync } from "@/lib/sync";
import { toastAlert, toastSuccess } from "@/lib/swal";
import type { CallRequest, OrderItem, Product } from "@/lib/types";
import { cn } from "@/lib/utils";

export default function ClientCatalogView() {
  const { mesaId } = useParams();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const tokenParam = params.get("k") ?? "";

  const brandName = useBusinessName();
  const products = useStore((s) => s.products);
  const categories = useStore((s) => s.categories);
  const rate = useStore((s) => s.rate);
  const rateMicro = rate && rate.bsPerUsdMicro > 0 ? rate.bsPerUsdMicro : null;
  const bs = (usdMinor: number) => (rateMicro ? formatBs(usdMinorToBsMinor(usdMinor, rateMicro)) : null);
  const mesa = useStore((s) => s.mesas.find((m) => m.id === mesaId || m.stationId === mesaId));
  const viewerTable = useStore((s) => s.viewerTable);
  const tableId = mesa?.id ?? mesaId ?? "";
  const token = useMemo(() => {
    let stored = "";
    try {
      stored = localStorage.getItem(`barralan-join-${tableId}`) ?? "";
    } catch {
      stored = "";
    }
    // En modo local la mesa trae el token, así que se descarta uno viejo.
    if (mesa?.clientToken) {
      if (tokenParam && tokenParam === mesa.clientToken) return tokenParam;
      return stored || tokenParam;
    }
    // Con servidor el token no se publica: manda el del enlace; si no hay, el
    // que este dispositivo ya validó con el PIN.
    return tokenParam || stored;
  }, [tokenParam, mesa?.clientToken, tableId]);
  const order = useStore((s) => s.orders[tableId]);
  const guests = order?.guests ?? [];
  const guestId = myGuestId(tableId);
  const me = guests.find((g) => g.id === guestId);
  const allDrafts = useStore((s) => s.drafts[tableId]) ?? [];
  // Cada celular tiene su carrito: lo que otro está eligiendo no aparece aquí.
  const draft = allDrafts.filter((c) => c.guestId === me?.id);
  const alerts = useStore((s) => s.alerts);
  const addToDraft = useStore((s) => s.addToDraft);
  const setDraftQty = useStore((s) => s.setDraftQty);
  const confirmRound = useStore((s) => s.confirmRound);
  const callWaiter = useStore((s) => s.callWaiter);
  const joinTable = useStore((s) => s.joinTable);
  const joinGuestLocal = useStore((s) => s.joinGuestLocal);

  const [cat, setCat] = useState("all");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [pin, setPin] = useState("");
  const [pinError, setPinError] = useState("");
  const [name, setName] = useState(savedGuestName);
  const [entering, setEntering] = useState(false);
  const [billOpen, setBillOpen] = useState(false);
  const [query, setQuery] = useState("");
  /** Notas para cocina por producto; viajan al enviar el pedido. */
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [detail, setDetail] = useState<Product | null>(null);
  const [splitMenu, setSplitMenu] = useState(false);
  const [splitting, setSplitting] = useState<{ item: OrderItem | null } | null>(null);

  // Con servidor manda lo que él validó (`viewerTable`); en modo local se
  // compara contra el token de la mesa.
  const authorized =
    !!mesa &&
    mesa.status === "open" &&
    (viewerTable === mesa.id || (!!token && !!mesa.clientToken && token === mesa.clientToken));

  const canOrder = authorized && !!me;
  const individual = mesa?.mode === "individual";

  // Quien abre el enlace que le pasó el mesero entra sin escribir el PIN.
  useEffect(() => {
    if (!authorized && tokenParam && mesa?.status === "open") void adoptTableLink(mesa.id, tokenParam);
  }, [authorized, tokenParam, mesa?.id, mesa?.status]);

  // Para despedir a quien acaba de pagar en vez de decirle "mesa cerrada".
  const wasSeated = useRef(false);
  if (canOrder) wasSeated.current = true;

  const visibleProducts = products.filter((p) => p.active !== false && p.available !== false);
  // Al buscar se mira toda la carta, sin importar la categoría elegida.
  const searching = query.trim().length > 0;
  const catOf = (p: Product) => categories.find((c) => c.id === p.categoryId)?.name;
  const filtered = searching
    ? visibleProducts.filter((p) => matches(query, p.name, p.description, catOf(p)))
    : cat === "all"
      ? visibleProducts
      : visibleProducts.filter((p) => p.categoryId === cat);

  const draftLines = draft
    .map((c) => ({ ...c, product: products.find((p) => p.id === c.productId)! }))
    .filter((l) => l.product);
  const draftCount = draft.reduce((a, c) => a + c.qty, 0);
  const draftTotal = draftLines.reduce((a, l) => a + l.product.priceMinor * l.qty, 0);

  const confirmed = useMemo(
    () =>
      (order?.items ?? []).filter(
        (i) => i.status !== "voided" && (!individual || !i.guestId || i.guestId === me?.id),
      ),
    [order, individual, me?.id],
  );
  const mineTotal = confirmed.filter((i) => i.guestId && i.guestId === me?.id).reduce((a, i) => a + i.unitPriceMinor * i.qty, 0);
  const paidParts = (order?.paid ?? []).filter((x) => !individual || (me && x.guestIds.includes(me.id)));
  const onTheWay = (order?.paidItems ?? []).filter((i) => i.status === "pending" && i.guestId === me?.id);
  const people = guests
    .map((g) => ({
      ...g,
      totalMinor: confirmed.filter((i) => i.guestId === g.id).reduce((a, i) => a + i.unitPriceMinor * i.qty, 0),
    }))
    .filter((g) => g.totalMinor > 0);

  const myAlerts = alerts.filter(
    (a) =>
      a.tableId === tableId &&
      (a.status === "pending" || a.status === "acknowledged") &&
      (!a.guestId || a.scope === "table" || a.guestId === me?.id),
  );
  const billCall = myAlerts.find((a) => a.type === "bill_request");
  const waiterCall = myAlerts.find((a) => a.type === "call_waiter");
  // Vibra cuando el mesero o la caja responden.
  const replies = myAlerts.filter((a) => a.status === "acknowledged").map((a) => a.id).join();
  const lastReplies = useRef(replies);
  useEffect(() => {
    if (replies && replies !== lastReplies.current) vibrate([120, 80, 120]);
    lastReplies.current = replies;
  }, [replies]);
  const confirmedTotal = confirmed.reduce((a, i) => a + i.unitPriceMinor * i.qty, 0);
  const confirmedCount = groupShares(confirmed).reduce((a, row) => a + row.qty, 0);
  // Solo lo que pedí yo y nadie más ha tocado se puede dividir desde aquí.
  const mySplittable = groupShares(confirmed.filter((i) => (i.share ? i.share.by === me?.id && !i.share.staff : i.guestId === me?.id)))
    .filter((row) => !row.item.share || (order?.items ?? []).filter((i) => i.share?.id === row.key).length === row.item.share.of || individual);
  const canSplit = canOrder && !!getServerInfo();
  const unpaidGuests = guests.filter((g) => !g.paidAt);
  // Lo mismo pedido en varias rondas se muestra en una sola línea.
  const billLines = useMemo(() => {
    const map = new Map<string, { key: string; name: string; note?: string; qty: number; totalMinor: number; pending: number; parts: OrderItem[] }>();
    for (const row of groupShares(confirmed)) {
      const { item } = row;
      const key = row.parts.length ? row.key : `${item.productId}:${item.unitPriceMinor}:${item.note ?? ""}`;
      const left = item.share && row.parts.length < item.share.of ? ` (${row.parts.length}/${item.share.of})` : "";
      const line = map.get(key) ?? { key, name: item.name + left, note: item.note, qty: 0, totalMinor: 0, pending: 0, parts: row.parts };
      line.qty += row.qty;
      line.totalMinor += row.totalMinor;
      if (item.status === "pending") line.pending += row.qty;
      map.set(key, line);
    }
    return [...map.values()];
  }, [confirmed]);
  const BILL_PREVIEW = 4;
  const visibleBill = showAll ? billLines : billLines.slice(0, BILL_PREVIEW);

  if (wasSeated.current && (!mesa || mesa.status !== "open" || (!authorized && getServerInfo()))) {
    return (
      <CenteredCard
        icon={<Check className="h-7 w-7" />}
        title="Cuenta cerrada"
        text="¡Gracias por tu visita! Si quieres seguir pidiendo, avísale a tu mesero."
      />
    );
  }

  if (!mesa || mesa.status !== "open") {
    return (
      <CenteredCard
        icon={<Store className="h-7 w-7" />}
        title="Mesa cerrada"
        text="Esta mesa todavía no está activa. Pide al mesero que abra la cuenta para poder ordenar."
      />
    );
  }

  /** Abre la cuenta de esta persona dentro de la mesa. */
  const enterAs = async (tableToken: string) => {
    const clean = name.trim();
    saveGuestName(clean);
    if (!getServerInfo()) {
      joinGuestLocal(mesa.id, newGuestKey(mesa.id).split(".")[0], clean);
      return;
    }
    const known = (useStore.getState().orders[mesa.id]?.guests ?? []).some((g) => g.id === myGuestId(mesa.id));
    const out = await joinAsGuest(mesa.id, tableToken, clean, known);
    if (!out.ok) toastAlert(out.error ?? "No se pudo entrar a la mesa");
  };

  const doJoin = async () => {
    let joined: string | null = null;
    if (getServerInfo()) {
      // Con servidor el PIN se valida allá (con límite de intentos). El PIN no
      // viaja en la vista pública, así que el modo local no puede validarlo.
      const result = await joinTableRemote(mesa.id, pin);
      if (!result.ok || !result.token) {
        setPinError(result.error ?? "PIN incorrecto. Pide el PIN actual al mesero.");
        return;
      }
      joined = result.token;
      await resync();
    } else {
      joined = joinTable(mesa.id, pin);
    }
    if (!joined) {
      setPinError("PIN incorrecto. Pide el PIN actual al mesero.");
      return;
    }
    setPinError("");
    try {
      localStorage.setItem(`barralan-join-${mesa.id}`, joined);
    } catch {
      // Sin almacenamiento: el enlace con token seguirá sirviendo.
    }
    await enterAs(joined);
    navigate(`/m/${mesaId}?k=${joined}`, { replace: true });
  };

  const guarded = async (fn: () => Promise<void>) => {
    if (entering) return;
    setEntering(true);
    try {
      await fn();
    } finally {
      setEntering(false);
    }
  };

  const askBill = (scope: "mine" | "table", split?: CallRequest["split"]) => {
    callWaiter(mesa.id, "bill_request", token, scope, split);
    setBillOpen(false);
    setSplitting(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const onBill = () => {
    if (confirmedTotal === 0) return toastAlert("Todavía no hay nada que cobrar");
    if (individual) {
      return mineTotal > 0 ? askBill("mine") : toastAlert("Todavía no has pedido nada");
    }
    // Con varias personas en la mesa se pregunta qué parte se quiere pagar.
    if (guests.length > 1 && mineTotal > 0 && mineTotal < confirmedTotal) return setBillOpen(true);
    askBill("table");
  };

  const doSplit = async (guestIds: string[], extra: number) => {
    const item = splitting?.item;
    if (!item) return askBill("table", { guestIds, extra });
    const out = await request("share.split", { tableId, token, itemId: item.id, guestIds, extra });
    if (!out.ok) return void toastAlert(out.error ?? "No se pudo dividir");
    setSplitting(null);
    toastSuccess(`${item.name}: dividido entre ${guestIds.length + extra}`);
  };
  const undoSplit = async (shareId: string) => {
    const out = await request("share.merge", { tableId, token, shareId });
    if (!out.ok) toastAlert(out.error ?? "No se pudo deshacer");
  };
  const guestNameOf = (id?: string) => (id && id === me?.id ? "tú" : (guests.find((g) => g.id === id)?.name ?? "la mesa"));

  const qtyOf = (productId: string) => draft.find((c) => c.productId === productId)?.qty ?? 0;

  const doConfirm = async () => {
    if (sending) return;
    setSending(true);
    try {
      await confirmRound(tableId, token, notes);
      setNotes({});
      setSheetOpen(false);
      toastSuccess("Pedido enviado");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="min-h-screen bg-background pb-28">
      <header className="sticky top-0 z-30 border-b bg-background/90 backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 pb-2 pt-3">
          <BrandMark className="h-12 w-12" />
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
              {authorized ? <span className="live-dot" /> : <Lock className="h-3 w-3" />}
              <span className="truncate">{brandName}</span>
            </p>
            <h1 className="display mt-0.5 truncate text-2xl">{mesa.label}</h1>
          </div>
          <span className="num max-w-[45%] shrink-0 truncate rounded-md bg-primary px-2 py-1 text-xs font-medium text-primary-foreground">
            {!authorized ? "SOLO LECTURA" : me ? me.name : "CUENTA ABIERTA"}
          </span>
        </div>
        <div className="mx-auto max-w-3xl px-4 pb-1">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value.slice(0, 40));
                window.scrollTo({ top: 0 });
              }}
              enterKeyHint="search"
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              placeholder="Buscar en la carta"
              aria-label="Buscar en la carta"
              className="h-11 w-full rounded-full border bg-card pl-9 pr-11 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            />
            {query && (
              <button type="button" aria-label="Borrar búsqueda" onClick={() => setQuery("")} className="absolute right-0 top-0 flex h-11 w-11 items-center justify-center text-muted-foreground">
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
        <div className={cn("mx-auto flex max-w-3xl gap-5 overflow-x-auto px-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden", searching && "hidden")}>
          <Chip active={cat === "all"} onClick={() => setCat("all")}>
            Todo
          </Chip>
          {categories.map((c) => (
            <Chip key={c.id} active={cat === c.id} onClick={() => setCat(c.id)}>
              {c.name}
            </Chip>
          ))}
        </div>
      </header>
      <main className="mx-auto max-w-3xl space-y-6 px-4 py-5">
        <div className={cn("space-y-6 empty:hidden", searching && "hidden")}>
        {!authorized && (
          <section className="rounded-xl bg-primary p-5 text-primary-foreground">
            <div className="flex items-start gap-3">
              <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-brand" />
              <div className="text-sm">
                <p className="text-base font-bold">Pide el PIN a tu mesero</p>
                <p className="mt-0.5 text-white/60">
                  El mesero te lo dicta al activar la cuenta de {mesa.label}.
                </p>
              </div>
            </div>
            <NameInput value={name} onChange={setName} className="mt-3" />
            <div className="mt-2 flex items-center gap-2">
              <input
                value={pin}
                onChange={(e) => {
                  setPin(e.target.value.replace(/\D/g, "").slice(0, 4));
                  setPinError("");
                }}
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="PIN"
                aria-label="PIN de la mesa"
                className="num h-12 w-32 rounded-lg border-0 bg-white/10 px-3 text-center text-xl tracking-[0.45em] text-white placeholder:text-white/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              />
              <Button variant="brand" className="h-12 flex-1" onClick={() => void guarded(doJoin)} disabled={pin.length < 4 || entering}>
                Entrar a la mesa
              </Button>
            </div>
            {pinError && <p className="mt-2 text-xs font-medium text-rose-300">{pinError}</p>}
            <p className="mt-3 text-xs text-white/45">
              Cada visita usa un PIN distinto; por eso el QR de la mesa nunca cambia.
            </p>
          </section>
        )}

        {authorized && !me && (
          <section className="rounded-xl bg-primary p-5 text-primary-foreground">
            <p className="flex items-center gap-2 text-base font-bold">
              <Users className="h-5 w-5 text-brand" /> ¿A nombre de quién pedimos?
            </p>
            <p className="mt-0.5 text-sm text-white/60">
              {individual ? "Cada persona tiene su propia cuenta en esta mesa." : "Así se sabe qué pidió cada quien si dividen la cuenta."}
            </p>
            <div className="mt-3 flex items-center gap-2">
              <NameInput value={name} onChange={setName} className="flex-1" />
              <Button variant="brand" className="h-12" disabled={entering} onClick={() => void guarded(() => enterAs(token))}>
                Entrar
              </Button>
            </div>
          </section>
        )}

        {authorized && billCall && (
          <CallStatus
            call={billCall}
            totalMinor={billCall.scope === "mine" || billCall.split?.done ? mineTotal : confirmedTotal}
            rateMicro={rateMicro}
          />
        )}
        {authorized && waiterCall && <CallStatus call={waiterCall} />}

        {authorized && paidParts.length > 0 && (
          <ul className="space-y-1.5 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900" aria-live="polite">
            {paidParts.map((x) => (
              <li key={x.orderId} className="flex items-baseline justify-between gap-3">
                <span className="flex items-center gap-1.5 font-semibold">
                  <Check className="h-4 w-4 shrink-0" />
                  {me && x.guestIds.includes(me.id) ? "Tu parte está pagada. ¡Gracias!" : `${x.names.join(", ") || "Una parte"} ya pagó`}
                </span>
                <span className="num text-right">
                  {formatMinor(x.totalMinor)}
                  {rateMicro && <span className="block text-xs opacity-70">{bs(x.totalMinor)}</span>}
                </span>
              </li>
            ))}
            {onTheWay.length > 0 && (
              <li className="text-xs opacity-75">Todavía por llegar: {onTheWay.map((i) => `${i.qty}× ${i.name}`).join(", ")}</li>
            )}
          </ul>
        )}

        {confirmed.length > 0 && (
          <section className="ticket rounded-t-lg border-x border-t px-4 pt-4 shadow-sm">
            <div className="flex items-baseline justify-between">
              <h2 className="eyebrow">
                {individual || guests.length < 2 ? "Tu cuenta" : "Cuenta de la mesa"} · {confirmedCount} {confirmedCount === 1 ? "ítem" : "ítems"}
              </h2>
              <span className="num text-xs text-muted-foreground">{mesa.stationId}</span>
            </div>
            <ul className="mt-3 space-y-2">
              {visibleBill.map((l) => (
                <li key={l.key} className="flex items-baseline gap-2 text-sm">
                  <span className="num w-7 shrink-0 text-muted-foreground">{l.qty}×</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{l.name}</span>
                    {l.note && <span className="block text-xs text-muted-foreground">✎ {l.note}</span>}
                    {l.parts.length > 0 && (
                      <span className="block text-xs text-muted-foreground">
                        Dividido: {l.parts.map((x) => `${guestNameOf(x.guestId)} ${formatMinor(x.unitPriceMinor)}`).join(" · ")}
                        {canSplit && !l.parts[0].share!.staff && l.parts.some((x) => x.guestId === me?.id || x.share!.by === me?.id) && (
                          <button type="button" className="ml-2 py-1 font-semibold text-foreground underline" onClick={() => void undoSplit(l.key)}>
                            Deshacer
                          </button>
                        )}
                      </span>
                    )}
                    <span className={cn("text-xs", l.pending === 0 ? "text-emerald-700" : "text-amber-600")}>
                      {l.pending === 0
                        ? "✓ servido"
                        : l.pending === l.qty
                          ? "● en preparación"
                          : `● ${l.pending} en preparación`}
                    </span>
                  </span>
                  <span className="num shrink-0 text-right">
                    {formatMinor(l.totalMinor)}
                    {rateMicro && <span className="block text-xs text-muted-foreground">{bs(l.totalMinor)}</span>}
                  </span>
                </li>
              ))}
            </ul>
            {billLines.length > BILL_PREVIEW && (
              <button
                onClick={() => setShowAll((v) => !v)}
                className="mt-3 flex w-full items-center justify-center gap-1 rounded-lg bg-muted/60 py-2 text-xs font-semibold text-muted-foreground"
              >
                {showAll ? "Ver menos" : `Ver la cuenta completa (${billLines.length - BILL_PREVIEW} más)`}
                <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", showAll && "rotate-180")} />
              </button>
            )}
            {!individual && guests.length > 1 && people.length > 0 && (
              <ul className="rule-dashed mt-3 space-y-1 pt-3 text-xs text-muted-foreground">
                {people.map((g) => (
                  <li key={g.id} className="flex justify-between">
                    <span className={cn(g.id === me?.id && "font-semibold text-foreground")}>
                      {g.name}
                      {g.id === me?.id ? " (tú)" : ""}
                    </span>
                    <span className="num text-right">
                      {formatMinor(g.totalMinor)}
                      {rateMicro && <span className="ml-2 opacity-75">{bs(g.totalMinor)}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {individual && confirmed.some((i) => !i.guestId) && (
              <p className="mt-3 text-xs text-amber-700">Incluye pedidos de la mesa sin asignar. Dile al mesero de quién son.</p>
            )}
            <div className="rule-dashed mt-3 flex items-baseline justify-between pt-3">
              <span className="text-sm font-semibold">{(order?.paid?.length ?? 0) > 0 && !individual ? "Falta por pagar" : "Total"}</span>
              <span className="num text-right text-xl font-semibold">
                {formatMinor(confirmedTotal)}
                {rateMicro && <span className="block text-sm font-normal text-muted-foreground">{bs(confirmedTotal)}</span>}
              </span>
            </div>
            {canSplit && (mySplittable.length > 0 || !individual) && (
              <button
                type="button"
                onClick={() => setSplitMenu(true)}
                className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-lg border bg-card text-sm font-semibold active:scale-[0.99]"
              >
                <Users className="h-4 w-4" /> Dividir
              </button>
            )}
          </section>
        )}

        {canOrder && (
          <div className="grid grid-cols-2 gap-2">
            <Button
              variant="outline"
              className="h-12"
              disabled={waiterCall?.status === "pending"}
              onClick={() => callWaiter(mesa.id, "call_waiter", token)}
            >
              <BellRing className="h-4 w-4" />{" "}
              {!waiterCall ? "Llamar mesero" : waiterCall.status === "pending" ? "Mesero avisado" : "Llamar otra vez"}
            </Button>
            <Button
              variant="outline"
              className="h-12"
              disabled={billCall?.status === "pending"}
              onClick={onBill}
            >
              <ReceiptText className="h-4 w-4" />{" "}
              {!billCall ? "Pedir cuenta" : billCall.status === "pending" ? "Cuenta pedida" : "Pedir otra vez"}
            </Button>
          </div>
        )}
        </div>
        <div className="flex items-end justify-between">
          <h2 className="display text-2xl">{searching ? "Resultados" : "La carta"}</h2>
          <p className="num text-right text-xs text-muted-foreground">
            {rateMicro && <span className="block">{isRateStale(rate) ? `Tasa del ${formatRateDate(rate!.date)}` : "Tasa del día"}: Bs. {formatRate(rateMicro)}</span>}
            {filtered.length} {filtered.length === 1 ? "opción" : "opciones"}
          </p>
        </div>

        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed py-14 text-center text-muted-foreground">
            <UtensilsCrossed className="h-8 w-8" />
            <p className="mt-2 text-sm">{searching ? `Nada en la carta con “${query.trim()}”.` : "No hay productos en esta categoría."}</p>
          </div>
        ) : (
          <ul className="divide-y rounded-xl border bg-card">
            {filtered.map((p) => {
              const qty = qtyOf(p.id);
              const catName = catOf(p);
              return (
                <li key={p.id} className={cn("flex items-center gap-3 p-3", qty > 0 && "bg-brand/[0.04]")}>
                  <button type="button" onClick={() => setDetail(p)} aria-label={`Ver ${p.name}`} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                  <ProductThumb name={p.name} imageUrl={p.imageUrl} hint={catName} className={cn("shrink-0", p.imageUrl ? "h-24 w-24" : "h-16 w-16")} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold leading-tight">{p.name}</p>
                    {p.description && <p className="line-clamp-2 text-xs text-muted-foreground">{p.description}</p>}
                    <p className="num mt-1 text-sm font-medium">
                      {formatMinor(p.priceMinor)}
                      {rateMicro && <span className="ml-2 text-xs font-normal text-muted-foreground">{bs(p.priceMinor)}</span>}
                    </p>
                  </div>
                  </button>
                  {!canOrder ? null : qty === 0 ? (
                    <Button
                      size="icon"
                      variant="outline"
                      className="h-11 w-11 shrink-0 rounded-full"
                      aria-label={`Añadir ${p.name}`}
                      onClick={() => addToDraft(tableId, p.id, token)}
                    >
                      <Plus className="h-5 w-5" />
                    </Button>
                  ) : (
                    <div className="flex shrink-0 items-center rounded-full bg-primary text-primary-foreground">
                      <button
                        className="flex h-11 w-10 items-center justify-center"
                        aria-label={`Quitar ${p.name}`}
                        onClick={() => setDraftQty(tableId, p.id, qty - 1, token)}
                      >
                        <Minus className="h-4 w-4" />
                      </button>
                      <span className="num w-5 text-center text-sm font-semibold">{qty}</span>
                      <button
                        className="flex h-11 w-10 items-center justify-center"
                        aria-label={`Agregar ${p.name}`}
                        onClick={() => addToDraft(tableId, p.id, token)}
                      >
                        <Plus className="h-4 w-4" />
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </main>
      <div className="fixed inset-x-0 bottom-0 z-30 bg-gradient-to-t from-background via-background/95 to-transparent pt-4">
        <div className="mx-auto max-w-3xl px-4 py-3">
          {canOrder && draftCount > 0 && (
            <p className="mx-auto mb-2 flex w-fit items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-medium text-amber-800 shadow-sm">
              <Info className="h-3.5 w-3.5" /> Tu pedido todavía no se ha enviado
            </p>
          )}
          {canOrder ? (
            <button
              onClick={() => setSheetOpen(true)}
              disabled={draftCount === 0}
              className="flex h-14 w-full items-center gap-3 rounded-full bg-brand px-5 text-brand-foreground transition active:scale-[0.99] disabled:bg-muted disabled:text-muted-foreground"
            >
              <span className="relative">
                <ShoppingBag className="h-5 w-5" />
                {draftCount > 0 && (
                  <span className="num absolute -right-2 -top-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                    {draftCount}
                  </span>
                )}
              </span>
              <span className="flex-1 text-left font-semibold">
                {draftCount === 0 ? "Toca + para elegir de la carta" : "Revisar y enviar"}
              </span>
              {draftCount > 0 && (
                <span className="num text-right font-semibold leading-tight">
                  {formatMinor(draftTotal)}
                  {rateMicro && <span className="block text-xs font-normal opacity-80">{bs(draftTotal)}</span>}
                </span>
              )}
              {draftCount > 0 && <ChevronRight className="h-5 w-5 shrink-0" />}
            </button>
          ) : (
            <div className="flex items-center justify-center gap-2 rounded-full border bg-card py-3 text-sm text-muted-foreground">
              <Lock className="h-4 w-4" />{" "}
              {authorized ? "Escribe tu nombre para empezar a pedir" : "Con el PIN de la mesa puedes pedir desde aquí"}
            </div>
          )}
        </div>
      </div>

      <Dialog open={sheetOpen && canOrder} onOpenChange={setSheetOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Tu pedido</DialogTitle>
            <DialogDescription>Revisa las cantidades. Al enviarlo pasa a la barra y ya no se puede cambiar desde aquí.</DialogDescription>
          </DialogHeader>
          <ul className="max-h-[50vh] space-y-2 overflow-y-auto">
            {draftLines.map((l) => (
              <li key={l.productId} className="rounded-xl bg-muted/50 p-2.5">
                <div className="flex items-center gap-3">
                <ProductThumb name={l.product.name} imageUrl={l.product.imageUrl} className="h-10 w-10" />
                <span className="flex-1 truncate text-sm font-medium">{l.product.name}</span>
                <div className="flex items-center gap-1 rounded-full border bg-background">
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-7 w-7 rounded-full"
                    aria-label={`Quitar ${l.product.name}`}
                    onClick={() => setDraftQty(tableId, l.productId, l.qty - 1, token)}
                  >
                    <Minus className="h-3.5 w-3.5" />
                  </Button>
                  <span className="w-5 text-center num text-sm">{l.qty}</span>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-7 w-7 rounded-full"
                    aria-label={`Agregar ${l.product.name}`}
                    onClick={() => addToDraft(tableId, l.productId, token)}
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </Button>
                </div>
                <span className="w-24 text-right num text-sm">
                  {formatMinor(l.product.priceMinor * l.qty)}
                  {rateMicro && <span className="block text-xs text-muted-foreground">{bs(l.product.priceMinor * l.qty)}</span>}
                </span>
                </div>
                <label className="mt-2 flex items-center gap-2 rounded-lg border bg-background px-2.5 focus-within:ring-2 focus-within:ring-brand">
                  <Pencil className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <input
                    value={notes[l.productId] ?? ""}
                    onChange={(e) => setNotes((n) => ({ ...n, [l.productId]: e.target.value.slice(0, 80) }))}
                    placeholder="Nota: sin cebolla, término medio…"
                    aria-label={`Nota para ${l.product.name}`}
                    className="h-10 w-full bg-transparent text-sm focus:outline-none"
                  />
                </label>
              </li>
            ))}
          </ul>
          <div className="flex items-center justify-between border-t pt-3 font-semibold">
            <span>Total</span>
            <span className="num text-right text-lg">
              {formatMinor(draftTotal)}
              {rateMicro && <span className="block text-sm font-normal text-muted-foreground">{bs(draftTotal)}</span>}
            </span>
          </div>
          <DialogFooter>
            <Button variant="outline" className="h-12" onClick={() => setSheetOpen(false)}>
              Agregar algo más
            </Button>
            <Button variant="brand" className="h-12" onClick={doConfirm} disabled={draftCount === 0 || sending}>
              {sending ? "Enviando…" : "Enviar pedido"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={billOpen && canOrder} onOpenChange={setBillOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>¿Qué quieres pagar?</DialogTitle>
            <DialogDescription>Si pagas solo lo tuyo, la cuenta de los demás sigue abierta.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            {([
              ["mine", "Solo lo mío", mineTotal],
              ["table", "Toda la mesa", confirmedTotal],
            ] as const)
              .filter(([scope]) => scope === "table" || mineTotal > 0)
              .map(([scope, label, amount]) => (
              <button
                key={scope}
                onClick={() => askBill(scope)}
                className="flex w-full items-center justify-between rounded-xl border p-4 text-left transition-colors hover:bg-accent active:scale-[0.99]"
              >
                <span className="font-semibold">{label}</span>
                <span className="num text-right text-lg font-semibold">
                  {formatMinor(amount)}
                  {rateMicro && <span className="block text-xs font-normal text-muted-foreground">{bs(amount)}</span>}
                </span>
              </button>
            ))}
            {canSplit && (
              <button
                onClick={() => {
                  setBillOpen(false);
                  setSplitting({ item: null });
                }}
                className="flex w-full items-center justify-between rounded-xl border p-4 text-left font-semibold transition-colors hover:bg-accent active:scale-[0.99]"
              >
                En partes iguales <ChevronRight className="h-4 w-4 text-muted-foreground" />
              </button>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={splitMenu && canSplit} onOpenChange={setSplitMenu}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>¿Qué quieren dividir?</DialogTitle>
            <DialogDescription>El total no cambia: solo se reparte entre varias personas.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            {!individual && (
              <SplitOption
                label="Toda la cuenta"
                hint="En partes iguales. Le avisamos al mesero y él la divide."
                amount={formatMinor(confirmedTotal)}
                onClick={() => {
                  setSplitMenu(false);
                  setSplitting({ item: null });
                }}
              />
            )}
            {mySplittable.map((row) => (
              <SplitOption
                key={row.key}
                label={`${row.qty}× ${row.item.name}`}
                hint={row.item.share ? `Ya dividido entre ${row.item.share.of}` : "Lo pediste tú"}
                amount={formatMinor(row.item.share ? row.item.share.unitPriceMinor * row.item.share.qty : row.totalMinor)}
                onClick={() => {
                  setSplitMenu(false);
                  setSplitting({ item: row.item });
                }}
              />
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <SplitDialog
        open={!!splitting && canSplit}
        onOpenChange={(v) => !v && setSplitting(null)}
        title={splitting?.item ? `Dividir ${splitting.item.name}` : "Cuenta en partes iguales"}
        description={splitting?.item ? "Cada quien verá su parte en su cuenta." : "¿Entre cuántos pagan toda la mesa?"}
        totalMinor={
          !splitting?.item
            ? confirmedTotal
            : splitting.item.share
              ? splitting.item.share.unitPriceMinor * splitting.item.share.qty
              : splitting.item.unitPriceMinor * splitting.item.qty
        }
        rateMicro={rateMicro}
        guests={unpaidGuests}
        initial={splitting?.item ? (me ? [me.id] : []) : unpaidGuests.map((g) => g.id)}
        fixed={splitting?.item ? me?.id : undefined}
        confirmLabel={splitting?.item ? "Dividir" : "Pedir la cuenta así"}
        onConfirm={doSplit}
      />

      <Dialog open={!!detail} onOpenChange={(v) => !v && setDetail(null)}>
        <DialogContent className="max-h-[92vh] overflow-y-auto">
          {detail && (
            <>
              <ProductThumb name={detail.name} imageUrl={detail.imageUrl} hint={catOf(detail)} className="aspect-[4/3] w-full" rounded="rounded-xl" />
              <DialogHeader>
                <DialogTitle className="text-xl">{detail.name}</DialogTitle>
                <DialogDescription>{detail.description || catOf(detail)}</DialogDescription>
              </DialogHeader>
              <p className="num text-xl font-semibold">
                {formatMinor(detail.priceMinor)}
                {rateMicro && <span className="ml-2 text-sm font-normal text-muted-foreground">{bs(detail.priceMinor)}</span>}
              </p>
              {canOrder && (
                <Button
                  variant="brand"
                  className="h-12 w-full"
                  onClick={() => {
                    addToDraft(tableId, detail.id, token);
                    setDetail(null);
                  }}
                >
                  <Plus className="h-4 w-4" /> Agregar a mi pedido
                </Button>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SplitOption({ label, hint, amount, onClick }: { label: string; hint: string; amount: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="flex w-full items-center justify-between gap-3 rounded-xl border p-4 text-left transition-colors hover:bg-accent active:scale-[0.99]">
      <span className="min-w-0">
        <span className="block truncate font-semibold">{label}</span>
        <span className="block text-xs text-muted-foreground">{hint}</span>
      </span>
      <span className="num shrink-0 font-semibold">{amount}</span>
    </button>
  );
}

function NameInput({ value, onChange, className }: { value: string; onChange: (v: string) => void; className?: string }) {
  return (
    <input
      value={value}
      onChange={(e) => onChange(e.target.value.slice(0, 24))}
      autoComplete="given-name"
      placeholder="Tu nombre"
      aria-label="Tu nombre"
      className={cn(
        "h-12 w-full rounded-lg border-0 bg-white/10 px-3 text-base text-white placeholder:text-white/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
        className,
      )}
    />
  );
}

/** Qué pasó con lo que pidió el cliente: avisado → el mesero viene / pasa por caja. */
function CallStatus({ call, totalMinor, rateMicro }: { call: CallRequest; totalMinor?: number; rateMicro?: number | null }) {
  // Ya dividida por el personal: `totalMinor` es lo de esta persona, no hay que repartirlo otra vez.
  const parts = call.split && !call.split.done ? call.split.guestIds.length + call.split.extra : 1;
  const amount = totalMinor === undefined ? undefined : perPerson(totalMinor, parts);
  const answered = call.status === "acknowledged";
  const isBill = call.type === "bill_request";
  const who = call.by || "Tu mesero";
  const title = !answered
    ? isBill
      ? "Cuenta pedida"
      : "Mesero avisado"
    : call.reply === "cashier"
      ? "Ya puedes pasar por caja"
      : `${who} va para tu mesa`;
  const text = !answered
    ? isBill
      ? "Avisamos al mesero y a la caja. Aquí te decimos en cuanto respondan."
      : "Aquí te decimos en cuanto responda."
    : isBill
      ? "Ten a mano tu forma de pago."
      : "Ya vio tu llamado.";
  return (
    <section
      role="status"
      className={cn(
        "flex items-start gap-3 rounded-xl border p-4",
        answered ? "border-emerald-300 bg-emerald-50 text-emerald-950" : "border-amber-300 bg-amber-50 text-amber-950",
      )}
    >
      {isBill ? <ReceiptText className="mt-0.5 h-5 w-5 shrink-0" /> : <BellRing className="mt-0.5 h-5 w-5 shrink-0" />}
      <div className="min-w-0 flex-1">
        <p className="font-bold">{title}</p>
        <p className="text-sm opacity-75">{text}</p>
      </div>
      {amount !== undefined && (
        <p className="num shrink-0 text-right font-semibold">
          {formatMinor(amount)}
          {rateMicro && <span className="block text-xs font-normal opacity-80">{formatBs(usdMinorToBsMinor(amount, rateMicro))}</span>}
          <span className="block text-[11px] font-normal opacity-70">{parts > 1 ? `cada uno, entre ${parts}` : call.split?.done ? "tu parte" : call.scope === "mine" ? "solo lo tuyo" : "toda la mesa"}</span>
        </p>
      )}
    </section>
  );
}

function CenteredCard({ icon, title, text }: { icon: ReactNode; title: string; text: string }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-6 text-center">
      <div className="max-w-sm space-y-3">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
          {icon}
        </div>
        <h1 className="text-xl font-semibold">{title}</h1>
        <p className="text-sm text-muted-foreground">{text}</p>
      </div>
    </div>
  );
}

function Chip({ active, onClick, children }: { active?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "shrink-0 border-b-2 pb-2.5 pt-1 text-sm font-semibold transition-colors",
        active ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}




