// Sincronización con el servidor local (REST + SSE).
//
// Si no hay servidor, la app sigue funcionando 100% local como siempre: este
// módulo solo "se activa" cuando /api/health responde. La app aplica primero
// de forma optimista y luego sincroniza; si el servidor rechaza un comando, se
// vuelve a bajar el estado autoritativo (rollback).

import { bindRemote, useStore } from "./store";
import { offlineQueue } from "./offline";
import { guestKey, newGuestKey } from "./guest";
import type { CallRequest, CartItem, Category, FiscalInfo, FxRate, Mesa, Order, AuditEntry, PrinterStatus, Product, Role, Settings, ZReport } from "./types";

const API_KEY = "barralan-api";
const STAFF_KEY = "barralan-staff-token";
const CLIENT_KEY = "barralan-client-session";

const STAFF_ROLES: Role[] = ["admin", "manager", "cashier", "waiter"];

interface Snapshot {
  version: number;
  /** Huella de la carta y los cortes. Si llega sin `products`, es la que ya tenemos. */
  catalogRev?: string;
  mesas: Mesa[];
  orders: Record<string, Order>;
  drafts: Record<string, CartItem[]>;
  alerts: CallRequest[];
  audit: AuditEntry[];
  products: Product[];
  categories: Category[];
  /** Tasa BCV del día (llega con el estado: la caja la puede mostrar al instante). */
  rate?: FxRate | null;
  settings?: Settings;
  zReports?: ZReport[];
  printStatus?: { kitchen: PrinterStatus | null; receipt: PrinterStatus | null };
  fiscalStatus?: FiscalInfo;
  /** El servidor dice qué alcance tiene este snapshot. */
  scope?: "staff" | "table" | "public";
  /** Mesa del cliente, solo si el servidor validó su token. */
  viewerTable?: string | null;
}

export interface ServerInfo {
  ok: boolean;
  demo: boolean;
  version: number;
  urls: string[];
  staff: boolean;
  role?: Role | null;
  name?: string | null;
  /** Local recién instalado: todavía no hay administrador. */
  needsSetup?: boolean;
}

export interface LoginResult {
  ok: boolean;
  role?: Role;
  name?: string;
  error?: string;
}

export interface JoinResult {
  ok: boolean;
  tableId?: string;
  stationId?: string;
  token?: string;
  error?: string;
}

type Listener = () => void;

let base = "";
let server: ServerInfo | null = null;
let source: EventSource | null = null;
let online = false;
let lastVersion = 0;
let catalogRev = "";
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<Listener>();
let lastError: string | null = null;
const errorListeners = new Set<(msg: string) => void>();

/** Avisos de comandos que el servidor rechazó (para mostrarlos, no solo en consola). */
export function onCommandError(fn: (msg: string) => void): () => void {
  errorListeners.add(fn);
  return () => {
    errorListeners.delete(fn);
  };
}

export function hasServer(): boolean {
  return server !== null;
}

function notify(): void {
  listeners.forEach((fn) => fn());
}

export function onSyncChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getServerInfo(): ServerInfo | null {
  return server;
}

export function isOnline(): boolean {
  return online;
}

/** Dirección que deben usar los celulares (se autodetecta del servidor). */
export function publicBaseUrl(): string {
  return server?.urls[0] ?? window.location.origin;
}

export function isStaffRole(role: Role | undefined): boolean {
  return !!role && STAFF_ROLES.includes(role);
}

function staffToken(): string | null {
  try {
    return localStorage.getItem(STAFF_KEY);
  } catch {
    return null;
  }
}

/**
 * Sesión de mesa guardada en ESTE dispositivo. El token nunca se publica en el
 * estado compartido: se guarda aquí tras validar el PIN y se envía como
 * parámetro para que el servidor devuelva solo la cuenta de esa mesa.
 */
function clientSession(): { tableId: string; token: string } | null {
  try {
    const raw = localStorage.getItem(CLIENT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { tableId?: string; token?: string };
    if (!parsed.tableId || !parsed.token) return null;
    return { tableId: parsed.tableId, token: parsed.token };
  } catch {
    return null;
  }
}

function saveClientSession(tableId: string, token: string): void {
  try {
    localStorage.setItem(CLIENT_KEY, JSON.stringify({ tableId, token }));
    localStorage.setItem(`barralan-join-${tableId}`, token);
  } catch {
    /* sin almacenamiento el enlace con token sigue sirviendo */
  }
}

function clearClientSession(): void {
  try {
    localStorage.removeItem(CLIENT_KEY);
  } catch {
    /* noop */
  }
}

/**
 * Parámetros de la mesa del cliente. El token de personal NUNCA va en la URL:
 * viaja en la cabecera x-staff-token (y el push usa un ticket de un solo uso).
 */
function authQuery(): string {
  if (staffToken()) return "";
  const client = clientSession();
  if (client) {
    const guest = guestKey(client.tableId);
    return `?m=${encodeURIComponent(client.tableId)}&t=${encodeURIComponent(client.token)}${guest ? `&g=${encodeURIComponent(guest)}` : ""}`;
  }
  return "";
}

function apiUrl(path: string): string {
  return `${base}${path}${authQuery()}`;
}

function applySnapshot(snap: Partial<Snapshot>): void {
  if (!snap || !Array.isArray(snap.mesas)) return;
  const version = typeof snap.version === "number" ? snap.version : lastVersion;
  if (version < lastVersion) return; // respuesta vieja: no pisa lo nuevo
  lastVersion = version;
  const sameCatalog = Boolean(snap.catalogRev) && !snap.products;
  if (!sameCatalog) catalogRev = snap.catalogRev ?? "";
  useStore.setState({
    mesas: snap.mesas,
    orders: snap.orders ?? {},
    drafts: snap.drafts ?? {},
    alerts: snap.alerts ?? [],
    audit: snap.audit ?? [],
    ...(sameCatalog ? {} : { products: snap.products ?? [], categories: snap.categories ?? [], zReports: snap.zReports ?? [] }),
    rate: snap.rate ?? null,
    settings: snap.settings ?? null,
    printStatus: snap.printStatus ?? null,
    fiscal: snap.fiscalStatus ?? null,
    viewerTable: typeof snap.viewerTable === "string" ? snap.viewerTable : null,
  });
  notify();
}

/** La sesión de personal ya no vale (caducó, la revocaron, cambió el PIN): fuera. */
function dropStaffSession(): void {
  try {
    localStorage.removeItem(STAFF_KEY);
  } catch {
    /* noop */
  }
  useStore.setState({ session: null });
  notify();
}

function scheduleReconnect(ms = 2500): void {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connect();
  }, ms);
}

async function connect(): Promise<void> {
  source?.close();
  source = null;
  let url = apiUrl("/api/events");
  const token = staffToken();
  if (token) {
    // Ticket de un solo uso: así el token de personal no queda en ninguna URL.
    try {
      const res = await fetch(`${base}/api/events/ticket`, { method: "POST", headers: { "x-staff-token": token } });
      if (res.status === 401) {
        dropStaffSession();
        url = apiUrl("/api/events");
      } else {
        const json = (await res.json()) as { ticket?: string };
        if (!json.ticket) throw new Error("sin ticket");
        url = `${base}/api/events?ticket=${encodeURIComponent(json.ticket)}`;
      }
    } catch {
      online = false;
      notify();
      scheduleReconnect();
      return;
    }
  }
  const stream = new EventSource(`${url}${url.includes("?") ? "&" : "?"}rev=${catalogRev}`);
  source = stream;
  stream.addEventListener("open", () => {
    void flushQueue();
    online = true;
    lastVersion = 0; // tras reconectar, el primer snapshot siempre se aplica
    notify();
  });
  stream.addEventListener("error", () => {
    online = false;
    notify();
    // El ticket ya se gastó: se cierra y se pide uno nuevo para reconectar.
    stream.close();
    if (source === stream) scheduleReconnect();
  });
  stream.addEventListener("state", (ev) => {
    try {
      applySnapshot(JSON.parse((ev as MessageEvent).data) as Snapshot);
    } catch {
      /* payload inesperado: se ignora y se espera el siguiente */
    }
  });
}

async function postCommand(
  type: string,
  payload: Record<string, unknown>,
  eventId?: string,
): Promise<{ status: number; ok: boolean; error?: string; state?: Snapshot }> {
  const token = staffToken();
  const res = await fetch(apiUrl("/api/cmd"), {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { "x-staff-token": token } : {}) },
    // Los comandos de cliente (llevan token de mesa) van firmados por la persona.
    body: JSON.stringify({
      type,
      payload: payload.token ? { ...payload, guest: guestKey(String(payload.tableId)) || undefined } : payload,
      eventId,
      rev: catalogRev,
    }),
  });
  const json = (await res.json()) as { ok: boolean; error?: string; state?: Snapshot };
  return { status: res.status, ...json };
}

export async function resync(): Promise<void> {
  if (!server) return;
  try {
    const token = staffToken();
    const res = await fetch(apiUrl("/api/state"), {
      cache: "no-store",
      headers: token ? { "x-staff-token": token } : {},
    });
    if (res.status === 401) {
      dropStaffSession();
      return;
    }
    if (!res.ok) return;
    applySnapshot((await res.json()) as Snapshot);
  } catch {
    online = false;
    notify();
  }
}

const QUEUEABLE = new Set([
  "table.activate",
  "table.assign",
  "item.assign",
  "item.add",
  "item.void",
  "item.serve",
  "call.ack",
  "call.resolve",
  "draft.add",
  "draft.qty",
  "draft.confirm",
  "call.create",
]);

function newEventId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return "ev-" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

type CommandResult = { ok: boolean; error?: string; offline?: boolean };

async function command(type: string, payload: Record<string, unknown>, eventId = newEventId()): Promise<CommandResult> {
  if (!server) return { ok: false, error: "sin servidor" };
  try {
    const out = await postCommand(type, payload, eventId);
    if (out.status === 401 && staffToken()) {
      dropStaffSession();
      return { ok: false, error: "sesión vencida" };
    }
    if (!out.ok) {
      lastError = out.error ?? "el servidor rechazó la operación";
      errorListeners.forEach((fn) => fn(lastError!));
      console.warn(`[sync] "${type}" rechazado: ${out.error ?? "sin detalle"}`);
      await resync();
      return { ok: false, error: lastError };
    }
    if (out.state) applySnapshot(out.state);
    online = true;
    notify();
    return { ok: true };
  } catch {
    online = false;
    notify();
    return { ok: false, offline: true, error: "sin conexión con la caja" };
  }
}

let flushing = false;

async function flushQueue(): Promise<void> {
  if (flushing || !server) return;
  flushing = true;
  try {
    for (;;) {
      const next = await offlineQueue.peek();
      if (!next) break;
      const out = await command(next.type, next.payload, next.id);
      if (out.offline) break;
      await offlineQueue.remove(next.id);
    }
  } finally {
    flushing = false;
    pendingCount = await offlineQueue.count();
    notify();
  }
}

let pendingCount = 0;

/** Comandos guardados en este dispositivo esperando a la caja. */
export function pendingCommands(): number {
  return pendingCount;
}

/** Notifica un cambio al servidor (la UI ya lo aplicó de forma optimista). */
export function send(type: string, payload: Record<string, unknown> = {}): void {
  if (!server) return;
  if (!QUEUEABLE.has(type)) {
    void command(type, payload);
    return;
  }
  const id = newEventId();
  void (async () => {
    if (pendingCount > 0) {
      await offlineQueue.add({ id, type, payload, at: Date.now() });
      pendingCount = await offlineQueue.count();
      notify();
      void flushQueue();
      return;
    }
    const out = await command(type, payload, id);
    if (out.offline) {
      await offlineQueue.add({ id, type, payload, at: Date.now() });
      pendingCount = await offlineQueue.count();
      notify();
    }
  })();
}

/** Comando con respuesta: para acciones de caja y gerencia que no se encolan. */
export function request(type: string, payload: Record<string, unknown> = {}): Promise<CommandResult> {
  return command(type, payload);
}

async function openStaffSession(path: string, name: string, pin: string): Promise<LoginResult> {
  if (!server) return { ok: false, error: "sin conexión con el servidor" };
  try {
    const res = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, pin }),
    });
    const json = (await res.json()) as { ok: boolean; token?: string; role?: Role; name?: string; error?: string; state?: Snapshot };
    if (!json.ok || !json.token || !json.role) return { ok: false, error: json.error ?? "no se pudo entrar" };
    localStorage.setItem(STAFF_KEY, json.token);
    clearClientSession(); // este dispositivo pasa a ser de personal
    useStore.setState({ session: { role: json.role, name: json.name ?? name } });
    if (server) server = { ...server, needsSetup: false };
    if (json.state) applySnapshot(json.state);
    void connect(); // reconecta para recibir la vista de personal
    return { ok: true, role: json.role, name: json.name };
  } catch {
    return { ok: false, error: "sin conexión con el servidor" };
  }
}

/** Entra con nombre + PIN. El rol lo decide el servidor, no este dispositivo. */
export function staffLogin(name: string, pin: string): Promise<LoginResult> {
  return openStaffSession("/api/staff/login", name, pin);
}

/** Primer arranque del local: crea al administrador y entra. */
export function setupFirstAdmin(name: string, pin: string): Promise<LoginResult> {
  return openStaffSession("/api/staff/setup", name, pin);
}

export function staffLogout(): void {
  const token = staffToken();
  if (token && server) {
    void fetch(`${base}/api/staff/logout`, { method: "POST", headers: { "x-staff-token": token } }).catch(() => {});
  }
  try {
    localStorage.removeItem(STAFF_KEY);
  } catch {
    /* noop */
  }
  if (server) void connect();
}

/** Peticiones autenticadas de personal fuera del canal de comandos (equipo, etc.). */
export async function staffFetch<T>(path: string, body?: Record<string, unknown>): Promise<T & { ok: boolean; error?: string }> {
  const token = staffToken();
  const res = await fetch(`${base}${path}`, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", ...(token ? { "x-staff-token": token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) dropStaffSession();
  return (await res.json()) as T & { ok: boolean; error?: string };
}

/** Une al cliente a la sesión de su mesa validando el PIN en el SERVIDOR. */
export async function joinTableRemote(ref: string, code: string): Promise<JoinResult> {
  if (!server) return { ok: false, error: "sin servidor" };
  try {
    const res = await fetch(`${base}/api/join`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tableId: ref, code }),
    });
    const result = (await res.json()) as JoinResult;
    if (result.ok && result.tableId && result.token) {
      // El token queda SOLO en este dispositivo; nunca viaja en el estado público.
      saveClientSession(result.tableId, result.token);
      void connect(); // reabre el push ya como mesa: recibe únicamente su cuenta
    }
    return result;
  } catch {
    return { ok: false, error: "sin conexión con el servidor" };
  }
}

/** Entra a la mesa con un nombre: desde aquí este celular tiene su propia cuenta. */
export async function joinAsGuest(tableId: string, token: string, name: string, known: boolean): Promise<CommandResult> {
  // Clave nueva en cada visita; si la persona ya está en la mesa, conserva la suya.
  if (!known) newGuestKey(tableId);
  const out = await command("guest.join", { tableId, token, name });
  if (out.ok) void connect(); // el push pasa a mostrar la cuenta de esta persona
  return out;
}

/** Entrar por enlace (?k=token) equivale a haber escrito el PIN en este celular. */
export async function adoptTableLink(tableId: string, token: string): Promise<void> {
  if (!server || staffToken()) return;
  try {
    const res = await fetch(`${base}/api/state?m=${encodeURIComponent(tableId)}&t=${encodeURIComponent(token)}`, { cache: "no-store" });
    const snap = (await res.json()) as Snapshot;
    if (snap.viewerTable !== tableId) return; // enlace de una visita anterior
    saveClientSession(tableId, token);
    await connect();
    await resync();
  } catch {
    /* sin conexión: queda la entrada con PIN */
  }
}

/** Reinicia los datos de ejemplo (solo en servidor --demo). */
export async function resetDemo(): Promise<boolean> {
  return (await command("demo.reset", {})).ok;
}

let started = false;

/** Arranca la sincronización si hay servidor. Silenciosa si no lo hay. */
export async function startSync(): Promise<void> {
  if (started) return;
  started = true;

  bindRemote({
    command: send,
    logout: staffLogout,
  });

  try {
    base = (localStorage.getItem(API_KEY) ?? "").trim().replace(/\/+$/, "");
  } catch {
    base = "";
  }

  let info: ServerInfo;
  try {
    const token = staffToken();
    const res = await fetch(`${base}/api/health`, { cache: "no-store", headers: token ? { "x-staff-token": token } : {} });
    if (!res.ok) return;
    info = (await res.json()) as ServerInfo;
  } catch {
    return; // sin servidor: modo local, como siempre
  }

  server = info;
  useStore.setState({ viewerTable: null }); // nunca se confía en un valor guardado
  // El rol lo dice el servidor según el token, nunca lo guardado en el navegador.
  const session = useStore.getState().session;
  if (info.staff && info.role) {
    useStore.setState({ session: { role: info.role, name: info.name ?? session?.name ?? "" } });
  } else if (session && isStaffRole(session.role)) {
    dropStaffSession();
  }
  pendingCount = await offlineQueue.count();
  window.addEventListener("online", () => void flushQueue());
  setInterval(() => {
    if (pendingCount > 0) void flushQueue();
  }, 5000);
  await connect();
  await resync();
  notify();
}
