import { useMemo, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  Download,
  EyeOff,
  FileBarChart2,
  Receipt,
  ShoppingBag,
  TrendingDown,
  TrendingUp,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { AlertsStrip } from "@/components/AlertsStrip";
import { FxRateCard } from "@/components/FxRateCard";
import { ProductThumb } from "@/components/ProductThumb";
import { TeamCard } from "@/components/TeamCard";
import { Badge } from "@/components/ui/badge";
import { formatMinor } from "@/lib/money";
import { useAlertNotifications } from "@/lib/notify";
import { unitsOf } from "@/lib/shares";
import { useClosedOrders } from "@/lib/sales";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { Mesa, Order, OrderItem } from "@/lib/types";

const DAY = 86_400_000;

function totalOf(items: OrderItem[]) {
  return items.reduce((a, i) => a + i.unitPriceMinor * i.qty, 0);
}
function sum(orders: Order[]) {
  return orders.reduce((a, o) => a + totalOf(o.items), 0);
}
function pct(cur: number, prev: number) {
  if (prev === 0) return cur === 0 ? 0 : 100;
  return ((cur - prev) / prev) * 100;
}

export default function ManagerDashboardView() {
  const orders = useStore((s) => s.orders);
  const mesas = useStore((s) => s.mesas);
  const products = useStore((s) => s.products);
  const session = useStore((s) => s.session);
  const history = useClosedOrders(14);

  // Gerencia también recibe el aviso: la mesa no se queda esperando.
  useAlertNotifications();

  const now = Date.now();

  const data = useMemo(() => {
    const all = Object.values(orders);
    const closed = history;
    const last7 = closed.filter((o) => now - o.closedAt <= 7 * DAY);
    const prev7 = closed.filter((o) => now - o.closedAt > 7 * DAY && now - o.closedAt <= 14 * DAY);
    const open = all.filter((o) => o.status === "open");

    const counts = new Map<string, { name: string; qty: number }>();
    closed.forEach((o) =>
      o.items.forEach((i) => {
        if (i.status === "voided") return;
        const cur = counts.get(i.productId) ?? { name: i.name, qty: 0 };
        cur.qty += unitsOf(i);
        counts.set(i.productId, cur);
      }),
    );

    return {
      closed,
      last7,
      prev7,
      open,
      top: [...counts.values()].sort((a, b) => b.qty - a.qty).slice(0, 5),
      agotados: products.filter((p) => p.available === false).length,
      inactivos: products.filter((p) => p.active === false).length,
    };
  }, [orders, history, products, now]);

  const rev7 = sum(data.last7);
  const revPrev = sum(data.prev7);
  const ticket = data.last7.length ? Math.round(rev7 / data.last7.length) : 0;
  const prevTicket = data.prev7.length ? Math.round(revPrev / data.prev7.length) : 0;
  const activeTables = mesas.filter((m) => m.status === "open").length;
  const recentSales = data.closed.slice().sort((a, b) => b.closedAt - a.closedAt).slice(0, 5);

  const weekStart = new Date(now - 7 * DAY).toLocaleDateString("es-VE", { day: "2-digit", month: "short" });
  const weekEnd = new Date(now).toLocaleDateString("es-VE", { day: "2-digit", month: "short" });

  return (
    <AppShell>
      <div className="space-y-6">
        <header>
          <p className="eyebrow">
            {new Date(now).toLocaleDateString("es-VE", { weekday: "long", day: "numeric", month: "long" })}
          </p>
          <h1 className="display mt-1 text-3xl md:text-4xl">Cómo va el local</h1>
        </header>

        <AlertsStrip className="mb-0" />

        <FxRateCard />

        <TeamCard />

        <div className="flex flex-col items-start gap-4 rounded-xl border bg-card p-5 sm:flex-row sm:items-center">
          <div className="flex flex-1 flex-wrap items-baseline gap-3">
            <p className="font-semibold">Semana</p>
            <span className="num text-sm text-muted-foreground">
              {weekStart} – {weekEnd}
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => exportCsv(data.closed, mesas)}
              className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
            >
              <Download className="h-4 w-4" /> Exportar CSV
            </button>
            <Link
              to="/admin/ventas"
              className="inline-flex items-center gap-2 rounded-lg border bg-background px-4 py-2 text-sm font-semibold transition-colors hover:bg-accent"
            >
              Reporte completo
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Kpi label="Facturación (7 días)" value={formatMinor(rev7)} delta={pct(rev7, revPrev)} hint="vs. 7 días previos" icon={Wallet} tone="emerald" />
          <Kpi label="Ticket promedio" value={formatMinor(ticket)} delta={pct(ticket, prevTicket)} hint="por cuenta cerrada" icon={Receipt} tone="sky" />
          <Kpi label="Ventas cerradas" value={String(data.last7.length)} delta={pct(data.last7.length, data.prev7.length)} hint="vs. 7 días previos" icon={ShoppingBag} tone="amber" />
          <Kpi label="Mesas abiertas" value={`${activeTables}/${mesas.length}`} delta={null} hint="ahora mismo" icon={Users} tone="teal" />
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Panel
            title="Alertas de inventario"
            action={
              <Link to="/admin/catalogo" className="inline-flex items-center gap-1 text-sm font-medium text-emerald-600 hover:text-emerald-700">
                Ver catálogo
              </Link>
            }
          >
            <div className="grid grid-cols-2 divide-x">
              <div className="flex flex-col items-center justify-center py-8">
                <AlertTriangle className="h-6 w-6 text-amber-500" />
                <p className="mt-2 text-3xl font-bold">{data.agotados}</p>
                <p className="text-sm text-muted-foreground">Agotados</p>
              </div>
              <div className="flex flex-col items-center justify-center py-8">
                <EyeOff className="h-6 w-6 text-slate-400" />
                <p className="mt-2 text-3xl font-bold">{data.inactivos}</p>
                <p className="text-sm text-muted-foreground">Inactivos</p>
              </div>
            </div>
          </Panel>

          <Panel
            title="Productos más vendidos"
            action={
              <Link to="/admin/catalogo" className="inline-flex items-center gap-1 text-sm font-medium text-emerald-600 hover:text-emerald-700">
                Ver menú
              </Link>
            }
          >
            <div className="divide-y">
              {data.top.length === 0 && (
                <p className="px-5 py-6 text-sm text-muted-foreground">Aún no hay ventas registradas.</p>
              )}
              {data.top.map((p, idx) => (
                <div key={p.name} className="flex items-center gap-3 px-5 py-3">
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground">
                    {idx + 1}
                  </span>
                  <ProductThumb name={p.name} className="h-7 w-7 text-[10px]" />
                  <span className="flex-1 truncate text-sm font-medium">{p.name}</span>
                  <span className="font-mono text-sm text-muted-foreground">{p.qty} und.</span>
                </div>
              ))}
            </div>
          </Panel>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Panel
            title="Cuentas abiertas"
            action={
              <Link to="/caja" className="inline-flex items-center gap-1 text-sm font-medium text-emerald-600 hover:text-emerald-700">
                Ir a caja
              </Link>
            }
          >
            <div className="divide-y">
              {data.open.length === 0 && (
                <p className="px-5 py-6 text-sm text-muted-foreground">No hay mesas abiertas ahora mismo.</p>
              )}
              {data.open.map((o) => (
                <div key={o.id} className="flex items-center gap-3 px-5 py-3">
                  <span className="flex-1 text-sm font-medium">
                    {mesas.find((m) => m.id === o.tableId)?.label ?? o.tableId}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {o.items.filter((i) => i.status !== "voided").reduce((a, i) => a + unitsOf(i), 0)} ítems
                  </span>
                  <span className="font-mono text-sm font-semibold">
                    {formatMinor(totalOf(o.items.filter((i) => i.status !== "voided")))}
                  </span>
                  <Badge variant="warning">Abierta</Badge>
                </div>
              ))}
            </div>
          </Panel>

          <Panel
            title="Últimas ventas"
            action={
              <Link to="/admin/ventas" className="inline-flex items-center gap-1 text-sm font-medium text-emerald-600 hover:text-emerald-700">
                Ver todas
              </Link>
            }
          >
            <div className="divide-y">
              {recentSales.length === 0 && (
                <p className="px-5 py-6 text-sm text-muted-foreground">Todavía no hay ventas cerradas.</p>
              )}
              {recentSales.map((o) => (
                <div key={o.id} className="flex items-center gap-3 px-5 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">
                      {mesas.find((m) => m.id === o.tableId)?.label ?? o.tableId}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {new Date(o.closedAt).toLocaleString("es-VE", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
                    </p>
                  </div>
                  <span className="font-mono text-sm font-semibold">{formatMinor(totalOf(o.items))}</span>
                </div>
              ))}
            </div>
          </Panel>
        </div>
      </div>
    </AppShell>
  );
}

const tones = { emerald: "", sky: "", amber: "", teal: "" } as const;

/** Cifra grande, etiqueta pequeña, variación sobria. Sin iconitos de adorno. */
function Kpi({
  label,
  value,
  delta,
  hint,
}: {
  label: string;
  value: string;
  delta: number | null;
  hint: string;
  icon?: LucideIcon;
  tone?: keyof typeof tones;
}) {
  return (
    <div className="rounded-xl border bg-card p-5">
      <p className="eyebrow">{label}</p>
      <p className="num mt-3 text-3xl font-semibold tracking-tight">{value}</p>
      <div className="mt-2 flex items-center gap-1.5 text-xs">
        {delta != null && (
          <span
            className={cn(
              "num inline-flex items-center gap-0.5 font-semibold",
              delta >= 0 ? "text-brand" : "text-destructive",
            )}
          >
            {delta >= 0 ? <TrendingUp className="h-3.5 w-3.5" /> : <TrendingDown className="h-3.5 w-3.5" />}
            {Math.abs(delta).toFixed(1)}%
          </span>
        )}
        <span className="text-muted-foreground">{hint}</span>
      </div>
    </div>
  );
}

function Panel({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="rounded-2xl border bg-card shadow-sm">
      <div className="flex items-center justify-between px-5 py-4">
        <h2 className="font-semibold">{title}</h2>
        {action}
      </div>
      <div className="border-t">{children}</div>
    </div>
  );
}

function exportCsv(closed: (Order & { closedAt: number })[], mesas: Mesa[]) {
  const rows = [["Fecha", "Mesa", "Items", "Total"]];
  closed
    .slice()
    .sort((a, b) => b.closedAt - a.closedAt)
    .forEach((o) =>
      rows.push([
        new Date(o.closedAt).toISOString(),
        mesas.find((m) => m.id === o.tableId)?.label ?? o.tableId,
        String(o.items.reduce((a, i) => a + unitsOf(i), 0)),
        (totalOf(o.items) / 100).toFixed(2),
      ]),
    );
  const csv = rows.map((r) => r.join(",")).join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "ventas-barralan.csv";
  a.click();
  URL.revokeObjectURL(url);
}
