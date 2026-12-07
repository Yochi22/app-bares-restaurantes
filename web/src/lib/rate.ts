// Tasa BCV del día: helpers de fecha y de entrada de teclado.
//
// Regla del negocio: el catálogo vive en USD y la tasa SOLO sirve para cobrar
// en bolívares. Una tasa de ayer nunca se usa en silencio: se avisa en Caja.

import type { FxRate } from "./types";

/** Día de hoy en Venezuela (YYYY-MM-DD): la tasa cambia a medianoche local. */
export function todayCaracas(): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Caracas",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

/** La tasa sirve para cobrar hoy: existe y es del día. */
export function isRateCurrent(rate: FxRate | null | undefined): boolean {
  return !!rate && rate.bsPerUsdMicro > 0 && rate.date === todayCaracas();
}

/** Existe pero es de otro día (típico: el gerente no la cargó al abrir). */
export function isRateStale(rate: FxRate | null | undefined): boolean {
  return !!rate && rate.bsPerUsdMicro > 0 && rate.date !== todayCaracas();
}

/** "2026-12-07" → "07/12/2026" (sin depender del locale del dispositivo). */
export function formatRateDate(date: string): string {
  const [year, month, day] = date.split("-");
  return year && month && day ? `${day}/${month}/${year}` : date;
}

/**
 * Lee lo que el gerente escribe: acepta "36,50" (coma venezolana) y "36.50".
 * Devuelve null si no es un número usable.
 */
export function parseRateInput(raw: string): number | null {
  const text = raw.trim().replace(/\s/g, "");
  if (!text) return null;
  const normalized = text.includes(",") ? text.replace(/\./g, "").replace(",", ".") : text;
  const value = Number(normalized);
  if (!Number.isFinite(value) || value <= 0) return null;
  return value;
}
