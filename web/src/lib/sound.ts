/**
 * Avisos sonoros del salón.
 *
 * Sin archivos de audio ni librerías: se sintetiza un timbre con la Web Audio
 * API. Los navegadores no dejan sonar nada hasta que alguien toca la pantalla, y
 * lo vuelven a pausar al recargar, al bloquear el teléfono o al entrar una
 * llamada. Por eso:
 *  - cada toque reactiva el audio (no solo el primero),
 *  - si un aviso llega con el audio pausado, suena apenas se pueda,
 *  - `useSoundBlocked` deja ver en pantalla que falta un toque.
 */
import { useSyncExternalStore } from "react";

const KEY = "barralan-sound";

type Chime = "alert" | "urgent" | "order" | "ok";

let enabled = readEnabled();
let ctx: AudioContext | null = null;
let out: AudioNode | null = null;
/** Hay un aviso que no pudo sonar (hora en que llegó). */
let missedAt = 0;
let missedKind: Chime = "alert";
let runningSince = 0;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((fn) => fn());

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
  notify();
}

function audio(): AudioContext | null {
  if (typeof window === "undefined") return null;
  try {
    if (!ctx || ctx.state === "closed") {
      const Ctor =
        window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      ctx = new Ctor();
      // El compresor deja subir el volumen casi al máximo sin que se distorsione.
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -12;
      limiter.ratio.value = 12;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.1;
      const gain = ctx.createGain();
      gain.gain.value = 1.6;
      limiter.connect(gain).connect(ctx.destination);
      out = limiter;
      ctx.addEventListener("statechange", () => {
        if (ctx && isRunning(ctx)) runningSince = Date.now();
        playMissed();
        notify();
      });
    }
    return ctx;
  } catch {
    return null;
  }
}

/** `await` no reinicia el estrechamiento de tipos de TS, así que se relee. */
const isRunning = (ac: AudioContext) => ac.state === "running";

/** Desbloquea el audio tras un gesto del usuario. Devuelve true si ya suena. */
export async function unlockAudio(): Promise<boolean> {
  const ac = audio();
  if (!ac) return false;
  if (isRunning(ac)) return true;
  try {
    await ac.resume();
  } catch {
    return false;
  }
  return isRunning(ac);
}

/** El navegador solo deja vibrar después de un primer toque. */
export function vibrate(pattern: number[]): void {
  if (navigator.userActivation?.hasBeenActive !== false) navigator.vibrate?.(pattern);
}

/** Un aviso que no sonó hace poco suena al recuperar el audio. */
function playMissed(): void {
  if (!missedAt || !ctx || !isRunning(ctx)) return;
  const recent = Date.now() - missedAt < 5 * 60_000;
  missedAt = 0;
  if (recent) playChime(missedKind);
}

// Timbre de campana: la nota más dos armónicos. Los parlantes pequeños de un
// teléfono casi no reproducen un tono puro; los armónicos son los que se oyen.
function bell(ac: AudioContext, freq: number, at: number, duration: number, peak: number): void {
  for (const [ratio, level] of [[1, 1], [2, 0.55], [3.01, 0.3]] as const) {
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(freq * ratio, at);
    // Envolvente suave: sin ella el tono empieza y acaba con un chasquido.
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(peak * level, at + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    osc.connect(gain).connect(out!);
    osc.start(at);
    osc.stop(at + duration + 0.03);
  }
}

/**
 * `alert` = una mesa llama. `urgent` = nadie la atendió a tiempo (más largo e
 * insistente). `order` = entró un pedido (dos campanadas graves, distinto del llamado). `ok` = confirmación corta al probar el sonido.
 */
export function playChime(kind: Chime = "alert"): void {
  if (!enabled) return;
  if (kind !== "ok") vibrate(kind === "urgent" ? [300, 120, 300, 120, 300] : [250, 120, 250]);
  const ac = audio();
  if (!ac) return;
  if (!isRunning(ac)) {
    // Un llamado pesa más que un pedido: no se cambia por él.
    if (!missedAt || kind !== "order") missedKind = kind;
    missedAt = Date.now();
    void unlockAudio();
    notify();
    return;
  }
  const t0 = ac.currentTime + 0.02;
  if (kind === "ok") {
    bell(ac, 988, t0, 0.18, 0.6);
    bell(ac, 1319, t0 + 0.14, 0.35, 0.6);
    return;
  }
  if (kind === "order") {
    bell(ac, 784, t0, 0.45, 0.9);
    bell(ac, 523, t0 + 0.3, 0.7, 0.9);
    return;
  }
  const rounds = kind === "urgent" ? 5 : 3;
  const step = kind === "urgent" ? 0.42 : 0.6;
  for (let i = 0; i < rounds; i++) {
    bell(ac, kind === "urgent" ? 1175 : 988, t0 + i * step, 0.22, 0.9);
    bell(ac, kind === "urgent" ? 1568 : 1319, t0 + i * step + 0.17, 0.4, 0.9);
  }
}

/** El mismo toque que pulsó un botón acaba de despertar el audio. */
export const justUnlocked = () => Date.now() - runningSince < 800;

/** true = los avisos están encendidos pero el navegador los tiene en silencio. */
export function useSoundBlocked(): boolean {
  return useSyncExternalStore(
    (fn) => {
      audio();
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => enabled && !!ctx && !isRunning(ctx),
  );
}

if (typeof window !== "undefined") {
  // Cualquier toque reactiva el audio: el teléfono lo pausa cada vez que se bloquea.
  const unlock = () => {
    if (enabled) void unlockAudio();
  };
  for (const ev of ["pointerup", "touchend", "click", "keydown"]) window.addEventListener(ev, unlock, { passive: true });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && enabled && ctx) void unlockAudio();
  });
}
