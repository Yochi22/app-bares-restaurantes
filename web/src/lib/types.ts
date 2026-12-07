export type Role = "admin" | "manager" | "cashier" | "waiter" | "client";

export interface Session {
  role: Role;
  name: string;
  tableId?: string;
}

export interface Category {
  id: string;
  name: string;
  emoji?: string;
}

export interface Product {
  id: string;
  categoryId: string;
  name: string;
  description: string;
  emoji?: string;
  imageUrl?: string;
  priceMinor: number;
  currency: string;
  exento: boolean;
  ivaBps: number;
  igtfBps: number;
  available: boolean;
  active?: boolean;
}

export interface Mesa {
  id: string;
  stationId: string;
  label: string;
  zone: string;
  capacity: number;
  status: "closed" | "open";
  mode?: "grupal" | "individual";
  /** Token efímero de la sesión de clientes; se regenera al activar y se revoca al cobrar. */
  clientToken?: string;
  /** PIN de 4 dígitos que el mesero dicta para unirse a la sesión desde el QR fijo. */
  joinCode?: string;
  /** Mesero que atiende la mesa (nombre del personal que la abrió o la tomó). */
  waiter?: string;
  /** Cuándo se asignó el mesero (para ver si la mesa lleva mucho sin dueño). */
  waiterAt?: number;
}

export interface OrderItem {
  id: string;
  productId: string;
  name: string;
  emoji?: string;
  qty: number;
  unitPriceMinor: number;
  status: "pending" | "served" | "voided";
  /** Momento en que el mesero marcó el ítem como servido (lo pone el servidor). */
  servedAt?: number;
  round: number;
  locked: boolean;
}

export interface Order {
  id: string;
  tableId: string;
  mode: "grupal" | "individual";
  status: "open" | "closed";
  items: OrderItem[];
  openedAt: number;
  payments?: Payment[];
  closedAt?: number;
}

export interface CartItem {
  productId: string;
  qty: number;
}

export type PayMethod =
  | "pago_movil"
  | "punto_venta"
  | "efectivo_bs"
  | "efectivo_divisas"
  | "zelle"
  | "usdt";

export interface Payment {
  id: string;
  method: PayMethod;
  /** Monto equivalente en USD (centavos): es la moneda canónica de la cuenta. */
  amountMinor: number;
  /** Moneda con la que se cobró de verdad: "USD" o "VES". */
  currency: string;
  reference: string;
  /** Si se cobró en bolívares: lo que el cliente pagó, en céntimos de Bs. */
  originalMinor?: number;
  /** Tasa usada en ese cobro (Bs por USD × 10.000) y su día. */
  fxRateMicro?: number;
  fxDate?: string;
}

/** Tasa oficial del día, guardada en enteros: Bs por USD × 10.000. */
export interface FxRate {
  bsPerUsdMicro: number;
  /** Día al que corresponde la tasa, en hora de Venezuela (YYYY-MM-DD). */
  date: string;
  source: "manual" | "bcv";
  updatedAt: number;
  updatedBy: string;
}

export interface CallRequest {
  id: string;
  tableId: string;
  type: "call_waiter" | "bill_request" | "help";
  status: "pending" | "acknowledged" | "escalated" | "resolved";
  createdAt: number;
}

export interface AuditEntry {
  seq: number;
  action: string;
  actor: string;
  entity: string;
  at: number;
}
