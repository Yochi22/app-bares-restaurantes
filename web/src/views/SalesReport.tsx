import { useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DataTable } from "@/components/DataTable";
import { formatMinor } from "@/lib/money";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { Order } from "@/lib/types";

type Range = "hoy" | "semana" | "mes" | "año" | "todo";

const ranges: { id: Range; label: string; days: number | null }[] = [
  { id: "hoy", label: "Hoy", days: 1 },
  { id: "semana", label: "Semana", days: 7 },
  { id: "mes", label: "Mes", days: 30 },
  { id: "año", label: "Año", days: 365 },
  { id: "todo", label: "Todo", days: null },
];

const methodLabel: Record<string, string> = {
  pago_movil: "Pago Móvil",
  punto_venta: "Punto de Venta",
  efectivo_bs: "Efectivo Bs.",
  efectivo_divisas: "Efectivo USD",
  zelle: "Zelle",
  usdt: "USDT",
};

export default function SalesReport() {
  const orders = useStore((s) => s.orders);
  const mesas = useStore((s) => s.mesas);
  const [range, setRange] = useState<Range>("semana");

  const sales = useMemo(() => {
    const cfg = ranges.find((x) => x.id === range)!;
    const days = cfg.days;
    const now = Date.now();
    return Object.values(orders)
      .filter((o): o is Order & { closedAt: number } => o.status === "closed" && o.closedAt != null)
      .filter((o) => days === null || now - o.closedAt <= days * 24 * 3600 * 1000)
      .sort((a, b) => b.closedAt - a.closedAt);
  }, [orders, range]);

  const total = sales.reduce((a, o) => a + o.items.reduce((x, i) => x + i.unitPriceMinor * i.qty, 0), 0);
  const ticketPromedio = sales.length ? Math.round(total / sales.length) : 0;

  const byMethod = useMemo(() => {
    const map = new Map<string, number>();
    sales.forEach((o) => (o.payments ?? []).forEach((p) => map.set(p.method, (map.get(p.method) ?? 0) + p.amountMinor)));
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [sales]);

  const columns: ColumnDef<Order>[] = [
    {
      id: "fecha",
      header: "Fecha",
      cell: ({ row }) =>
        new Date(row.original.closedAt ?? 0).toLocaleString("es-VE", {
          day: "2-digit",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
        }),
    },
    {
      id: "mesa",
      header: "Mesa",
      cell: ({ row }) => mesas.find((m) => m.id === row.original.tableId)?.label ?? row.original.tableId,
    },
    { id: "items", header: "Ítems", cell: ({ row }) => row.original.items.reduce((a, i) => a + i.qty, 0) },
    {
      id: "total",
      header: "Total",
      cell: ({ row }) => (
        <span className="font-mono">
          {formatMinor(row.original.items.reduce((a, i) => a + i.unitPriceMinor * i.qty, 0))}
        </span>
      ),
    },
    {
      id: "pagos",
      header: "Pagos",
      cell: ({ row }) => (
        <div className="flex flex-wrap gap-1">
          {(row.original.payments ?? []).map((p, i) => (
            <span key={i} className="rounded-full bg-muted px-2 py-0.5 text-xs">
              {methodLabel[p.method] ?? p.method} {formatMinor(p.amountMinor)}
            </span>
          ))}
        </div>
      ),
    },
  ];

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-3">
        <div>
          <CardTitle>Ventas</CardTitle>
          <p className="text-sm text-muted-foreground">Ingresos e historial del negocio</p>
        </div>
        <div className="flex gap-1 rounded-xl bg-muted p-1">
          {ranges.map((r) => (
            <button
              key={r.id}
              onClick={() => setRange(r.id)}
              className={cn(
                "rounded-lg px-3 py-1.5 text-sm font-medium transition-colors",
                range === r.id ? "bg-background text-foreground shadow" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {r.label}
            </button>
          ))}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label="Total vendido" value={formatMinor(total)} />
          <Stat label="Ventas" value={String(sales.length)} />
          <Stat label="Ticket promedio" value={formatMinor(ticketPromedio)} />
          <Stat label="Métodos usados" value={String(byMethod.length)} />
        </div>

        {byMethod.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {byMethod.map(([m, v]) => (
              <span key={m} className="rounded-full border px-3 py-1 text-xs">
                {methodLabel[m] ?? m}: <span className="font-mono">{formatMinor(v)}</span>
              </span>
            ))}
          </div>
        )}

        <DataTable columns={columns} data={sales} searchable searchPlaceholder="Buscar venta..." />
      </CardContent>
    </Card>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border bg-muted/30 p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 font-mono text-lg font-semibold">{value}</p>
    </div>
  );
}
