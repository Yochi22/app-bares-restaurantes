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
  /** Persona de la mesa que lo pidió (sin valor = sin asignar). */
  guestId?: string;
  /** Lo que pidió para cocina: "sin cebolla", "término medio". */
  note?: string;
  /** Es una parte de un ítem dividido entre varias personas. */
  share?: {
    id: string;
    n: number;
    of: number;
    itemId: string;
    qty: number;
    unitPriceMinor: number;
    /** Quien lo pidió. */
    by?: string;
    /** La división la hizo el personal: el cliente no la cambia. */
    staff: boolean;
  };
}

/** Persona sentada en la mesa: su subcuenta son los ítems con su `guestId`. */
export interface Guest {
  id: string;
  name: string;
  joinedAt: number;
  /** Ya pagó lo suyo (se borra si vuelve a pedir). */
  paidAt?: number;
  /** "Persona 1": alguien sin celular, creada al dividir la cuenta. */
  extra?: boolean;
}

/** Parte de la cuenta ya cobrada mientras la mesa sigue abierta. */
export interface PartialPayment {
  orderId: string;
  at: number;
  totalMinor: number;
  number: string;
  names: string[];
  guestIds: string[];
}

export interface Order {
  id: string;
  tableId: string;
  mode: "grupal" | "individual";
  status: "open" | "closed";
  items: OrderItem[];
  guests?: Guest[];
  paid?: PartialPayment[];
  /** Ya pagado pero aún sin servir (no suma a la cuenta). */
  paidItems?: OrderItem[];
  /** Último pedido enviado por un cliente (solo lo ve el personal). */
  lastRound?: { round: number; at: number; guest?: string; units: number };
  /** Mesa cerrada sin cobrar: no es una venta. */
  cancelled?: boolean;
  openedAt: number;
  payments?: Payment[];
  closedAt?: number;
  document?: SaleDocument;
}

export interface CartItem {
  productId: string;
  qty: number;
  guestId?: string;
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
  /** Cuenta del local que recibió el Pago Móvil (copia al momento de cobrar). */
  account?: { id: string; label: string };
}

/** Cuenta del local que recibe Pago Móvil. Se editan en Ajustes. */
export interface MobileAccount {
  id: string;
  bank: string;
  phone: string;
  document: string;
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
  guestId?: string;
  guestName?: string;
  /** "mine" = solo la parte de esa persona; "table" = toda la mesa. */
  scope?: "mine" | "table";
  /** Respuesta del personal: va a la mesa o el cliente pasa por caja. */
  reply?: "table" | "cashier";
  by?: string;
  /** Quieren pagar en partes iguales. `done` = el personal ya la dividió. */
  split?: { guestIds: string[]; extra: number; done?: boolean };
  /** Pasaron 2 minutos sin que nadie contestara. */
  escalatedAt?: number;
}

export interface AuditEntry {
  seq: number;
  action: string;
  actor: string;
  entity: string;
  at: number;
}

export type FiscalDriver = "imprenta_digital" | "impresora_fiscal";

export interface Settings {
  business: { name: string; rif?: string; address?: string; phone?: string; footer?: string; logoUrl?: string; color?: string };
  fiscal?: {
    enabled: boolean;
    driver: FiscalDriver;
    ivaBps: number;
    igtfBps: number;
    igtfEnabled: boolean;
    series: string;
  };
  printers?: { kitchen: string; receipt: string; receiptCopies: number };
  mobileAccounts?: MobileAccount[];
}

export interface SaleDocument {
  type: "factura" | "nota_consumo";
  series: string;
  number: string;
  issuedAt: number;
  tableLabel: string;
  cashier: string;
  grossMinor: number;
  baseMinor: number;
  ivaMinor: number;
  exentoMinor: number;
  igtfMinor: number;
  totalMinor: number;
  paidMinor: number;
  changeMinor: number;
  fiscalStatus: "n/a" | "pending" | "issued" | "error";
  fiscalDriver: FiscalDriver | null;
  fiscalError?: string;
  controlNumber: string | null;
  fiscalUrl?: string | null;
}

export interface MethodTotals {
  count: number;
  usdMinor: number;
  vesMinor: number;
}

export interface ShiftReport {
  fromAt: number;
  toAt: number;
  tickets: number;
  grossMinor: number;
  igtfMinor: number;
  ivaMinor: number;
  baseMinor: number;
  exentoMinor: number;
  changeMinor: number;
  totalMinor: number;
  paidMinor: number;
  averageMinor: number;
  byMethod: Record<string, MethodTotals>;
  byAccount?: Record<string, { label: string; count: number; vesMinor: number }>;
  voids: { count: number; amountMinor: number };
  rates: number[];
  notas: { first: string; last: string; count: number } | null;
  facturas: { first: string; last: string; count: number } | null;
  fiscalPending: string[];
  openTables: number;
}

export interface ArqueoLine {
  method: string;
  currency: "USD" | "VES";
  expectedMinor: number;
  countedMinor: number | null;
  diffMinor: number | null;
}

export interface ZReport extends ShiftReport {
  number: string;
  by: string;
  note: string;
  arqueo: { lines: ArqueoLine[]; squared: boolean };
}

export interface PrinterStatus {
  ok: boolean;
  at: number;
  target: string;
  error?: string;
}

export interface FiscalInfo {
  enabled: boolean;
  driver: FiscalDriver;
  profile: string | null;
  hasToken: boolean;
  spool: boolean;
  last: { at: number; ok: boolean; number: string; error: string | null } | null;
}
