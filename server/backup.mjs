// Respaldos de la base: snapshot en caliente, copia cifrada y restauración.
//
//   node server/backup.mjs now      --db data/barralan.sqlite [--dir data/backups]
//   node server/backup.mjs list     [--dir data/backups]
//   node server/backup.mjs restore  ARCHIVO --db data/barralan.sqlite
//
// Con BARRALAN_BACKUP_KEY los respaldos se guardan cifrados (AES-256-GCM).
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

const MAGIC = Buffer.from("BLB1");

function keyFrom(pass, salt) {
  return scryptSync(pass, salt, 32);
}

export function encrypt(data, pass) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFrom(pass, salt), iv);
  const body = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), body]);
}

export function decrypt(data, pass) {
  if (!data.subarray(0, 4).equals(MAGIC)) throw new Error("no es un respaldo cifrado de BarraLAN");
  if (!pass) throw new Error("el respaldo está cifrado: define BARRALAN_BACKUP_KEY");
  const salt = data.subarray(4, 20);
  const iv = data.subarray(20, 32);
  const tag = data.subarray(32, 48);
  const decipher = createDecipheriv("aes-256-gcm", keyFrom(pass, salt), iv);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(data.subarray(48)), decipher.final()]);
  } catch {
    throw new Error("clave de respaldo incorrecta o archivo dañado");
  }
}

function checkDb(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const row = db.prepare("PRAGMA integrity_check").get();
    if (Object.values(row)[0] !== "ok") throw new Error("el respaldo no pasa integrity_check");
    const state = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'app_state'").get();
    if (!state.n) throw new Error("el archivo no es una base de BarraLAN");
  } finally {
    db.close();
  }
}

const stamp = (d = new Date()) => {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${String(d.getMilliseconds()).padStart(3, "0")}`;
};

/** Snapshot consistente de una base abierta (sirve con el servidor andando). */
export function snapshot(db, dir, { pass = process.env.BARRALAN_BACKUP_KEY, mirror = "" } = {}) {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.tmp-${process.pid}-${Date.now()}.sqlite`);
  try {
    db.exec(`VACUUM INTO '${tmp.replaceAll("'", "''")}'`);
    checkDb(tmp);
    let data = gzipSync(readFileSync(tmp));
    const name = `barralan-${stamp()}.sqlite.gz${pass ? ".enc" : ""}`;
    if (pass) data = encrypt(data, pass);
    const out = join(dir, name);
    writeFileSync(out + ".part", data, { mode: 0o600 });
    renameSync(out + ".part", out);
    if (mirror) {
      try {
        mkdirSync(mirror, { recursive: true });
        copyFileSync(out, join(mirror, name));
      } catch (err) {
        return { file: out, bytes: data.length, mirrorError: err.message };
      }
    }
    return { file: out, bytes: data.length };
  } finally {
    rmSync(tmp, { force: true });
  }
}

export function listBackups(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^barralan-\d{8}-\d{6}(\d{3})?\.sqlite\.gz(\.enc)?$/.test(f))
    .sort()
    .reverse()
    .map((f) => ({ name: f, file: join(dir, f), bytes: statSync(join(dir, f)).size }));
}

/** Últimas 24 h completas y uno por día durante 30 días. */
export function prune(dir, now = Date.now()) {
  const days = new Set();
  let removed = 0;
  for (const b of listBackups(dir)) {
    const m = b.name.match(/^barralan-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/);
    const at = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
    const age = now - at;
    const day = `${m[1]}${m[2]}${m[3]}`;
    if (age < 24 * 3600e3) continue;
    if (age < 30 * 24 * 3600e3 && !days.has(day)) {
      days.add(day);
      continue;
    }
    rmSync(b.file);
    removed++;
  }
  return removed;
}

/** Restaura sobre `dbPath`. La base actual queda como .antes-de-restaurar. */
export function restore(file, dbPath, pass = process.env.BARRALAN_BACKUP_KEY) {
  let data = readFileSync(file);
  if (data.subarray(0, 4).equals(MAGIC)) data = decrypt(data, pass);
  const raw = gunzipSync(data);
  const tmp = `${dbPath}.restaurando`;
  writeFileSync(tmp, raw, { mode: 0o600 });
  try {
    checkDb(tmp);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  mkdirSync(dirname(dbPath), { recursive: true });
  if (existsSync(dbPath)) {
    const prev = `${dbPath}.antes-de-restaurar`;
    rmSync(prev, { force: true });
    renameSync(dbPath, prev);
  }
  for (const s of ["-wal", "-shm"]) rmSync(dbPath + s, { force: true });
  renameSync(tmp, dbPath);
  return { db: dbPath, bytes: raw.length };
}

async function serverRunning(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(800) });
    return res.ok ? port : 0;
  } catch {
    return 0;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : fallback;
  };
  const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const dbPath = resolve(ROOT, opt("db", process.env.BARRALAN_DB ?? "data/barralan.sqlite"));
  const dir = resolve(ROOT, opt("dir", process.env.BARRALAN_BACKUP_DIR ?? join(dirname(dbPath), "backups")));
  const [action, target] = args;
  try {
    if (action === "now") {
      const db = new DatabaseSync(dbPath);
      const out = snapshot(db, dir, { mirror: opt("mirror", process.env.BARRALAN_BACKUP_MIRROR ?? "") });
      db.close();
      console.log(`respaldo: ${out.file} (${Math.round(out.bytes / 1024)} KB)`);
    } else if (action === "list") {
      for (const b of listBackups(dir)) console.log(`${b.name}  ${Math.round(b.bytes / 1024)} KB`);
    } else if (action === "restore" && target) {
      const port = await serverRunning(Number(opt("port", process.env.PORT ?? 8080)));
      if (port && !args.includes("--force")) {
        throw new Error(`el servidor está andando en el puerto ${port}: deténlo antes de restaurar`);
      }
      const file = existsSync(target) ? target : join(dir, basename(target));
      const t0 = Date.now();
      const out = restore(file, dbPath);
      console.log(`restaurado ${basename(file)} → ${out.db} en ${Date.now() - t0} ms`);
    } else {
      console.log("uso: backup.mjs now | list | restore ARCHIVO  [--db RUTA] [--dir CARPETA]");
      process.exitCode = 2;
    }
  } catch (err) {
    console.error(`error: ${err.message}`);
    process.exitCode = 1;
  }
}
