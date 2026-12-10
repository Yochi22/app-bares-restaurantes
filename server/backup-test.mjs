// Respaldo y restauración de punta a punta con el servidor real.
// Uso: node server/backup-test.mjs
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8114;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = join(ROOT, "data", "backup-test");
const DB = join(TMP, "caja.sqlite");
const DIR = join(TMP, "respaldos");
const MIRROR = join(TMP, "usb");
const KEY = "clave-de-respaldo-de-prueba";
const CONTROL = "control-" + Math.random().toString(36).slice(2) + "0123456789";
const env = { ...process.env, BARRALAN_CONTROL_TOKEN: CONTROL, BARRALAN_ALLOW_DEMO_PROD: "1", BARRALAN_BACKUP_KEY: KEY, BARRALAN_SECRET_KEY: "llave-del-local" };

rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function start() {
  const child = spawn(
    process.execPath,
    ["server/index.mjs", "--demo", "--port", String(PORT), "--db", DB, "--backup-dir", DIR, "--backup-mirror", MIRROR, "--backup-every", "60"],
    { cwd: ROOT, stdio: ["ignore", "ignore", "pipe"], env },
  );
  child.stderr.on("data", () => {});
  return child;
}

async function healthy() {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(BASE + "/api/health")).ok) return;
    } catch {}
    await sleep(100);
  }
  throw new Error("el servidor no arrancó");
}

async function stop(child) {
  if (child.exitCode !== null) return;
  const done = new Promise((r) => child.once("exit", r));
  const res = await fetch(BASE + "/api/control/shutdown", { method: "POST", headers: { "x-control-token": CONTROL } }).catch(() => null);
  if (!res?.ok) child.kill();
  await done;
}

async function call(method, path, body, token) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { "x-staff-token": token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json() };
}
const login = async (name, pin) => (await call("POST", "/api/staff/login", { name, pin })).json.token;
const cmd = (type, payload, token) => call("POST", "/api/cmd", { type, payload }, token);

const cli = (...args) =>
  execFileSync(process.execPath, ["server/backup.mjs", ...args, "--db", DB, "--dir", DIR, "--port", String(PORT)], {
    cwd: ROOT,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

const pass = [];
const check = async (name, fn) => {
  await fn();
  pass.push(name);
};

let child = start();
let code = 0;
try {
  await healthy();
  const waiter = await login("Mesero", "3333");
  const cash = await login("Caja", "2222");
  const admin = await login("Admin", "1111");

  await cmd("settings.update", { settings: { business: { name: "Bar Respaldo", rif: "J-30000000-1" } } }, admin);
  await cmd("table.activate", { tableId: "m-02", mode: "grupal" }, waiter);
  await cmd("item.add", { tableId: "m-02", productId: "p-mojito" }, waiter);
  const pay = await cmd("order.pay", { tableId: "m-02", payments: [{ method: "zelle", amountMinor: 10_000, reference: "Z1" }] }, cash);
  assert.equal(pay.json.ok, true, pay.json.error);
  await call("POST", "/api/fiscal/token", { token: "token-de-imprenta-123" }, admin);
  const before = (await call("GET", "/api/state", null, admin)).json;

  await check("un mesero no puede pedir respaldos", async () => {
    assert.equal((await call("POST", "/api/backup", {}, waiter)).status, 403);
  });

  let made;
  await check("gerencia respalda con el servidor andando", async () => {
    made = await call("POST", "/api/backup", {}, admin);
    assert.equal(made.json.ok, true, JSON.stringify(made.json));
    assert.equal(made.json.encrypted, true);
    assert.match(made.json.last.file, /\.sqlite\.gz\.enc$/);
  });

  await check("el respaldo también queda en la segunda unidad", async () => {
    assert.ok(readdirSync(MIRROR).includes(made.json.last.file));
  });

  await check("el respaldo está cifrado (no se lee el RIF ni el SQLite)", async () => {
    const raw = readFileSync(join(DIR, made.json.last.file));
    assert.equal(raw.subarray(0, 4).toString(), "BLB1");
    assert.equal(raw.includes("SQLite format"), false);
    assert.equal(raw.includes("J-30000000-1"), false);
  });

  await check("el apagado remoto exige el token y no pasa por el túnel", async () => {
    const bad = await fetch(BASE + "/api/control/shutdown", { method: "POST", headers: { "x-control-token": "x".repeat(CONTROL.length) } });
    assert.equal(bad.status, 404);
    const tunnel = await fetch(BASE + "/api/control/shutdown", {
      method: "POST",
      headers: { "x-control-token": CONTROL, "cf-connecting-ip": "203.0.113.5" },
    });
    assert.equal(tunnel.status, 404);
    assert.ok((await fetch(BASE + "/api/health")).ok);
  });

  await check("no se restaura con el servidor andando", async () => {
    assert.throws(() => cli("restore", made.json.last.file), /deténlo/);
  });

  await cmd("table.activate", { tableId: "m-04", mode: "grupal" }, waiter);
  const countBefore = readdirSync(DIR).filter((f) => f.endsWith(".enc")).length;
  await stop(child);

  await check("al apagar no repite el respaldo si todavía no toca", async () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith(".enc"));
    assert.equal(files.length, countBefore);
  });

  // Se pierde el PC de caja: solo queda la copia de la unidad externa.
  rmSync(DB, { force: true });
  rmSync(DB + "-wal", { force: true });
  rmSync(DB + "-shm", { force: true });
  rmSync(DIR, { recursive: true, force: true });
  mkdirSync(DIR);
  const copy = join(MIRROR, made.json.last.file);

  await check("con la clave equivocada no se restaura", async () => {
    assert.throws(
      () =>
        execFileSync(process.execPath, ["server/backup.mjs", "restore", copy, "--db", DB, "--port", String(PORT)], {
          cwd: ROOT,
          env: { ...env, BARRALAN_BACKUP_KEY: "otra" },
          stdio: ["ignore", "pipe", "pipe"],
        }),
      /Command failed/,
    );
    assert.equal(existsSync(DB), false);
  });

  await check("un archivo dañado no pisa la base", async () => {
    const bad = join(TMP, "malo.sqlite.gz.enc");
    const raw = readFileSync(copy);
    raw[raw.length - 5] ^= 0xff;
    writeFileSync(bad, raw);
    assert.throws(() => cli("restore", bad));
    assert.equal(existsSync(DB), false);
  });

  let ms = 0;
  await check("restaura desde la unidad externa en segundos", async () => {
    const t0 = Date.now();
    const out = cli("restore", copy);
    ms = Date.now() - t0;
    assert.match(out, /restaurado/);
    assert.ok(ms < 30_000);
  });

  child = start();
  await healthy();
  const admin2 = await login("Admin", "1111");
  const after = (await call("GET", "/api/state", null, admin2)).json;

  await check("vuelven las ventas, los correlativos y los ajustes", async () => {
    const docs = (s) =>
      Object.values(s.orders)
        .map((o) => o.document?.number)
        .filter(Boolean)
        .sort();
    assert.deepEqual(docs(after), docs(before));
    assert.equal(after.settings.business.rif, "J-30000000-1");
    assert.equal(after.mesas.find((m) => m.id === "m-02").status, "closed");
  });

  await check("la bitácora restaurada está íntegra", async () => {
    const v = await call("GET", "/api/audit/verify", null, admin2);
    assert.equal(v.json.ok, true);
  });

  await check("el token fiscal sigue legible con la llave del local", async () => {
    assert.equal(after.fiscalStatus.hasToken, true);
  });

  await check("el correlativo sigue donde iba", async () => {
    const w = await login("Mesero", "3333");
    const c = await login("Caja", "2222");
    await cmd("table.activate", { tableId: "m-04", mode: "grupal" }, w);
    await cmd("item.add", { tableId: "m-04", productId: "p-mojito" }, w);
    const r = await cmd("order.pay", { tableId: "m-04", payments: [{ method: "zelle", amountMinor: 10_000 }] }, c);
    assert.equal(r.json.ok, true, r.json.error);
    assert.equal(r.json.state.orders["m-04"].document.number, "00000002");
  });

  const backups = () => readdirSync(DIR).filter((f) => f.endsWith(".enc"));
  await stop(child);
  await check("sin respaldos previos, al apagar se hace uno", async () => {
    assert.equal(backups().length, 1);
  });

  const viejo = new Date(Date.now() - 4 * 24 * 3600e3);
  utimesSync(join(DIR, backups()[0]), viejo, viejo);
  child = start();
  await healthy();
  await stop(child);
  await check("si el último respaldo ya es viejo, al apagar se hace otro", async () => {
    assert.equal(backups().length, 2);
  });

  console.log(pass.map((p) => `✔ ${p}`).join("\n"));
  console.log(`\n${pass.length} pruebas de respaldo OK (restauración en ${ms} ms)`);
} catch (err) {
  console.error(pass.map((p) => `✔ ${p}`).join("\n"));
  console.error("\n✘", err);
  code = 1;
} finally {
  await stop(child);
  rmSync(TMP, { recursive: true, force: true });
  process.exit(code);
}
