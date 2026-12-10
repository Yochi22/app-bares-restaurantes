#!/usr/bin/env node
// Gestión de personal desde la consola del servidor (no necesita la app abierta).
//
//   node server/staff.mjs list
//   node server/staff.mjs add  --name "Ana" --role admin --pin 482915
//   node server/staff.mjs pin  --name "Ana" --pin 771204
//   node server/staff.mjs off  --name "Luis"      (desactiva y cierra sus sesiones)
//   node server/staff.mjs on   --name "Luis"
//   node server/staff.mjs verify                  (comprueba la bitácora encadenada)
//
// Opciones: --db RUTA (por defecto data/barralan.sqlite o $BARRALAN_DB)
// Roles: admin | manager | cashier | waiter
import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes, randomUUID, scryptSync } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const cmd = argv[0];
const opt = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const DB_PATH = resolve(ROOT, opt("db") ?? process.env.BARRALAN_DB ?? "data/barralan.sqlite");
const ROLES = ["admin", "manager", "cashier", "waiter"];

function fail(msg) {
  console.error(`✖ ${msg}`);
  process.exit(1);
}

if (!existsSync(DB_PATH)) fail(`No existe la base de datos ${DB_PATH}. Arranca el servidor una vez primero.`);
const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA busy_timeout = 5000");

const hashPin = (pin) => {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${scryptSync(String(pin), salt, 32).toString("hex")}`;
};
const needPin = (pin, role) => {
  const min = role === "manager" || role === "admin" ? 6 : 4;
  if (!new RegExp(`^\\d{${min},8}$`).test(String(pin ?? ""))) fail(`El PIN debe tener de ${min} a 8 dígitos (--pin 482915).`);
  if (/^(\d)\1+$/.test(pin) || "0123456789".includes(pin) || "9876543210".includes(pin)) {
    fail("PIN demasiado obvio (repetido o consecutivo). Elige otro.");
  }
  return pin;
};
const byName = (name) => {
  if (!name) fail("Falta --name");
  const user = db.prepare("SELECT * FROM staff_users WHERE name = ?").get(name);
  if (!user) fail(`No hay nadie llamado "${name}".`);
  return user;
};
const closeSessions = (name) => db.prepare("DELETE FROM staff_sessions WHERE name = ? COLLATE NOCASE").run(name);

switch (cmd) {
  case "list": {
    const rows = db.prepare("SELECT name, role, active, locked_until FROM staff_users ORDER BY role, name").all();
    if (rows.length === 0) console.log("(sin personal)");
    for (const r of rows) {
      const lock = r.locked_until > Date.now() ? "  [bloqueado]" : "";
      console.log(`${r.active ? "●" : "○"} ${r.name.padEnd(24)} ${r.role}${lock}`);
    }
    break;
  }
  case "add": {
    const name = String(opt("name") ?? "").trim();
    const role = opt("role");
    if (name.length < 2) fail("Falta --name (mínimo 2 letras).");
    if (!ROLES.includes(role)) fail(`--role debe ser uno de: ${ROLES.join(", ")}`);
    const pin = needPin(opt("pin"), role);
    if (db.prepare("SELECT 1 FROM staff_users WHERE name = ?").get(name)) fail(`Ya existe "${name}".`);
    db.prepare("INSERT INTO staff_users (id, name, role, pin_hash, created_at) VALUES (?, ?, ?, ?, ?)").run(
      `usr-${randomUUID().slice(0, 8)}`,
      name.slice(0, 40),
      role,
      hashPin(pin),
      Date.now(),
    );
    console.log(`✔ ${name} (${role}) creado. Entra en la app con su nombre y PIN.`);
    break;
  }
  case "pin": {
    const user = byName(opt("name"));
    const pin = needPin(opt("pin"), user.role);
    db.prepare("UPDATE staff_users SET pin_hash = ?, failed = 0, locked_until = 0 WHERE id = ?").run(hashPin(pin), user.id);
    closeSessions(user.name);
    console.log(`✔ PIN de ${user.name} cambiado; sus sesiones abiertas se cerraron.`);
    break;
  }
  case "off":
  case "on": {
    const user = byName(opt("name"));
    db.prepare("UPDATE staff_users SET active = ? WHERE id = ?").run(cmd === "on" ? 1 : 0, user.id);
    if (cmd === "off") closeSessions(user.name);
    console.log(`✔ ${user.name} ${cmd === "on" ? "activado" : "desactivado (sesiones cerradas)"}.`);
    break;
  }
  case "verify": {
    let prev = "0".repeat(64);
    let n = 0;
    for (const row of db.prepare("SELECT * FROM audit_log ORDER BY seq").iterate()) {
      const hash = createHash("sha256").update(`${prev}|${row.at}|${row.actor}|${row.action}|${row.entity}`).digest("hex");
      if (row.prev_hash !== prev || row.entry_hash !== hash) fail(`Bitácora ALTERADA en la entrada #${row.seq}.`);
      prev = row.entry_hash;
      n++;
    }
    console.log(`✔ Bitácora íntegra (${n} entradas).`);
    break;
  }
  default:
    console.log("Uso: node server/staff.mjs list | add | pin | off | on | verify   (ver cabecera del archivo)");
    process.exit(cmd ? 1 : 0);
}
db.close();
