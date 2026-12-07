import { useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Pencil, Plus, Power } from "lucide-react";
import { AppShell } from "@/components/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/DataTable";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ProductFormDialog } from "@/components/ProductFormDialog";
import { ProductThumb } from "@/components/ProductThumb";
import { formatMinor } from "@/lib/money";
import { useStore } from "@/lib/store";
import { toastSuccess } from "@/lib/swal";
import type { Product } from "@/lib/types";

export default function CatalogView() {
  const products = useStore((s) => s.products);
  const categories = useStore((s) => s.categories);
  const setProductActive = useStore((s) => s.setProductActive);
  const addCategory = useStore((s) => s.addCategory);

  const [editing, setEditing] = useState<Product | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [catOpen, setCatOpen] = useState(false);
  const [catName, setCatName] = useState("");

  const openCreate = () => {
    setEditing(null);
    setFormOpen(true);
  };
  const openEdit = (p: Product) => {
    setEditing(p);
    setFormOpen(true);
  };

  const saveCategory = () => {
    if (!catName.trim()) return;
    addCategory(catName.trim());
    setCatName("");
    setCatOpen(false);
    toastSuccess("Categoría creada");
  };

  const columns: ColumnDef<Product>[] = [
    {
      id: "thumb",
      header: "",
      cell: ({ row }) => (
        <ProductThumb name={row.original.name} imageUrl={row.original.imageUrl} className="h-9 w-9 text-xs" />
      ),
    },
    { accessorKey: "name", header: "Producto" },
    { accessorKey: "description", header: "Descripción" },
    {
      accessorKey: "priceMinor",
      header: "Precio",
      cell: ({ row }) => <span className="font-mono">{formatMinor(row.original.priceMinor)}</span>,
    },
    {
      accessorKey: "categoryId",
      header: "Categoría",
      cell: ({ row }) => categories.find((c) => c.id === row.original.categoryId)?.name ?? "—",
    },
    {
      accessorKey: "active",
      header: "Estado",
      cell: ({ row }) => (
        <Badge variant={row.original.active === false ? "secondary" : row.original.available ? "success" : "warning"}>
          {row.original.active === false ? "Inactivo" : row.original.available ? "Disponible" : "Agotado"}
        </Badge>
      ),
    },
    {
      id: "actions",
      header: "",
      cell: ({ row }) => {
        const p = row.original;
        return (
          <div className="flex items-center gap-1">
            <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => openEdit(p)}>
              <Pencil className="h-4 w-4" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="h-8 w-8"
              onClick={() => {
                setProductActive(p.id, p.active === false);
                toastSuccess(p.active === false ? "Producto reactivado" : "Producto inactivado");
              }}
            >
              <Power className={`h-4 w-4 ${p.active === false ? "text-muted-foreground" : "text-emerald-600"}`} />
            </Button>
          </div>
        );
      },
    },
  ];

  return (
    <AppShell>
      <div className="space-y-6">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight md:text-3xl">Catálogo</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {products.length} productos · {categories.length} categorías
            </p>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => setCatOpen(true)}>
              <Plus className="h-4 w-4" /> Categoría
            </Button>
            <Button size="sm" onClick={openCreate}>
              <Plus className="h-4 w-4" /> Producto
            </Button>
          </div>
        </header>

        <div className="rounded-2xl border bg-card p-5 shadow-sm">
          <DataTable columns={columns} data={products} searchable searchPlaceholder="Buscar producto..." />
        </div>
      </div>

      <ProductFormDialog open={formOpen} onOpenChange={setFormOpen} product={editing} />

      <Dialog open={catOpen} onOpenChange={setCatOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Nueva categoría</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <label className="text-sm font-medium">Nombre</label>
              <Input value={catName} onChange={(e) => setCatName(e.target.value)} placeholder="Ej. Pizzas" />
            </div>
          </div>
          <DialogFooter>
            <Button onClick={saveCategory}>Crear categoría</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
