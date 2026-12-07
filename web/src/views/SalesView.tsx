import type { ColumnDef } from "@tanstack/react-table";
import { AppShell } from "@/components/AppShell";
import { DataTable } from "@/components/DataTable";
import { useStore } from "@/lib/store";
import type { AuditEntry } from "@/lib/types";
import SalesReport from "./SalesReport";

const auditColumns: ColumnDef<AuditEntry>[] = [
  { accessorKey: "seq", header: "#" },
  { accessorKey: "at", header: "Hora", cell: ({ row }) => new Date(row.original.at).toLocaleTimeString("es-VE") },
  { accessorKey: "actor", header: "Actor" },
  { accessorKey: "action", header: "Acción" },
  { accessorKey: "entity", header: "Entidad" },
];

export default function SalesView() {
  const audit = useStore((s) => s.audit);

  return (
    <AppShell>
      <div className="space-y-6">
        <header>
          <h1 className="text-2xl font-bold tracking-tight md:text-3xl">Ventas</h1>
          <p className="mt-1 text-sm text-muted-foreground">Ingresos, métodos de pago e historial del negocio.</p>
        </header>

        <SalesReport />

        <div className="rounded-2xl border bg-card shadow-sm">
          <div className="px-5 py-4">
            <h2 className="font-semibold">Historial de actividad</h2>
          </div>
          <div className="border-t p-5">
            <DataTable columns={auditColumns} data={audit} searchable searchPlaceholder="Buscar actividad..." />
          </div>
        </div>
      </div>
    </AppShell>
  );
}
