/**
 * Avisos sonoros del salón.
 *
 * Sin archivos de audio ni librerías: se sintetiza un timbre de dos notas con
 * la Web Audio API. Suena en la caja y en la tablet del mesero cuando una mesa
 * llama, y solo con un gesto previo (los navegadores bloquean el audio
 * automático): el botón «Sonido» de la barra superior desbloquea y prueba.
 *
 * El estado on/off se guarda en localStorage para recordarlo entre visitas.
 */

const KEY = "barralan-sound";

let enabled = readEnabled();
let ctx: AudioContext | null = null;

function readEnabled(): boolean {
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}

export function isSoundEnabled(): boolean {
  return enabled;
}

export function setSoundEnabled(value: boolean): void {
  enabled = value;
  try {
    localStorage.setItem(KEY, value ? "1" : "0");
  } catch {
    /* sin almacenamiento: vale solo para esta pestaña */
  }
  if (value) void unlockAudio();
}

function audio(): AudioContext | null {
  if (typeof window === "undefined") return null;
  try {
    if (!ctx) {
      const Ctor =
        window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      ctx = new Ctor();
    }
    return ctx;
  } catch {
    return null;
  }
}

/** Desbloquea el audio tras un gesto del usuario. Devuelve true si ya suena. */
export async function unlockAudio(): Promise<boolean> {
  const ac = audio();
  if (!ac) return false;
  if (ac.state === "running") return true;
  try {
    await ac.resume();
  } catch {
    return false;
  }
  // `await` no reinicia el estrechamiento de tipos de TS, así que se relee.
  return currentState(ac) === "running";
}

function currentState(ac: AudioContext): AudioContextState {
  return ac.state;
}

function note(ac: AudioContext, freq: number, startAt: number, duration: number, peak = 0.18): void {
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(freq, startAt);
  // Envolvente suave: sin ella el tono empieza y acaba con un chasquido.
  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.exponentialRampToValueAtTime(peak, startAt + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
  osc.connect(gain).connect(ac.destination);
  osc.start(startAt);
  osc.stop(startAt + duration + 0.03);
}

/**
 * `alert` = campanita de mesa llamando (dos repeticiones, se oye desde la barra).
 * `ok` = confirmación corta (p. ej. al probar el sonido).
 */
export function playChime(kind: "alert" | "ok" = "alert"): void {
  if (!enabled) return;
  const ac = audio();
  if (!ac) return;
  if (ac.state !== "running") {
    // Todavía sin gesto del usuario: se intenta y, si el navegador lo bloquea,
    // no se fuerza nada (el botón «Sonido» es el camino explícito).
    void ac.resume().catch(() => {});
    return;
  }
  const t0 = ac.currentTime + 0.02;
  if (kind === "ok") {
    note(ac, 880, t0, 0.12);
    note(ac, 1318, t0 + 0.1, 0.14);
    return;
  }
  for (const offset of [0, 0.55]) {
    note(ac, 988, t0 + offset, 0.16, 0.2);
    note(ac, 1319, t0 + offset + 0.18, 0.24, 0.2);
  }
}

// Primer toque/tecla en cualquier parte de la app desbloquea el audio.
if (typeof window !== "undefined") {
  const unlock = () => {
    void unlockAudio();
  };
  window.addEventListener("pointerdown", unlock, { once: true, passive: true });
  window.addEventListener("keydown", unlock, { once: true });
}
