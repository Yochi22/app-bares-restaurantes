import { useStore } from "./store";

/** Nombre del negocio tal como está en Ajustes → Negocio (lo guarda el servidor). */
export function useBusinessName(fallback = ""): string {
  const name = useStore((s) => s.settings?.business?.name?.trim());
  return name || fallback;
}
