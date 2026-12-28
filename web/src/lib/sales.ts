import { useEffect, useMemo, useState } from "react";
import { useStore } from "./store";
import { hasServer, staffFetch } from "./sync";
import type { Order } from "./types";

export type ClosedOrder = Order & { closedAt: number };

const DAY = 24 * 3600 * 1000;

function isClosed(o: Order): o is ClosedOrder {
  return o.status === "closed" && o.closedAt != null && !o.cancelled;
}

/**
 * Cuentas cobradas de los últimos `days` días. Con servidor vienen del
 * histórico (el estado en vivo solo guarda las últimas); se vuelven a pedir
 * cuando se cobra algo nuevo.
 */
export function useClosedOrders(days: number) {
  const orders = useStore((s) => s.orders);
  const lastClose = useMemo(
    () => Object.values(orders).reduce((max, o) => Math.max(max, o.closedAt ?? 0), 0),
    [orders],
  );
  const local = useMemo(() => {
    const since = Date.now() - days * DAY;
    return Object.values(orders).filter(isClosed).filter((o) => o.closedAt >= since);
  }, [orders, days]);
  const [remote, setRemote] = useState<ClosedOrder[] | null>(null);
  const server = hasServer();

  useEffect(() => {
    if (!server) return;
    let alive = true;
    void staffFetch<{ orders: Order[] }>(`/api/sales?days=${days}`).then((out) => {
      if (alive && out.ok) setRemote(out.orders.filter(isClosed));
    });
    return () => {
      alive = false;
    };
  }, [server, days, lastClose]);

  const list = server ? (remote ?? local) : local;
  return useMemo(() => [...list].sort((a, b) => b.closedAt - a.closedAt), [list]);
}
