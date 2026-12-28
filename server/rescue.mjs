// Modo rescate: los datos del local no se pueden leer.
//
// Antes se arrancaba con un local vacío y se escribía encima. Ahora no se toca
// nada: se explica qué pasó y, solo desde la propia PC de caja, se puede
// restaurar un respaldo con un botón. Al terminar, el servidor sigue arrancando.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { listBackups, restore } from "./backup.mjs";

const CORRUPT = new Set([11, 26]); // SQLITE_CORRUPT, SQLITE_NOTADB
/** ¿El error de SQLite es un archivo dañado? (no: disco lleno, permisos, bloqueado) */
export const isCorrupt = (err) => CORRUPT.has((err?.errcode ?? 0) & 0xff);

/** Devuelve el motivo si los datos están dañados, o null si se pueden usar. */
export function damageOf(db) {
  const check = Object.values(db.prepare("PRAGMA quick_check(1)").get())[0];
  if (check !== "ok") return `la base no pasa la revisión (${check})`;
  const has = (table) => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  if (!has("app_state")) return null; // instalación nueva
  const row = db.prepare("SELECT json FROM app_state WHERE id = 1").get();
  if (!row) return has("audit_log") && db.prepare("SELECT 1 FROM audit_log LIMIT 1").get() ? "falta el estado del local" : null;
  try {
    const s = JSON.parse(row.json);
    if (Array.isArray(s.mesas) && Array.isArray(s.products) && s.orders) return null;
  } catch {
    /* sigue abajo */
  }
  return "el estado del local está incompleto";
}

/** Copia de lo dañado (con su -wal) por si un técnico puede recuperar algo. */
function keepDamaged(dbPath) {
  const dir = join(dirname(dbPath), `datos-dañados-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  mkdirSync(dir, { recursive: true });
  for (const s of ["", "-wal", "-shm"]) if (existsSync(dbPath + s)) copyFileSync(dbPath + s, join(dir, basename(dbPath) + s));
  return dir;
}

const esc = (t) => String(t).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const when = (name) => {
  const m = /^barralan-(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)/.exec(name);
  return m ? `${m[3]}/${m[2]}/${m[1]} a las ${m[4]}:${m[5]}` : name;
};

function page(reason, backups) {
  const rows = backups
    .slice(0, 15)
    .map((b, i) => `<li><span>${esc(when(b.name))}${i === 0 ? " <b>(el más reciente)</b>" : ""}</span><button data-file="${esc(b.name)}">Restaurar</button></li>`)
    .join("");
  return `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>BarraLAN · Rescate</title>
<style>body{margin:0;background:#f6f7f9;color:#0f172a;font:16px/1.5 system-ui,sans-serif}main{max-width:620px;margin:8vh auto;padding:0 20px}
h1{font-size:24px}ul{list-style:none;padding:0;border:1px solid #e2e8f0;border-radius:12px;background:#fff}li{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px 16px}
li+li{border-top:1px solid #e2e8f0}button{border:0;border-radius:8px;background:#10b981;color:#06281d;font:600 14px system-ui;padding:10px 16px;cursor:pointer}button:disabled{opacity:.5}
.warn{background:#fffbeb;border:1px solid #fcd34d;border-radius:12px;padding:12px 16px}small{color:#64748b}</style>
<main><h1>No se pueden leer los datos del local</h1>
<p>BarraLAN se detuvo para no escribir encima. <b>No se ha borrado nada.</b> Suele pasar por un corte de luz o un disco que falla.</p>
<p class="warn">Al restaurar se pierde lo hecho <b>después</b> de ese respaldo: ventas, mesas abiertas y numeración. Si después emitiste facturas fiscales, llama a tu técnico antes de seguir.</p>
${rows ? `<ul>${rows}</ul>` : "<p><b>No hay respaldos en esta PC.</b> Si tienes una copia en un USB, llama a tu técnico.</p>"}
<p id="msg" role="status"></p><p><small>Motivo: ${esc(reason)}. Se guarda una copia de los datos dañados junto a la base.</small></p></main>
<script>
const msg=document.getElementById("msg");
document.querySelectorAll("button").forEach(b=>b.onclick=async()=>{
  if(!confirm("¿Restaurar el respaldo del "+b.previousElementSibling.textContent+"?"))return;
  document.querySelectorAll("button").forEach(x=>x.disabled=true);msg.textContent="Restaurando…";
  try{const r=await(await fetch("/api/rescue",{method:"POST",headers:{"content-type":"application/json","x-rescue":"1"},body:JSON.stringify({file:b.dataset.file})})).json();if(!r.ok)throw Error(r.error)}
  catch(e){msg.textContent="No se pudo: "+e.message;document.querySelectorAll("button").forEach(x=>x.disabled=false);return}
  msg.textContent="Listo. Abriendo la caja…";
  setInterval(async()=>{try{if((await fetch("/api/health")).ok)location.href="/caja"}catch{}},700);
});
</script></html>`;
}

/** Atiende la pantalla de rescate hasta que se restaure un respaldo sano. */
export function rescue({ reason, dbPath, backupDir, port, host, isLocal, parentPid }) {
  console.error(`⚠ DATOS DAÑADOS: ${reason}. No se escribió nada. Abre http://localhost:${port} en la PC de caja para restaurar un respaldo.`);
  return new Promise((done) => {
    const watch = setInterval(() => {
      if (parentPid > 0 && process.ppid !== parentPid) process.exit(0);
    }, 2000);
    const server = createServer((req, res) => {
      const send = (status, type, body) => {
        res.writeHead(status, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store", "x-frame-options": "DENY", connection: "close" });
        res.end(body);
      };
      const json = (status, body) => send(status, "application/json", JSON.stringify(body));
      const local = isLocal(req);
      if (req.method === "POST" && req.url === "/api/rescue") {
        // La cabecera propia impide que otra página web lo dispare desde el navegador de la caja.
        if (!local || req.headers["x-rescue"] !== "1") return json(403, { ok: false, error: "solo desde la PC de caja" });
        let raw = "";
        req.on("data", (c) => (raw = (raw + c).slice(0, 2000)));
        req.on("end", () => {
          try {
            const backup = listBackups(backupDir).find((b) => b.name === JSON.parse(raw).file);
            if (!backup) throw new Error("respaldo no encontrado");
            const kept = keepDamaged(dbPath);
            restore(backup.file, dbPath);
            const db = new DatabaseSync(dbPath);
            const still = damageOf(db);
            db.close();
            if (still) throw new Error(`ese respaldo también está dañado (${still}); prueba con otro`);
            console.error(`Restaurado ${backup.name}. Lo dañado quedó en ${kept}`);
            json(200, { ok: true });
            clearInterval(watch);
            server.close(() => done());
            server.closeIdleConnections();
          } catch (err) {
            json(200, { ok: false, error: err.message });
          }
        });
        return;
      }
      if (String(req.url).startsWith("/api/")) return json(503, { ok: false, error: "la caja está en mantenimiento", rescue: true });
      if (!local) return send(503, "text/html", '<!doctype html><meta charset="utf-8"><p style="font:18px system-ui;padding:40px">Volvemos en unos minutos. Pide al mesero.');
      return send(200, "text/html", page(reason, listBackups(backupDir)));
    });
    server.on("error", (err) => {
      console.error("no se pudo abrir el modo rescate:", err.message);
      process.exit(1);
    });
    server.listen(port, host);
  });
}
