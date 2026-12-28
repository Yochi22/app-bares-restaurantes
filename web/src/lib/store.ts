import { create } from "zustand";
import { persist } from "zustand/middleware";
import { confirmRoundMock } from "./api";
import { products as catalog, categories as categoriesSeed, mesas as mesasSeed, auditSeed, seedOrders } from "./mock-data";
import { rateToMicro } from "./money";
import { todayCaracas } from "./rate";
import { myGuestId } from "./guest";
import { ws } from "./ws";
import type {
  AuditEntry,
  CallRequest,
  CartItem,
  Category,
  FiscalInfo,
  FxRate,
  Mesa,
  Order,
  OrderItem,
  Payment,
  PrinterStatus,
  Product,
  Session,
  Settings,
  ZReport,
} from "./types";

let seq = 1000;
const uid = (prefix: string) => `${prefix}-${++seq}`;
const now = () => Date.now();

function subtotal(items: OrderItem[]): number {
  return items.reduce((acc, it) => acc + it.unitPriceMinor * it.qty, 0);
}

/** Token efímero por sesión de mesa (en el backend real: SES-XXXX + HMAC). */
function newToken(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `ses-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** PIN de 4 dígitos por sesión de mesa (el mesero lo dicta en el salón). */
function newJoinCode(): string {
  return String(Math.floor(1000 + Math.random() * 9000));
}

/**
 * Autoriza acciones del cliente solo si el token del enlace coincide con la
 * sesión vigente de la mesa, la mesa está abierta y el token no fue revocado.
 * Así, un enlace guardado de una visita anterior no puede alterar la cuenta actual.
 *
 * Con servidor, el token NO viaja en el estado compartido: el servidor lo
 * valida y marca `viewerTable` en el snapshot que manda a esa mesa.
 */
function clientAuthorized(
  state: { mesas: Mesa[]; viewerTable: string | null },
  tableId: string,
  token?: string,
): boolean {
  if (!token) return false;
  const mesa = state.mesas.find((m) => m.id === tableId || m.stationId === tableId);
  if (!mesa || mesa.status !== "open") return false;
  if (state.viewerTable === mesa.id) return true;
  return !!mesa.clientToken && mesa.clientToken === token;
}

/**
 * Puente con la capa de sincronización (sync.ts). Sin servidor queda en null y
 * la app funciona 100% local; con servidor, cada acción se replica al backend.
 */
export interface RemoteBridge {
  command: (type: string, payload?: Record<string, unknown>) => void;
  login?: (role: Session["role"], name: string) => void;
  logout?: () => void;
}

let bridge: RemoteBridge | null = null;

export function bindRemote(next: RemoteBridge | null): void {
  bridge = next;
}

const remote = (type: string, payload?: Record<string, unknown>) => bridge?.command(type, payload);

interface AppState {
  session: Session | null;
  mesas: Mesa[];
  orders: Record<string, Order>;
  drafts: Record<string, CartItem[]>;
  alerts: CallRequest[];
  audit: AuditEntry[];
  products: Product[];
  categories: Category[];
  /** Tasa BCV del día (null = todavía no se cargó: la caja solo cobra divisas). */
  rate: FxRate | null;
  settings: Settings | null;
  zReports: ZReport[];
  printStatus: { kitchen: PrinterStatus | null; receipt: PrinterStatus | null } | null;
  fiscal: FiscalInfo | null;
  /** Mesa validada por el servidor para este dispositivo (null = no es cliente). */
  viewerTable: string | null;

  login: (role: Session["role"], name: string) => void;
  logout: () => void;
  /** Carga la tasa del día (solo gerencia/administración). */
  setRate: (bsPerUsd: number) => void;

  activateTable: (tableId: string, mode: "grupal" | "individual") => void;
  /** Deja la mesa a nombre de un mesero ("" = liberarla, sin dueño). */
  assignTable: (tableId: string, waiter: string) => void;
  /** Cierra la mesa sin cobrar. Con consumo pendiente exige motivo (caja o gerencia). */
  closeTable: (tableId: string, reason?: string) => void;
  /** Modo sin servidor: agrega a este dispositivo como persona de la mesa. */
  joinGuestLocal: (tableId: string, guestId: string, name: string) => void;
  /** Pasa un ítem a la cuenta de otra persona ("" = sin asignar). */
  assignItem: (tableId: string, itemId: string, guestId: string) => void;
  addMesa: (input: { label: string; zone: string; capacity: number }) => void;
  removeMesa: (tableId: string) => void;
  joinTable: (tableId: string, code: string) => string | null;
  rotateJoinCode: (tableId: string) => void;
  addToDraft: (tableId: string, productId: string, clientToken?: string) => void;
  setDraftQty: (tableId: string, productId: string, qty: number, clientToken?: string) => void;
  confirmRound: (tableId: string, clientToken?: string, notes?: Record<string, string>) => Promise<void>;

  addItem: (tableId: string, productId: string, guestId?: string, note?: string) => void;
  voidItem: (tableId: string, itemId: string, reason: string) => void;
  /** Marca (o desmarca) un ítem como servido: es lo que ve el cliente al instante. */
  setItemServed: (tableId: string, itemId: string, served: boolean) => void;
  /** Marca como servido todo lo pendiente de la mesa (un solo toque en el salón). */
  serveAll: (tableId: string) => void;

  payOrder: (tableId: string, payments: Omit<Payment, "id">[]) => void;
  callWaiter: (tableId: string, type: CallRequest["type"], clientToken?: string, scope?: "mine" | "table", split?: CallRequest["split"]) => void;
  acknowledgeAlert: (id: string, reply?: "table" | "cashier") => void;
  resolveAlert: (id: string) => void;

  addProduct: (p: Omit<Product, "id">) => void;
  updateProduct: (id: string, patch: Partial<Product>) => void;
  setProductActive: (id: string, active: boolean) => void;
  addCategory: (name: string) => void;
}

export const useStore = create<AppState>()(
  persist(
    (set, get) => ({
  session: null,
  mesas: mesasSeed,
  orders: seedOrders,
  drafts: {},
  alerts: [],
  audit: auditSeed,
  products: catalog,
  categories: categoriesSeed,
  rate: null,
  settings: null,
  zReports: [],
  printStatus: null,
  fiscal: null,
  viewerTable: null,

  login: (role, name) => {
    set({
      session: { role, name, tableId: role === "client" ? "m-03" : undefined },
    });
    set((s) => ({
      audit: [
        { seq: s.audit.length + 1, action: "login", actor: name, entity: "session", at: now() },
        ...s.audit,
      ],
    }));
  },

  logout: () => {
    bridge?.logout?.();
    set({ session: null });
  },

  setRate: (bsPerUsd) => {
    const bsPerUsdMicro = rateToMicro(bsPerUsd);
    if (!Number.isFinite(bsPerUsdMicro) || bsPerUsdMicro <= 0) return;
    const actor = get().session?.name ?? "";
    const date = todayCaracas();
    set((s) => ({
      rate: { bsPerUsdMicro, date, source: "manual", updatedAt: now(), updatedBy: actor },
      audit: [
        {
          seq: s.audit.length + 1,
          action: `tasa.actualizar (${(bsPerUsdMicro / 10_000).toFixed(4)} Bs/USD)`,
          actor,
          entity: "rate",
          at: now(),
        },
        ...s.audit,
      ],
    }));
    remote("rate.set", { bsPerUsd, date });
  },

  activateTable: (tableId, mode) => {
    const actor = get().session?.name ?? "";
    set((s) => ({
      mesas: s.mesas.map((m) =>
        m.id === tableId
          ? {
              ...m,
              status: "open" as const,
              mode,
              clientToken: newToken(),
              joinCode: newJoinCode(),
              // Quien abre la mesa la atiende; se puede pasar a otro con assignTable.
              waiter: m.waiter ?? (actor || undefined),
              waiterAt: m.waiterAt ?? (actor ? now() : undefined),
            }
          : m,
      ),
      orders: {
        ...s.orders,
        [tableId]: {
          id: uid("ord"),
          tableId,
          mode,
          status: "open" as const,
          items: [],
          guests: [],
          paid: [],
          openedAt: now(),
        },
      },
      drafts: { ...s.drafts, [tableId]: [] },
    }));
    remote("table.activate", { tableId, mode });
    ws.emit("table.activated", { tableId, mode });
  },

  assignTable: (tableId, waiter) => {
    const name = waiter.trim().slice(0, 40);
    const actor = get().session?.name ?? "";
    if (!actor) return;
    set((s) => ({
      mesas: s.mesas.map((m) =>
        m.id === tableId ? { ...m, waiter: name || undefined, waiterAt: name ? now() : undefined } : m,
      ),
      audit: [
        {
          seq: s.audit.length + 1,
          action: name ? `mesa.asignar (${name})` : "mesa.liberar",
          actor,
          entity: "table",
          at: now(),
        },
        ...s.audit,
      ],
    }));
    remote("table.assign", { tableId, waiter: name });
  },

  closeTable: (tableId, reason) => {
    set((s) => {
      const orders = { ...s.orders };
      delete orders[tableId];
      return {
        orders,
        mesas: s.mesas.map((m) =>
          m.id === tableId
            ? { ...m, status: "closed" as const, mode: undefined, clientToken: undefined, joinCode: undefined, waiter: undefined, waiterAt: undefined }
            : m,
        ),
        drafts: { ...s.drafts, [tableId]: [] },
        alerts: s.alerts.filter((a) => a.tableId !== tableId),
      };
    });
    remote("table.close", { tableId, reason });
  },

  joinGuestLocal: (tableId, guestId, name) =>
    set((s) => {
      const order = s.orders[tableId];
      if (!order) return {};
      const others = (order.guests ?? []).filter((g) => g.id !== guestId);
      const guest = { id: guestId, name: name || `Invitado ${others.length + 1}`, joinedAt: now() };
      return { orders: { ...s.orders, [tableId]: { ...order, guests: [...others, guest] } } };
    }),

  assignItem: (tableId, itemId, guestId) => {
    set((s) => {
      const order = s.orders[tableId];
      if (!order) return {};
      const items = order.items.map((it) => (it.id === itemId ? { ...it, guestId: guestId || undefined } : it));
      return { orders: { ...s.orders, [tableId]: { ...order, items } } };
    });
    remote("item.assign", { tableId, itemId, guestId });
  },

  addMesa: ({ label, zone, capacity }) => {
    const actor = get().session?.name ?? "manager";
    set((s) => {
      const numbers = s.mesas
        .map((m) => Number(m.stationId))
        .filter((n) => Number.isFinite(n) && n > 0);
      const next = (numbers.length ? Math.max(...numbers) : 0) + 1;
      const stationId = String(next).padStart(2, "0");
      const mesa: Mesa = {
        id: `m-${newToken().slice(0, 8)}`,
        stationId,
        label: label.trim() || `Mesa ${stationId}`,
        zone: zone.trim() || "Salón",
        capacity: Math.max(1, Math.round(capacity) || 1),
        status: "closed",
      };
      return {
        mesas: [...s.mesas, mesa],
        audit: [
          { seq: s.audit.length + 1, action: "mesa.crear", actor, entity: "table", at: now() },
          ...s.audit,
        ],
      };
    });
    remote("table.create", { label, zone, capacity });
  },

  removeMesa: (tableId) => {
    const actor = get().session?.name ?? "manager";
    const mesa = get().mesas.find((m) => m.id === tableId);
    if (!mesa || mesa.status === "open") return;
    set((s) => ({
      mesas: s.mesas.filter((m) => m.id !== tableId),
      audit: [
        { seq: s.audit.length + 1, action: "mesa.eliminar", actor, entity: "table", at: now() },
        ...s.audit,
      ],
    }));
    remote("table.remove", { tableId });
  },

  joinTable: (tableId, code) => {
    const mesa = get().mesas.find((m) => m.id === tableId || m.stationId === tableId);
    if (!mesa || mesa.status !== "open" || !mesa.clientToken) return null;
    if (!mesa.joinCode || mesa.joinCode !== code.trim()) return null;
    return mesa.clientToken;
  },

  rotateJoinCode: (tableId) => {
    const actor = get().session?.name ?? "manager";
    set((s) => ({
      mesas: s.mesas.map((m) => (m.id === tableId ? { ...m, joinCode: newJoinCode() } : m)),
      audit: [
        { seq: s.audit.length + 1, action: "mesa.nuevo_pin", actor, entity: "table", at: now() },
        ...s.audit,
      ],
    }));
    remote("pin.rotate", { tableId });
  },

  addToDraft: (tableId, productId, clientToken) => {
    if (!clientAuthorized(get(), tableId, clientToken)) return;
    set((s) => {
      const current = s.drafts[tableId] ?? [];
      const guestId = myGuestId(tableId);
      const mine = (c: CartItem) => c.productId === productId && c.guestId === guestId;
      const next = current.some(mine)
        ? current.map((c) => (mine(c) ? { ...c, qty: c.qty + 1 } : c))
        : [...current, { productId, qty: 1, guestId }];
      return { drafts: { ...s.drafts, [tableId]: next } };
    });
    remote("draft.add", { tableId, productId, token: clientToken });
  },

  setDraftQty: (tableId, productId, qty, clientToken) => {
    if (!clientAuthorized(get(), tableId, clientToken)) return;
    set((s) => {
      const current = s.drafts[tableId] ?? [];
      const guestId = myGuestId(tableId);
      const mine = (c: CartItem) => c.productId === productId && c.guestId === guestId;
      const next = qty <= 0 ? current.filter((c) => !mine(c)) : current.map((c) => (mine(c) ? { ...c, qty } : c));
      return { drafts: { ...s.drafts, [tableId]: next } };
    });
    remote("draft.qty", { tableId, productId, qty, token: clientToken });
  },

  confirmRound: async (tableId, clientToken, notes = {}) => {
    if (!clientAuthorized(get(), tableId, clientToken)) return;
    const guestId = myGuestId(tableId);
    const draft = (get().drafts[tableId] ?? []).filter((c) => c.guestId === guestId);
    if (draft.length === 0) return;
    // El "servidor" valida precios; el frontend solo envía ids + cantidades.
    await confirmRoundMock(tableId, draft);
    remote("draft.confirm", { tableId, token: clientToken, notes });
    set((s) => {
      const order = s.orders[tableId];
      if (!order) return {};
      const newItems: OrderItem[] = draft.map((c) => {
        const p = get().products.find((x) => x.id === c.productId)!;
        return {
          id: uid("item"),
          productId: p.id,
          name: p.name,
          qty: c.qty,
          unitPriceMinor: p.priceMinor,
          status: "pending" as const,
          round: 1,
          locked: true,
          guestId,
          note: notes[p.id]?.trim() || undefined,
        };
      });
      return {
        orders: {
          ...s.orders,
          [tableId]: { ...order, items: [...order.items, ...newItems] },
        },
        drafts: { ...s.drafts, [tableId]: (s.drafts[tableId] ?? []).filter((c) => c.guestId !== guestId) },
      };
    });
    ws.emit("order.confirmed", { tableId });
  },

  addItem: (tableId, productId, guestId, note) => {
    const p = get().products.find((x) => x.id === productId)!;
    set((s) => {
      const order = s.orders[tableId];
      if (!order) return {};
      const item: OrderItem = {
        id: uid("item"),
        productId,
        name: p.name,
        qty: 1,
        unitPriceMinor: p.priceMinor,
        status: "pending",
        round: 1,
        locked: true,
        guestId: guestId || undefined,
        note: note?.trim() || undefined,
      };
      return {
        orders: {
          ...s.orders,
          [tableId]: { ...order, items: [...order.items, item] },
        },
      };
    });
    remote("item.add", { tableId, productId, guestId, note });
  },

  voidItem: (tableId, itemId, reason) => {
    const actor = get().session?.name ?? "";
    set((s) => {
      const order = s.orders[tableId];
      if (!order) return {};
      const group = order.items.find((it) => it.id === itemId)?.share?.id;
      return {
        orders: {
          ...s.orders,
          [tableId]: {
            ...order,
            items: order.items.map((it) =>
              it.id === itemId || (group && it.share?.id === group) ? { ...it, status: "voided" as const } : it,
            ),
          },
        },
        audit: [
          { seq: s.audit.length + 1, action: `item.anular (${reason})`, actor, entity: "order_item", at: now() },
          ...s.audit,
        ],
      };
    });
    remote("item.void", { tableId, itemId, reason });
  },

  setItemServed: (tableId, itemId, served) => {
    const actor = get().session?.name ?? "";
    set((s) => {
      const order = s.orders[tableId];
      if (!order) return {};
      const group = [...order.items, ...(order.paidItems ?? [])].find((it) => it.id === itemId)?.share?.id;
      const mark = (it: OrderItem): OrderItem =>
        it.id === itemId || (group && it.share?.id === group) ? { ...it, status: served ? "served" : "pending", servedAt: served ? now() : undefined } : it;
      return {
        orders: {
          ...s.orders,
          [tableId]: {
            ...order,
            items: order.items.map(mark),
            paidItems: order.paidItems?.map(mark),
          },
        },
        audit: served
          ? [{ seq: s.audit.length + 1, action: "item.servir", actor, entity: "order_item", at: now() }, ...s.audit]
          : s.audit,
      };
    });
    remote("item.serve", { tableId, itemId, served });
  },

  serveAll: (tableId) => {
    set((s) => {
      const order = s.orders[tableId];
      if (!order) return {};
      const mark = (it: OrderItem): OrderItem => (it.status === "pending" ? { ...it, status: "served", servedAt: now() } : it);
      return {
        orders: {
          ...s.orders,
          [tableId]: {
            ...order,
            items: order.items.map(mark),
            paidItems: order.paidItems?.map(mark),
          },
        },
      };
    });
    remote("item.serve", { tableId, all: true });
  },

  payOrder: (tableId, payments) => {
    const actor = get().session?.name ?? "";
    const full: Payment[] = payments.map((p) => ({ ...p, id: uid("pay") }));
    set((s) => {
      const order = s.orders[tableId];
      if (!order) return {};
      return {
        orders: {
          ...s.orders,
          [tableId]: { ...order, status: "closed" as const, payments: full, closedAt: now() },
        },
        mesas: s.mesas.map((m) =>
          m.id === tableId
            ? {
                ...m,
                status: "closed" as const,
                mode: undefined,
                clientToken: undefined,
                joinCode: undefined,
                waiter: undefined,
                waiterAt: undefined,
              }
            : m,
        ),
        drafts: { ...s.drafts, [tableId]: [] },
        audit: [
          { seq: s.audit.length + 1, action: "order.cobrar", actor, entity: "order", at: now() },
          ...s.audit,
        ],
      };
    });
    remote("order.pay", { tableId, payments });
    const order = get().orders[tableId];
    const totalMinor = order ? subtotal(order.items) : 0;
    ws.emit("order.paid", { tableId, payments: full, totalMinor });
  },

  callWaiter: (tableId, type, clientToken, scope = "table", split) => {
    const guestId = myGuestId(tableId);
    const guestName = get().orders[tableId]?.guests?.find((g) => g.id === guestId)?.name;
    const call: CallRequest = { id: uid("call"), tableId, type, status: "pending", createdAt: now(), guestId, guestName, scope, split };
    set((s) => ({
      alerts: [call, ...s.alerts.filter((a) => !(a.tableId === tableId && a.type === type && a.guestId === guestId))],
    }));
    remote("call.create", { tableId, type, scope, split, token: clientToken });
    ws.emit("call.created", call);
  },

  acknowledgeAlert: (id, reply = "table") => {
    const by = get().session?.name;
    set((s) => ({
      alerts: s.alerts.map((a) => (a.id === id ? { ...a, status: "acknowledged" as const, reply, by } : a)),
    }));
    remote("call.ack", { id, reply });
  },

  resolveAlert: (id) => {
    set((s) => ({
      alerts: s.alerts.map((a) => (a.id === id ? { ...a, status: "resolved" as const } : a)),
    }));
    remote("call.resolve", { id });
  },

  addProduct: (p) => {
    const actor = get().session?.name ?? "manager";
    set((s) => ({
      products: [{ ...p, id: uid("prod") }, ...s.products],
      audit: [
        { seq: s.audit.length + 1, action: "producto.crear", actor, entity: "product", at: now() },
        ...s.audit,
      ],
    }));
    remote("product.add", { product: p });
  },

  updateProduct: (id, patch) => {
    const actor = get().session?.name ?? "manager";
    set((s) => ({
      products: s.products.map((p) => (p.id === id ? { ...p, ...patch } : p)),
      audit: [
        { seq: s.audit.length + 1, action: "producto.editar", actor, entity: "product", at: now() },
        ...s.audit,
      ],
    }));
    remote("product.update", { id, patch });
  },

  setProductActive: (id, active) => {
    const actor = get().session?.name ?? "manager";
    set((s) => ({
      products: s.products.map((p) => (p.id === id ? { ...p, active } : p)),
      audit: [
        { seq: s.audit.length + 1, action: active ? "producto.activar" : "producto.inactivar", actor, entity: "product", at: now() },
        ...s.audit,
      ],
    }));
    remote("product.active", { id, active });
  },

  addCategory: (name) => {
    const actor = get().session?.name ?? "manager";
    set((s) => ({
      categories: [...s.categories, { id: uid("cat"), name }],
      audit: [
        { seq: s.audit.length + 1, action: "categoria.crear", actor, entity: "category", at: now() },
        ...s.audit,
      ],
    }));
    remote("category.add", { name });
  },
    }),
    { name: "barralan-pos-v1", version: 1 },
  ),
);

export function useOrder(tableId: string) {
  return useStore((s) => s.orders[tableId]);
}
