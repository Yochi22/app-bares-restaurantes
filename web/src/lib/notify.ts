import { useEffect, useRef } from "react";
import { ALERT_LABEL } from "./labels";
import { playChime } from "./sound";
import { useStore } from "./store";
import { toastAlert, toastDone } from "./swal";
import { hasServer } from "./sync";

// Se recuerda qué avisos ya se anunciaron, para no repetir el sonido en cada
// re-render ni al cambiar de pantalla. Es de módulo: vale para toda la app.
const seen = new Set<string>();
/** Último pedido ya anunciado de cada cuenta. */
const rounds = new Map<string, number>();
let primed = false;

/** Cada cuánto vuelve a sonar un llamado que nadie ha contestado a los 2 min. */
const REPEAT_MS = 20_000;

/**
 * Avisa (sonido + toast en español) cuando una mesa llama o manda un pedido, e insiste si pasan 2
 * minutos sin respuesta. Se monta una vez en cada pantalla de personal: salón,
 * caja y gerencia.
 */
export function useAlertNotifications(): void {
  const alerts = useStore((s) => s.alerts);
  const mesas = useStore((s) => s.mesas);
  const orders = useStore((s) => s.orders);
  // Hasta que llegan los datos de personal no hay nada que comparar.
  const ready = useStore((s) => !!s.settings?.fiscal) || !hasServer();

  useEffect(() => {
    if (!ready) return;
    const labelOf = (tableId: string) => mesas.find((m) => m.id === tableId)?.label ?? "Una mesa";
    const sent = Object.values(orders).filter((o) => o.status === "open" && o.lastRound);
    const newOrders = sent.filter((o) => o.lastRound!.at > (rounds.get(o.id) ?? 0));
    rounds.clear();
    sent.forEach((o) => rounds.set(o.id, o.lastRound!.at));

    const pending = alerts.filter((a) => a.status === "pending");

    // Al abrir la app, lo que ya estaba pendiente no es un aviso nuevo.
    if (!primed) {
      pending.forEach((a) => seen.add(a.id));
      primed = true;
      return;
    }

    const fresh = pending.filter((a) => !seen.has(a.id));

    // Se descarta lo que ya no está pendiente para que el Set no crezca.
    const live = new Set(pending.map((a) => a.id));
    for (const id of [...seen]) if (!live.has(id)) seen.delete(id);

    if (newOrders.length > 0) {
      if (fresh.length === 0) playChime("order");
      newOrders.slice(0, 3).forEach((o) => {
        const { guest, units } = o.lastRound!;
        toastDone(`Pedido nuevo · ${labelOf(o.tableId)}${guest ? ` · ${guest}` : ""} (${units})`);
      });
    }
    if (fresh.length === 0) return;
    fresh.forEach((a) => seen.add(a.id));

    playChime("alert");
    fresh.slice(0, 3).forEach((a) => {
      const label = labelOf(a.tableId);
      const who = a.guestName && a.scope !== "table" ? ` · ${a.guestName}` : "";
      toastAlert(`${label}${who}: ${ALERT_LABEL[a.type]}`);
    });
  }, [alerts, mesas, orders, ready]);

  // Lo marca el servidor (`escalatedAt`): aquí solo se insiste hasta que alguien
  // conteste. Cada llamado que se atrasa suena al momento, aunque ya hubiera otro.
  const late = alerts
    .filter((a) => a.status === "pending" && a.escalatedAt)
    .map((a) => a.id)
    .join();
  const announced = useRef("");
  useEffect(() => {
    const before = new Set(announced.current.split(","));
    announced.current = late;
    if (!late) return;
    if (late.split(",").some((id) => !before.has(id))) playChime("urgent");
    const id = window.setInterval(() => playChime("urgent"), REPEAT_MS);
    return () => window.clearInterval(id);
  }, [late]);
}
