import { useEffect, useState } from "react";
import type { ChangeEvent } from "react";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useStore } from "@/lib/store";
import { toastSuccess } from "@/lib/swal";
import type { Product } from "@/lib/types";

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  product: Product | null;
}

export function ProductFormDialog({ open, onOpenChange, product }: Props) {
  const categories = useStore((s) => s.categories);
  const addProduct = useStore((s) => s.addProduct);
  const updateProduct = useStore((s) => s.updateProduct);

  const [form, setForm] = useState({
    name: "",
    description: "",
    categoryId: "",
    price: "",
    imageUrl: "",
    available: true,
    exento: false,
  });

  useEffect(() => {
    if (open) {
      setForm({
        name: product?.name ?? "",
        description: product?.description ?? "",
        categoryId: product?.categoryId ?? categories[0]?.id ?? "",
        price: product ? String(product.priceMinor / 100) : "",
        imageUrl: product?.imageUrl ?? "",
        available: product?.available ?? true,
        exento: product?.exento ?? false,
      });
    }
  }, [open, product, categories]);

  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));

  const onImage = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => set({ imageUrl: String(reader.result) });
    reader.readAsDataURL(file);
  };

  const save = () => {
    if (!form.name.trim()) return;
    const payload = {
      name: form.name.trim(),
      description: form.description,
      categoryId: form.categoryId,
      priceMinor: Math.round((Number(form.price) || 0) * 100),
      currency: "USD",
      exento: form.exento,
      ivaBps: form.exento ? 0 : 1600,
      igtfBps: 0,
      available: form.available,
      active: true,
      imageUrl: form.imageUrl || undefined,
    };
    if (product) {
      updateProduct(product.id, payload);
      toastSuccess("Producto actualizado");
    } else {
      addProduct(payload);
      toastSuccess("Producto creado");
    }
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{product ? "Editar producto" : "Nuevo producto"}</DialogTitle>
          <DialogDescription>Nombre, precio, foto, categoría y estado.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <label className="text-sm font-medium">Nombre</label>
            <Input value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="Ej. Mojito" />
          </div>
          <div>
            <label className="text-sm font-medium">Descripción</label>
            <Input value={form.description} onChange={(e) => set({ description: e.target.value })} placeholder="Ron, hierbabuena, limón" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-sm font-medium">Precio (USD)</label>
              <Input type="number" step="0.01" value={form.price} onChange={(e) => set({ price: e.target.value })} placeholder="7.00" />
            </div>
            <div>
              <label className="text-sm font-medium">Categoría</label>
              <select className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm" value={form.categoryId} onChange={(e) => set({ categoryId: e.target.value })}>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
          </div>
          <div>
            <label className="text-sm font-medium">Foto</label>
            <div className="flex items-center gap-3">
              <label className="flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm hover:bg-accent">
                <Upload className="h-4 w-4" /> Subir imagen
                <input type="file" accept="image/*" className="hidden" onChange={onImage} />
              </label>
              {form.imageUrl && <img src={form.imageUrl} alt="" className="h-10 w-10 rounded-lg object-cover" />}
            </div>
          </div>
          <div className="flex flex-wrap gap-4">
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.available} onChange={(e) => set({ available: e.target.checked })} /> Disponible</label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.exento} onChange={(e) => set({ exento: e.target.checked })} /> Exento de IVA</label>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancelar</Button>
          <Button onClick={save}>{product ? "Guardar" : "Crear"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
