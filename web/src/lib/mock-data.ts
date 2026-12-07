import type { AuditEntry, Category, Mesa, Order, PayMethod, Product } from "./types";

export const categories: Category[] = [
  { id: "cat-cervezas", name: "Cervezas" },
  { id: "cat-cocteles", name: "Cócteles" },
  { id: "cat-cocina", name: "Cocina" },
  { id: "cat-sinalcohol", name: "Sin alcohol" },
];

export const products: Product[] = [
  { id: "p-polar", categoryId: "cat-cervezas", name: "Polar", description: "Lata 295 ml", priceMinor: 250, currency: "USD", exento: false, ivaBps: 1600, igtfBps: 0, available: true },
  { id: "p-regional", categoryId: "cat-cervezas", name: "Regional", description: "Lata 295 ml", priceMinor: 300, currency: "USD", exento: false, ivaBps: 1600, igtfBps: 0, available: true },
  { id: "p-corona", categoryId: "cat-cervezas", name: "Corona", description: "Botella 330 ml", priceMinor: 450, currency: "USD", exento: false, ivaBps: 1600, igtfBps: 300, available: true },
  { id: "p-mojito", categoryId: "cat-cocteles", name: "Mojito", description: "Ron, hierbabuena, limón", priceMinor: 700, currency: "USD", exento: false, ivaBps: 1600, igtfBps: 0, available: true },
  { id: "p-caipirinha", categoryId: "cat-cocteles", name: "Caipirinha", description: "Cachaça, lima, azúcar", priceMinor: 800, currency: "USD", exento: false, ivaBps: 1600, igtfBps: 0, available: true },
  { id: "p-margarita", categoryId: "cat-cocteles", name: "Margarita", description: "Tequila, triple sec, lima", priceMinor: 750, currency: "USD", exento: false, ivaBps: 1600, igtfBps: 0, available: true },
  { id: "p-tequenos", categoryId: "cat-cocina", name: "Tequeños", description: "6 unidades con salsa", priceMinor: 600, currency: "USD", exento: false, ivaBps: 1600, igtfBps: 0, available: true },
  { id: "p-hamburguesa", categoryId: "cat-cocina", name: "Hamburguesa", description: "Con papas fritas", priceMinor: 900, currency: "USD", exento: false, ivaBps: 1600, igtfBps: 0, available: true },
  { id: "p-arepa", categoryId: "cat-cocina", name: "Arepa reina pepiada", description: "Pollo, aguacate, mayonesa", priceMinor: 500, currency: "USD", exento: false, ivaBps: 1600, igtfBps: 0, available: true },
  { id: "p-agua", categoryId: "cat-sinalcohol", name: "Agua mineral", description: "Botella 500 ml", priceMinor: 150, currency: "USD", exento: false, ivaBps: 1600, igtfBps: 0, available: true },
  { id: "p-refresco", categoryId: "cat-sinalcohol", name: "Refresco", description: "Lata 355 ml", priceMinor: 200, currency: "USD", exento: false, ivaBps: 1600, igtfBps: 0, available: true },
  { id: "p-cafe", categoryId: "cat-sinalcohol", name: "Café", description: "Espresso doble", priceMinor: 250, currency: "USD", exento: false, ivaBps: 1600, igtfBps: 0, available: true },
];

export const mesas: Mesa[] = [
  { id: "m-01", stationId: "01", label: "Mesa 01", zone: "Salón", capacity: 4, status: "closed" },
  { id: "m-02", stationId: "02", label: "Mesa 02", zone: "Salón", capacity: 4, status: "closed" },
  { id: "m-03", stationId: "03", label: "Mesa 03", zone: "Terraza", capacity: 6, status: "closed" },
  { id: "m-04", stationId: "04", label: "Mesa 04", zone: "Terraza", capacity: 6, status: "closed" },
  { id: "m-barra", stationId: "barra", label: "Barra", zone: "Barra", capacity: 3, status: "closed" },
];

export const auditSeed: AuditEntry[] = [
  { seq: 2, action: "mesa.activar", actor: "Mesero", entity: "table", at: Date.now() - 1800000 },
  { seq: 1, action: "login", actor: "Cajera", entity: "session", at: Date.now() - 3600000 },
];

// Ventas históricas de ejemplo (para reportes). Algunas con pagos combinados.
function seedOrder(
  id: string,
  tableId: string,
  closedDaysAgo: number,
  lines: [string, number][],
  payments: [PayMethod, number, string][],
): Order {
  const byId = Object.fromEntries(products.map((p) => [p.id, p]));
  const closedAt = Date.now() - closedDaysAgo * 24 * 3600 * 1000;
  return {
    id,
    tableId,
    mode: "grupal",
    status: "closed",
    openedAt: closedAt - 3600000,
    closedAt,
    items: lines.map(([pid, qty], i) => {
      const p = byId[pid];
      return {
        id: `${id}-i${i}`,
        productId: pid,
        name: p.name,
        qty,
        unitPriceMinor: p.priceMinor,
        status: "served" as const,
        round: 1,
        locked: true,
      };
    }),
    payments: payments.map(([method, amountMinor, reference], i) => ({
      id: `${id}-p${i}`,
      method,
      amountMinor,
      currency: "USD",
      reference,
    })),
  };
}

export const seedOrders: Record<string, Order> = {
  "sale-1": seedOrder("sale-1", "m-02", 0.08, [["p-mojito", 2], ["p-tequenos", 1]], [["zelle", 1200, "Z-88231"], ["efectivo_divisas", 800, "—"]]),
  "sale-2": seedOrder("sale-2", "m-03", 1, [["p-polar", 6]], [["pago_movil", 1500, "PM-1042"]]),
  "sale-3": seedOrder("sale-3", "m-01", 5, [["p-hamburguesa", 2], ["p-refresco", 2]], [["efectivo_bs", 1100, "—"], ["zelle", 1100, "Z-09182"]]),
  "sale-4": seedOrder("sale-4", "m-04", 20, [["p-corona", 4], ["p-arepa", 3]], [["punto_venta", 3300, "PV-5510"]]),
  "sale-5": seedOrder("sale-5", "m-barra", 70, [["p-margarita", 3]], [["usdt", 2250, "TRX-998"]]),
};
