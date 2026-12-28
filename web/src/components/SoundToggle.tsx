import { useState } from "react";
import { Bell, BellOff } from "lucide-react";
import { isSoundEnabled, playChime, setSoundEnabled, unlockAudio, useSoundBlocked, justUnlocked } from "@/lib/sound";
import { toastAlert, toastDone } from "@/lib/swal";
import { cn } from "@/lib/utils";

/**
 * Interruptor de avisos sonoros. Hace falta un toque real del usuario para que
 * el navegador permita el audio, por eso este botón también sirve de prueba.
 */
export function SoundToggle({ className }: { className?: string }) {
  const [on, setOn] = useState(isSoundEnabled());

  const blocked = useSoundBlocked();

  const toggle = async () => {
    // Encendido pero en silencio por el navegador: el toque lo activa, no lo apaga.
    const next = blocked || (on && justUnlocked()) ? true : !on;
    setSoundEnabled(next);
    setOn(next);
    if (!next) return;
    const unlocked = await unlockAudio();
    if (unlocked) {
      playChime("ok");
      toastDone("Sonido activado");
    } else {
      toastAlert("Toca otra vez para permitir el sonido");
    }
  };

  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={on}
      aria-label={on && !blocked ? "Silenciar avisos" : "Activar avisos con sonido"}
      title={on ? "Los avisos de mesa suenan" : "Los avisos están en silencio"}
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors",
        on && !blocked
          ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
          : "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100",
        className,
      )}
    >
      {on && !blocked ? <Bell className="h-3.5 w-3.5" /> : <BellOff className="h-3.5 w-3.5" />}
      {!on ? "Silencio" : blocked ? "Activar sonido" : "Sonido"}
    </button>
  );
}
