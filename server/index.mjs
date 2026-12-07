#!/usr/bin/env node
// BarraLAN POS — servidor de sincronización para el piloto.
//
// Qué hace:
//   • Sirve la app compilada (web/dist) en http://0.0.0.0:8080
//   • Guarda el estado real en SQLite (node:sqlite, sin dependencias)
//   • Expone REST (/api/...) + SSE (/api/events) para que caja, meseros y
//     celulares de clientes compartan la MISMA cuenta en tiempo real
//   • Valida en servidor: precios, cantidades, tokens de mesa y rol de staff
//
// Uso:
//   npm run serve            → producción (datos reales)
//   npm run serve:demo       → demo con datos de ejemplo
//   node server/index.mjs --port 8080 --db data/barralan.sqlite
//
// Flags: --port N | --host IP | --db RUTA | --demo | --reset
//        --prod (endurecido: CSP, HSTS, CORS cerrado, sin demo, límites por IP)
//        --origin https://dominio | --trust-proxy | --staff-ttl MS
import { createServer } from "node:http";
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { randomInt, randomUUID } from "node:crypto";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { networkInterfaces } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const DIST = join(ROOT, "web", "dist");

// ─── Argumentos ─────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const PORT = Number(opt("port", process.env.PORT ?? 8080));
const HOST = opt("host", "0.0.0.0");
const DEMO = flag("demo");
const RESET = flag("reset");
// Modo endurecido: se usa cuando la app queda expuesta a internet (VPS + dominio).
const PROD = flag("prod");
// Detrás de Cloudflare/nginx las IP reales llegan por cabecera.
const TRUST_PROXY = PROD || flag("trust-proxy");
// Dominio público permitido por CORS (por defecto, solo el mismo origen).
const PUBLIC_ORIGIN = String(opt("origin", process.env.BARRALAN_ORIGIN ?? "")).replace(/\/+$/, "");
const DB_PATH = resolve(ROOT, opt("db", process.env.BARRALAN_DB ?? "data/barralan.sqlite"));
const AUDIT_LIMIT = 1000;
const STAFF_ROLES = new Set(["admin", "manager", "cashier", "waiter"]);
// El dueño y el gerente son los únicos que tocan la tasa del día.
const MANAGER_ROLES = new Set(["manager", "admin"]);

// ─── Base de datos ──────────────────────────────────────────────────────────
mkdirSync(dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = FULL;
  CREATE TABLE IF NOT EXISTS app_state (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    version    INTEGER NOT NULL,
    json       TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS commands (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    at      INTEGER NOT NULL,
    actor   TEXT,
    type    TEXT NOT NULL,
    payload TEXT,
    ok      INTEGER NOT NULL,
    error   TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_commands_at ON commands(at);
  CREATE TABLE IF NOT EXISTS staff_sessions (
    token TEXT PRIMARY KEY,
    role  TEXT NOT NULL,
    name  TEXT NOT NULL,
    at    INTEGER NOT NULL
  );
`);

// ─── Semilla ────────────────────────────────────────────────────────────────
const SEED_FILE = join(HERE, "seed.json");
if (!existsSync(SEED_FILE)) {
  console.error("Falta server/seed.json. Ejecuta: npm run seed:gen");
  process.exit(1);
}
const seed = JSON.parse(readFileSync(SEED_FILE, "utf8"));

const now = () => Date.now();
const uid = (prefix) => `${prefix}-${randomUUID().slice(0, 8)}`;
const newToken = () => randomUUID();
const newJoinCode = () => String(randomInt(1000, 10000));
const DAY = 24 * 3600 * 1000;

/**
 * Día de hoy en Venezuela (YYYY-MM-DD). La tasa BCV es diaria y cambia a
 * medianoche local: usar UTC haría que el cierre de día se adelante 4 horas.
 */
function todayCaracas() {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Caracas",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function baseState() {
  return {
    version: 1,
    mesas: structuredClone(seed.mesas),
    orders: {},
    drafts: {},
    alerts: [],
    audit: [{ seq: 1, action: "servidor.iniciar", actor: "sistema", entity: "server", at: now() }],
    products: structuredClone(seed.products),
    categories: structuredClone(seed.categories),
    // Tasa BCV del día. null = todavía nadie la cargó (la caja solo cobra divisas).
    rate: null,
  };
}

function seedDemo(s) {
  // Ventas históricas para que el panel muestre cifras creíbles.
  for (const sale of seed.sales) {
    const order = structuredClone(sale);
    delete order.openedDaysAgo;
    delete order.closedDaysAgo;
    order.openedAt = now() - Math.round(sale.openedDaysAgo * DAY);
    order.closedAt = now() - Math.round(sale.closedDaysAgo * DAY);
    s.orders[order.id] = order;
  }

  // Mesa 01 abierta: consumos confirmados + carrito en curso.
  const m1 = s.mesas.find((m) => m.id === "m-01");
  if (m1) {
    Object.assign(m1, {
      status: "open",
      mode: "grupal",
      clientToken: newToken(),
      joinCode: "1234",
      waiter: "Mesero Demo",
      waiterAt: now() - 25 * 60 * 1000,
    });
    s.orders[m1.id] = {
      id: uid("ord"),
      tableId: m1.id,
      mode: "grupal",
      status: "open",
      openedAt: now() - 25 * 60 * 1000,
      items: [
        { id: uid("item"), productId: "p-mojito", name: "Mojito", qty: 2, unitPriceMinor: 700, status: "pending", round: 1, locked: true },
        { id: uid("item"), productId: "p-tequenos", name: "Tequeños", qty: 1, unitPriceMinor: 600, status: "served", round: 1, locked: true },
      ],
    };
    s.drafts[m1.id] = [{ productId: "p-polar", qty: 2 }];
  }

  // Mesa 03 abierta desde el QR + llamado de cuenta pendiente.
  const m3 = s.mesas.find((m) => m.id === "m-03");
  if (m3) {
    Object.assign(m3, { status: "open", mode: "grupal", clientToken: newToken(), joinCode: "5678" });
    s.orders[m3.id] = { id: uid("ord"), tableId: m3.id, mode: "grupal", status: "open", openedAt: now() - 8 * 60 * 1000, items: [] };
    s.drafts[m3.id] = [
      { productId: "p-hamburguesa", qty: 2 },
      { productId: "p-refresco", qty: 2 },
    ];
    s.alerts.push({ id: uid("call"), tableId: m3.id, type: "bill_request", status: "pending", createdAt: now() - 90 * 1000 });
  }

  s.audit.unshift(
    { seq: 3, action: "mesa.activar", actor: "Mesero Demo", entity: "table", at: now() - 25 * 60 * 1000 },
    { seq: 2, action: "login", actor: "Cajera Demo", entity: "session", at: now() - 60 * 60 * 1000 },
  );
}

function loadState() {
  const row = db.prepare("SELECT json FROM app_state WHERE id = 1").get();
  if (!row) return null;
  try {
    return JSON.parse(row.json);
  } catch (err) {
    console.error("Estado corrupto en base de datos:", err.message);
    return null;
  }
}

function persist(s) {
  db.prepare(
    `INSERT INTO app_state (id, version, json, updated_at) VALUES (1, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET version = excluded.version, json = excluded.json, updated_at = excluded.updated_at`,
  ).run(s.version, JSON.stringify(s), now());
}

let state = RESET ? null : loadState();
if (!state) {
  state = baseState();
  if (DEMO) seedDemo(state);
  persist(state);
}
if (RESET) console.log("Estado reiniciado (--reset).");

// Migración suave: los estados guardados antes de la tasa BCV no tienen `rate`.
if (state.rate === undefined) state.rate = null;

// ─── Utilidades de estado ───────────────────────────────────────────────────
const findMesa = (s, ref) => s.mesas.find((m) => m.id === ref || m.stationId === ref);

function audit(s, action, actor, entity) {
  const seq = (s.audit[0]?.seq ?? 0) + 1;
  s.audit.unshift({ seq, action, actor: String(actor || "sistema").slice(0, 40), entity, at: now() });
  if (s.audit.length > AUDIT_LIMIT) s.audit.length = AUDIT_LIMIT;
}

function orderTotal(order) {
  return order.items.filter((it) => it.status !== "voided").reduce((acc, it) => acc + it.unitPriceMinor * it.qty, 0);
}

function requireOrder(s, mesa) {
  const order = s.orders[mesa.id];
  if (!order || order.status !== "open") throw new Error("la mesa no tiene una cuenta abierta");
  return order;
}

function requireProduct(s, productId) {
  const product = s.products.find((p) => p.id === productId);
  if (!product) throw new Error("producto no encontrado");
  if (product.active === false || product.available === false) throw new Error(`producto no disponible: ${product.name}`);
  return product;
}

/** Autoriza al cliente solo con el token efímero de SU mesa (regenerado al abrir). */
function mesaByToken(s, ref, token) {
  const mesa = findMesa(s, String(ref ?? ""));
  if (!mesa) throw new Error("mesa no encontrada");
  if (mesa.status !== "open" || !mesa.clientToken) throw new Error("la mesa no está abierta");
  if (typeof token !== "string" || token !== mesa.clientToken) throw new Error("sesión de mesa inválida o expirada");
  return mesa;
}

function draftOf(s, tableId) {
  if (!Array.isArray(s.drafts[tableId])) s.drafts[tableId] = [];
  return s.drafts[tableId];
}

const clampQty = (n) => {
  const qty = Math.round(Number(n));
  if (!Number.isFinite(qty) || qty < 0 || qty > 99) throw new Error("cantidad inválida (0-99)");
  return qty;
};

/** Nombre limpio del mesero de una mesa ("" = sin asignar). */
function waiterName(value) {
  const name = String(value ?? "").trim().slice(0, 40);
  return name && name !== "sistema" ? name : "";
}

// Máximo para fotos de producto (data URL): evita inflar SQLite y el push SSE.
const MAX_IMAGE_CHARS = 500_000;

function checkImage(url) {
  if (url === undefined || url === null || url === "") return undefined;
  const value = String(url);
  if (value.length > MAX_IMAGE_CHARS) throw new Error("imagen demasiado grande (máx ~370 KB)");
  return value;
}

// ─── Comandos (toda escritura pasa por aquí) ────────────────────────────────
const handlers = {
  "table.activate": (s, p, actor, staff) => {
    const mesa = findMesa(s, String(p.tableId ?? ""));
    if (!mesa) throw new Error("mesa no encontrada");
    const mode = p.mode === "individual" ? "individual" : "grupal";
    const alreadyOpen = mesa.status === "open" && s.orders[mesa.id]?.status === "open";
    mesa.status = "open";
    mesa.mode = mode;
    mesa.clientToken = newToken();
    mesa.joinCode = newJoinCode();
    if (alreadyOpen) {
      // Reabrir una mesa abierta = rotar PIN/token sin borrar la cuenta.
      audit(s, "mesa.nuevo_pin", actor, "table");
      return;
    }
    // Quien abre la mesa queda como su mesero. Se puede pasar a otro con `table.assign`.
    const waiter = waiterName(p.waiter || staff?.name || actor);
    if (waiter) {
      mesa.waiter = waiter;
      mesa.waiterAt = now();
    }
    s.orders[mesa.id] = { id: uid("ord"), tableId: mesa.id, mode, status: "open", items: [], openedAt: now() };
    s.drafts[mesa.id] = [];
    audit(s, `mesa.activar${waiter ? ` (${waiter})` : ""}`, actor, "table");
  },

  // La mesa sabe quién la atiende: sirve para que el mesero filtre "mis mesas"
  // y para que caja/gerencia sepan a quién preguntar por una cuenta.
  "table.assign": (s, p, actor) => {
    const mesa = findMesa(s, String(p.tableId ?? ""));
    if (!mesa) throw new Error("mesa no encontrada");
    const waiter = waiterName(p.waiter);
    if (!waiter) {
      delete mesa.waiter;
      delete mesa.waiterAt;
      audit(s, `mesa.liberar (${mesa.label})`, actor, "table");
      return;
    }
    mesa.waiter = waiter;
    mesa.waiterAt = now();
    audit(s, `mesa.asignar (${mesa.label} → ${waiter})`, actor, "table");
  },

  "table.create": (s, p, actor) => {
    const numbers = s.mesas.map((m) => Number(m.stationId)).filter((n) => Number.isFinite(n) && n > 0);
    const stationId = String((numbers.length ? Math.max(...numbers) : 0) + 1).padStart(2, "0");
    const capacity = Math.max(1, Math.min(50, Math.round(Number(p.capacity) || 1)));
    const mesa = {
      id: `m-${randomUUID().slice(0, 8)}`,
      stationId,
      label: (String(p.label ?? "").trim() || `Mesa ${stationId}`).slice(0, 40),
      zone: String(p.zone ?? "").trim().slice(0, 30) || "Salón",
      capacity,
      status: "closed",
    };
    s.mesas.push(mesa);
    audit(s, "mesa.crear", actor, "table");
  },

  "table.remove": (s, p, actor) => {
    const mesa = findMesa(s, String(p.tableId ?? ""));
    if (!mesa) throw new Error("mesa no encontrada");
    if (mesa.status === "open") throw new Error("no se puede eliminar una mesa abierta");
    s.mesas = s.mesas.filter((m) => m.id !== mesa.id);
    delete s.drafts[mesa.id];
    audit(s, "mesa.eliminar", actor, "table");
  },

  "pin.rotate": (s, p, actor) => {
    const mesa = findMesa(s, String(p.tableId ?? ""));
    if (!mesa) throw new Error("mesa no encontrada");
    if (mesa.status !== "open") throw new Error("la mesa debe estar abierta");
    mesa.joinCode = newJoinCode();
    audit(s, "mesa.nuevo_pin", actor, "table");
  },

  "draft.add": (s, p, actor) => {
    const mesa = mesaByToken(s, p.tableId, p.token);
    const product = requireProduct(s, String(p.productId ?? ""));
    requireOrder(s, mesa);
    const draft = draftOf(s, mesa.id);
    const line = draft.find((c) => c.productId === product.id);
    if (line) {
      line.qty = clampQty(line.qty + 1);
    } else {
      draft.push({ productId: product.id, qty: 1 });
    }
  },

  "draft.qty": (s, p, actor) => {
    const mesa = mesaByToken(s, p.tableId, p.token);
    const productId = String(p.productId ?? "");
    const qty = clampQty(p.qty);
    const draft = draftOf(s, mesa.id);
    const next = qty <= 0 ? draft.filter((c) => c.productId !== productId) : draft.map((c) => (c.productId === productId ? { ...c, qty } : c));
    s.drafts[mesa.id] = next;
  },

  "draft.confirm": (s, p, actor) => {
    const mesa = mesaByToken(s, p.tableId, p.token);
    const order = requireOrder(s, mesa);
    const draft = draftOf(s, mesa.id);
    if (draft.length === 0) throw new Error("no hay nada que confirmar");
    // El servidor pone los precios: el celular solo manda ids y cantidades.
    const round = order.items.reduce((max, it) => Math.max(max, it.round ?? 1), 0) + 1;
    const items = draft.map((line) => {
      const product = requireProduct(s, line.productId);
      const qty = clampQty(line.qty);
      if (qty < 1) throw new Error("cantidad inválida");
      return {
        id: uid("item"),
        productId: product.id,
        name: product.name,
        emoji: product.emoji,
        qty,
        unitPriceMinor: product.priceMinor,
        status: "pending",
        round,
        locked: true,
      };
    });
    s.orders[mesa.id] = { ...order, items: [...order.items, ...items] };
    s.drafts[mesa.id] = [];
  },

  "item.add": (s, p, actor) => {
    const mesa = findMesa(s, String(p.tableId ?? ""));
    if (!mesa) throw new Error("mesa no encontrada");
    const order = requireOrder(s, mesa);
    const product = requireProduct(s, String(p.productId ?? ""));
    const round = order.items.reduce((max, it) => Math.max(max, it.round ?? 1), 0) + 1;
    const item = {
      id: uid("item"),
      productId: product.id,
      name: product.name,
      emoji: product.emoji,
      qty: 1,
      unitPriceMinor: product.priceMinor,
      status: "pending",
      round,
      locked: true,
    };
    s.orders[mesa.id] = { ...order, items: [...order.items, item] };
    audit(s, `item.agregar (${product.name})`, actor, "order_item");
  },

  "item.void": (s, p, actor) => {
    const mesa = findMesa(s, String(p.tableId ?? ""));
    if (!mesa) throw new Error("mesa no encontrada");
    const order = requireOrder(s, mesa);
    const itemId = String(p.itemId ?? "");
    if (!order.items.some((it) => it.id === itemId)) throw new Error("ítem no encontrado");
    s.orders[mesa.id] = {
      ...order,
      items: order.items.map((it) => (it.id === itemId ? { ...it, status: "voided" } : it)),
    };
    audit(s, `item.anular (${String(p.reason ?? "sin motivo").slice(0, 60)})`, actor, "order_item");
  },

  // El mesero marca "servido" (o lo deshace si se equivocó). El cliente ve el
  // cambio al instante porque el ítem viaja en su snapshot con token de mesa.
  "item.serve": (s, p, actor) => {
    const mesa = findMesa(s, String(p.tableId ?? ""));
    if (!mesa) throw new Error("mesa no encontrada");
    const order = requireOrder(s, mesa);
    const status = p.served === false ? "pending" : "served";
    const from = status === "served" ? "pending" : "served";

    if (p.all === true) {
      const targets = order.items.filter((it) => it.status === from);
      if (targets.length === 0) return;
      const ids = new Set(targets.map((it) => it.id));
      s.orders[mesa.id] = {
        ...order,
        items: order.items.map((it) =>
          ids.has(it.id) ? { ...it, status, servedAt: status === "served" ? now() : undefined } : it,
        ),
      };
      audit(s, status === "served" ? `item.servir (${targets.length} ítems)` : `item.pendiente (${targets.length} ítems)`, actor, "order_item");
      return;
    }

    const itemId = String(p.itemId ?? "");
    const item = order.items.find((it) => it.id === itemId);
    if (!item) throw new Error("ítem no encontrado");
    if (item.status === "voided") throw new Error("el ítem está anulado");
    s.orders[mesa.id] = {
      ...order,
      items: order.items.map((it) =>
        it.id === itemId ? { ...it, status, servedAt: status === "served" ? now() : undefined } : it,
      ),
    };
    audit(s, status === "served" ? `item.servir (${item.name})` : `item.pendiente (${item.name})`, actor, "order_item");
  },

  // ── Tasa BCV del día ─────────────────────────────────────────────────────
  // El precio canónico del catálogo sigue en USD: la tasa solo convierte para
  // cobrar en bolívares, y cada pago guarda la tasa con la que se cobró.
  "rate.set": (s, p, actor) => {
    const value = Number(p.bsPerUsd);
    if (!Number.isFinite(value) || value <= 0) throw new Error("tasa inválida");
    const bsPerUsdMicro = Math.round(value * 10_000); // 36,5150 → 365150
    if (bsPerUsdMicro < 100 || bsPerUsdMicro > 10_000_000_000) throw new Error("tasa fuera de rango");
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(p.date ?? "")) ? String(p.date) : todayCaracas();
    s.rate = {
      bsPerUsdMicro,
      date,
      source: p.source === "bcv" ? "bcv" : "manual",
      updatedAt: now(),
      updatedBy: String(actor || "sistema").slice(0, 40),
    };
    audit(s, `tasa.actualizar (${(bsPerUsdMicro / 10_000).toFixed(4)} Bs/USD)`, actor, "rate");
  },

  "order.pay": (s, p, actor) => {
    const mesa = findMesa(s, String(p.tableId ?? ""));
    if (!mesa) throw new Error("mesa no encontrada");
    const order = requireOrder(s, mesa);
    const lines = Array.isArray(p.payments) ? p.payments : [];
    if (lines.length === 0) throw new Error("no hay pagos registrados");
    const payments = lines.map((line) => {
      const amountMinor = Math.round(Number(line.amountMinor));
      if (!Number.isFinite(amountMinor) || amountMinor < 0) throw new Error("monto de pago inválido");
      const currency = String(line.currency ?? "USD").toUpperCase() === "VES" ? "VES" : "USD";
      const payment = {
        id: uid("pay"),
        method: String(line.method ?? "efectivo_divisas").slice(0, 20),
        amountMinor,
        currency,
        reference: String(line.reference ?? "—").slice(0, 40),
      };
      if (currency !== "VES") return payment;
      // Pago en bolívares: se cobra con la tasa del día y queda guardada.
      if (!s.rate || !(s.rate.bsPerUsdMicro > 0)) throw new Error("no hay tasa del día cargada");
      const fxRateMicro = Math.round(Number(line.fxRateMicro));
      if (!Number.isFinite(fxRateMicro) || fxRateMicro <= 0) throw new Error("falta la tasa del pago en bolívares");
      if (fxRateMicro !== s.rate.bsPerUsdMicro) throw new Error("la tasa cambió: revisa el monto y cobra otra vez");
      const originalMinor = Math.round(Number(line.originalMinor));
      if (!Number.isFinite(originalMinor) || originalMinor <= 0) throw new Error("monto en bolívares inválido");
      // El servidor comprueba la conversión (1 céntimo de tolerancia por redondeo).
      const expected = Math.round((originalMinor * 10_000) / fxRateMicro);
      if (Math.abs(expected - amountMinor) > 1) throw new Error("el monto en bolívares no cuadra con la tasa del día");
      return { ...payment, originalMinor, fxRateMicro, fxDate: s.rate.date };
    });
    const total = orderTotal(order);
    const paid = payments.reduce((acc, pay) => acc + pay.amountMinor, 0);
    if (total > 0 && paid < total) {
      throw new Error(`pago insuficiente: faltan ${((total - paid) / 100).toFixed(2)}`);
    }
    s.orders[mesa.id] = { ...order, status: "closed", payments, closedAt: now() };
    s.mesas = s.mesas.map((m) =>
      m.id === mesa.id
        ? { ...m, status: "closed", mode: undefined, clientToken: undefined, joinCode: undefined, waiter: undefined, waiterAt: undefined }
        : m,
    );
    s.drafts[mesa.id] = [];
    s.alerts = s.alerts.filter((a) => a.tableId !== mesa.id);
    // La auditoría deja constancia de en qué moneda y a qué tasa se cobró.
    const paidUsd = payments.filter((x) => x.currency !== "VES").reduce((acc, x) => acc + x.amountMinor, 0);
    const paidBs = payments.filter((x) => x.currency === "VES").reduce((acc, x) => acc + (x.originalMinor ?? 0), 0);
    const detail = [
      paidUsd > 0 ? `$${(paidUsd / 100).toFixed(2)}` : "",
      paidBs > 0 ? `Bs. ${(paidBs / 100).toFixed(2)} @ ${((s.rate?.bsPerUsdMicro ?? 0) / 10_000).toFixed(4)}` : "",
    ]
      .filter(Boolean)
      .join(" + ");
    audit(s, `order.cobrar (${detail || "sin monto"})`, actor, "order");
  },

  "call.create": (s, p) => {
    const mesa = mesaByToken(s, p.tableId, p.token);
    const type = ["call_waiter", "bill_request", "help"].includes(p.type) ? p.type : "call_waiter";
    const pending = s.alerts.some((a) => a.tableId === mesa.id && a.type === type && a.status === "pending");
    if (pending) return; // evita spam del mismo aviso
    s.alerts.unshift({ id: uid("call"), tableId: mesa.id, type, status: "pending", createdAt: now() });
    if (s.alerts.length > 100) s.alerts.length = 100;
  },

  "call.ack": (s, p) => {
    const id = String(p.id ?? "");
    s.alerts = s.alerts.map((a) => (a.id === id ? { ...a, status: "acknowledged" } : a));
  },

  "call.resolve": (s, p) => {
    const id = String(p.id ?? "");
    s.alerts = s.alerts.map((a) => (a.id === id ? { ...a, status: "resolved" } : a));
  },

  "product.add": (s, p, actor) => {
    const product = p.product ?? {};
    const name = String(product.name ?? "").trim();
    if (name.length < 2) throw new Error("nombre de producto inválido");
    const priceMinor = Math.round(Number(product.priceMinor));
    if (!Number.isFinite(priceMinor) || priceMinor < 0) throw new Error("precio inválido");
    if (!s.categories.some((c) => c.id === product.categoryId)) throw new Error("categoría no encontrada");
    s.products.unshift({
      ...product,
      id: uid("prod"),
      name: name.slice(0, 60),
      description: String(product.description ?? "").slice(0, 120),
      priceMinor,
      currency: String(product.currency ?? "USD").slice(0, 8),
      exento: Boolean(product.exento),
      ivaBps: Math.max(0, Math.round(Number(product.ivaBps) || 0)),
      igtfBps: Math.max(0, Math.round(Number(product.igtfBps) || 0)),
      available: product.available !== false,
      imageUrl: checkImage(product.imageUrl),
    });
    audit(s, "producto.crear", actor, "product");
  },

  "product.update": (s, p, actor) => {
    const id = String(p.id ?? "");
    const patch = { ...(p.patch ?? {}) };
    delete patch.id;
    if (patch.categoryId !== undefined && !s.categories.some((c) => c.id === patch.categoryId)) {
      delete patch.categoryId;
    }
    if (patch.name !== undefined) {
      const name = String(patch.name).trim();
      if (name.length < 2) throw new Error("nombre de producto inválido");
      patch.name = name.slice(0, 60);
    }
    if (patch.priceMinor !== undefined) {
      const priceMinor = Math.round(Number(patch.priceMinor));
      if (!Number.isFinite(priceMinor) || priceMinor < 0) throw new Error("precio inválido");
      patch.priceMinor = priceMinor;
    }
    if (patch.imageUrl !== undefined) patch.imageUrl = checkImage(patch.imageUrl);
    if (!s.products.some((x) => x.id === id)) throw new Error("producto no encontrado");
    s.products = s.products.map((x) => (x.id === id ? { ...x, ...patch } : x));
    audit(s, "producto.editar", actor, "product");
  },

  "product.active": (s, p, actor) => {
    const id = String(p.id ?? "");
    const active = Boolean(p.active);
    if (!s.products.some((x) => x.id === id)) throw new Error("producto no encontrado");
    s.products = s.products.map((x) => (x.id === id ? { ...x, active } : x));
    audit(s, active ? "producto.activar" : "producto.inactivar", actor, "product");
  },

  "category.add": (s, p, actor) => {
    const name = String(p.name ?? "").trim();
    if (name.length < 2) throw new Error("nombre de categoría inválido");
    if (s.categories.some((c) => c.name.toLowerCase() === name.toLowerCase())) return;
    s.categories.push({ id: uid("cat"), name: name.slice(0, 40) });
    audit(s, "categoria.crear", actor, "category");
  },

  "audit.note": (s, p, actor) => {
    audit(s, String(p.action ?? "nota").slice(0, 60), actor, String(p.entity ?? "system").slice(0, 20));
  },

  "demo.reset": (s) => {
    if (!DEMO) throw new Error("el servidor no está en modo demo");
    Object.assign(s, baseState());
    seedDemo(s);
    audit(s, "demo.reiniciar", "sistema", "server");
  },
};

// Comandos que exigen sesión de personal (mesero/caja/manager/admin).
const STAFF_COMMANDS = new Set([
  "table.activate",
  "table.assign",
  "table.create",
  "table.remove",
  "pin.rotate",
  "rate.set",
  "item.add",
  "item.void",
  "item.serve",
  "order.pay",
  "call.ack",
  "call.resolve",
  "product.add",
  "product.update",
  "product.active",
  "category.add",
  "demo.reset",
]);

// Comandos que además exigen rol de gerencia/administración.
const MANAGER_COMMANDS = new Set(["rate.set"]);

// ─── Sesiones de personal ───────────────────────────────────────────────────
// TTL configurable solo para poder probarlo (`--staff-ttl 2000` en los tests).
const STAFF_TTL = Number(opt("staff-ttl", 12 * 3600 * 1000));
const staffTokens = new Map(); // token → { role, name, at }
db.prepare("DELETE FROM staff_sessions WHERE at < ?").run(now() - STAFF_TTL);

function staffLogin(role, name) {
  if (!STAFF_ROLES.has(role)) return null;
  const token = randomUUID();
  const clean = String(name || role).slice(0, 40);
  staffTokens.set(token, { role, name: clean, at: now() });
  db.prepare("INSERT INTO staff_sessions (token, role, name, at) VALUES (?, ?, ?, ?)").run(token, role, clean, now());
  return { token, role, name: clean };
}

function staffFrom(token) {
  if (!token || typeof token !== "string") return null;
  let entry = staffTokens.get(token);
  if (!entry) {
    const row = db.prepare("SELECT role, name, at FROM staff_sessions WHERE token = ?").get(token);
    if (!row) return null;
    entry = { role: row.role, name: row.name, at: row.at };
    staffTokens.set(token, entry);
  }
  // La caducidad se comprueba en CADA uso (antes solo se limpiaba al arrancar).
  if (now() - entry.at > STAFF_TTL) {
    staffTokens.delete(token);
    db.prepare("DELETE FROM staff_sessions WHERE token = ?").run(token);
    return null;
  }
  return entry;
}

/**
 * Vista pública: SIN PIN de mesa y SIN token de sesión.
 *
 * Si quien mira está sentado en una mesa (token validado en la petición), solo
 * ve SU cuenta: su borrador, su pedido y sus llamados. El resto de la red ve el
 * menú y el estado de las mesas, pero nunca la cuenta de otra mesa.
 */
function publicView(s, viewer = null) {
  const tableId = viewer?.id ?? null;
  return {
    ...s,
    session: null,
    audit: [],
    mesas: s.mesas.map(({ joinCode, clientToken, ...mesa }) => mesa),
    drafts: tableId && s.drafts[tableId] ? { [tableId]: s.drafts[tableId] } : {},
    orders: tableId && s.orders[tableId] ? { [tableId]: s.orders[tableId] } : {},
    alerts: tableId ? s.alerts.filter((a) => a.tableId === tableId) : [],
    scope: tableId ? "table" : "public",
    viewerTable: tableId,
  };
}

/** Vista de personal: estado completo (con PIN de mesa). */
function staffView(s) {
  return { ...s, scope: "staff", viewerTable: null };
}

/**
 * Mesa a la que pertenece quien consulta (parámetros `m` = mesa y `t` = token).
 * Si el token no sirve (mesa cerrada o cobrada) se trata como anónimo.
 */
function mesaOf(url, s = state) {
  const tableId = url.searchParams.get("m");
  const token = url.searchParams.get("t");
  if (!tableId || !token) return null;
  try {
    return mesaByToken(s, tableId, token);
  } catch {
    return null;
  }
}

/** ¿La petición trae credenciales de personal que ya no son válidas? */
function staleStaff(req, url) {
  const token = req.headers["x-staff-token"] ?? url.searchParams.get("staff");
  return Boolean(token) && !staffFrom(token);
}

// ─── Ejecución de comandos ──────────────────────────────────────────────────
function logCommand(actor, type, payload, ok, error) {
  let json = null;
  try {
    json = JSON.stringify(payload ?? {}).slice(0, 2000);
  } catch {
    json = null;
  }
  db.prepare("INSERT INTO commands (at, actor, type, payload, ok, error) VALUES (?, ?, ?, ?, ?, ?)").run(
    now(),
    String(actor ?? "").slice(0, 40),
    type,
    json,
    ok ? 1 : 0,
    error ? String(error).slice(0, 200) : null,
  );
}

function runCommand(type, payload, actor, staff) {
  if (PROD && type === "demo.reset") {
    return { ok: false, error: "comando deshabilitado en producción" };
  }
  const handler = handlers[type];
  if (!handler) return { ok: false, error: `comando desconocido: ${type}` };
  if (STAFF_COMMANDS.has(type) && !staff) {
    logCommand(actor, type, payload, false, "sin sesión de personal");
    return { ok: false, error: "requiere sesión de personal", code: "staff_required" };
  }
  if (MANAGER_COMMANDS.has(type) && staff && !MANAGER_ROLES.has(staff.role)) {
    logCommand(actor, type, payload, false, "requiere rol de gerencia");
    return { ok: false, error: "solo gerencia o administración puede cambiar la tasa del día" };
  }
  // Se aplica sobre una copia: si falla la validación el estado no se toca.
  const next = structuredClone(state);
  try {
    handler(next, payload ?? {}, actor, staff);
  } catch (err) {
    logCommand(actor, type, payload, false, err.message);
    return { ok: false, error: err.message };
  }
  next.version = (state.version ?? 1) + 1;
  state = next;
  persist(state);
  logCommand(actor, type, payload, true, null);
  broadcast();
  return { ok: true, state };
}

// ─── SSE: push en vivo a todos los dispositivos ─────────────────────────────
const clients = new Map(); // res → { staff, at }

function broadcast() {
  const staffJson = JSON.stringify(staffView(state));
  const publicJson = JSON.stringify(publicView(state));
  const byTable = new Map(); // mesa → JSON ya serializado (se calcula una vez)
  for (const [res, meta] of clients) {
    if (res.writableEnded) {
      clients.delete(res);
      continue;
    }
    let json = staffJson;
    if (!meta.staff) {
      if (!meta.tableId) {
        json = publicJson;
      } else {
        if (!byTable.has(meta.tableId)) {
          byTable.set(meta.tableId, JSON.stringify(publicView(state, findMesa(state, meta.tableId))));
        }
        json = byTable.get(meta.tableId);
      }
    }
    res.write(`event: state\ndata: ${json}\n\n`);
  }
}

setInterval(() => {
  for (const [res, meta] of clients) {
    if (res.writableEnded) {
      clients.delete(res);
      continue;
    }
    res.write(": ping\n\n");
    if (meta.staff && now() - meta.at > STAFF_TTL) meta.staff = false;
  }
}, 20_000).unref();

// ─── Utilidades HTTP ────────────────────────────────────────────────────────
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

/**
 * Cabeceras de seguridad para todas las respuestas.
 * La CSP se aplica solo en modo `--prod` para no romper el modo demo local.
 */
function securityHeaders(res) {
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("x-frame-options", "SAMEORIGIN");
  res.setHeader("referrer-policy", "same-origin");
  res.setHeader("x-robots-tag", "noindex, nofollow");
  res.setHeader("permissions-policy", "geolocation=(), microphone=(), camera=()");
  if (!PROD) return;
  res.setHeader(
    "content-security-policy",
    [
      "default-src 'self'",
      "img-src 'self' data: blob:",
      "style-src 'self' 'unsafe-inline'",
      "script-src 'self'",
      "connect-src 'self'",
      "font-src 'self' data:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'self'",
    ].join("; "),
  );
  res.setHeader("strict-transport-security", "max-age=31536000; includeSubDomains");
}

/**
 * CORS: en el piloto (red del local) se permite cualquier origen; con `--prod`
 * solo el mismo origen o el dominio declarado en `--origin`.
 */
function cors(req, res) {
  const origin = req.headers.origin;
  if (PROD) {
    const host = req.headers.host ?? "";
    const allowed = [PUBLIC_ORIGIN, `https://${host}`, `http://${host}`].filter(Boolean);
    if (origin && allowed.includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
    }
  } else {
    res.setHeader("Access-Control-Allow-Origin", "*");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "content-type, x-staff-token");
  res.setHeader("Access-Control-Max-Age", "86400");
}

/** IP real del cliente (con Cloudflare/nginx delante se lee la cabecera). */
function clientIp(req) {
  if (TRUST_PROXY) {
    const cf = req.headers["cf-connecting-ip"];
    if (typeof cf === "string" && cf.trim()) return cf.trim();
    const xff = req.headers["x-forwarded-for"];
    if (typeof xff === "string" && xff.trim()) return xff.split(",")[0].trim();
  }
  return req.socket.remoteAddress ?? "?";
}

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function readJson(req, limit = 1_000_000) {
  return new Promise((done, fail) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        fail(new Error("payload demasiado grande"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) return done({});
      try {
        done(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        fail(new Error("JSON inválido"));
      }
    });
    req.on("error", fail);
  });
}

function lanUrls() {
  const urls = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const net of list ?? []) {
      if (net.family === "IPv4" && !net.internal) urls.push(`http://${net.address}:${PORT}`);
    }
  }
  return urls;
}

function staffOf(req, url) {
  return staffFrom(req.headers["x-staff-token"] ?? url.searchParams.get("staff"));
}

// ─── Rate limit del PIN de mesa (anti fuerza bruta) ──────────────────────────
const joinAttempts = new Map(); // clave → timestamps
function joinAllowed(key) {
  const cutoff = now() - 120_000;
  const hits = (joinAttempts.get(key) ?? []).filter((t) => t > cutoff);
  if (hits.length >= 15) {
    joinAttempts.set(key, hits);
    return false;
  }
  hits.push(now());
  joinAttempts.set(key, hits);
  return true;
}

// Límite de altas de personal por IP (evita sembrar sesiones en masa).
const loginAttempts = new Map();
function loginAllowed(ip) {
  const cutoff = now() - 300_000;
  const hits = (loginAttempts.get(ip) ?? []).filter((t) => t > cutoff);
  if (hits.length >= 20) {
    loginAttempts.set(ip, hits);
    return false;
  }
  hits.push(now());
  loginAttempts.set(ip, hits);
  return true;
}

// Se limpian de vez en cuando para que los mapas no crezcan sin control.
setInterval(() => {
  const cutoff = now() - 300_000;
  for (const map of [joinAttempts, loginAttempts]) {
    for (const [key, hits] of map) {
      const live = hits.filter((t) => t > cutoff);
      if (live.length === 0) map.delete(key);
      else map.set(key, live);
    }
  }
}, 120_000).unref();

// ─── Rutas de la API ────────────────────────────────────────────────────────
async function handleApi(req, res, url) {
  const path = url.pathname;
  const staff = staffOf(req, url);

  if (path === "/api/health") {
    return sendJson(res, 200, {
      ok: true,
      demo: DEMO,
      version: state.version,
      // Con dominio público no se exponen las IP internas del local.
      urls: PROD ? [] : lanUrls(),
      staff: Boolean(staff),
    });
  }

  if (path === "/api/state") {
    if (staff) return sendJson(res, 200, staffView(state));
    if (staleStaff(req, url)) return sendJson(res, 401, { ok: false, error: "sesión de personal inválida" });
    return sendJson(res, 200, publicView(state, mesaOf(url)));
  }

  if (path === "/api/staff/login" && req.method === "POST") {
    if (!loginAllowed(clientIp(req))) {
      return sendJson(res, 429, { ok: false, error: "demasiados intentos, espera unos minutos" });
    }
    const body = await readJson(req);
    const session = staffLogin(body.role, body.name);
    if (!session) return sendJson(res, 400, { ok: false, error: "rol no autorizado" });
    logCommand(session.name, "staff.login", { role: session.role }, true, null);
    return sendJson(res, 200, { ok: true, ...session, state });
  }

  if (path === "/api/join" && req.method === "POST") {
    const body = await readJson(req);
    const ref = String(body.tableId ?? "");
    const code = String(body.code ?? "").trim();
    const ip = clientIp(req);
    if (!joinAllowed(`${ip}|${ref}`)) {
      return sendJson(res, 429, { ok: false, error: "demasiados intentos, espera un minuto" });
    }
    const mesa = findMesa(state, ref);
    if (!mesa || mesa.status !== "open" || !mesa.clientToken || !mesa.joinCode) {
      return sendJson(res, 200, { ok: false, error: "la mesa no está disponible" });
    }
    if (!/^\d{4}$/.test(code) || code !== mesa.joinCode) {
      logCommand(`cliente:${ref}`, "mesa.join", { code }, false, "PIN incorrecto");
      return sendJson(res, 200, { ok: false, error: "PIN incorrecto" });
    }
    logCommand(`cliente:${ref}`, "mesa.join", { ok: true }, true, null);
    return sendJson(res, 200, {
      ok: true,
      tableId: mesa.id,
      stationId: mesa.stationId,
      token: mesa.clientToken,
      mode: mesa.mode ?? "grupal",
    });
  }

  if (path === "/api/cmd" && req.method === "POST") {
    const body = await readJson(req, 8_000_000);
    const type = String(body.type ?? "");
    const actor = staff?.name ?? String(body.actor ?? "sistema");
    const result = runCommand(type, body.payload ?? {}, actor, staff);
    if (!result.ok) return sendJson(res, result.code === "staff_required" ? 401 : 200, result);
    return sendJson(res, 200, {
      ok: true,
      version: state.version,
      state: staff ? staffView(state) : publicView(state, mesaOf(url)),
    });
  }

  if (path === "/api/demo/reset" && req.method === "POST") {
    // Con datos reales el borrado de la demo no existe.
    if (PROD) return sendJson(res, 404, { ok: false, error: "ruta no encontrada" });
    const result = runCommand("demo.reset", {}, staff?.name ?? "sistema", staff);
    return sendJson(res, result.ok ? 200 : 400, result.ok ? { ok: true, version: state.version } : result);
  }

  if (path === "/api/events") {
    if (staleStaff(req, url)) return sendJson(res, 401, { ok: false, error: "sesión de personal inválida" });
    const viewer = staff ? null : mesaOf(url);
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write("retry: 2000\n\n");
    clients.set(res, { staff: Boolean(staff), tableId: viewer?.id ?? null, at: staff?.at ?? 0 });
    res.write(`event: state\ndata: ${JSON.stringify(staff ? staffView(state) : publicView(state, viewer))}\n\n`);
    req.on("close", () => clients.delete(res));
    return;
  }

  return sendJson(res, 404, { ok: false, error: "ruta no encontrada" });
}

// ─── Archivos estáticos (web/dist) ──────────────────────────────────────────
function serveStatic(req, res, url) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { "content-type": "text/plain; charset=utf-8" });
    return res.end("método no permitido");
  }
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400);
    return res.end();
  }
  if (pathname.includes("..")) {
    res.writeHead(400);
    return res.end();
  }

  const indexFile = join(DIST, "index.html");
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  let target = resolve(DIST, relative);

  // Nunca salir de web/dist (path traversal).
  if (!target.startsWith(DIST)) {
    res.writeHead(403);
    return res.end();
  }

  if (!existsSync(target) || !statSync(target).isFile()) {
    // React Router: rutas como /m/04 o /admin/qrs resuelven a index.html.
    if (extname(pathname)) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      return res.end("no encontrado");
    }
    target = indexFile;
  }

  if (!existsSync(target)) {
    return sendJson(res, 503, { ok: false, error: "Falta web/dist. Ejecuta: npm run web:build" });
  }

  const ext = extname(target).toLowerCase();
  const isIndex = target === indexFile;
  res.writeHead(200, {
    "content-type": MIME[ext] ?? "application/octet-stream",
    "cache-control": isIndex ? "no-store" : "public, max-age=31536000, immutable",
  });
  if (req.method === "HEAD") return res.end();
  createReadStream(target).pipe(res);
}

// ─── Arranque ───────────────────────────────────────────────────────────────
const server = createServer(async (req, res) => {
  securityHeaders(res);
  cors(req, res);
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  // Solo los métodos que la app usa (nada de TRACE/PUT/DELETE).
  if (!["GET", "HEAD", "POST"].includes(req.method ?? "")) {
    res.writeHead(405, { "content-type": "text/plain; charset=utf-8", allow: "GET, HEAD, POST, OPTIONS" });
    return res.end("método no permitido");
  }

  if (url.pathname.startsWith("/api/")) {
    try {
      return await handleApi(req, res, url);
    } catch (err) {
      console.error("error en API:", err.message);
      if (!res.headersSent) return sendJson(res, 400, { ok: false, error: err.message ?? "solicitud inválida" });
      return res.end();
    }
  }

  return serveStatic(req, res, url);
});

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`El puerto ${PORT} ya está ocupado. Usa: node server/index.mjs --port ${PORT + 1}`);
  } else {
    console.error("no se pudo iniciar el servidor:", err.message);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const urls = lanUrls();
  console.log("");
  console.log(`BarraLAN POS — servidor${DEMO ? " (MODO DEMO)" : ""}${PROD ? " [PROD]" : ""}`);
  console.log(`  Base de datos: ${DB_PATH}`);
  console.log(`  Local:  http://localhost:${PORT}`);
  for (const u of urls) console.log(`  Red:    ${u}`);
  if (urls.length === 0) console.log("  Red:    (sin interfaces de red detectadas)");
  console.log("");
  console.log(`  Usa la dirección "Red" en los celulares y en Ajustes → QR de mesas.`);
  if (DEMO) console.log("  Datos de ejemplo cargados. Reinicia la demo desde el banner de la app.");
  console.log("");
});

function shutdown() {
  console.log("\nCerrando servidor…");
  try {
    db.close();
  } catch {
    /* noop */
  }
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
