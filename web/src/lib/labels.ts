import type { CallRequest, PayMethod, Role } from "./types";

/** Todo lo que ve el personal, en español: nunca mostrar el enum interno. */

export const ROLE_LABEL: Record<Role, string> = {
  admin: "Administrador",
  manager: "Gerente",
  cashier: "Cajero",
  waiter: "Mesero",
  client: "Cliente",
};

export const ALERT_LABEL: Record<CallRequest["type"], string> = {
  call_waiter: "Llamar al mesero",
  bill_request: "Pedir la cuenta",
  help: "Necesita ayuda",
};

export const ALERT_STATUS_LABEL: Record<CallRequest["status"], string> = {
  pending: "Sin atender",
  acknowledged: "Atendiendo",
  escalated: "Escalado",
  resolved: "Resuelto",
};

export const ITEM_STATUS_LABEL = {
  pending: "En preparación",
  served: "Servido",
  voided: "Anulado",
} as const;

export const PAY_METHOD_LABEL = {
  pago_movil: "Pago Móvil",
  punto_venta: "Punto de venta",
  efectivo_bs: "Efectivo Bs.",
  efectivo_divisas: "Efectivo USD",
  zelle: "Zelle",
  usdt: "USDT",
} as const;

/**
 * En qué moneda se teclea cada método. Los de bolívares se convierten con la
 * tasa del día; los de divisas se cobran tal cual.
 */
export const PAY_METHOD_CURRENCY: Record<PayMethod, "USD" | "VES"> = {
  pago_movil: "VES",
  punto_venta: "VES",
  efectivo_bs: "VES",
  efectivo_divisas: "USD",
  zelle: "USD",
  usdt: "USD",
};

/** “hace 3 min” sin librerías de fechas. */
export function timeAgo(ts: number): string {
  const diff = Math.max(0, Date.now() - ts);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "hace un momento";
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? "hace 1 hora" : `hace ${hours} horas`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "hace 1 día" : `hace ${days} días`;
}
