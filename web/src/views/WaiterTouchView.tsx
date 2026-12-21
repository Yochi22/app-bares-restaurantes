import { useState } from "react";
import { Plus, QrCode, ReceiptText, RefreshCw, Trash2, UserPlus, Users } from "lucide-react";
import { Link } from "react-router-dom";
import { AlertsStrip } from "@/components/AlertsStrip";
import { ServiceBoard } from "@/components/ServiceBoard";
import { SoundToggle } from "@/components/SoundToggle";
import { TableDetailDialog } from "@/components/TableDetailDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TopBar } from "@/components/TopBar";
import { formatMinor } from "@/lib/money";
import { useStore } from "@/lib/store";
import { useAlertNotifications } from "@/lib/notify";
import { confirmDialog, toastSuccess } from "@/lib/swal";
import { cn } from "@/lib/utils";

export default function WaiterTouchView() {
  const session = useStore((s) => s.session);
  const mesas = useStore((s) => s.mesas);
  const orders = useStore((s) => s.orders);
  const activateTable = useStore((s) => s.activateTable);
  const addMesa = useStore((s) => s.addMesa);
  const removeMesa = useStore((s) => s.removeMesa);
  const rotateJoinCode = useStore((s) => s.rotateJoinCode);
  const assignTable = useStore((s) => s.assignTable);

  // Suena y avisa cuando una mesa llama (una sola vez por aviso).
  useAlertNotifications();

  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<string | null>(null);
  const [mode, setMode] = useState<"grupal" | "individual">("grupal");
  /** Mesa cuya cuenta se está mirando (null = detalle cerrado). */
  const [detailId, setDetailId] = useState<string | null>(null);

  const [newOpen, setNewOpen] = useState(false);
  const [newLabel, setNewLabel] = useState("");
  const [newZone, setNewZone] = useState("Salón");
  const [newCapacity, setNewCapacity] = useState(4);

  const canManage = session?.role === "manager" || session?.role === "admin";
  const myName = session?.name ?? "";
  /** "Mis mesas": el mesero ve solo las mesas que atiende (útil con varios meseros). */
  const [onlyMine, setOnlyMine] = useState(false);
  const visible = onlyMine && myName ? mesas.filter((m) => m.waiter === myName) : mesas;
  const mineCount = myName ? mesas.filter((m) => m.waiter === myName && m.status === "open").length : 0;

  const doCreate = () => {
    const label = newLabel.trim();
    if (!label) return;
    addMesa({ label, zone: newZone, capacity: newCapacity });
    setNewOpen(false);
    setNewLabel("");
    toastSuccess("Mesa creada");
  };

  const doRemove = async (tableId: string, label: string) => {
    const result = await confirmDialog(
      "¿Eliminar mesa?",
      `${label} se quitará del salón. Solo se pueden eliminar mesas cerradas; el historial de ventas se conserva.`,
      "Eliminar",
    );
    if (!result.isConfirmed) return;
    removeMesa(tableId);
    toastSuccess("Mesa eliminada");
  };

  const doActivate = () => {
    if (!target) return;
    activateTable(target, mode);
    setOpen(false);
    toastSuccess("Mesa activada");
  };

  const openActivate = (tableId: string) => {
    setTarget(tableId);
    setOpen(true);
  };

  return (
    <div className="min-h-screen bg-background">
      <TopBar />
      <main className="mx-auto max-w-7xl px-4 py-6">
        {/* Lo que hay que atender, en este orden: avisos y luego lo que falta servir. */}
        <AlertsStrip />
        <ServiceBoard />

        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 font-semibold">
            <Users className="h-4 w-4" /> Mesas
            <span className="text-sm font-normal text-muted-foreground">({visible.length})</span>
          </h2>
          <div className="flex items-center gap-2">
            {myName && (
              <div className="flex overflow-hidden rounded-lg border text-xs">
                <button
                  type="button"
                  onClick={() => setOnlyMine(false)}
                  className={cn("px-2.5 py-1.5 transition-colors", onlyMine ? "hover:bg-accent" : "bg-primary text-primary-foreground")}
                >
                  Todas
                </button>
                <button
                  type="button"
                  onClick={() => setOnlyMine(true)}
                  className={cn("px-2.5 py-1.5 transition-colors", onlyMine ? "bg-primary text-primary-foreground" : "hover:bg-accent")}
                >
                  Mis mesas{mineCount > 0 ? ` (${mineCount})` : ""}
                </button>
              </div>
            )}
            <SoundToggle />
            {canManage && (
              <>
                <Link to="/admin/qrs">
                  <Button size="sm" variant="outline">
                    <QrCode className="h-4 w-4" /> QR
                  </Button>
                </Link>
                <Button size="sm" onClick={() => setNewOpen(true)}>
                  <Plus className="h-4 w-4" /> Nueva mesa
                </Button>
              </>
            )}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {visible.map((m) => {
            const isOpen = m.status === "open";
            const order = orders[m.id];
            const activeItems = order?.items.filter((i) => i.status !== "voided") ?? [];
            const pendingCount = [...activeItems, ...(order?.paidItems ?? [])].filter((i) => i.status === "pending").length;
            const totalMinor = activeItems.reduce((acc, i) => acc + i.unitPriceMinor * i.qty, 0);
            return (
              <Card
                key={m.id}
                role="button"
                tabIndex={0}
                aria-label={`Ver cuenta de ${m.label}`}
                onClick={() => setDetailId(m.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setDetailId(m.id);
                  }
                }}
                className={cn(
                  "cursor-pointer transition-shadow focus:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  isOpen
                    ? "border-primary bg-primary text-primary-foreground [&_.text-muted-foreground]:text-white/55"
                    : "border-dashed bg-transparent shadow-none hover:border-foreground/30",
                )}
              >
                <CardContent className="flex flex-col items-start gap-2 p-4">
                  <div className="flex w-full items-center justify-between gap-2">
                    <p className="display text-lg">{m.label}</p>
                    <div className="flex items-center gap-1">
                      {isOpen ? (
                        <span className="live-dot" aria-label="Abierta" />
                      ) : (
                        <span className="text-xs text-muted-foreground">libre</span>
                      )}
                      {canManage && !isOpen && (
                        <button
                          aria-label={`Eliminar ${m.label}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            doRemove(m.id, m.label);
                          }}
                          className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground">{m.zone} · {m.capacity} pax</p>
                  {isOpen && (
                    <p className="text-[11px] text-muted-foreground">
                      {m.waiter ? (
                        <>
                          Mesero: <span className="font-semibold text-white">{m.waiter}</span>
                        </>
                      ) : (
                        "Sin mesero asignado"
                      )}
                    </p>
                  )}
                  {isOpen ? (
                    <div className="w-full space-y-1.5">
                      <div className="flex items-center justify-between rounded-md bg-white/10 px-2 py-1.5 text-xs">
                        <span className="text-muted-foreground">PIN</span>
                        <span className="flex items-center gap-1">
                          <span className="num text-base font-semibold tracking-[0.2em] text-brand">{m.joinCode ?? "—"}</span>
                          <button
                            type="button"
                            aria-label={`Generar nuevo PIN para ${m.label}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              rotateJoinCode(m.id);
                            }}
                            className="rounded p-0.5 text-white/50 transition-colors hover:bg-white/10 hover:text-white"
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                          </button>
                        </span>
                      </div>
                      <p className="num pt-1 text-2xl font-semibold">{formatMinor(totalMinor)}</p>
                      {(order?.guests?.length ?? 0) > 0 && (
                        <p className="truncate text-xs text-muted-foreground">
                          {m.mode === "individual" ? "Separadas" : "Compartida"} · {order!.guests!.map((g) => (g.paidAt ? `${g.name} ✓` : g.name)).join(", ")}
                        </p>
                      )}
                      <p className="text-xs text-muted-foreground">
                        {activeItems.length} ítems · {pendingCount > 0 ? `${pendingCount} por servir` : "todo servido"}
                      </p>
                      <Button
                        size="sm"
                        variant="secondary"
                        className="w-full"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDetailId(m.id);
                        }}
                      >
                        <ReceiptText className="h-4 w-4" /> Ver cuenta
                      </Button>
                      {myName && m.waiter !== myName && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="w-full text-xs text-white/70 hover:bg-white/10 hover:text-white"
                          onClick={(e) => {
                            e.stopPropagation();
                            assignTable(m.id, myName);
                            toastSuccess(`Ahora atiendes ${m.label}`);
                          }}
                        >
                          <UserPlus className="h-3.5 w-3.5" /> Atender esta mesa
                        </Button>
                      )}
                    </div>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      className="w-full"
                      onClick={(e) => {
                        e.stopPropagation();
                        openActivate(m.id);
                      }}
                    >
                      Activar mesa
                    </Button>
                  )}
                  {!isOpen && orders[m.id] && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="w-full text-xs"
                      onClick={(e) => {
                        e.stopPropagation();
                        setDetailId(m.id);
                      }}
                    >
                      Ver última cuenta
                    </Button>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
        {visible.length === 0 && (
          <p className="mt-6 text-center text-sm text-muted-foreground">
            {onlyMine
              ? "No tienes mesas asignadas. Toca “Todas”, abre una mesa o usa “Atender esta mesa”."
              : "Todavía no hay mesas: crea la primera con “Nueva mesa”."}
          </p>
        )}
      </main>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Activar mesa</DialogTitle>
            <DialogDescription>Elige la modalidad de la cuenta.</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <button
              onClick={() => setMode("grupal")}
              className={cn("rounded-2xl border p-4 text-left", mode === "grupal" ? "border-primary bg-emerald-50" : "hover:bg-accent")}
            >
              <p className="font-semibold">Compartida</p>
              <p className="text-xs text-muted-foreground">Una cuenta que todos ven. Pueden pagar junta o por partes.</p>
            </button>
            <button
              onClick={() => setMode("individual")}
              className={cn("rounded-2xl border p-4 text-left", mode === "individual" ? "border-primary bg-emerald-50" : "hover:bg-accent")}
            >
              <p className="font-semibold">Individual</p>
              <p className="text-xs text-muted-foreground">Cada persona ve y paga solo lo suyo.</p>
            </button>
          </div>
          <DialogFooter>
            <Button onClick={doActivate}>Activar</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={newOpen} onOpenChange={setNewOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Nueva mesa</DialogTitle>
            <DialogDescription>Se agrega al salón cerrada y lista para activar.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <label className="text-sm font-medium">Nombre</label>
              <Input value={newLabel} onChange={(e) => setNewLabel(e.target.value)} placeholder="Mesa 06" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-sm font-medium">Zona</label>
                <Input value={newZone} onChange={(e) => setNewZone(e.target.value)} placeholder="Salón" />
              </div>
              <div>
                <label className="text-sm font-medium">Capacidad</label>
                <Input
                  type="number"
                  min={1}
                  max={40}
                  value={newCapacity}
                  onChange={(e) => setNewCapacity(Number(e.target.value) || 1)}
                />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setNewOpen(false)}>
              Cancelar
            </Button>
            <Button onClick={doCreate} disabled={!newLabel.trim()}>
              Crear mesa
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Tocar una mesa abre su cuenta: pedido, servido, pendiente y total. */}
      <TableDetailDialog
        tableId={detailId}
        onOpenChange={(next) => {
          if (!next) setDetailId(null);
        }}
        onActivate={(tableId) => {
          setDetailId(null);
          // Deja cerrar el detalle antes de abrir el diálogo de activación.
          window.setTimeout(() => openActivate(tableId), 0);
        }}
      />
    </div>
  );
}
