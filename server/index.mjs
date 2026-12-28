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
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { gzipSync } from "node:zlib";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { networkInterfaces } from "node:os";
import { damageOf, isCorrupt, rescue } from "./rescue.mjs";
import { DEFAULT_SETTINGS, VES_METHODS, arqueo, buildDocument, checkMobilePayment, grossOf, igtfFor, normalizeSettings, shiftReport } from "./billing.mjs";
import { comandaTicket, receiptTicket, sendToPrinter, shiftTicket, testTicket } from "./escpos.mjs";
import { issueFiscal, validateProfile } from "./fiscal.mjs";
import { listBackups, prune, snapshot } from "./backup.mjs";
import { mergeAll, mergeShares, splitItem } from "./shares.mjs";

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
// La demo siembra personal con PIN conocidos: nunca en un servidor público por error.
if (PROD && DEMO && process.env.BARRALAN_ALLOW_DEMO_PROD !== "1") {
  console.error("--demo y --prod juntos crean usuarios con PIN conocidos. Quita --demo.");
  process.exit(1);
}
// Detrás de Cloudflare/nginx las IP reales llegan por cabecera. Solo se cree esa
// cabecera si la conexión viene del propio equipo (cloudflared/Caddy en loopback):
// desde fuera cualquiera podría inventarla y saltarse los límites por IP.
const TRUST_PROXY = PROD || flag("trust-proxy");
// Dominio público permitido por CORS (por defecto, solo el mismo origen).
const PUBLIC_ORIGIN = String(opt("origin", process.env.BARRALAN_ORIGIN ?? "")).replace(/\/+$/, "");
const DB_PATH = resolve(ROOT, opt("db", process.env.BARRALAN_DB ?? "data/barralan.sqlite"));
const BACKUP_DIR = resolve(ROOT, opt("backup-dir", process.env.BARRALAN_BACKUP_DIR ?? join(dirname(DB_PATH), "backups")));
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
// La bitácora completa vive en audit_log; el estado solo lleva lo reciente
// porque viaja a cada pantalla del personal en cada cambio.
const AUDIT_LIMIT = 100;

// ─── Base de datos ──────────────────────────────────────────────────────────
mkdirSync(dirname(DB_PATH), { recursive: true });
const PARENT = Number(process.env.BARRALAN_PARENT_PID ?? 0);

/** Abre la base solo si está sana. Si está dañada espera en modo rescate, sin tocarla. */
async function openDatabase() {
  for (;;) {
    let damage = null;
    let handle = null;
    try {
      handle = new DatabaseSync(DB_PATH);
      damage = RESET ? null : damageOf(handle);
      if (!damage) return handle;
    } catch (err) {
      if (!isCorrupt(err)) throw err; // disco lleno, permisos, bloqueada: no es daño
      damage = err.message;
    }
    try {
      handle?.close();
    } catch {
      /* noop */
    }
    await rescue({ reason: damage, dbPath: DB_PATH, backupDir: BACKUP_DIR, port: PORT, host: HOST, isLocal: isLocalConsole, parentPid: PARENT });
  }
}
const db = await openDatabase();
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
  -- Personal con PIN propio (scrypt). El rol lo decide el servidor, no el login.
  CREATE TABLE IF NOT EXISTS staff_users (
    id           TEXT PRIMARY KEY,
    name         TEXT NOT NULL UNIQUE COLLATE NOCASE,
    role         TEXT NOT NULL,
    pin_hash     TEXT NOT NULL,
    active       INTEGER NOT NULL DEFAULT 1,
    failed       INTEGER NOT NULL DEFAULT 0,
    locked_until INTEGER NOT NULL DEFAULT 0,
    created_at   INTEGER NOT NULL
  );
  -- Bitácora append-only encadenada por hash: no se puede editar ni borrar.
  CREATE TABLE IF NOT EXISTS audit_log (
    seq        INTEGER PRIMARY KEY,
    at         INTEGER NOT NULL,
    actor      TEXT NOT NULL,
    action     TEXT NOT NULL,
    entity     TEXT NOT NULL,
    prev_hash  TEXT NOT NULL,
    entry_hash TEXT NOT NULL
  );
  CREATE TRIGGER IF NOT EXISTS audit_log_no_update BEFORE UPDATE ON audit_log
    BEGIN SELECT RAISE(ABORT, 'audit_log es inmutable'); END;
  CREATE TRIGGER IF NOT EXISTS audit_log_no_delete BEFORE DELETE ON audit_log
    BEGIN SELECT RAISE(ABORT, 'audit_log es inmutable'); END;
  -- Fotos de producto fuera del estado: el push en vivo no carga megas de imágenes.
  CREATE TABLE IF NOT EXISTS images (
    hash TEXT PRIMARY KEY,
    mime TEXT NOT NULL,
    data BLOB NOT NULL
  );
`);
// Las sesiones antiguas guardaban el token en claro: se invalidan.
db.exec("DELETE FROM staff_sessions WHERE length(token) <> 64");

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
    settings: structuredClone(DEFAULT_SETTINGS),
    counters: { nota: 0, factura: 0, z: 0 },
    lastZAt: 0,
    zReports: [],
    // mesa → { persona: sha256(clave de su celular) }. Nunca sale del servidor.
    guestKeys: {},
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
    for (const pay of order.payments ?? []) {
      if (VES_METHODS.has(pay.method) && !pay.originalMinor) {
        Object.assign(pay, { currency: "VES", fxRateMicro: 365000, originalMinor: Math.round((pay.amountMinor * 365000) / 10_000) });
      }
    }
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
  return JSON.parse(row.json); // openDatabase ya comprobó que se puede leer
}

// Cuentas cobradas: en el estado en vivo solo quedan las últimas (la caja las
// reimprime y las ve en "recientes"); el resto va a orders_archive. El estado
// se reescribe y se empuja a cada pantalla en cada clic, así no crece.
const LIVE_CLOSED = 15;
db.exec(`CREATE TABLE IF NOT EXISTS orders_archive (
  id TEXT PRIMARY KEY, table_id TEXT, closed_at INTEGER NOT NULL, json TEXT NOT NULL
)`);
db.exec("CREATE INDEX IF NOT EXISTS orders_archive_closed ON orders_archive (closed_at)");

function archiveClosed(s) {
  const closed = Object.entries(s.orders)
    .filter(([, o]) => o.status === "closed" && !["pending", "error"].includes(o.document?.fiscalStatus))
    .sort(([, a], [, b]) => (b.closedAt ?? 0) - (a.closedAt ?? 0));
  if (closed.length <= LIVE_CLOSED) return;
  const insert = db.prepare("INSERT OR REPLACE INTO orders_archive (id, table_id, closed_at, json) VALUES (?, ?, ?, ?)");
  for (const [key, order] of closed.slice(LIVE_CLOSED)) {
    insert.run(order.id, order.tableId ?? null, order.closedAt ?? 0, JSON.stringify(order));
    delete s.orders[key];
  }
}

/** Cuentas cobradas desde `fromAt` (en vivo + histórico), sin repetir. */
function closedOrdersSince(s, fromAt) {
  const byId = new Map();
  for (const row of db.prepare("SELECT json FROM orders_archive WHERE closed_at > ? ORDER BY closed_at").iterate(fromAt ?? 0)) {
    const order = JSON.parse(row.json);
    byId.set(order.id, order);
  }
  for (const o of Object.values(s.orders)) if (o.status === "closed" && (o.closedAt ?? 0) > (fromAt ?? 0)) byId.set(o.id, o);
  return [...byId.values()];
}

function shiftReportOf(s, fromAt, toAt) {
  const orders = Object.fromEntries(closedOrdersSince(s, fromAt).map((o) => [o.id, o]));
  return shiftReport({ ...s, orders }, fromAt, toAt);
}

function persist(s) {
  archiveClosed(s);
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
state.settings = normalizeSettings({}, { ...DEFAULT_SETTINGS, ...(state.settings ?? {}) });
state.counters ??= { nota: 0, factura: 0, z: 0 };
state.lastZAt ??= 0;
state.zReports ??= [];
// En vivo solo van los últimos cortes; todos quedan en z_reports.
const LIVE_Z = 30;
state.guestKeys ??= {};

// ─── Utilidades de estado ───────────────────────────────────────────────────
const findMesa = (s, ref) => s.mesas.find((m) => m.id === ref || m.stationId === ref);

// Entradas de bitácora e imágenes del comando en curso: se escriben en SQLite
// solo si el comando termina bien (los handlers trabajan sobre una copia).
let pendingAudit = [];
let pendingImages = new Map();
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
let lastAudit = db.prepare("SELECT seq, entry_hash FROM audit_log ORDER BY seq DESC LIMIT 1").get() ?? {
  seq: 0,
  entry_hash: "0".repeat(64),
};

function audit(s, action, actor, entity) {
  const seq = (s.audit[0]?.seq ?? 0) + 1;
  const entry = { seq, action: String(action).slice(0, 120), actor: String(actor || "sistema").slice(0, 40), entity, at: now() };
  s.audit.unshift(entry);
  if (s.audit.length > AUDIT_LIMIT) s.audit.length = AUDIT_LIMIT;
  pendingAudit.push(entry);
}

/** entry_hash = SHA256(prev_hash + at + actor + action + entity). Detecta ediciones a mano. */
function flushAudit() {
  const insert = db.prepare(
    "INSERT INTO audit_log (seq, at, actor, action, entity, prev_hash, entry_hash) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  for (const e of pendingAudit) {
    const seq = lastAudit.seq + 1;
    const prev = lastAudit.entry_hash;
    const hash = sha256(`${prev}|${e.at}|${e.actor}|${e.action}|${e.entity}`);
    insert.run(seq, e.at, e.actor, e.action, String(e.entity), prev, hash);
    lastAudit = { seq, entry_hash: hash };
  }
  pendingAudit = [];
}

/** Recorre la cadena completa. Devuelve el primer seq roto o null si está íntegra. */
function verifyAuditChain() {
  let prev = "0".repeat(64);
  for (const row of db.prepare("SELECT * FROM audit_log ORDER BY seq").iterate()) {
    const hash = sha256(`${prev}|${row.at}|${row.actor}|${row.action}|${row.entity}`);
    if (row.prev_hash !== prev || row.entry_hash !== hash) return row.seq;
    prev = row.entry_hash;
  }
  return null;
}

function flushImages() {
  const insert = db.prepare("INSERT OR IGNORE INTO images (hash, mime, data) VALUES (?, ?, ?)");
  for (const [hash, img] of pendingImages) insert.run(hash, img.mime, img.data);
  pendingImages = new Map();
}


// ─── Impresión ──────────────────────────────────────────────────────────────
let pendingPrints = [];
let pendingZ = [];
const printStatus = { kitchen: null, receipt: null };
const printRetry = [];

function queuePrint(kind, data) {
  pendingPrints.push({ kind, data });
}

async function sendJob(job) {
  const target = state.settings?.printers?.[job.kind];
  if (!target) return true;
  try {
    await sendToPrinter(target, job.data);
    printStatus[job.kind] = { ok: true, at: now(), target };
    return true;
  } catch (err) {
    printStatus[job.kind] = { ok: false, at: now(), target, error: err.message };
    return false;
  }
}

function drainPrints(jobs) {
  if (!jobs.length) return;
  void (async () => {
    let failed = false;
    for (const job of jobs) {
      if (!(await sendJob(job))) {
        failed = true;
        if (printRetry.length < 50) printRetry.push({ ...job, tries: 1 });
      }
    }
    if (failed) broadcast();
  })();
}

setInterval(async () => {
  if (!printRetry.length) return;
  const jobs = printRetry.splice(0);
  for (const job of jobs) {
    if (!(await sendJob(job)) && job.tries < 10) printRetry.push({ ...job, tries: job.tries + 1 });
  }
  broadcast();
}, 30_000).unref();

// ─── Secretos (token de la imprenta digital) ────────────────────────────────
db.exec(`CREATE TABLE IF NOT EXISTS secrets (name TEXT PRIMARY KEY, iv BLOB NOT NULL, tag BLOB NOT NULL, data BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS processed_events (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS z_reports (number TEXT PRIMARY KEY, at INTEGER NOT NULL, json TEXT NOT NULL);
  CREATE TRIGGER IF NOT EXISTS z_reports_no_update BEFORE UPDATE ON z_reports BEGIN SELECT RAISE(ABORT, 'z_reports es inmutable'); END;
  CREATE TRIGGER IF NOT EXISTS z_reports_no_delete BEFORE DELETE ON z_reports BEGIN SELECT RAISE(ABORT, 'z_reports es inmutable'); END;`);

const KEY_FILE = `${DB_PATH}.key`;
function secretKey() {
  if (process.env.BARRALAN_SECRET_KEY) return createHash("sha256").update(process.env.BARRALAN_SECRET_KEY).digest();
  if (!existsSync(KEY_FILE)) writeFileSync(KEY_FILE, randomBytes(32), { mode: 0o600 });
  return readFileSync(KEY_FILE);
}

function setSecret(name, value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secretKey(), iv);
  const data = Buffer.concat([cipher.update(String(value), "utf8"), cipher.final()]);
  db.prepare("INSERT OR REPLACE INTO secrets (name, iv, tag, data) VALUES (?, ?, ?, ?)").run(name, iv, cipher.getAuthTag(), data);
}

function getSecret(name) {
  const row = db.prepare("SELECT iv, tag, data FROM secrets WHERE name = ?").get(name);
  if (!row) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", secretKey(), Buffer.from(row.iv));
    decipher.setAuthTag(Buffer.from(row.tag));
    return Buffer.concat([decipher.update(Buffer.from(row.data)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

// ─── Envío fiscal en segundo plano ──────────────────────────────────────────
const FISCAL_SPOOL = opt("fiscal-spool", process.env.BARRALAN_FISCAL_SPOOL ?? "");
const FISCAL_CMD = process.env.BARRALAN_FISCAL_CMD ?? "";
let fiscalBusy = false;
let fiscalLast = null;

function fiscalInfo() {
  const f = state.settings?.fiscal ?? {};
  return {
    enabled: Boolean(f.enabled),
    driver: f.driver,
    profile: state.fiscalProfile ? state.fiscalProfile.provider || "cargado" : null,
    hasToken: getSecret("fiscal_token") !== null,
    spool: Boolean(FISCAL_SPOOL),
    last: fiscalLast,
  };
}

function findOrderEntry(s, orderId) {
  return Object.entries(s.orders).find(([, o]) => o.id === orderId);
}

async function runFiscal() {
  if (fiscalBusy) return;
  const pending = Object.values(state.orders).filter(
    (o) => o.document?.fiscalStatus === "pending" && (o.document.fiscalAttempts ?? 0) < 10,
  );
  if (!pending.length) return;
  fiscalBusy = true;
  try {
    for (const order of pending) {
      const ctx = {
        profile: state.fiscalProfile ?? null,
        token: getSecret("fiscal_token"),
        business: state.settings.business,
        spoolDir: FISCAL_SPOOL,
        command: FISCAL_CMD,
      };
      let result = null;
      let error = null;
      try {
        result = await issueFiscal(order.document, ctx);
      } catch (err) {
        error = err.message;
      }
      fiscalLast = { at: now(), ok: !error, number: order.document.number, error };
      const next = structuredClone(state);
      const entry = findOrderEntry(next, order.id);
      if (!entry) continue;
      const doc = entry[1].document;
      doc.fiscalAttempts = (doc.fiscalAttempts ?? 0) + 1;
      if (error) {
        doc.fiscalError = error.slice(0, 200);
        if (doc.fiscalAttempts >= 10) doc.fiscalStatus = "error";
      } else {
        doc.fiscalStatus = "issued";
        doc.controlNumber = result.controlNumber;
        doc.fiscalUrl = result.url ?? null;
        doc.fiscalFile = result.file ?? null;
        delete doc.fiscalError;
        pendingAudit = [];
        audit(next, `fiscal.emitida (${doc.series}-${doc.number}${doc.controlNumber ? ` · control ${doc.controlNumber}` : ""})`, "sistema", "document");
      }
      commitSide(next);
      if (error) break;
    }
  } finally {
    fiscalBusy = false;
  }
}
setInterval(() => void runFiscal(), 20_000).unref();

// Locales con más cortes que LIVE_Z en el estado: se aseguran en su tabla antes de recortar.
if (state.zReports.length > LIVE_Z) {
  const keep = db.prepare("INSERT OR IGNORE INTO z_reports (number, at, json) VALUES (?, ?, ?)");
  for (const z of state.zReports) keep.run(z.number, z.toAt, JSON.stringify(z));
  state.zReports = state.zReports.slice(0, LIVE_Z);
}

function flushZ() {
  const insert = db.prepare("INSERT INTO z_reports (number, at, json) VALUES (?, ?, ?)");
  for (const z of pendingZ) insert.run(z.number, z.toAt, JSON.stringify(z));
  pendingZ = [];
}

// ─── Mantenimiento del estado ───────────────────────────────────────────────

function maintainState(s) {
  let changed = false;
  db.prepare("DELETE FROM processed_events WHERE at < ?").run(now() - 7 * DAY);
  // Fotos antiguas guardadas como data URL dentro del estado → tabla de imágenes.
  for (const product of s.products) {
    if (typeof product.imageUrl === "string" && product.imageUrl.startsWith("data:")) {
      try {
        product.imageUrl = checkImage(product.imageUrl);
      } catch {
        delete product.imageUrl;
      }
      changed = true;
    }
  }
  return changed;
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

// ─── Personas de la mesa (subcuentas) ───────────────────────────────────────
// Cada celular entra con el PIN de la mesa y un nombre: eso crea una persona.
// Sus ítems llevan `guestId`, así se puede cobrar solo su parte. El celular
// guarda una clave "g-xxxx.secreto": el id es público, el secreto no.
const GUEST_KEY = /^(g-[a-z0-9]{8,16})\.[a-z0-9]{24,64}$/;
const MAX_GUESTS = 30;

function guestKeyParts(key) {
  const match = typeof key === "string" ? GUEST_KEY.exec(key) : null;
  return match ? { id: match[1], hash: sha256(key) } : null;
}

/** Id de la persona si su clave es válida en esta mesa; si no, null. */
function guestIdOf(s, tableId, parts) {
  return parts && s.guestKeys?.[tableId]?.[parts.id] === parts.hash ? parts.id : null;
}

// Sin caracteres de control: estos textos van a la pantalla y a la impresora.
const cleanText = (value, max) => String(value ?? "").replace(/[\p{C}<>]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max).trim();
const cleanGuestName = (value) => cleanText(value, 24);
/** Nota para cocina: "sin cebolla", "término medio". */
const cleanNote = (value) => cleanText(value, 80) || undefined;

/** Persona que manda un comando de cliente. En mesas individuales es obligatoria. */
function clientGuest(s, mesa, p) {
  const id = guestIdOf(s, mesa.id, guestKeyParts(p.guest));
  if (!id && mesa.mode === "individual") throw new Error("escribe tu nombre para abrir tu cuenta");
  return id;
}

/** Persona elegida por el personal ("" = sin asignar). */
function staffGuest(order, guestId) {
  if (!guestId) return undefined;
  const guest = (order.guests ?? []).find((g) => g.id === String(guestId));
  if (!guest) throw new Error("esa persona no está en la mesa");
  return guest.id;
}

/** Si alguien que ya pagó vuelve a pedir, su cuenta queda abierta otra vez. */
const reopenGuest = (order, guestId) =>
  (order.guests ?? []).map((g) => (g.id === guestId ? { ...g, paidAt: undefined } : g));

const MAX_PARTS = 20;

/**
 * Personas entre las que se divide: las elegidas más `extra` sin celular, que
 * se crean como "Persona N" para poder cobrarles su parte.
 */
function splitAmong(order, p) {
  const ids = [...new Set((Array.isArray(p.guestIds) ? p.guestIds : []).slice(0, MAX_GUESTS).map(String))].map((id) => staffGuest(order, id));
  const extra = Math.round(Number(p.extra ?? 0));
  if (!Number.isFinite(extra) || extra < 0 || ids.length + extra > MAX_PARTS) throw new Error(`se puede dividir entre 2 y ${MAX_PARTS} personas`);
  if (ids.length + extra < 2) throw new Error("elige al menos dos personas");
  const guests = [...(order.guests ?? [])];
  if (guests.length + extra > MAX_GUESTS) throw new Error("la mesa ya tiene demasiadas personas");
  const taken = new Set(guests.map((g) => g.name.toLowerCase()));
  for (let i = 0, n = 1; i < extra; n++) {
    if (taken.has(`persona ${n}`)) continue;
    const id = `g-${randomBytes(5).toString("hex")}`;
    guests.push({ id, name: `Persona ${n}`, joinedAt: now(), extra: true });
    ids.push(id);
    i++;
  }
  return { ids, guests: guests.map((g) => (ids.includes(g.id) ? { ...g, paidAt: undefined } : g)) };
}

/** Las "Persona N" que se quedaron sin nada a su nombre sobran. */
const dropEmptyExtras = (order) => ({
  ...order,
  guests: (order.guests ?? []).filter((g) => !g.extra || g.paidAt || order.items.some((it) => it.guestId === g.id)),
});

/** Divide un ítem vivo entre personas. Si ya estaba dividido, primero se junta. */
function divideItem(order, item, p, staff) {
  const items = item.share ? mergeShares(order.items, item.share.id) : order.items;
  const whole = item.share ? items.find((it) => it.id === item.share.itemId) : item;
  const { ids, guests } = splitAmong(order, p);
  if (whole.unitPriceMinor * whole.qty < ids.length) throw new Error("el monto es muy pequeño para dividirlo");
  return dropEmptyExtras({
    ...order,
    guests,
    items: items.flatMap((it) => (it.id === whole.id ? splitItem(it, ids, { uid, staff }) : [it])),
  });
}

const guestNames = (order, items) => {
  const ids = new Set(items.map((it) => it.guestId).filter(Boolean));
  return (order.guests ?? []).filter((g) => ids.has(g.id)).map((g) => g.name);
};

/** Deja la mesa libre: mueren PIN, token, claves de los celulares y avisos. */
function releaseMesa(s, tableId) {
  s.mesas = s.mesas.map((m) =>
    m.id === tableId
      ? { ...m, status: "closed", mode: undefined, clientToken: undefined, joinCode: undefined, waiter: undefined, waiterAt: undefined }
      : m,
  );
  s.drafts[tableId] = [];
  delete s.guestKeys[tableId];
  s.alerts = s.alerts.filter((a) => a.tableId !== tableId);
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

const IMAGE_URL = /^\/img\/[0-9a-f]{64}$/;
const DATA_URL = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/;

/**
 * Solo se aceptan fotos subidas (data URL png/jpeg/webp/gif) o una ya guardada
 * (/img/<sha256>). Nada de URLs externas ni SVG (puede llevar scripts).
 * La foto se guarda aparte y el producto solo lleva su ruta.
 */
function checkImage(url) {
  if (url === undefined || url === null || url === "") return undefined;
  const value = String(url);
  if (IMAGE_URL.test(value)) return value;
  if (value.length > MAX_IMAGE_CHARS) throw new Error("imagen demasiado grande (máx ~370 KB)");
  const match = DATA_URL.exec(value);
  if (!match) throw new Error("formato de imagen no permitido (usa PNG, JPG o WebP)");
  const data = Buffer.from(match[2], "base64");
  const hash = createHash("sha256").update(data).digest("hex");
  pendingImages.set(hash, { mime: match[1], data });
  return `/img/${hash}`;
}

/** Campos del producto que el panel puede tocar. Lo demás se ignora. */
function cleanProductFields(input, partial) {
  const out = {};
  const has = (k) => input[k] !== undefined;
  if (!partial || has("name")) {
    const name = String(input.name ?? "").trim();
    if (name.length < 2) throw new Error("nombre de producto inválido");
    out.name = name.slice(0, 60);
  }
  if (!partial || has("priceMinor")) {
    const priceMinor = Math.round(Number(input.priceMinor));
    if (!Number.isFinite(priceMinor) || priceMinor < 0 || priceMinor > 100_000_000) throw new Error("precio inválido");
    out.priceMinor = priceMinor;
  }
  if (has("description")) out.description = String(input.description ?? "").slice(0, 120);
  if (has("emoji")) out.emoji = String(input.emoji ?? "").slice(0, 8);
  if (has("exento")) out.exento = Boolean(input.exento);
  for (const k of ["ivaBps", "igtfBps"]) {
    if (has(k)) out[k] = Math.max(0, Math.min(10_000, Math.round(Number(input[k]) || 0)));
  }
  if (has("available")) out.available = input.available !== false;
  if (has("imageUrl")) out.imageUrl = checkImage(input.imageUrl);
  return out;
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
    // La cuenta cobrada anterior pasa al histórico bajo su propio id: antes se
    // pisaba y el reporte de ventas / cierre de caja perdía esa venta.
    const previous = s.orders[mesa.id];
    if (previous && previous.status === "closed") s.orders[previous.id] = previous;
    s.orders[mesa.id] = { id: uid("ord"), tableId: mesa.id, mode, status: "open", items: [], guests: [], paid: [], openedAt: now() };
    delete s.guestKeys[mesa.id];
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

  /**
   * Cierra la mesa sin cobrar. Si no se debe nada (se abrió por error, nadie
   * pidió, o ya pagaron todos) lo hace cualquiera del personal. Si queda
   * consumo, solo caja o gerencia y con motivo: se anula y queda en auditoría.
   */
  "table.close": (s, p, actor, staff) => {
    const mesa = findMesa(s, String(p.tableId ?? ""));
    if (!mesa) throw new Error("mesa no encontrada");
    if (mesa.status !== "open") throw new Error("la mesa ya está cerrada");
    const order = s.orders[mesa.id]?.status === "open" ? s.orders[mesa.id] : null;
    const due = order ? orderTotal(order) : 0;
    const unpaid = order ? order.items.filter((it) => it.status !== "voided") : [];
    const reason = String(p.reason ?? "").trim().slice(0, 60);
    if (unpaid.length > 0) {
      if (rank(staff?.role) < rank("cashier")) {
        throw new Error(`quedan $${(due / 100).toFixed(2)} por cobrar: solo caja o gerencia puede cerrar sin cobro`);
      }
      if (reason.length < 3) throw new Error("indica el motivo para cerrar sin cobrar");
    }
    if (order) {
      delete s.orders[mesa.id];
      // Con ítems (anulados) se guarda: el corte de caja los cuenta como anulaciones.
      if (order.items.length > 0) {
        s.orders[order.id] = {
          ...order,
          status: "closed",
          cancelled: true,
          closedAt: now(),
          items: order.items.map((it) => (it.status === "voided" ? it : { ...it, status: "voided", voidReason: reason })),
        };
      }
    }
    releaseMesa(s, mesa.id);
    audit(
      s,
      unpaid.length > 0 ? `mesa.cerrar_sin_cobro (${mesa.label} · $${(due / 100).toFixed(2)} · ${reason})` : `mesa.cerrar (${mesa.label})`,
      actor,
      "table",
    );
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

  /** Un celular entra a la mesa con nombre propio. Repetirlo solo cambia el nombre. */
  "guest.join": (s, p) => {
    const mesa = mesaByToken(s, p.tableId, p.token);
    const order = requireOrder(s, mesa);
    const parts = guestKeyParts(p.guest);
    if (!parts) throw new Error("no se pudo identificar este celular");
    const keys = (s.guestKeys[mesa.id] ??= {});
    if (keys[parts.id] && keys[parts.id] !== parts.hash) throw new Error("no se pudo identificar este celular");
    const others = (order.guests ?? []).filter((g) => g.id !== parts.id);
    const known = (order.guests ?? []).find((g) => g.id === parts.id);
    if (!known && others.length >= MAX_GUESTS) throw new Error("la mesa ya tiene demasiadas personas");
    const wanted = cleanGuestName(p.name) || known?.name || `Invitado ${others.length + 1}`;
    // Dos "Ana" en la misma mesa: la segunda es "Ana 2".
    const taken = new Set(others.map((g) => g.name.toLowerCase()));
    let name = wanted;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${wanted} ${n}`;
    keys[parts.id] = parts.hash;
    s.orders[mesa.id] = {
      ...order,
      guests: known ? order.guests.map((g) => (g.id === parts.id ? { ...g, name } : g)) : [...others, { id: parts.id, name, joinedAt: now() }],
    };
  },

  // El carrito es de cada celular: que uno envíe lo suyo no manda lo de otro.
  "draft.add": (s, p, actor) => {
    const mesa = mesaByToken(s, p.tableId, p.token);
    const product = requireProduct(s, String(p.productId ?? ""));
    requireOrder(s, mesa);
    const guestId = clientGuest(s, mesa, p) ?? undefined;
    const draft = draftOf(s, mesa.id);
    const line = draft.find((c) => c.productId === product.id && c.guestId === guestId);
    if (line) {
      line.qty = clampQty(line.qty + 1);
    } else {
      draft.push({ productId: product.id, qty: 1, guestId });
    }
  },

  "draft.qty": (s, p, actor) => {
    const mesa = mesaByToken(s, p.tableId, p.token);
    const productId = String(p.productId ?? "");
    const qty = clampQty(p.qty);
    const draft = draftOf(s, mesa.id);
    const guestId = clientGuest(s, mesa, p) ?? undefined;
    const mine = (c) => c.productId === productId && c.guestId === guestId;
    s.drafts[mesa.id] = qty <= 0 ? draft.filter((c) => !mine(c)) : draft.map((c) => (mine(c) ? { ...c, qty } : c));
  },

  "draft.confirm": (s, p, actor) => {
    const mesa = mesaByToken(s, p.tableId, p.token);
    const order = requireOrder(s, mesa);
    const guestId = clientGuest(s, mesa, p) ?? undefined;
    const draft = draftOf(s, mesa.id).filter((c) => c.guestId === guestId);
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
        exento: Boolean(product.exento),
        ivaBps: product.exento ? 0 : (product.ivaBps ?? s.settings.fiscal.ivaBps),
        status: "pending",
        round,
        locked: true,
        guestId,
        note: cleanNote(p.notes && Object.hasOwn(p.notes, product.id) ? p.notes[product.id] : ""),
      };
    });
    // `lastRound` = lo último que mandó un cliente: con eso suena el aviso en el salón.
    // Lo que teclea el mesero o el dividir la cuenta no lo cambian.
    const guest = (order.guests ?? []).find((g) => g.id === guestId)?.name;
    const lastRound = { round, at: now(), guest, units: items.reduce((acc, it) => acc + it.qty, 0) };
    const next = { ...order, guests: reopenGuest(order, guestId), items: [...order.items, ...items], lastRound };
    s.orders[mesa.id] = next;
    s.drafts[mesa.id] = draftOf(s, mesa.id).filter((c) => c.guestId !== guestId);
    queuePrint("kitchen", comandaTicket({ mesa: mesa.label, round, items, waiter: mesa.waiter, guest: guestNames(next, items)[0], at: now() }));
  },

  "item.add": (s, p, actor) => {
    const mesa = findMesa(s, String(p.tableId ?? ""));
    if (!mesa) throw new Error("mesa no encontrada");
    const order = requireOrder(s, mesa);
    const product = requireProduct(s, String(p.productId ?? ""));
    const guestId = staffGuest(order, p.guestId);
    const round = order.items.reduce((max, it) => Math.max(max, it.round ?? 1), 0) + 1;
    const item = {
      id: uid("item"),
      productId: product.id,
      name: product.name,
      emoji: product.emoji,
      qty: 1,
      unitPriceMinor: product.priceMinor,
      exento: Boolean(product.exento),
      ivaBps: product.exento ? 0 : (product.ivaBps ?? s.settings.fiscal.ivaBps),
      status: "pending",
      round,
      locked: true,
      guestId,
      note: cleanNote(p.note),
    };
    s.orders[mesa.id] = { ...order, guests: reopenGuest(order, guestId), items: [...order.items, item] };
    queuePrint("kitchen", comandaTicket({ mesa: mesa.label, round, items: [item], waiter: mesa.waiter, guest: guestNames(order, [item])[0], at: now() }));
    audit(s, `item.agregar (${product.name})`, actor, "order_item");
  },

  /** Pasa un ítem a la cuenta de otra persona de la mesa ("" = sin asignar). */
  "item.assign": (s, p, actor) => {
    const mesa = findMesa(s, String(p.tableId ?? ""));
    if (!mesa) throw new Error("mesa no encontrada");
    const order = requireOrder(s, mesa);
    const item = order.items.find((it) => it.id === String(p.itemId ?? ""));
    if (!item || item.status === "voided") throw new Error("ítem no encontrado");
    const guestId = staffGuest(order, p.guestId);
    if (item.guestId === guestId) return;
    s.orders[mesa.id] = {
      ...order,
      guests: reopenGuest(order, guestId),
      items: order.items.map((it) => (it.id === item.id ? { ...it, guestId } : it)),
    };
    const name = (order.guests ?? []).find((g) => g.id === guestId)?.name ?? "sin asignar";
    audit(s, `item.pasar (${item.qty}× ${item.name} → ${name})`, actor, "order_item");
  },

  /** Divide un ítem entre varias personas (lo hace el personal). */
  "item.split": (s, p, actor) => {
    const mesa = findMesa(s, String(p.tableId ?? ""));
    if (!mesa) throw new Error("mesa no encontrada");
    const order = requireOrder(s, mesa);
    const item = order.items.find((it) => it.id === String(p.itemId ?? ""));
    if (!item || item.status === "voided") throw new Error("ítem no encontrado");
    s.orders[mesa.id] = divideItem(order, item, p, true);
    audit(s, `item.dividir (${item.name})`, actor, "order_item");
  },

  /** Vuelve a juntar un ítem dividido: queda a nombre de quien lo pidió. */
  "item.unsplit": (s, p, actor) => {
    const mesa = findMesa(s, String(p.tableId ?? ""));
    if (!mesa) throw new Error("mesa no encontrada");
    const order = requireOrder(s, mesa);
    const part = order.items.find((it) => it.share?.id === String(p.shareId ?? ""));
    s.orders[mesa.id] = dropEmptyExtras({ ...order, items: mergeShares(order.items, String(p.shareId ?? "")) });
    audit(s, `item.juntar (${part.name})`, actor, "order_item");
  },

  /** Divide TODA la cuenta pendiente en partes iguales. */
  "order.split": (s, p, actor) => {
    const mesa = findMesa(s, String(p.tableId ?? ""));
    if (!mesa) throw new Error("mesa no encontrada");
    const order = requireOrder(s, mesa);
    const { ids, guests } = splitAmong(order, p);
    const whole = mergeAll(order.items);
    let offset = 0;
    let count = 0;
    const items = whole.flatMap((it) => {
      // Lo que ya tiene una parte pagada se queda como estaba.
      if (it.status === "voided" || it.share || it.unitPriceMinor === 0) return [it];
      const parts = splitItem(it, ids, { uid, offset, staff: true });
      // El centavo de más va rotando: al final nadie paga más de 1 centavo que otro.
      offset = (offset + ((it.unitPriceMinor * it.qty) % ids.length)) % ids.length;
      count++;
      return parts;
    });
    if (count === 0) throw new Error("no queda nada por dividir");
    s.orders[mesa.id] = dropEmptyExtras({ ...order, guests, items });
    s.alerts = s.alerts.map((a) => (a.tableId === mesa.id && a.split ? { ...a, split: { ...a.split, done: true } } : a));
    audit(s, `cuenta.dividir (${mesa.label} ÷ ${ids.length})`, actor, "order");
  },

  "order.unsplit": (s, p, actor) => {
    const mesa = findMesa(s, String(p.tableId ?? ""));
    if (!mesa) throw new Error("mesa no encontrada");
    const order = requireOrder(s, mesa);
    const items = mergeAll(order.items);
    if (items === order.items) throw new Error("ya se pagó una parte: no se puede deshacer");
    s.orders[mesa.id] = dropEmptyExtras({ ...order, items });
    audit(s, `cuenta.juntar (${mesa.label})`, actor, "order");
  },

  /**
   * El cliente comparte algo que pidió ÉL (una botella). No cambia el monto, y
   * cualquiera de los que comparten puede deshacerlo si no era suyo.
   */
  "share.split": (s, p, actor) => {
    const mesa = mesaByToken(s, p.tableId, p.token);
    const order = requireOrder(s, mesa);
    const me = guestIdOf(s, mesa.id, guestKeyParts(p.guest));
    if (!me) throw new Error("escribe tu nombre para abrir tu cuenta");
    const item = order.items.find((it) => it.id === String(p.itemId ?? "") && it.status !== "voided");
    const owner = item?.share ? item.share.by : item?.guestId;
    if (!item || owner !== me || item.share?.staff) throw new Error("solo puedes dividir lo que pediste tú");
    const wanted = (Array.isArray(p.guestIds) ? p.guestIds : []).map(String);
    if (!wanted.includes(me)) throw new Error("tu parte también cuenta: inclúyete");
    if ((order.guests ?? []).some((g) => g.paidAt && wanted.includes(g.id))) throw new Error("esa persona ya pagó su cuenta");
    s.orders[mesa.id] = divideItem(order, item, p, false);
    audit(s, `item.dividir (${item.name})`, actor, "order_item");
  },

  "share.merge": (s, p, actor) => {
    const mesa = mesaByToken(s, p.tableId, p.token);
    const order = requireOrder(s, mesa);
    const me = guestIdOf(s, mesa.id, guestKeyParts(p.guest));
    const shareId = String(p.shareId ?? "");
    const parts = order.items.filter((it) => it.share?.id === shareId);
    const involved = me && parts.some((it) => it.guestId === me || it.share.by === me);
    if (!involved || parts[0].share.staff) throw new Error("pide al mesero que cambie esa división");
    s.orders[mesa.id] = dropEmptyExtras({ ...order, items: mergeShares(order.items, shareId) });
    audit(s, `item.juntar (${parts[0].name})`, actor, "order_item");
  },

  "item.void": (s, p, actor, staff) => {
    const mesa = findMesa(s, String(p.tableId ?? ""));
    if (!mesa) throw new Error("mesa no encontrada");
    const order = requireOrder(s, mesa);
    const itemId = String(p.itemId ?? "");
    const item = order.items.find((it) => it.id === itemId);
    if (!item) throw new Error("ítem no encontrado");
    if (item.status === "voided") throw new Error("el ítem ya está anulado");
    const reason = String(p.reason ?? "").trim();
    if (reason.length < 3) throw new Error("indica el motivo de la anulación");
    // Lo ya servido solo lo anula caja o gerencia (es donde se escapa el dinero).
    if (item.status === "served" && rank(staff?.role) < rank("cashier")) {
      throw new Error("un ítem servido solo lo anula caja o gerencia");
    }
    s.orders[mesa.id] = {
      ...order,
      // Dividido en partes sigue siendo un solo trago: se anulan todas las que falten por pagar.
      items: order.items.map((it) =>
        it.id === itemId || (item.share && it.share?.id === item.share.id) ? { ...it, status: "voided", voidReason: reason.slice(0, 60) } : it,
      ),
    };
    audit(s, `item.anular (${item.qty}× ${item.name} · ${reason.slice(0, 60)})`, actor, "order_item");
  },

  // El mesero marca "servido" (o lo deshace si se equivocó). El cliente ve el
  // cambio al instante porque el ítem viaja en su snapshot con token de mesa.
  "item.serve": (s, p, actor) => {
    const mesa = findMesa(s, String(p.tableId ?? ""));
    if (!mesa) throw new Error("mesa no encontrada");
    const order = requireOrder(s, mesa);
    const status = p.served === false ? "pending" : "served";
    const from = status === "served" ? "pending" : "served";

    const all = [...order.items, ...(order.paidItems ?? [])];
    const mark = (list, hit) =>
      list.map((it) => (hit(it) ? { ...it, status, servedAt: status === "served" ? now() : undefined } : it));

    if (p.all === true) {
      const targets = all.filter((it) => it.status === from);
      if (targets.length === 0) return;
      const ids = new Set(targets.map((it) => it.id));
      s.orders[mesa.id] = {
        ...order,
        items: mark(order.items, (it) => ids.has(it.id)),
        paidItems: mark(order.paidItems ?? [], (it) => ids.has(it.id)),
      };
      audit(s, status === "served" ? `item.servir (${targets.length} ítems)` : `item.pendiente (${targets.length} ítems)`, actor, "order_item");
      return;
    }

    const itemId = String(p.itemId ?? "");
    const item = all.find((it) => it.id === itemId);
    if (!item) throw new Error("ítem no encontrado");
    if (item.status === "voided") throw new Error("el ítem está anulado");
    const same = (it) => it.id === itemId || (item.share && it.share?.id === item.share.id);
    s.orders[mesa.id] = { ...order, items: mark(order.items, same), paidItems: mark(order.paidItems ?? [], same) };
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
    const open = requireOrder(s, mesa);
    // Sin `itemIds` se cobra todo y se cierra la mesa. Con `itemIds` se cobra
    // solo esa parte: sale como una venta aparte (su nota, su pago, su corte) y
    // lo demás sigue pendiente en la mesa.
    const live = open.items.filter((it) => it.status !== "voided");
    const partial = p.itemIds !== undefined && p.itemIds !== null;
    const picked = new Set(partial && Array.isArray(p.itemIds) ? p.itemIds.map(String) : []);
    if (partial) {
      if (picked.size === 0) throw new Error("elige qué parte de la cuenta se cobra");
      if ([...picked].some((id) => !live.some((it) => it.id === id))) {
        throw new Error("la cuenta cambió: revisa lo elegido y cobra otra vez");
      }
    }
    const rest = partial ? live.filter((it) => !picked.has(it.id)) : [];
    const chosen = partial ? live.filter((it) => picked.has(it.id)) : live;
    // Quedan saldadas las personas a las que no les falta nada por pagar.
    const settled = (open.guests ?? []).filter(
      (g) => chosen.some((it) => it.guestId === g.id) && !rest.some((it) => it.guestId === g.id),
    );
    const settledIds = new Set(settled.map((g) => g.id));
    // Si falta alguien por pedir o por pagar, la mesa sigue abierta.
    const closes = !partial || (rest.length === 0 && (open.guests ?? []).every((g) => g.paidAt || g.extra || settledIds.has(g.id)));
    const names = guestNames(open, chosen);
    const order = closes ? open : { ...open, id: uid("ord"), parentId: open.id, items: chosen, guests: undefined, paid: undefined, paidItems: undefined };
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
    }).map((payment, i) => checkMobilePayment(payment, lines[i].accountId, s.settings.mobileAccounts));
    const gross = orderTotal(order);
    const total = gross + igtfFor(gross, payments, s.settings.fiscal);
    const paid = payments.reduce((acc, pay) => acc + pay.amountMinor, 0);
    if (total > 0 && paid < total) {
      throw new Error(`pago insuficiente: faltan ${((total - paid) / 100).toFixed(2)}`);
    }
    if (s.settings.fiscal.enabled && s.settings.fiscal.driver === "impresora_fiscal" && !s.rate) {
      throw new Error("la impresora fiscal factura en bolívares: carga la tasa del día");
    }
    const document = buildDocument({
      order,
      mesa: partial && names.length ? { ...mesa, label: `${mesa.label} · ${names.join(", ")}`.slice(0, 80) } : mesa,
      payments,
      settings: s.settings,
      counters: s.counters,
      rate: s.rate,
      cashier: String(actor).slice(0, 40),
      at: now(),
    });
    const sale = { ...order, status: "closed", payments, closedAt: document.issuedAt, document };
    for (let i = 0; i < s.settings.printers.receiptCopies; i++) {
      queuePrint("receipt", receiptTicket(document, s.settings.business));
    }
    if (closes) {
      s.orders[mesa.id] = sale;
      releaseMesa(s, mesa.id);
    } else {
      s.orders[sale.id] = sale;
      s.orders[mesa.id] = {
        ...open,
        items: open.items.filter((it) => !picked.has(it.id)),
        // Pagado pero sin servir: sigue en el tablero del mesero.
        paidItems: [...(open.paidItems ?? []), ...chosen.filter((it) => it.status === "pending")],
        guests: (open.guests ?? []).map((g) => (settledIds.has(g.id) ? { ...g, paidAt: sale.closedAt } : g)),
        paid: [
          ...(open.paid ?? []),
          {
            orderId: sale.id,
            at: sale.closedAt,
            totalMinor: document.totalMinor,
            number: `${document.series}-${document.number}`,
            names,
            guestIds: [...new Set(chosen.map((it) => it.guestId).filter(Boolean))],
          },
        ],
      };
      // Se borra el aviso de quien ya pagó; el de los demás sigue vivo.
      s.alerts = s.alerts.filter(
        (a) => a.tableId !== mesa.id || a.type !== "bill_request" || (a.scope === "table" ? rest.length > 0 : !settledIds.has(a.guestId)),
      );
    }
    // La auditoría deja constancia de en qué moneda y a qué tasa se cobró.
    const paidUsd = payments.filter((x) => x.currency !== "VES").reduce((acc, x) => acc + x.amountMinor, 0);
    const paidBs = payments.filter((x) => x.currency === "VES").reduce((acc, x) => acc + (x.originalMinor ?? 0), 0);
    const detail = [
      paidUsd > 0 ? `$${(paidUsd / 100).toFixed(2)}` : "",
      paidBs > 0 ? `Bs. ${(paidBs / 100).toFixed(2)} @ ${((s.rate?.bsPerUsdMicro ?? 0) / 10_000).toFixed(4)}` : "",
    ]
      .filter(Boolean)
      .join(" + ");
    const part = closes ? "" : ` · parcial${names.length ? ` ${names.join(", ")}` : ""}`;
    audit(s, `order.cobrar (${document.series}-${document.number} · ${detail || "sin monto"}${part})`, actor, "order");
    for (const x of payments.filter((pay) => pay.method === "pago_movil")) {
      audit(s, `pago_movil.recibir (${document.series}-${document.number} · ref ${x.reference}${x.account ? ` · ${x.account.label}` : ""})`, actor, "order");
    }
  },

  "order.reprint": (s, p) => {
    const id = String(p.orderId ?? "");
    let order = Object.values(s.orders).find((o) => o.id === id);
    if (!order) {
      const row = db.prepare("SELECT json FROM orders_archive WHERE id = ?").get(id);
      order = row ? JSON.parse(row.json) : null;
    }
    if (!order?.document) throw new Error("documento no encontrado");
    queuePrint("receipt", receiptTicket({ ...order.document, cashier: `${order.document.cashier} (copia)` }, s.settings.business));
  },

  "settings.update": (s, p, actor, staff) => {
    const before = s.settings;
    const input = p.settings ?? {};
    const logoUrl = input.business?.logoUrl;
    const next = normalizeSettings(
      logoUrl ? { ...input, business: { ...input.business, logoUrl: checkImage(logoUrl) } } : input,
      before,
    );
    if (next.fiscal.enabled !== before.fiscal.enabled && staff?.role !== "admin") {
      throw new Error("solo administración activa o desactiva el módulo fiscal");
    }
    if (next.fiscal.enabled) {
      if (next.fiscal.driver === "imprenta_digital" && (!s.fiscalProfile || !getSecret("fiscal_token"))) {
        throw new Error("antes de activar: sube el perfil y el token de la imprenta digital");
      }
      if (next.fiscal.driver === "impresora_fiscal" && !FISCAL_SPOOL) {
        throw new Error("antes de activar: arranca el servidor con --fiscal-spool (carpeta de la impresora fiscal)");
      }
      if (!next.business.rif) throw new Error("para facturar hace falta el RIF del local");
    }
    s.settings = next;
    const changes = [];
    if (next.fiscal.enabled !== before.fiscal.enabled) changes.push(`fiscal ${next.fiscal.enabled ? "ON" : "OFF"}`);
    if (next.printers.kitchen !== before.printers.kitchen || next.printers.receipt !== before.printers.receipt) changes.push("impresoras");
    if (JSON.stringify(next.business) !== JSON.stringify(before.business)) changes.push("datos del local");
    // A dónde llega el dinero es lo más delicado de los ajustes: una línea por cuenta
    // (la auditoría recorta los textos largos).
    const listed = (accounts) => accounts.map((a) => `${a.bank} ${a.phone}${a.document ? ` ${a.document}` : ""}`);
    const [had, has] = [listed(before.mobileAccounts), listed(next.mobileAccounts)];
    if (had.join() !== has.join()) changes.push("cuentas de pago móvil");
    audit(s, `ajustes.editar (${changes.join(", ") || "sin cambios"})`, actor, "settings");
    for (const a of had.filter((x) => !has.includes(x))) audit(s, `pago_movil.quitar (${a})`, actor, "settings");
    for (const a of has.filter((x) => !had.includes(x))) audit(s, `pago_movil.agregar (${a})`, actor, "settings");
  },

  "shift.close": (s, p, actor) => {
    const toAt = now();
    const report = shiftReportOf(s, s.lastZAt, toAt);
    if (report.tickets === 0 && !p.force) throw new Error("no hay ventas desde el último corte Z");
    s.counters.z = (s.counters.z ?? 0) + 1;
    const z = {
      number: String(s.counters.z).padStart(6, "0"),
      ...report,
      by: String(actor).slice(0, 40),
      arqueo: arqueo(report, p.counted ?? {}),
      note: String(p.note ?? "").slice(0, 200),
    };
    s.lastZAt = toAt;
    s.zReports = [z, ...s.zReports].slice(0, LIVE_Z);
    pendingZ.push(z);
    queuePrint("receipt", shiftTicket(z, s.settings.business));
    audit(s, `caja.corte_z (N° ${z.number} · $${(z.totalMinor / 100).toFixed(2)} · ${z.arqueo.squared ? "cuadrada" : "con diferencia"})`, actor, "shift");
  },

  "shift.print_x": (s, p, actor) => {
    queuePrint("receipt", shiftTicket({ ...shiftReportOf(s, s.lastZAt, now()), by: actor, arqueo: null }, s.settings.business));
  },

  "call.create": (s, p) => {
    const mesa = mesaByToken(s, p.tableId, p.token);
    const type = ["call_waiter", "bill_request", "help"].includes(p.type) ? p.type : "call_waiter";
    const guestId = guestIdOf(s, mesa.id, guestKeyParts(p.guest)) ?? undefined;
    // En mesa individual nadie pide la cuenta de los demás.
    const scope = guestId && (mesa.mode === "individual" || p.scope === "mine") ? "mine" : "table";
    const guestName = (s.orders[mesa.id]?.guests ?? []).find((g) => g.id === guestId)?.name;
    // "Dividir en partes iguales" es una petición: la aplica el personal.
    let split;
    if (type === "bill_request" && p.split && mesa.mode !== "individual") {
      const known = new Set((s.orders[mesa.id]?.guests ?? []).map((g) => g.id));
      const guestIds = [...new Set((Array.isArray(p.split.guestIds) ? p.split.guestIds : []).map(String))].filter((id) => known.has(id));
      const extra = Math.max(0, Math.min(MAX_PARTS - guestIds.length, Math.round(Number(p.split.extra) || 0)));
      if (guestIds.length + extra >= 2) split = { guestIds, extra };
    }
    const active = s.alerts.find(
      (a) => a.tableId === mesa.id && a.type === type && (a.guestId === guestId || (scope === "table" && a.scope === "table")) && ["pending", "acknowledged"].includes(a.status),
    );
    if (active) {
      if (active.status === "pending" && active.scope === scope && JSON.stringify(active.split) === JSON.stringify(split)) return; // evita spam del mismo aviso
      // Insiste, o cambia de "lo mío" a "toda la mesa": vuelve a sonar.
      Object.assign(active, { status: "pending", scope, split, createdAt: now(), reply: undefined, by: undefined, escalatedAt: undefined });
      return;
    }
    s.alerts.unshift({ id: uid("call"), tableId: mesa.id, type, status: "pending", createdAt: now(), guestId, guestName, scope, split });
    if (s.alerts.length > 100) s.alerts.length = 100;
  },

  // `reply` es lo que lee el cliente: "table" = voy a la mesa, "cashier" = pase por caja.
  "call.ack": (s, p, actor, staff) => {
    const id = String(p.id ?? "");
    const reply = p.reply === "cashier" ? "cashier" : "table";
    s.alerts = s.alerts.map((a) => (a.id === id ? { ...a, status: "acknowledged", reply, by: staff?.name ?? actor } : a));
  },

  "call.resolve": (s, p) => {
    const id = String(p.id ?? "");
    s.alerts = s.alerts.map((a) => (a.id === id ? { ...a, status: "resolved" } : a));
  },

  "product.add": (s, p, actor) => {
    const product = p.product ?? {};
    if (!s.categories.some((c) => c.id === product.categoryId)) throw new Error("categoría no encontrada");
    const fields = cleanProductFields(product, false);
    s.products.unshift({
      id: uid("prod"),
      categoryId: product.categoryId,
      description: "",
      currency: "USD",
      exento: false,
      ivaBps: 0,
      igtfBps: 0,
      available: true,
      ...fields,
    });
    audit(s, `producto.crear (${fields.name} · $${(fields.priceMinor / 100).toFixed(2)})`, actor, "product");
  },

  "product.update": (s, p, actor) => {
    const id = String(p.id ?? "");
    const current = s.products.find((x) => x.id === id);
    if (!current) throw new Error("producto no encontrado");
    const raw = p.patch ?? {};
    const patch = cleanProductFields(raw, true);
    if (raw.categoryId !== undefined && s.categories.some((c) => c.id === raw.categoryId)) patch.categoryId = raw.categoryId;
    s.products = s.products.map((x) => (x.id === id ? { ...x, ...patch } : x));
    // Un cambio de precio es dinero: queda el antes y el después.
    const priceNote =
      patch.priceMinor !== undefined && patch.priceMinor !== current.priceMinor
        ? ` · $${(current.priceMinor / 100).toFixed(2)} → $${(patch.priceMinor / 100).toFixed(2)}`
        : "";
    audit(s, `producto.editar (${current.name}${priceNote})`, actor, "product");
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

// ─── Permisos por comando (RBAC en el servidor) ─────────────────────────────
// Jerarquía: mesero < caja < gerencia < administración.
const ROLE_RANK = { waiter: 1, cashier: 2, manager: 3, admin: 4 };
const rank = (role) => ROLE_RANK[role] ?? 0;

// Lo único que puede hacer alguien sin sesión de personal (con token de su mesa).
const CLIENT_COMMANDS = new Set(["guest.join", "draft.add", "draft.qty", "draft.confirm", "share.split", "share.merge", "call.create"]);

// Rol mínimo para cada comando de personal. Lo que no esté aquí no existe.
const COMMAND_ROLE = {
  "table.activate": "waiter",
  "table.assign": "waiter",
  "table.close": "waiter", // con consumo sin cobrar exige caja (se comprueba dentro)
  "pin.rotate": "waiter",
  "item.add": "waiter",
  "item.assign": "waiter",
  "item.split": "waiter",
  "item.unsplit": "waiter",
  "order.split": "waiter",
  "order.unsplit": "waiter",
  "item.void": "waiter", // lo servido exige caja (se comprueba dentro)
  "item.serve": "waiter",
  "call.ack": "waiter",
  "call.resolve": "waiter",
  "audit.note": "waiter",
  "order.pay": "cashier",
  "order.reprint": "cashier",
  "shift.close": "cashier",
  "shift.print_x": "cashier",
  "settings.update": "manager",
  "rate.set": "manager",
  "table.create": "manager",
  "table.remove": "manager",
  "product.add": "manager",
  "product.update": "manager",
  "product.active": "manager",
  "category.add": "manager",
  "demo.reset": "manager",
};

const ROLE_ERRORS = {
  cashier: "solo caja o gerencia puede hacer esto",
  manager: "solo gerencia o administración puede hacer esto",
};

// ─── Personal: PIN propio por empleado ──────────────────────────────────────
// TTL configurable solo para poder probarlo (`--staff-ttl 2000` en los tests).
const STAFF_TTL = Number(opt("staff-ttl", 12 * 3600 * 1000));
const PIN_RE = /^\d{4,8}$/;
const MAX_PIN_FAILS = 5;
const LOCK_MS = 5 * 60 * 1000;
const staffTokens = new Map(); // sha256(token) → { role, name, at }
db.prepare("DELETE FROM staff_sessions WHERE at < ?").run(now() - STAFF_TTL);

function hashPin(pin) {
  const salt = randomBytes(16);
  const key = scryptSync(String(pin), salt, 32);
  return `scrypt$${salt.toString("hex")}$${key.toString("hex")}`;
}

function checkPin(pin, stored) {
  const [, saltHex, keyHex] = String(stored).split("$");
  const key = scryptSync(String(pin), Buffer.from(saltHex ?? "", "hex"), 32);
  const expected = Buffer.from(keyHex ?? "", "hex");
  return expected.length === key.length && timingSafeEqual(key, expected);
}
// Para nombres que no existen se gasta el mismo tiempo (no revela quién existe).
const DUMMY_HASH = hashPin("000000");

// Gerencia y administración abren caja, precios y cierres: PIN más largo.
function checkNewPin(role, pin) {
  const value = String(pin ?? "");
  const min = role === "manager" || role === "admin" ? 6 : 4;
  if (!new RegExp(`^\\d{${min},8}$`).test(value)) throw new Error(`el PIN debe tener de ${min} a 8 dígitos`);
  if (/^(\d)\1+$/.test(value) || "0123456789".includes(value) || "9876543210".includes(value)) {
    throw new Error("PIN demasiado obvio (repetido o consecutivo)");
  }
}

function createStaffUser(name, role, pin, { seed = false } = {}) {
  const clean = String(name ?? "").trim().slice(0, 40);
  if (clean.length < 2) throw new Error("nombre inválido");
  if (!ROLE_RANK[role]) throw new Error("rol inválido");
  if (seed) {
    if (!PIN_RE.test(String(pin))) throw new Error("el PIN debe tener de 4 a 8 dígitos");
  } else checkNewPin(role, pin);
  if (db.prepare("SELECT 1 FROM staff_users WHERE name = ?").get(clean)) throw new Error("ya existe alguien con ese nombre");
  const id = uid("usr");
  db.prepare("INSERT INTO staff_users (id, name, role, pin_hash, created_at) VALUES (?, ?, ?, ?, ?)").run(
    id,
    clean,
    role,
    hashPin(pin),
    now(),
  );
  return { id, name: clean, role };
}

function listStaffUsers() {
  return db
    .prepare("SELECT id, name, role, active, locked_until AS lockedUntil, created_at AS createdAt FROM staff_users ORDER BY name")
    .all()
    .map((u) => ({ ...u, active: Boolean(u.active) }));
}

if (DEMO && db.prepare("SELECT COUNT(*) AS n FROM staff_users").get().n === 0) {
  for (const [name, role, pin] of [
    ["Admin", "admin", "1111"],
    ["Gerente", "manager", "4444"],
    ["Caja", "cashier", "2222"],
    ["Mesero", "waiter", "3333"],
  ]) {
    createStaffUser(name, role, pin, { seed: true });
  }
}

function openSession(user) {
  const token = randomBytes(32).toString("base64url");
  const key = sha256(token);
  const entry = { role: user.role, name: user.name, at: now() };
  staffTokens.set(key, entry);
  db.prepare("INSERT INTO staff_sessions (token, role, name, at) VALUES (?, ?, ?, ?)").run(key, entry.role, entry.name, entry.at);
  return { token, role: entry.role, name: entry.name };
}

/** Login con nombre + PIN. Bloquea la cuenta 5 min tras 5 PIN errados. */
function staffLogin(name, pin) {
  const user = db.prepare("SELECT * FROM staff_users WHERE name = ?").get(String(name ?? "").trim().slice(0, 40));
  if (!user || !user.active) {
    checkPin(String(pin ?? ""), DUMMY_HASH);
    return { ok: false, error: "nombre o PIN incorrecto" };
  }
  if (user.locked_until > now()) {
    return { ok: false, error: "cuenta bloqueada unos minutos por PIN errados", locked: true };
  }
  if (!PIN_RE.test(String(pin ?? "")) || !checkPin(pin, user.pin_hash)) {
    const failed = user.failed + 1;
    const lock = failed >= MAX_PIN_FAILS ? now() + LOCK_MS : 0;
    db.prepare("UPDATE staff_users SET failed = ?, locked_until = ? WHERE id = ?").run(lock ? 0 : failed, lock, user.id);
    return { ok: false, error: "nombre o PIN incorrecto" };
  }
  db.prepare("UPDATE staff_users SET failed = 0, locked_until = 0 WHERE id = ?").run(user.id);
  return { ok: true, ...openSession(user) };
}

function staffFrom(token) {
  if (!token || typeof token !== "string" || token.length > 100) return null;
  const key = sha256(token);
  let entry = staffTokens.get(key);
  if (!entry) {
    const row = db.prepare("SELECT role, name, at FROM staff_sessions WHERE token = ?").get(key);
    if (!row) return null;
    entry = { role: row.role, name: row.name, at: row.at };
    staffTokens.set(key, entry);
  }
  // La caducidad se comprueba en CADA uso.
  if (now() - entry.at > STAFF_TTL) {
    revokeSession(token);
    return null;
  }
  return entry;
}

function revokeSession(token) {
  const key = sha256(String(token));
  staffTokens.delete(key);
  db.prepare("DELETE FROM staff_sessions WHERE token = ?").run(key);
}

/** Al desactivar a alguien o cambiarle el rol/PIN, sus sesiones abiertas mueren. */
function revokeSessionsOf(name) {
  const lower = name.toLowerCase();
  db.prepare("DELETE FROM staff_sessions WHERE name = ? COLLATE NOCASE").run(name);
  for (const [key, entry] of staffTokens) if (entry.name.toLowerCase() === lower) staffTokens.delete(key);
  for (const [res, meta] of clients) if (meta.staffName && meta.staffName.toLowerCase() === lower) res.end();
}

// Tickets de un solo uso para abrir el push (EventSource no manda cabeceras, y
// así el token de personal nunca viaja en una URL que acaba en logs).
const sseTickets = new Map(); // ticket → { staff, exp }
function issueTicket(staff) {
  const ticket = randomBytes(24).toString("base64url");
  sseTickets.set(ticket, { staff, exp: now() + 60_000 });
  return ticket;
}
function useTicket(ticket) {
  if (!ticket) return null;
  const entry = sseTickets.get(ticket);
  sseTickets.delete(ticket);
  return entry && entry.exp > now() ? entry.staff : null;
}

/**
 * Vista pública: SIN PIN de mesa y SIN token de sesión.
 *
 * Si quien mira está sentado en una mesa (token validado en la petición), solo
 * ve SU cuenta: su borrador, su pedido y sus llamados. El resto de la red ve el
 * menú y el estado de las mesas, pero nunca la cuenta de otra mesa.
 */
function publicView(s, viewer = null, guestId = null) {
  const tableId = viewer?.id ?? null;
  const { settings, counters, zReports, lastZAt, fiscalProfile, guestKeys, ...rest } = s;
  const mine = (row) => (row.guestId ?? null) === guestId;
  let order = tableId && s.orders[tableId] ? { ...s.orders[tableId], lastRound: undefined } : null;
  // Mesa individual: cada celular ve lo suyo y lo que nadie ha asignado aún.
  if (order && viewer.mode === "individual") {
    order = {
      ...order,
      items: order.items.filter((it) => !it.guestId || mine(it)),
      paidItems: (order.paidItems ?? []).filter(mine),
      paid: (order.paid ?? []).filter((x) => guestId && x.guestIds.includes(guestId)),
    };
  }
  return {
    ...rest,
    settings: { business: { name: settings.business.name, logoUrl: settings.business.logoUrl, color: settings.business.color } },
    session: null,
    audit: [],
    mesas: s.mesas.map(({ joinCode, clientToken, ...mesa }) => mesa),
    drafts: tableId && s.drafts[tableId] ? { [tableId]: s.drafts[tableId].filter(mine) } : {},
    orders: order ? { [tableId]: order } : {},
    alerts: tableId ? s.alerts.filter((a) => a.tableId === tableId && (!a.guestId || a.scope === "table" || mine(a))) : [],
    scope: tableId ? "table" : "public",
    viewerTable: tableId,
  };
}

/** Vista de personal: estado completo (con PIN de mesa). */
function staffView({ guestKeys, ...s }) {
  return { ...s, scope: "staff", viewerTable: null, printStatus, fiscalStatus: fiscalInfo() };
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

/** Vista pública de una petición: mesa por `m`/`t` y persona por `g`. */
function viewFor(url) {
  const mesa = mesaOf(url);
  return publicView(state, mesa, mesa && guestIdOf(state, mesa.id, guestKeyParts(url.searchParams.get("g"))));
}

/** ¿La petición trae credenciales de personal que ya no son válidas? */
function staleStaff(req) {
  const token = req.headers["x-staff-token"];
  return Boolean(token) && !staffFrom(token);
}

// ─── Ejecución de comandos ──────────────────────────────────────────────────
/** Nunca se guardan tokens ni fotos en el registro de comandos. */
function redact(payload) {
  if (!payload || typeof payload !== "object") return payload;
  const out = Array.isArray(payload) ? [] : {};
  for (const [k, v] of Object.entries(payload)) {
    if (k === "token" || k === "pin" || k === "guest") out[k] = "***";
    else if ((k === "imageUrl" || k === "logoUrl") && typeof v === "string" && v.length > 80) out[k] = `${v.slice(0, 40)}…`;
    else out[k] = v && typeof v === "object" ? redact(v) : v;
  }
  return out;
}

function logCommand(actor, type, payload, ok, error) {
  let json = null;
  try {
    json = JSON.stringify(redact(payload ?? {})).slice(0, 2000);
  } catch {
    json = null;
  }
  db.prepare("INSERT INTO commands (at, actor, type, payload, ok, error) VALUES (?, ?, ?, ?, ?, ?)").run(
    now(),
    String(actor ?? "").slice(0, 40),
    String(type).slice(0, 40),
    json,
    ok ? 1 : 0,
    error ? String(error).slice(0, 200) : null,
  );
}

function runCommand(type, payload, actor, staff, eventId = null) {
  if (PROD && type === "demo.reset") {
    return { ok: false, error: "comando deshabilitado en producción" };
  }
  // Object.hasOwn: "constructor", "__proto__" o "toString" no son comandos.
  const handler = Object.hasOwn(handlers, type) ? handlers[type] : null;
  const isClient = CLIENT_COMMANDS.has(type);
  const minRole = Object.hasOwn(COMMAND_ROLE, type) ? COMMAND_ROLE[type] : null;
  if (!handler || (!isClient && !minRole)) return { ok: false, error: "comando desconocido" };
  if (minRole && !staff) {
    logCommand(actor, type, payload, false, "sin sesión de personal");
    return { ok: false, error: "requiere sesión de personal", code: "staff_required" };
  }
  if (minRole && rank(staff.role) < rank(minRole)) {
    logCommand(actor, type, payload, false, `requiere rol ${minRole}`);
    const error = type === "rate.set" ? "solo gerencia o administración puede cambiar la tasa del día" : ROLE_ERRORS[minRole];
    return { ok: false, error, code: "forbidden" };
  }
  if (eventId && db.prepare("SELECT 1 FROM processed_events WHERE id = ?").get(eventId)) {
    return { ok: true, duplicate: true, state };
  }
  const next = structuredClone(state);
  pendingAudit = [];
  pendingImages = new Map();
  pendingPrints = [];
  pendingZ = [];
  try {
    handler(next, payload ?? {}, actor, staff);
  } catch (err) {
    pendingAudit = [];
    pendingImages = new Map();
    pendingPrints = [];
    pendingZ = [];
    logCommand(actor, type, payload, false, err.message);
    return { ok: false, error: err.message };
  }
  next.version = (state.version ?? 1) + 1;
  // Estado, fotos y bitácora se guardan juntos o no se guarda nada.
  const auditBefore = lastAudit;
  db.exec("BEGIN");
  try {
    flushImages();
    persist(next);
    flushAudit();
    flushZ();
    if (eventId) db.prepare("INSERT INTO processed_events (id, at) VALUES (?, ?)").run(eventId, now());
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    lastAudit = auditBefore;
    pendingAudit = [];
    pendingPrints = [];
    pendingZ = [];
    throw err;
  }
  state = next;
  const jobs = pendingPrints;
  pendingPrints = [];
  drainPrints(jobs);
  if (type === "order.pay" && state.settings.fiscal.enabled) setTimeout(() => void runFiscal(), 50);
  logCommand(actor, type, payload, true, null);
  broadcast();
  return { ok: true, state };
}

// ─── SSE: push en vivo a todos los dispositivos ─────────────────────────────
const clients = new Map(); // res → { staff, staffName, tableId, at, ip }

// En hora pico llegan decenas de cambios por segundo: se agrupan y cada
// pantalla recibe a lo sumo ~6 actualizaciones por segundo, siempre la última.
const BROADCAST_EVERY = 150;
let broadcastTimer = null;
function broadcast() {
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    broadcastNow();
  }, BROADCAST_EVERY);
}

/**
 * La carta y los cortes Z casi nunca cambian y son lo que más pesa. Se mandan
 * aparte, con una huella (`catalogRev`): quien ya la tiene recibe solo lo vivo.
 * Una pantalla vieja que no manda `rev` sigue recibiendo todo.
 */
function pack(view) {
  const { version, products, categories, zReports, ...live } = view;
  const heavy = JSON.stringify({ products, categories, zReports });
  const rev = createHash("sha256").update(heavy).digest("hex").slice(0, 16);
  const liveJson = JSON.stringify(live);
  const slim = `{"version":${version},"catalogRev":"${rev}",${liveJson.slice(1)}`;
  return { rev, liveJson, slim, full: `${slim.slice(0, -1)},${heavy.slice(1)}` };
}

/** Lo que ve una conexión ahora mismo. `cache` evita armarlo de nuevo por pantalla. */
function packFor(meta, cache) {
  const get = (key, make) => {
    if (!cache.has(key)) cache.set(key, pack(make()));
    return cache.get(key);
  };
  if (meta.staff) return get("staff", () => staffView(state));
  // El token se revisa en cada envío: un celular de la visita anterior que
  // siga conectado no puede ver la cuenta de quienes se sentaron después.
  const mesa = meta.tableId ? findMesa(state, meta.tableId) : null;
  if (!mesa || mesa.status !== "open" || mesa.clientToken !== meta.token) return get("public", () => publicView(state));
  const guestId = guestIdOf(state, mesa.id, meta.guest);
  return get(`${mesa.id}|${guestId ?? ""}`, () => publicView(state, mesa, guestId));
}

function pushTo(res, meta, cache = new Map()) {
  // Un teléfono sin señal deja de leer: no se le acumulan envíos en memoria,
  // recibe el último estado cuando vuelva ("drain").
  if (res.writableNeedDrain) {
    meta.stale = true;
    return;
  }
  const out = packFor(meta, cache);
  const same = out.rev === meta.rev;
  // Lo que pasa en otra mesa no cambia nada en este teléfono: no se manda.
  if (!meta.staff && same && out.liveJson === meta.last) return;
  meta.last = meta.staff ? null : out.liveJson;
  const json = meta.slim && same ? out.slim : out.full;
  meta.rev = out.rev;
  res.write(`event: state\ndata: ${json}\n\n`);
}

function broadcastNow() {
  const cache = new Map(); // vista → JSON ya serializado (se calcula una vez)
  for (const [res, meta] of clients) {
    if (res.writableEnded) clients.delete(res);
    else pushTo(res, meta, cache);
  }
}

setInterval(() => {
  for (const [res, meta] of clients) {
    if (res.writableEnded) {
      clients.delete(res);
      continue;
    }
    if (meta.staff && now() - meta.at > STAFF_TTL) {
      clients.delete(res);
      res.end();
      continue;
    }
    if (!res.writableNeedDrain) res.write(": ping\n\n");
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

/** IP real del cliente. La cabecera del proxy solo vale si quien conecta es el propio equipo. */
function clientIp(req) {
  const peer = req.socket.remoteAddress ?? "?";
  if (TRUST_PROXY && LOOPBACK.has(peer)) {
    const cf = req.headers["cf-connecting-ip"];
    if (typeof cf === "string" && cf.trim()) return cf.trim().slice(0, 64);
    const xff = req.headers["x-forwarded-for"];
    // El proxy local (Tailscale, cloudflared) AÑADE la IP real al final; lo que
    // venga antes lo escribió el cliente y no sirve para limitar intentos.
    if (typeof xff === "string" && xff.trim()) return xff.split(",").at(-1).trim().slice(0, 64);
  }
  return peer;
}

/** La propia PC de caja, sin pasar por el túnel ni por un proxy. */
function isLocalConsole(req) {
  const h = req.headers;
  const host = String(h.host ?? "").replace(/:\d+$/, "").toLowerCase();
  const localHost = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  const proxied = h["cf-connecting-ip"] || h["x-forwarded-for"] || h["cf-ray"] || h["forwarded"] || h["x-forwarded-host"] || h["x-real-ip"];
  return localHost && LOOPBACK.has(req.socket.remoteAddress ?? "") && !proxied;
}

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function sendPacked(res, view) {
  res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(pack(view).full);
}

function readJson(req, limit = 64_000) {
  return new Promise((done, fail) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        // Se deja de guardar y se responde 413; el resto se descarta y la conexión se cierra.
        req.removeAllListeners("data");
        req.resume();
        fail(Object.assign(new Error("payload demasiado grande"), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) return done({});
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        done(body && typeof body === "object" && !Array.isArray(body) ? body : {});
      } catch {
        fail(new Error("JSON inválido"));
      }
    });
    req.on("error", fail);
  });
}

// VPN, Tailscale y máquinas virtuales también tienen IP; la del Wi-Fi o el
// cable va primero porque es la que usan meseros y el QR.
const VIRTUAL_IF = /vpn|proton|nord|wireguard|^wg|tailscale|zerotier|hamachi|virtualbox|vmware|vethernet|hyper-v|docker|wsl|tun|tap|utun|loopback/i;

function ipScore(name, address) {
  let score = 0;
  if (VIRTUAL_IF.test(name)) score += 100;
  const [a, b] = address.split(".").map(Number);
  if (a === 192 && b === 168) score += 0;
  else if (a === 172 && b >= 16 && b <= 31) score += 10;
  else if (a === 10) score += 20;
  else if (a === 100 && b >= 64 && b <= 127) score += 90;
  else if (a === 169 && b === 254) score += 95;
  else score += 50;
  return score;
}

function lanUrls() {
  const found = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const net of list ?? []) {
      if (net.family === "IPv4" && !net.internal) found.push({ score: ipScore(name, net.address), address: net.address });
    }
  }
  return found.sort((x, y) => x.score - y.score).map((n) => `http://${n.address}:${PORT}`);
}

/** El token de personal solo viaja en cabecera (nunca en la URL). */
function staffOf(req) {
  return staffFrom(req.headers["x-staff-token"]);
}

// ─── Límites de frecuencia (ventana deslizante en memoria) ──────────────────
function limiter(max, windowMs) {
  const hits = new Map();
  const fn = (key) => {
    const cutoff = now() - windowMs;
    const list = (hits.get(key) ?? []).filter((t) => t > cutoff);
    if (list.length >= max) {
      hits.set(key, list);
      return false;
    }
    list.push(now());
    hits.set(key, list);
    return true;
  };
  fn.sweep = () => {
    const cutoff = now() - windowMs;
    for (const [key, list] of hits) {
      const live = list.filter((t) => t > cutoff);
      if (live.length === 0) hits.delete(key);
      else hits.set(key, live);
    }
  };
  return fn;
}

const joinAllowed = limiter(15, 120_000); // PIN de mesa por IP+mesa
const loginAllowed = limiter(10, 300_000); // login de personal por IP
// Un Wi-Fi de invitados completo sale por una sola IP: quien se identifica (personal
// o mesa con su token) tiene su propio cupo, y por IP solo se cuenta a los demás.
const cmdAllowed = limiter(240, 60_000); // comandos sin identificar, por IP
const staffCmdAllowed = limiter(300, 60_000); // por sesión de personal
const ipAllowed = limiter(3000, 60_000); // tope de seguridad por IP, para todos
const tableCmdAllowed = limiter(120, 60_000); // comandos de cliente por mesa (varios celulares)
// Fallos de PIN por mesa, de cualquier IP: a los 20 el PIN se cambia solo.
const tablePinFails = limiter(20, 600_000);

setInterval(() => {
  for (const fn of [joinAllowed, loginAllowed, cmdAllowed, staffCmdAllowed, ipAllowed, tableCmdAllowed, tablePinFails]) fn.sweep();
  for (const [ticket, entry] of sseTickets) if (entry.exp < now()) sseTickets.delete(ticket);
}, 120_000).unref();

// Conexiones de push. El personal y las mesas con token tienen cupo propio; los
// que solo miran la carta se limitan por IP y nunca llenan el total.
const SSE_MAX = 1000;
const SSE_MAX_ANON = 600;
const SSE_MAX_ANON_PER_IP = 150;
const SSE_MAX_PER_TABLE = 60;
const SSE_MAX_PER_STAFF = 20;

function sseAllowed(ip, staff, viewer) {
  let anon = 0;
  let same = 0;
  for (const m of clients.values()) {
    if (staff) same += m.staff && m.staffName === staff.name ? 1 : 0;
    else if (viewer) same += m.tableId === viewer.id ? 1 : 0;
    else if (!m.staff && !m.tableId) {
      anon++;
      if (m.ip === ip) same++;
    }
  }
  if (staff) return same < SSE_MAX_PER_STAFF;
  if (clients.size >= SSE_MAX) return false;
  if (viewer) return same < SSE_MAX_PER_TABLE;
  return anon < SSE_MAX_ANON && same < SSE_MAX_ANON_PER_IP;
}

// ─── Rutas de la API ────────────────────────────────────────────────────────
async function handleApi(req, res, url) {
  const path = url.pathname;
  const staff = staffOf(req);
  const ip = clientIp(req);

  if (path === "/api/health") {
    return sendJson(res, 200, {
      ok: true,
      demo: DEMO,
      version: state.version,
      // Con dominio público no se exponen las IP internas del local.
      urls: PROD && !staff && !isLocalConsole(req) ? [] : lanUrls(),
      staff: Boolean(staff),
      role: staff?.role ?? null,
      name: staff?.name ?? null,
      needsSetup: (!PROD || isLocalConsole(req)) && db.prepare("SELECT COUNT(*) AS n FROM staff_users").get().n === 0,
    });
  }

  if (path === "/api/state") {
    if (staff) return sendPacked(res, staffView(state));
    if (staleStaff(req)) return sendJson(res, 401, { ok: false, error: "sesión de personal inválida" });
    return sendPacked(res, viewFor(url));
  }

  if (path === "/api/staff/login" && req.method === "POST") {
    if (!loginAllowed(ip)) {
      return sendJson(res, 429, { ok: false, error: "demasiados intentos, espera unos minutos" });
    }
    const body = await readJson(req, 2_000);
    const result = staffLogin(body.name, body.pin);
    logCommand(String(body.name ?? "").slice(0, 40), "staff.login", { ip }, result.ok, result.ok ? null : result.error);
    if (!result.ok) return sendJson(res, 401, { ok: false, error: result.error });
    return sendJson(res, 200, { ok: true, token: result.token, role: result.role, name: result.name, state: staffView(state) });
  }

  if (path === "/api/staff/logout" && req.method === "POST") {
    const token = req.headers["x-staff-token"];
    if (token) revokeSession(token);
    return sendJson(res, 200, { ok: true });
  }

  // Primer arranque en la red del local: crea al administrador sin tocar la consola.
  // En --prod solo desde la propia PC de caja (nunca a través del túnel).
  if (path === "/api/staff/setup" && req.method === "POST") {
    if (PROD && !isLocalConsole(req)) return sendJson(res, 404, { ok: false, error: "ruta no encontrada" });
    if (!loginAllowed(ip)) return sendJson(res, 429, { ok: false, error: "demasiados intentos" });
    const body = await readJson(req, 2_000);
    if (db.prepare("SELECT COUNT(*) AS n FROM staff_users").get().n > 0) {
      return sendJson(res, 409, { ok: false, error: "el local ya tiene personal configurado" });
    }
    try {
      const user = createStaffUser(body.name, "admin", body.pin);
      const session = openSession(user);
      return sendJson(res, 200, { ok: true, ...session, state: staffView(state) });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // Equipo: gerencia ve y gestiona; solo administración crea/toca otros admin.
  if (path === "/api/staff/users") {
    if (!staff) return sendJson(res, 401, { ok: false, error: "requiere sesión de personal" });
    if (rank(staff.role) < rank("manager")) return sendJson(res, 403, { ok: false, error: ROLE_ERRORS.manager });
    if (req.method === "GET") return sendJson(res, 200, { ok: true, users: listStaffUsers() });
    if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "método no permitido" });
    const body = await readJson(req, 2_000);
    try {
      const out = manageStaff(staff, body);
      return sendJson(res, 200, { ok: true, ...out, users: listStaffUsers() });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (path === "/api/join" && req.method === "POST") {
    const body = await readJson(req, 2_000);
    const ref = String(body.tableId ?? "").slice(0, 40);
    const code = String(body.code ?? "").trim();
    const mesa = findMesa(state, ref);
    // La clave usa el id real: "01" y "m-01" son la misma mesa para el límite.
    if (!joinAllowed(`${ip}|${mesa?.id ?? ref}`)) {
      return sendJson(res, 429, { ok: false, error: "demasiados intentos, espera un minuto" });
    }
    if (!mesa || mesa.status !== "open" || !mesa.clientToken || !mesa.joinCode) {
      return sendJson(res, 200, { ok: false, error: "la mesa no está disponible" });
    }
    if (!/^\d{4}$/.test(code) || code !== mesa.joinCode) {
      logCommand(`cliente:${mesa.stationId}`, "mesa.join", { ip }, false, "PIN incorrecto");
      if (!tablePinFails(mesa.id)) {
        // Demasiados fallos entre todas las IP: el PIN cambia y el mesero dicta el nuevo.
        rotatePinAfterAttack(mesa.id);
      }
      return sendJson(res, 200, { ok: false, error: "PIN incorrecto" });
    }
    logCommand(`cliente:${mesa.stationId}`, "mesa.join", { ip }, true, null);
    return sendJson(res, 200, {
      ok: true,
      tableId: mesa.id,
      stationId: mesa.stationId,
      token: mesa.clientToken,
      mode: mesa.mode ?? "grupal",
    });
  }

  if (path === "/api/cmd" && req.method === "POST") {
    const busy = () => sendJson(res, 429, { ok: false, error: "demasiadas peticiones, espera un momento" });
    if (!ipAllowed(ip)) return busy();
    if (staff && !staffCmdAllowed(`${req.headers["x-staff-token"]}|${ip}`)) return busy();
    // Los comandos con foto de producto pueden pesar; el resto es diminuto.
    const body = await readJson(req, staff ? 1_000_000 : 16_000);
    const type = String(body.type ?? "").slice(0, 40);
    const payload = body.payload && typeof body.payload === "object" ? body.payload : {};
    if (!staff) {
      // Solo gasta el cupo de una mesa quien tiene su token: desde fuera no se la puede bloquear.
      const mesa = findMesa(state, String(payload.tableId ?? ""));
      const seated = mesa?.status === "open" && mesa.clientToken && payload.token === mesa.clientToken;
      if (seated ? !tableCmdAllowed(mesa.id) : !cmdAllowed(ip)) return busy();
    }
    // El autor lo pone el servidor: el personal por su sesión, el cliente por su mesa.
    const actor = staff?.name ?? `cliente:${String(payload.tableId ?? "?").slice(0, 12)}`;
    const eventId = typeof body.eventId === "string" && /^[\w-]{8,64}$/.test(body.eventId) ? body.eventId : null;
    const result = runCommand(type, payload, actor, staff, eventId);
    if (!result.ok) {
      const status = result.code === "staff_required" ? 401 : result.code === "forbidden" ? 403 : 200;
      return sendJson(res, status, result);
    }
    const out = pack(staff ? staffView(state) : viewFor(url));
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    return res.end(`{"ok":true,"version":${state.version},"state":${body.rev === out.rev ? out.slim : out.full}}`);
  }

  if (path === "/api/demo/reset" && req.method === "POST") {
    // Con datos reales el borrado de la demo no existe.
    if (PROD || !DEMO) return sendJson(res, 404, { ok: false, error: "ruta no encontrada" });
    const result = runCommand("demo.reset", {}, staff?.name ?? "sistema", staff);
    return sendJson(res, result.ok ? 200 : 400, result.ok ? { ok: true, version: state.version } : result);
  }

  if (path === "/api/audit/verify" && req.method === "GET") {
    if (!staff || rank(staff.role) < rank("manager")) return sendJson(res, staff ? 403 : 401, { ok: false, error: ROLE_ERRORS.manager });
    const brokenAt = verifyAuditChain();
    return sendJson(res, 200, { ok: brokenAt === null, brokenAt });
  }

  if (path === "/api/control/shutdown" && req.method === "POST") {
    const expected = process.env.BARRALAN_CONTROL_TOKEN ?? "";
    const given = String(req.headers["x-control-token"] ?? "");
    const valid =
      expected.length >= 16 &&
      given.length === expected.length &&
      timingSafeEqual(Buffer.from(given), Buffer.from(expected)) &&
      isLocalConsole(req);
    if (!valid) return sendJson(res, 404, { ok: false, error: "ruta no encontrada" });
    sendJson(res, 200, { ok: true });
    setTimeout(shutdown, 50);
    return;
  }

  if (path === "/api/backup" && (req.method === "GET" || req.method === "POST")) {
    if (!staff || rank(staff.role) < rank("manager")) return sendJson(res, staff ? 403 : 401, { ok: false, error: ROLE_ERRORS.manager });
    const last = req.method === "POST" ? runBackup(true) : backupLast;
    const list = listBackups(BACKUP_DIR).slice(0, 20).map(({ name, bytes }) => ({ name, bytes }));
    return sendJson(res, last && !last.ok && req.method === "POST" ? 500 : 200, {
      ok: req.method === "GET" || Boolean(last?.ok),
      last,
      list,
      every: BACKUP_MINUTES,
      mirror: Boolean(BACKUP_MIRROR),
      encrypted: Boolean(process.env.BARRALAN_BACKUP_KEY),
    });
  }

  if (path === "/api/sales" && req.method === "GET") {
    if (!staff || rank(staff.role) < rank("manager")) return sendJson(res, staff ? 403 : 401, { ok: false, error: ROLE_ERRORS.manager });
    const days = Math.max(1, Math.min(400, Number(url.searchParams.get("days")) || 30));
    const orders = closedOrdersSince(state, now() - days * DAY).filter((o) => !o.cancelled).sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0));
    return sendJson(res, 200, { ok: true, days, orders });
  }

  if (path === "/api/shift/x" && req.method === "GET") {
    if (!staff || rank(staff.role) < rank("cashier")) return sendJson(res, staff ? 403 : 401, { ok: false, error: ROLE_ERRORS.cashier });
    const report = shiftReportOf(state, state.lastZAt, now());
    return sendJson(res, 200, { ok: true, report, nextZ: String((state.counters.z ?? 0) + 1).padStart(6, "0") });
  }

  if (path === "/api/print/test" && req.method === "POST") {
    if (!staff || rank(staff.role) < rank("manager")) return sendJson(res, staff ? 403 : 401, { ok: false, error: ROLE_ERRORS.manager });
    const body = await readJson(req, 2_000);
    const kind = body.kind === "kitchen" ? "kitchen" : "receipt";
    const target = state.settings.printers[kind];
    if (!target) return sendJson(res, 400, { ok: false, error: "esa impresora no está configurada" });
    const ok = await sendJob({ kind, data: testTicket(state.settings.business, target) });
    broadcast();
    return sendJson(res, ok ? 200 : 502, ok ? { ok: true } : { ok: false, error: printStatus[kind]?.error });
  }

  // Imprenta digital: perfil del proveedor (archivo JSON) y token (cifrado, nunca se devuelve).
  if (path === "/api/fiscal/profile" && req.method === "POST") {
    if (!staff || staff.role !== "admin") return sendJson(res, staff ? 403 : 401, { ok: false, error: "solo administración" });
    const body = await readJson(req, 30_000);
    try {
      const profile = body.profile === null ? null : validateProfile(body.profile);
      const next = structuredClone(state);
      next.fiscalProfile = profile;
      pendingAudit = [];
      audit(next, profile ? `fiscal.perfil (${profile.provider || profile.endpoint})` : "fiscal.perfil (quitado)", staff.name, "settings");
      commitSide(next);
      return sendJson(res, 200, { ok: true, fiscal: fiscalInfo() });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (path === "/api/fiscal/token" && req.method === "POST") {
    if (!staff || staff.role !== "admin") return sendJson(res, staff ? 403 : 401, { ok: false, error: "solo administración" });
    const body = await readJson(req, 4_000);
    const token = String(body.token ?? "").trim();
    if (token.length < 8 || token.length > 2000) return sendJson(res, 400, { ok: false, error: "token inválido" });
    setSecret("fiscal_token", token);
    const next = structuredClone(state);
    pendingAudit = [];
    audit(next, "fiscal.token (actualizado)", staff.name, "settings");
    commitSide(next);
    return sendJson(res, 200, { ok: true, fiscal: fiscalInfo() });
  }

  if (path === "/api/fiscal/retry" && req.method === "POST") {
    if (!staff || rank(staff.role) < rank("manager")) return sendJson(res, staff ? 403 : 401, { ok: false, error: ROLE_ERRORS.manager });
    const next = structuredClone(state);
    let n = 0;
    for (const o of Object.values(next.orders)) {
      if (o.document?.fiscalStatus === "error") {
        o.document.fiscalStatus = "pending";
        o.document.fiscalAttempts = 0;
        n++;
      }
    }
    if (n) commitSide(next);
    void runFiscal();
    return sendJson(res, 200, { ok: true, retried: n });
  }

  // Ticket de un solo uso para abrir el push como personal.
  if (path === "/api/events/ticket" && req.method === "POST") {
    if (!staff) return sendJson(res, 401, { ok: false, error: "sesión de personal inválida" });
    return sendJson(res, 200, { ok: true, ticket: issueTicket(staff) });
  }

  if (path === "/api/events") {
    const ticket = url.searchParams.get("ticket");
    const streamStaff = useTicket(ticket);
    if (ticket && !streamStaff) return sendJson(res, 401, { ok: false, error: "ticket inválido o vencido" });
    const viewer = streamStaff ? null : mesaOf(url);
    if (!sseAllowed(ip, streamStaff, viewer)) return sendJson(res, 503, { ok: false, error: "demasiadas conexiones" });
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write("retry: 2000\n\n");
    const meta = {
      staff: Boolean(streamStaff),
      staffName: streamStaff?.name ?? null,
      tableId: viewer?.id ?? null,
      token: url.searchParams.get("t"),
      guest: guestKeyParts(url.searchParams.get("g")),
      at: streamStaff?.at ?? 0,
      ip,
      slim: url.searchParams.has("rev"),
      rev: url.searchParams.get("rev"),
      last: null,
      stale: false,
    };
    clients.set(res, meta);
    res.on("drain", () => {
      if (!meta.stale) return;
      meta.stale = false;
      pushTo(res, meta);
    });
    pushTo(res, meta);
    res.on("close", () => clients.delete(res));
    return;
  }

  return sendJson(res, 404, { ok: false, error: "ruta no encontrada" });
}

/** Cambia el PIN de una mesa atacada y lo deja en la bitácora. */
function rotatePinAfterAttack(tableId) {
  const next = structuredClone(state);
  const mesa = next.mesas.find((m) => m.id === tableId);
  if (!mesa || mesa.status !== "open") return;
  mesa.joinCode = newJoinCode();
  pendingAudit = [];
  audit(next, `mesa.pin_bloqueado (${mesa.label}: demasiados PIN errados)`, "sistema", "table");
  commitSide(next);
}

/** Altas, bajas, cambio de rol y de PIN del personal. */
function manageStaff(actor, body) {
  const action = String(body.action ?? "");
  const isAdmin = actor.role === "admin";
  if (action === "create") {
    const role = String(body.role ?? "");
    if (role === "admin" && !isAdmin) throw new Error("solo administración crea administradores");
    const user = createStaffUser(body.name, role, body.pin);
    pendingAudit = [];
    const next = structuredClone(state);
    audit(next, `personal.crear (${user.name} · ${role})`, actor.name, "staff");
    commitSide(next);
    return { user };
  }
  const user = db.prepare("SELECT * FROM staff_users WHERE id = ?").get(String(body.id ?? ""));
  if (!user) throw new Error("persona no encontrada");
  if (user.role === "admin" && !isAdmin) throw new Error("solo administración modifica a un administrador");
  const next = structuredClone(state);
  pendingAudit = [];
  if (action === "pin") {
    checkNewPin(user.role, body.pin);
    db.prepare("UPDATE staff_users SET pin_hash = ?, failed = 0, locked_until = 0 WHERE id = ?").run(hashPin(body.pin), user.id);
    audit(next, `personal.cambiar_pin (${user.name})`, actor.name, "staff");
  } else if (action === "active") {
    const active = Boolean(body.active);
    if (!active && user.name.toLowerCase() === actor.name.toLowerCase()) throw new Error("no puedes desactivarte a ti mismo");
    db.prepare("UPDATE staff_users SET active = ? WHERE id = ?").run(active ? 1 : 0, user.id);
    audit(next, `personal.${active ? "activar" : "desactivar"} (${user.name})`, actor.name, "staff");
  } else if (action === "role") {
    const role = String(body.role ?? "");
    if (!ROLE_RANK[role]) throw new Error("rol inválido");
    if (role === "admin" && !isAdmin) throw new Error("solo administración asigna el rol de administrador");
    db.prepare("UPDATE staff_users SET role = ? WHERE id = ?").run(role, user.id);
    audit(next, `personal.rol (${user.name} → ${role})`, actor.name, "staff");
  } else {
    throw new Error("acción desconocida");
  }
  // Cualquier cambio cierra las sesiones abiertas de esa persona.
  revokeSessionsOf(user.name);
  commitSide(next);
  return {};
}

/** Tareas de fondo: si una falla se anota y se reintenta en la próxima vuelta. */
function safely(what, fn) {
  try {
    fn();
  } catch (err) {
    console.error(`${new Date().toISOString()} ${what} falló: ${err.message}`);
  }
}

function commitSide(next) {
  next.version = (state.version ?? 1) + 1;
  // Sin ROLLBACK, un fallo (disco lleno) dejaba la transacción abierta y ya no
  // se podía guardar nada más.
  const auditBefore = lastAudit;
  db.exec("BEGIN");
  try {
    flushImages();
    persist(next);
    flushAudit();
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    lastAudit = auditBefore;
    pendingAudit = [];
    throw err;
  }
  state = next;
  broadcast();
}

// ─── Llamados sin atender ───────────────────────────────────────────────────
// A los 2 min sin respuesta el aviso se marca `escalatedAt`: las pantallas del
// personal lo resaltan y vuelven a sonar. Lo decide el servidor para no depender
// del reloj de cada teléfono. (`--escalate-ms` solo para las pruebas.)
const ESCALATE_MS = Number(opt("escalate-ms", 120_000));
setInterval(() => {
  const late = (a) => a.status === "pending" && !a.escalatedAt && now() - a.createdAt >= ESCALATE_MS;
  if (!state.alerts.some(late)) return;
  const next = structuredClone(state);
  next.alerts = next.alerts.map((a) => (late(a) ? { ...a, escalatedAt: now() } : a));
  pendingAudit = [];
  pendingImages = new Map();
  safely("aviso sin atender", () => commitSide(next));
}, Math.min(5_000, ESCALATE_MS / 2)).unref();

/** Fotos de producto (guardadas por su hash: nunca cambian, caché para siempre). */
function serveImage(req, res, url) {
  const match = /^\/img\/([0-9a-f]{64})$/.exec(url.pathname);
  const row = match && db.prepare("SELECT mime, data FROM images WHERE hash = ?").get(match[1]);
  if (!row) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    return res.end("no encontrado");
  }
  res.writeHead(200, {
    "content-type": row.mime,
    "cache-control": "public, max-age=31536000, immutable",
    "content-length": row.data.length,
  });
  res.end(req.method === "HEAD" ? undefined : Buffer.from(row.data));
}

// ─── Archivos estáticos (web/dist) ──────────────────────────────────────────
// Son pocos archivos: se leen y comprimen una vez y se sirven de memoria.
const staticCache = new Map();
const TEXT_EXT = new Set([".html", ".js", ".mjs", ".css", ".json", ".webmanifest", ".svg"]);
function staticFile(target, ext) {
  const { mtimeMs, size } = statSync(target);
  const hit = staticCache.get(target);
  if (hit && hit.mtimeMs === mtimeMs && hit.size === size) return hit;
  const raw = readFileSync(target);
  const entry = { mtimeMs, size, raw, gz: TEXT_EXT.has(ext) && raw.length > 1024 ? gzipSync(raw) : null };
  staticCache.set(target, entry);
  return entry;
}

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
  const file = staticFile(target, ext);
  const gzip = file.gz && /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""));
  const body = gzip ? file.gz : file.raw;
  res.writeHead(200, {
    ...(file.gz ? { vary: "Accept-Encoding" } : {}),
    ...(gzip ? { "content-encoding": "gzip" } : {}),
    "content-length": body.length,
    "content-type": MIME[ext] ?? "application/octet-stream",
    "cache-control": isIndex ? "no-store" : "public, max-age=31536000, immutable",
  });
  res.end(req.method === "HEAD" ? undefined : body);
}

// ─── Arranque ───────────────────────────────────────────────────────────────
function runMaintenance() {
  pendingImages = new Map();
  const next = structuredClone(state);
  if (!maintainState(next)) return;
  pendingAudit = [];
  commitSide(next);
}
safely("mantenimiento", runMaintenance);
setInterval(() => safely("mantenimiento", runMaintenance), 3600_000).unref();

const BACKUP_MIRROR = opt("backup-mirror", process.env.BARRALAN_BACKUP_MIRROR ?? "");
// Por defecto cada 3 días. Se cuenta desde el último archivo, así que
// apagar la PC todas las noches no reinicia la cuenta.
const BACKUP_MINUTES = Number(opt("backup-every", process.env.BARRALAN_BACKUP_EVERY ?? (DEMO ? 0 : 3 * 24 * 60)));
let backupLast = null;
let backupVersion = -1;

function runBackup(force = false) {
  if (!force && state.version === backupVersion) return backupLast;
  try {
    const out = snapshot(db, BACKUP_DIR, { mirror: BACKUP_MIRROR });
    backupVersion = state.version;
    backupLast = { ok: !out.mirrorError, at: now(), file: basename(out.file), bytes: out.bytes, error: out.mirrorError ?? null };
    prune(BACKUP_DIR);
    if (BACKUP_MIRROR) prune(BACKUP_MIRROR);
  } catch (err) {
    backupLast = { ok: false, at: now(), error: err.message };
    console.error(`respaldo falló: ${err.message}`);
  }
  return backupLast;
}
function backupDue() {
  const latest = listBackups(BACKUP_DIR)[0];
  if (!latest) return true;
  return Date.now() - statSync(latest.file).mtimeMs >= BACKUP_MINUTES * 60_000;
}
function backupIfDue() {
  if (BACKUP_MINUTES > 0 && backupDue()) runBackup();
}
if (BACKUP_MINUTES > 0) {
  setTimeout(backupIfDue, 30_000).unref();
  setInterval(backupIfDue, Math.min(BACKUP_MINUTES, 60) * 60_000).unref();
}

const brokenAt = verifyAuditChain();
if (brokenAt !== null) {
  console.error(`⚠ ALERTA: la bitácora fue alterada a mano (entrada #${brokenAt}). Revisa audit_log.`);
}
if (db.prepare("SELECT COUNT(*) AS n FROM staff_users WHERE active = 1").get().n === 0) {
  console.warn(
    PROD
      ? "⚠ No hay personal. Crea el primer administrador: node server/staff.mjs add --name \"Ana\" --role admin --pin 123456"
      : "⚠ No hay personal: abre la app y crea el primer administrador (o usa server/staff.mjs).",
  );
}

const server = createServer(async (req, res) => {
  try {
    await handleRequest(req, res);
  } catch (err) {
    // Ninguna petición, por rara que sea, puede tumbar la caja.
    console.error(`${new Date().toISOString()} petición fallida: ${err.message}`);
    if (!res.headersSent) sendJson(res, 400, { ok: false, error: "solicitud inválida" });
    else res.end();
  }
});

async function handleRequest(req, res) {
  securityHeaders(res);
  cors(req, res);
  // La base es fija: `//` o una cabecera Host inventada no deben decidir la URL.
  const url = new URL(String(req.url ?? "/").replace(/^\/+/, "/"), "http://localhost");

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
      if (err.status === 413) res.setHeader("connection", "close");
      if (!res.headersSent) return sendJson(res, err.status ?? 400, { ok: false, error: err.status ? err.message : "solicitud inválida" });
      return res.end();
    }
  }

  if (url.pathname.startsWith("/img/")) return serveImage(req, res, url);

  return serveStatic(req, res, url);
}

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`El puerto ${PORT} ya está ocupado. Usa: node server/index.mjs --port ${PORT + 1}`);
  } else {
    console.error("no se pudo iniciar el servidor:", err.message);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  // Red de seguridad ya en marcha: un error suelto se anota y la caja sigue
  // atendiendo. (Los cambios van en transacciones: no quedan a medias.)
  const survive = (err) => console.error(`${new Date().toISOString()} error no previsto:`, err?.stack ?? err);
  process.on("uncaughtException", survive);
  process.on("unhandledRejection", survive);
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
  backupIfDue();
  try {
    db.close();
  } catch {
    /* noop */
  }
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

if (PARENT > 0) {
  setInterval(() => {
    let alive = process.ppid === PARENT;
    try {
      if (alive) process.kill(PARENT, 0);
    } catch {
      alive = false;
    }
    if (!alive) shutdown();
  }, 2000).unref();
}
