import type { OrderItem } from "./types";

/**
 * Un ítem dividido son varias partes (una por persona) pero un solo trago. Aquí
 * se vuelven a juntar para mostrarlas y servirlas como una sola línea.
 */
export interface ItemRow {
  key: string;
  /** Cualquiera de las partes: comparten nombre, estado, ronda y nota. */
  item: OrderItem;
  qty: number;
  totalMinor: number;
  /** Partes presentes (vacío = no está dividido). */
  parts: OrderItem[];
}

export function groupShares(items: OrderItem[]): ItemRow[] {
  const rows = new Map<string, ItemRow>();
  for (const it of items) {
    const key = it.share?.id ?? it.id;
    const row = rows.get(key);
    if (row) {
      row.totalMinor += it.unitPriceMinor * it.qty;
      row.parts.push(it);
    } else {
      rows.set(key, { key, item: it, qty: it.share?.qty ?? it.qty, totalMinor: it.unitPriceMinor * it.qty, parts: it.share ? [it] : [] });
    }
  }
  return [...rows.values()];
}

/** Unidades reales que representa un ítem en los reportes (3 partes de una botella = 1). */
export const unitsOf = (it: OrderItem) => (it.share ? (it.share.n === 1 ? it.share.qty : 0) : it.qty);

/** " (1/3)" si es una parte. */
export const shareTag = (it: OrderItem) => (it.share ? ` (${it.share.n}/${it.share.of})` : "");

/** Lo que paga cada quien, redondeado hacia arriba al centavo. */
export const perPerson = (totalMinor: number, people: number) => Math.ceil(totalMinor / Math.max(1, people));
