import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  BellRing,
  Check,
  Lock,
  Minus,
  Plus,
  ReceiptText,
  ShieldAlert,
  ShoppingBag,
  Store,
  UtensilsCrossed,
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
import { ProductThumb } from "@/components/ProductThumb";
import { formatMinor } from "@/lib/money";
import { useStore } from "@/lib/store";
import { useBranding } from "@/lib/branding";
import { getServerInfo, joinTableRemote, resync } from "@/lib/sync";
import { confirmDialog, toastSuccess } from "@/lib/swal";
import { cn } from "@/lib/utils";

export default function ClientCatalogView() {
  const { mesaId } = useParams();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const tokenParam = params.get("k") ?? "";

  const brandName = useBranding((s) => s.name);
  const products = useStore((s) => s.products);
  const categories = useStore((s) => s.categories);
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
  const draft = useStore((s) => s.drafts[tableId]) ?? [];
  const order = useStore((s) => s.orders[tableId]);
  const addToDraft = useStore((s) => s.addToDraft);
  const setDraftQty = useStore((s) => s.setDraftQty);
  const confirmRound = useStore((s) => s.confirmRound);
  const callWaiter = useStore((s) => s.callWaiter);
  const joinTable = useStore((s) => s.joinTable);

  const [cat, setCat] = useState("all");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [pin, setPin] = useState("");
  const [pinError, setPinError] = useState("");

  // Con servidor manda lo que él validó (`viewerTable`); en modo local se
  // compara contra el token de la mesa.
  const authorized =
    !!mesa &&
    mesa.status === "open" &&
    (viewerTable === mesa.id || (!!token && !!mesa.clientToken && token === mesa.clientToken));

  const visibleProducts = products.filter((p) => p.active !== false && p.available !== false);
  const filtered = cat === "all" ? visibleProducts : visibleProducts.filter((p) => p.categoryId === cat);

  const draftLines = draft
    .map((c) => ({ ...c, product: products.find((p) => p.id === c.productId)! }))
    .filter((l) => l.product);
  const draftCount = draft.reduce((a, c) => a + c.qty, 0);
  const draftTotal = draftLines.reduce((a, l) => a + l.product.priceMinor * l.qty, 0);

  const confirmed = useMemo(
    () => (order?.items ?? []).filter((i) => i.status !== "voided"),
    [order],
  );
  const confirmedTotal = confirmed.reduce((a, i) => a + i.unitPriceMinor * i.qty, 0);
  const confirmedCount = confirmed.reduce((a, i) => a + i.qty, 0);

  if (!mesa || mesa.status !== "open") {
    return (
      <CenteredCard
        icon={<Store className="h-7 w-7" />}
        title="Mesa cerrada"
        text="Esta mesa todavía no está activa. Pide al mesero que abra la cuenta para poder ordenar."
      />
    );
  }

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
    navigate(`/m/${mesaId}?k=${joined}`, { replace: true });
  };

  const qtyOf = (productId: string) => draft.find((c) => c.productId === productId)?.qty ?? 0;

  const doConfirm = async () => {
    const result = await confirmDialog(
      "¿Confirmar esta ronda?",
      "Los ítems quedarán bloqueados y se enviarán a barra/cocina. No podrás editarlos después.",
      "Confirmar ronda",
    );
    if (!result.isConfirmed) return;
    await confirmRound(tableId, token);
    setSheetOpen(false);
    toastSuccess("Ronda enviada");
  };

  return (
    <div className="min-h-screen bg-background pb-28">
      <header className="sticky top-0 z-30 border-b bg-background/85 backdrop-blur">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 text-white shadow-sm">
              <Store className="h-5 w-5" />
            </div>
            <div className="leading-tight">
              <p className="font-semibold">{brandName}</p>
              <p className="text-xs text-muted-foreground">
                {mesa.label} · {mesa.zone}
              </p>
            </div>
          </div>
          <span
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium",
              authorized
                ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                : "border-amber-200 bg-amber-50 text-amber-700",
            )}
          >
            {authorized ? <Check className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
            {authorized ? "Cuenta activa" : "Solo lectura"}
          </span>
        </div>
        <div className="mx-auto flex max-w-5xl gap-2 overflow-x-auto px-4 pb-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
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
      <main className="mx-auto max-w-5xl space-y-5 px-4 py-5">
        {!authorized && (
          <section className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4">
            <div className="flex items-start gap-3">
              <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
              <div className="text-sm">
                <p className="font-semibold text-amber-900">Ingresa el PIN de la mesa</p>
                <p className="mt-0.5 text-amber-800/80">
                  El mesero te lo dicta al activar la cuenta de {mesa.label}.
                </p>
              </div>
            </div>
            <div className="mt-3 flex items-center gap-2">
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
                className="h-11 w-28 rounded-xl border bg-background px-3 text-center font-mono text-lg tracking-[0.4em] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              <Button className="h-11" onClick={doJoin} disabled={pin.length < 4}>
                Entrar a la mesa
              </Button>
            </div>
            {pinError && <p className="mt-2 text-xs font-medium text-amber-900">{pinError}</p>}
            <p className="mt-2 text-xs text-amber-800/70">
              Cada visita usa un PIN distinto; por eso el QR de la mesa nunca cambia.
            </p>
          </section>
        )}

        {confirmed.length > 0 && (
          <section className="rounded-2xl border bg-card shadow-sm">
            <div className="flex items-center justify-between px-4 py-3">
              <div className="flex items-center gap-2">
                <ReceiptText className="h-4 w-4 text-emerald-600" />
                <h2 className="text-sm font-semibold">Tu consumo</h2>
                <Badge variant="secondary">{confirmedCount} ítems</Badge>
              </div>
              <span className="font-mono text-sm font-semibold text-emerald-700">{formatMinor(confirmedTotal)}</span>
            </div>
            <ul className="divide-y border-t">
              {confirmed.map((i) => (
                <li key={i.id} className="flex items-center justify-between gap-2 px-4 py-2 text-sm">
                  <span className="truncate">
                    {i.qty}× {i.name}
                  </span>
                  <span className="flex items-center gap-2">
                    <Badge variant={i.status === "served" ? "success" : "warning"}>
                      {i.status === "served" ? "Servido" : "En preparación"}
                    </Badge>
                    <span className="font-mono text-muted-foreground">{formatMinor(i.unitPriceMinor * i.qty)}</span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {authorized && (
          <div className="grid grid-cols-2 gap-2">
            <Button
              variant="outline"
              className="h-11"
              onClick={() => {
                callWaiter(mesa.id, "call_waiter", token);
                toastSuccess("Mesero avisado");
              }}
            >
              <BellRing className="h-4 w-4" /> Llamar mesero
            </Button>
            <Button
              variant="outline"
              className="h-11"
              onClick={() => {
                callWaiter(mesa.id, "bill_request", token);
                toastSuccess("Cuenta solicitada");
              }}
            >
              <ReceiptText className="h-4 w-4" /> Pedir cuenta
            </Button>
          </div>
        )}
        <div className="flex items-end justify-between">
          <h2 className="text-lg font-semibold">Menú</h2>
          <p className="text-xs text-muted-foreground">{filtered.length} productos</p>
        </div>

        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed py-14 text-center text-muted-foreground">
            <UtensilsCrossed className="h-8 w-8" />
            <p className="mt-2 text-sm">No hay productos en esta categoría.</p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {filtered.map((p) => {
              const qty = qtyOf(p.id);
              return (
                <div
                  key={p.id}
                  className="overflow-hidden rounded-2xl border bg-card shadow-sm transition-shadow hover:shadow-md"
                >
                  <ProductThumb name={p.name} imageUrl={p.imageUrl} className="h-28 w-full text-xl" rounded="rounded-none" />
                  <div className="space-y-2 p-3">
                    <p className="truncate text-sm font-semibold">{p.name}</p>
                    <p className="truncate text-xs text-muted-foreground">{p.description}</p>
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <span className="font-mono text-sm font-semibold text-emerald-700">{formatMinor(p.priceMinor)}</span>
                      {!authorized ? (
                        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                          <Lock className="h-3.5 w-3.5" />
                        </span>
                      ) : qty === 0 ? (
                        <Button size="sm" className="h-8" onClick={() => addToDraft(tableId, p.id, token)}>
                          <Plus className="h-4 w-4" /> Añadir
                        </Button>
                      ) : (
                        <div className="flex items-center gap-1 rounded-full border">
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7 rounded-full"
                            aria-label={`Quitar ${p.name}`}
                            onClick={() => setDraftQty(tableId, p.id, qty - 1, token)}
                          >
                            <Minus className="h-3.5 w-3.5" />
                          </Button>
                          <span className="w-5 text-center font-mono text-sm">{qty}</span>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7 rounded-full"
                            aria-label={`Agregar ${p.name}`}
                            onClick={() => addToDraft(tableId, p.id, token)}
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>
      <div className="fixed inset-x-0 bottom-0 z-30 border-t bg-background/95 backdrop-blur">
        <div className="mx-auto max-w-5xl px-4 py-3">
          {authorized ? (
            <div className="flex items-center gap-3">
              <button
                onClick={() => setSheetOpen(true)}
                disabled={draftCount === 0}
                className="flex flex-1 items-center gap-2 rounded-xl border bg-card px-4 py-2.5 text-left shadow-sm disabled:opacity-60"
              >
                <ShoppingBag className="h-5 w-5 text-emerald-700" />
                <span className="font-semibold">
                  {draftCount} {draftCount === 1 ? "ítem" : "ítems"}
                </span>
                <span className="font-mono text-sm text-muted-foreground">{formatMinor(draftTotal)}</span>
              </button>
              <Button className="min-w-[140px]" disabled={draftCount === 0} onClick={() => setSheetOpen(true)}>
                Ver pedido
              </Button>
            </div>
          ) : (
            <div className="flex items-center justify-center gap-2 py-1 text-sm text-muted-foreground">
              <Lock className="h-4 w-4" /> Modo solo lectura · ingresa el PIN de la mesa para pedir
            </div>
          )}
        </div>
      </div>

      <Dialog open={sheetOpen && authorized} onOpenChange={setSheetOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Tu pedido</DialogTitle>
            <DialogDescription>Revisa las cantidades antes de enviar la ronda.</DialogDescription>
          </DialogHeader>
          <ul className="max-h-64 space-y-2 overflow-y-auto">
            {draftLines.map((l) => (
              <li key={l.productId} className="flex items-center gap-3 rounded-xl bg-muted/50 p-2.5">
                <ProductThumb name={l.product.name} imageUrl={l.product.imageUrl} className="h-9 w-9 text-xs" />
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
                  <span className="w-5 text-center font-mono text-sm">{l.qty}</span>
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
                <span className="w-16 text-right font-mono text-sm">{formatMinor(l.product.priceMinor * l.qty)}</span>
              </li>
            ))}
          </ul>
          <div className="flex items-center justify-between border-t pt-3 font-semibold">
            <span>Total</span>
            <span className="font-mono text-lg text-emerald-700">{formatMinor(draftTotal)}</span>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSheetOpen(false)}>
              Seguir pidiendo
            </Button>
            <Button onClick={doConfirm} disabled={draftCount === 0}>
              Confirmar ronda
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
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
        "shrink-0 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors",
        active ? "border-primary bg-primary text-primary-foreground" : "bg-card text-foreground hover:bg-accent",
      )}
    >
      {children}
    </button>
  );
}




