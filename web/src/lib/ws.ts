// Event bus mock para WebSockets. Interfaz idéntica al transporte real
// (on/emit) para swapear sin tocar las vistas. En producción, este módulo
// se reemplaza por un cliente WebSocket con reconexión y cola offline.

type Handler = (payload: unknown) => void;

const handlers = new Map<string, Set<Handler>>();

export const ws = {
  on(topic: string, handler: Handler): () => void {
    if (!handlers.has(topic)) handlers.set(topic, new Set());
    handlers.get(topic)!.add(handler);
    return () => ws.off(topic, handler);
  },
  off(topic: string, handler: Handler): void {
    handlers.get(topic)?.delete(handler);
  },
  emit(topic: string, payload: unknown): void {
    handlers.get(topic)?.forEach((h) => h(payload));
  },
};
