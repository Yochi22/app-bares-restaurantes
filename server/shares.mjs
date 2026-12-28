// Dividir un ítem (o toda la cuenta) entre varias personas.
// Cada parte es un ítem propio con su monto en centavos, así el cobro parcial,
// los impuestos y el corte funcionan igual. La suma de las partes es SIEMPRE el
// total original: el centavo que sobra se reparte, nunca se pierde.

/** Reparte `total` centavos entre `n`. `offset` rota a quién le toca el centavo de más. */
export function shareAmounts(total, n, offset = 0) {
  const base = Math.floor(total / n);
  const left = total - base * n;
  return Array.from({ length: n }, (_, i) => base + ((((i - offset) % n) + n) % n < left ? 1 : 0));
}

/** Convierte un ítem en una parte por persona. */
export function splitItem(item, guestIds, { uid, offset = 0, staff = false }) {
  const of = guestIds.length;
  const amounts = shareAmounts(item.unitPriceMinor * item.qty, of, offset);
  const share = { id: uid("sh"), of, itemId: item.id, qty: item.qty, unitPriceMinor: item.unitPriceMinor, by: item.guestId, staff };
  return guestIds.map((guestId, i) => ({
    ...item,
    id: uid("item"),
    qty: 1,
    unitPriceMinor: amounts[i],
    guestId,
    share: { ...share, n: i + 1 },
  }));
}

/** Junta otra vez las partes de un ítem. Lanza si alguna ya se pagó o se anuló. */
export function mergeShares(items, shareId) {
  const parts = items.filter((it) => it.share?.id === shareId);
  if (parts.length === 0) throw new Error("ítem no encontrado");
  const { of, itemId, qty, unitPriceMinor, by } = parts[0].share;
  if (parts.length < of || parts.some((it) => it.status === "voided")) {
    throw new Error("ya se pagó una parte de ese ítem: no se puede volver a juntar");
  }
  const whole = { ...parts[0], id: itemId, qty, unitPriceMinor, guestId: by, share: undefined };
  const first = items.indexOf(parts[0]);
  return items.flatMap((it, i) => (i === first ? [whole] : it.share?.id === shareId ? [] : [it]));
}

/** Junta todo lo que todavía se pueda juntar (nadie pagó su parte). */
export function mergeAll(items) {
  let out = items;
  for (const id of new Set(items.map((it) => it.share?.id).filter(Boolean))) {
    try {
      out = mergeShares(out, id);
    } catch {
      /* con una parte pagada se queda dividido */
    }
  }
  return out;
}

/** Nombre en la nota: "Ron (1/3)" o "2 x Polar (1/3)". */
export const itemLabel = (it) =>
  it.share ? `${it.share.qty > 1 ? `${it.share.qty} x ` : ""}${it.name} (${it.share.n}/${it.share.of})` : it.name;
