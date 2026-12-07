// Capa API mock. Replica la validación de precios del servidor:
// el frontend NUNCA envía precios; el "servidor" los calcula desde el catálogo.

import { products } from "./mock-data";

export interface ConfirmRoundResponse {
  ok: boolean;
  subtotalMinor: number;
  message: string;
}

export async function confirmRoundMock(
  tableId: string,
  items: { productId: string; qty: number }[],
): Promise<ConfirmRoundResponse> {
  await new Promise((r) => setTimeout(r, 250)); // latencia simulada
  const subtotal = items.reduce((acc, it) => {
    const p = products.find((x) => x.id === it.productId);
    return acc + (p ? p.priceMinor * it.qty : 0);
  }, 0);
  return { ok: true, subtotalMinor: subtotal, message: `Ronda confirmada para ${tableId}` };
}
