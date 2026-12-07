// Sincronización con el servidor local (REST + SSE).
//
// Si no hay servidor, la app sigue funcionando 100% local como siempre: este
// módulo solo "se activa" cuando /api/health responde. La app aplica primero
// de forma optimista y luego sincroniza; si el servidor rechaza un comando, se
// vuelve a bajar el estado autoritativo (rollback).

import { bindRemote, useStore } from "./store";
import type { CallRequest, CartItem, Category, FxRate, Mesa, Order, AuditEntry, Product, Role } from "./types";

const API_KEY = "barralan-api";
const STAFF_KEY = "barralan-staff-token";
const CLIENT_KEY = "barralan-client-session";

const STAFF_ROLES: Role[] = ["admin", "manager", "cashier", "waiter"];

interface Snapshot {
  version: number;
  mesas: Mesa[];
  orders: Record<string, Order>;
  drafts: Record<string, CartItem[]>;
  alerts: CallRequest[];
  audit: AuditEntry[];
  products: Product[];
  categories: Category[];
  /** Tasa BCV del día (llega con el estado: la caja la puede mostrar al instante). */
  rate?: FxRate | null;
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
let reauthTried = false;
const listeners = new Set<Listener>();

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

/** Credenciales para las peticiones: personal primero, si no la mesa. */
function authQuery(): string {
  const token = staffToken();
  if (token) return `?staff=${encodeURIComponent(token)}`;
  const client = clientSession();
  if (client) return `?m=${encodeURIComponent(client.tableId)}&t=${encodeURIComponent(client.token)}`;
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
  useStore.setState({
    mesas: snap.mesas,
    orders: snap.orders ?? {},
    drafts: snap.drafts ?? {},
    alerts: snap.alerts ?? [],
    audit: snap.audit ?? [],
    products: snap.products ?? [],
    categories: snap.categories ?? [],
    rate: snap.rate ?? null,
    viewerTable: typeof snap.viewerTable === "string" ? snap.viewerTable : null,
  });
  notify();
}

function connect(): void {
  source?.close();
  reauthTried = false;
  source = new EventSource(apiUrl("/api/events"));
  source.addEventListener("open", () => {
    online = true;
    lastVersion = 0; // tras reconectar, el primer snapshot siempre se aplica
    reauthTried = false;
    notify();
  });
  source.addEventListener("error", () => {
    online = false;
    notify();
    // La sesión de personal pudo caducar (12 h) o el servidor reiniciarse:
    // se reabre una vez y el stream se reconecta solo.
    const session = useStore.getState().session;
    if (!reauthTried && session && isStaffRole(session.role) && staffToken()) {
      reauthTried = true;
      void staffLogin(session.role, session.name);
    }
  });
  source.addEventListener("state", (ev) => {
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
): Promise<{ status: number; ok: boolean; error?: string; state?: Snapshot }> {
  const token = staffToken();
  const res = await fetch(apiUrl("/api/cmd"), {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { "x-staff-token": token } : {}) },
    body: JSON.stringify({ type, payload, actor: useStore.getState().session?.name ?? "sistema" }),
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
      // La sesión del personal caducó: se reabre y se reintenta una vez.
      const session = useStore.getState().session;
      if (session && isStaffRole(session.role) && (await staffLogin(session.role, session.name))) {
        await resync();
      }
      return;
    }
    if (!res.ok) return;
    applySnapshot((await res.json()) as Snapshot);
  } catch {
    online = false;
    notify();
  }
}

async function command(type: string, payload: Record<string, unknown>): Promise<boolean> {
  if (!server) return false;
  try {
    let out = await postCommand(type, payload);
    if (out.status === 401) {
      // La sesión de personal caducó (o el servidor se reinició): se reabre sola.
      const session = useStore.getState().session;
      if (session && isStaffRole(session.role) && (await staffLogin(session.role, session.name))) {
        out = await postCommand(type, payload);
      }
    }
    if (!out.ok) {
      console.warn(`[sync] "${type}" rechazado: ${out.error ?? "sin detalle"}`);
      await resync();
      return false;
    }
    if (out.state) applySnapshot(out.state);
    online = true;
    notify();
    return true;
  } catch {
    online = false;
    notify();
    return false;
  }
}

/** Notifica un cambio al servidor (la UI ya lo aplicó de forma optimista). */
export function send(type: string, payload: Record<string, unknown> = {}): void {
  if (!server) return;
  void command(type, payload);
}

/** Abre sesión de personal contra el servidor (necesaria para PIN, cobros, anulaciones). */
export async function staffLogin(role: Role, name: string): Promise<boolean> {
  if (!server) return false;
  try {
    const res = await fetch(`${base}/api/staff/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role, name }),
    });
    const json = (await res.json()) as { ok: boolean; token?: string; state?: Snapshot };
    if (!json.ok || !json.token) return false;
    localStorage.setItem(STAFF_KEY, json.token);
    clearClientSession(); // este dispositivo pasa a ser de personal
    if (json.state) applySnapshot(json.state);
    connect(); // reconecta para recibir la vista con PIN de mesa
    return true;
  } catch {
    return false;
  }
}

export function staffLogout(): void {
  try {
    localStorage.removeItem(STAFF_KEY);
  } catch {
    /* noop */
  }
  if (server) connect();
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
      connect(); // reabre el push ya como mesa: recibe únicamente su cuenta
    }
    return result;
  } catch {
    return { ok: false, error: "sin conexión con el servidor" };
  }
}

/** Reinicia los datos de ejemplo (solo en servidor --demo). */
export async function resetDemo(): Promise<boolean> {
  return command("demo.reset", {});
}

let started = false;

/** Arranca la sincronización si hay servidor. Silenciosa si no lo hay. */
export async function startSync(): Promise<void> {
  if (started) return;
  started = true;

  bindRemote({
    command: send,
    login: (role, name) => {
      void staffLogin(role, name);
    },
    logout: staffLogout,
  });

  try {
    base = (localStorage.getItem(API_KEY) ?? "").trim().replace(/\/+$/, "");
  } catch {
    base = "";
  }

  let info: ServerInfo;
  try {
    const res = await fetch(`${base}/api/health`, { cache: "no-store" });
    if (!res.ok) return;
    info = (await res.json()) as ServerInfo;
  } catch {
    return; // sin servidor: modo local, como siempre
  }

  server = info;
  useStore.setState({ viewerTable: null }); // nunca se confía en un valor guardado
  const session = useStore.getState().session;
  if (session && isStaffRole(session.role) && !staffToken()) {
    await staffLogin(session.role, session.name);
  }
  connect();
  await resync();
  notify();
}
