// Aritmética monetaria en centavos (nunca floats).
export function formatMinor(minor: number, symbol = "$"): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  return `${sign}${symbol} ${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

export function minorToFloat(minor: number): number {
  return minor / 100;
}

// ─── Bolívares y tasa BCV ───────────────────────────────────────────────────
// La tasa se guarda como entero: Bs por USD × 10.000 (36,5150 → 365150).
// Así ninguna conversión pasa por floats y los céntimos cuadran siempre.
export const RATE_SCALE = 10_000;

export function rateToMicro(bsPerUsd: number): number {
  return Math.round(bsPerUsd * RATE_SCALE);
}

/** 1.241.250 → "1.241,25" (formato venezolano: punto de miles, coma decimal). */
function groupThousands(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/** Céntimos de bolívar → "Bs. 1.241,50". */
export function formatBs(bsMinor: number): string {
  const sign = bsMinor < 0 ? "-" : "";
  const abs = Math.abs(Math.round(bsMinor));
  const units = groupThousands(String(Math.floor(abs / 100)));
  return `${sign}Bs. ${units},${String(abs % 100).padStart(2, "0")}`;
}

/** Tasa en formato corto: 365150 → "36,5150". */
export function formatRate(micro: number): string {
  const abs = Math.abs(Math.round(micro));
  const units = groupThousands(String(Math.floor(abs / RATE_SCALE)));
  const four = String(abs % RATE_SCALE).padStart(4, "0");
  let decimals = four.replace(/0+$/, "");
  if (decimals.length < 2) decimals = four.slice(0, 2);
  return `${units},${decimals}`;
}

/** Valor editable de la tasa: 365000 → "36.5" (punto decimal, sin ceros de más). */
export function rateInputValue(micro: number): string {
  return (micro / RATE_SCALE).toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
}

/** USD (céntimos) → Bs (céntimos) con la tasa del día. */
export function usdMinorToBsMinor(usdMinor: number, rateMicro: number): number {
  if (!(rateMicro > 0)) return 0;
  return Math.round((usdMinor * rateMicro) / RATE_SCALE);
}

/** Bs (céntimos) → USD (céntimos). Es la operación inversa del cobro. */
export function bsMinorToUsdMinor(bsMinor: number, rateMicro: number): number {
  if (!(rateMicro > 0)) return 0;
  return Math.round((bsMinor * RATE_SCALE) / rateMicro);
}

/** "$ 34,00 ≈ Bs. 1.241,51" en una sola línea, para tickets y tarjetas. */
export function formatBoth(usdMinor: number, rateMicro: number | null): string {
  const usd = formatMinor(usdMinor);
  return rateMicro ? `${usd} ≈ ${formatBs(usdMinorToBsMinor(usdMinor, rateMicro))}` : usd;
}
