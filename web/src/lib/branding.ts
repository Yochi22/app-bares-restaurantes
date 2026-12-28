import { useEffect } from "react";
import { useStore } from "./store";

/** Nombre del negocio tal como está en Ajustes → Negocio (lo guarda el servidor). */
export function useBusinessName(fallback = ""): string {
  const name = useStore((s) => s.settings?.business?.name?.trim());
  return name || fallback;
}

export const DEFAULT_BRAND = "#10b981";

function rgb(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
}

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** "#10b981" → "160 84% 39%", el formato de las variables de color. */
function hsl(hex: string): string {
  const [r, g, b] = rgb(hex);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  const h = d === 0 ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return `${Math.round(h * 60)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`;
}

/** Variables CSS para un color de local: la letra encima siempre se lee. */
export function brandVars(color?: string): Record<string, string> {
  if (!color || !/^#[0-9a-f]{6}$/i.test(color) || color.toLowerCase() === DEFAULT_BRAND) return {};
  // Con luminancia > 0.3 el blanco deja de leerse: se usa tinta.
  const ink = luminance(color) > 0.3;
  return { "--brand": hsl(color), "--ring": hsl(color), "--brand-foreground": ink ? "222 24% 11%" : "0 0% 100%" };
}

/** Pinta toda la app con el color del local. Se monta una vez, en App. */
export function useBrandTheme(): void {
  const color = useStore((s) => s.settings?.business?.color);
  const name = useBusinessName();
  useEffect(() => {
    const root = document.documentElement;
    const vars = brandVars(color);
    for (const [key, value] of Object.entries(vars)) root.style.setProperty(key, value);
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", color || DEFAULT_BRAND);
    return () => Object.keys(vars).forEach((key) => root.style.removeProperty(key));
  }, [color]);
  useEffect(() => {
    if (name) document.title = name;
  }, [name]);
}
