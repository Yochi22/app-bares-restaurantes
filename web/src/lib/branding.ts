import { create } from "zustand";

export interface AccentPreset {
  name: string;
  hex: string;
  hsl: string;
}

export const accentPresets: AccentPreset[] = [
  { name: "Esmeralda", hex: "#10b981", hsl: "160 84% 39%" },
  { name: "Azul", hex: "#0ea5e9", hsl: "199 89% 48%" },
  { name: "Violeta", hex: "#8b5cf6", hsl: "258 90% 66%" },
  { name: "Ámbar", hex: "#f59e0b", hsl: "38 92% 50%" },
  { name: "Rosa", hex: "#f43f5e", hsl: "347 86% 57%" },
];

interface BrandingState {
  name: string;
  accentHsl: string;
  licensed: boolean;
  setBranding: (name: string, accentHsl: string) => void;
  setLicensed: (licensed: boolean) => void;
}

export const useBranding = create<BrandingState>((set) => ({
  name: "Tu Barra Favorita",
  accentHsl: "160 84% 39%",
  licensed: false,
  setBranding: (name, accentHsl) => {
    // Aplica el acento en vivo sobre las variables CSS del tema.
    document.documentElement.style.setProperty("--primary", accentHsl);
    document.documentElement.style.setProperty("--ring", accentHsl);
    set({ name, accentHsl });
  },
  setLicensed: (licensed) => set({ licensed }),
}));
