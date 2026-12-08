// Test de seguridad del servidor en modo `--prod`.
// Uso: node server/security-test.mjs
//
// Arranca una instancia endurecida (como quedará en el VPS) y comprueba que no
// filtre datos, que limite la fuerza bruta y que rechace lo que debe rechazar.
import { spawn } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const PORT = 8113;
const DB = join(ROOT, "data", "security.sqlite");
const DB2 = join(ROOT, "data", "security-ttl.sqlite");
const BASE = `http://127.0.0.1:${PORT}`;
const ORIGIN = "https://barra.test";

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function cleanDb(file = DB) {
  for (const suffix of ["", "-wal", "-shm"]) {
    const target = file + suffix;
    for (let attempt = 0; attempt < 20; attempt++) {
      if (!existsSync(target)) break;
      try {
        rmSync(target);
        break;
      } catch {
        sleepSync(150);
      }
    }
  }
}

cleanDb();
cleanDb(DB2);

function startServer({ port = PORT, ttl = null, db = DB } = {}) {
  const args = ["server/index.mjs", "--prod", "--demo", "--port", String(port), "--db", db, "--origin", ORIGIN];
  if (ttl) args.push("--staff-ttl", ttl);
  const child = spawn(process.execPath, args, {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, BARRALAN_ALLOW_DEMO_PROD: "1" },
  });
  let stderr = "";
  child.stderr.on("data", (d) => {
    stderr += d.toString();
  });
  return { child, getStderr: () => stderr };
}

function killAndWait(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  const done = new Promise((r) => child.once("exit", r));
  child.kill();
  return done;
}

async function waitHealthy(base = BASE, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return await res.json();
    } catch {
      /* aún arrancando */
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error("el servidor no respondió a /api/health");
}

async function post(path, body, staff) {
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(staff ? { "x-staff-token": staff } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

/** Petición cruda (fetch() de Node no admite TRACE). */
function rawRequest(method, path) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(`${BASE}${path}`, { method }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.end();
  });
}

const pass = [];
const check = (name, fn) => {
  fn();
  pass.push(name);
};

const { child, getStderr } = startServer();
let exitCode = 0;
let secondChild = null;

try {
  const health = await waitHealthy();

  const viaTunnel = await fetch(`${BASE}/api/health`, { headers: { "cf-connecting-ip": "198.51.100.7" } }).then((r) => r.json());
  check("/api/health no expone las IP internas del local a través del túnel", () => {
    assert.equal(health.ok, true);
    assert.equal(Array.isArray(viaTunnel.urls), true);
    assert.equal(viaTunnel.urls.length, 0);
  });

  // 1. Cabeceras de seguridad en la app.
  const html = await fetch(`${BASE}/`);
  const h = html.headers;
  check("la app se sirve con cabeceras de seguridad", () => {
    assert.equal(h.get("x-content-type-options"), "nosniff");
    assert.equal(h.get("x-frame-options"), "SAMEORIGIN");
    assert.equal(h.get("referrer-policy"), "same-origin");
    assert.equal(h.get("x-robots-tag"), "noindex, nofollow");
  });
  check("CSP y HSTS activos en modo producción", () => {
    const csp = h.get("content-security-policy") ?? "";
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /object-src 'none'/);
    assert.match(csp, /frame-ancestors 'self'/);
    assert.equal(csp.includes("unsafe-eval"), false);
    assert.match(h.get("strict-transport-security") ?? "", /max-age=\d+/);
  });
  const body = await html.text();
  check("el HTML no filtra rutas internas", () => {
    assert.equal(body.includes("server/index.mjs"), false);
  });

  // 1b. La app se sirve igual para las rutas del cliente y del panel.
  const spa = await fetch(`${BASE}/m/01`);
  const spaText = await spa.text();
  check("las rutas del cliente (SPA) devuelven la app", () => {
    assert.equal(spa.status, 200);
    assert.equal(spaText.includes('id="root"'), true);
  });
  const assetPath = body.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  assert.ok(assetPath, "no se encontró el bundle en el HTML servido");
  const asset = await fetch(`${BASE}${assetPath}`);
  check("los assets se sirven con caché inmutable y nosniff", () => {
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get("cache-control") ?? "", /immutable/);
    assert.equal(asset.headers.get("x-content-type-options"), "nosniff");
  });

  // 2. CORS: nadie de fuera puede leer la API desde su web.
  const evil = await fetch(`${BASE}/api/health`, { headers: { origin: "https://evil.example" } });
  check("CORS rechaza orígenes ajenos", () => {
    assert.equal(evil.headers.get("access-control-allow-origin"), null);
  });
  const own = await fetch(`${BASE}/api/health`, { headers: { origin: ORIGIN } });
  check("CORS permite el dominio declarado", () => {
    assert.equal(own.headers.get("access-control-allow-origin"), ORIGIN);
  });

  // 3. La vista pública no filtra nada sensible.
  const publicState = await fetch(`${BASE}/api/state`).then((r) => r.json());
  check("la vista pública no incluye tokens, PIN ni cuentas", () => {
    const raw = JSON.stringify(publicState);
    assert.equal(raw.includes("clientToken"), false);
    assert.equal(raw.includes("joinCode"), false);
    assert.equal(Object.keys(publicState.drafts).length, 0);
    assert.equal(Object.keys(publicState.orders).length, 0);
    assert.equal(publicState.audit.length, 0);
    assert.equal(publicState.scope, "public");
  });

  // 4. Credenciales inválidas se rechazan (no degradan a vista pública).
  const badState = await fetch(`${BASE}/api/state`, { headers: { "x-staff-token": "falso" } });
  check("un token de personal inválido devuelve 401", () => assert.equal(badState.status, 401));
  const badQuery = await fetch(`${BASE}/api/state?staff=falso`).then((r) => r.json());
  check("un token de personal en la URL se ignora (solo vista pública)", () => assert.equal(badQuery.scope, "public"));
  const badSse = await fetch(`${BASE}/api/events?ticket=falso`);
  check("SSE con ticket de personal inválido devuelve 401", () => assert.equal(badSse.status, 401));

  // 5. Sin sesión no se puede operar en mesas.
  const noStaff = await post("/api/cmd", { type: "pin.rotate", payload: { tableId: "m-03" } });
  check("comando de personal sin sesión devuelve 401", () => assert.equal(noStaff.status, 401));
  const unknown = await post("/api/cmd", { type: "no.existe", payload: {} });
  check("comando desconocido se rechaza", () => assert.equal(unknown.json.ok, false));

  // 6. Sesión de personal válida.
  const login = await post("/api/staff/login", { name: "Gerente", pin: "4444" });
  assert.equal(login.json.ok, true, "login de personal para el resto de pruebas");
  const staffToken = login.json.token;

  // 7. La demo no se puede reiniciar con datos reales.
  const resetRoute = await post("/api/demo/reset", {}, staffToken);
  check("la ruta de reinicio de demo no existe en producción", () => assert.equal(resetRoute.status, 404));
  const resetCmd = await post("/api/cmd", { type: "demo.reset", payload: {} }, staffToken);
  check("el comando demo.reset se rechaza en producción", () => assert.equal(resetCmd.json.ok, false));

  // 7b. La tasa del día: la carga gerencia; caja y anónimos no la tocan.
  const cashierLogin = await post("/api/staff/login", { name: "Caja", pin: "2222" });
  const cashierToken = cashierLogin.json.token;
  assert.ok(cashierToken, "sesión de caja para probar el permiso de la tasa");
  const waiterLogin = await post("/api/staff/login", { name: "Mesero", pin: "3333" });
  const waiterToken = waiterLogin.json.token;
  assert.ok(waiterToken, "sesión de mesero para probar la asignación de mesas");

  // 8. Path traversal y archivos del servidor.
  for (const badPath of ["/..%2fserver/index.mjs", "/%2e%2e/server/index.mjs", "/../package.json"]) {
    const res = await fetch(`${BASE}${badPath}`);
    const text = await res.text();
    check(`path traversal bloqueado: ${badPath}`, () => {
      assert.ok(res.status >= 400, `estado ${res.status}`);
      assert.equal(text.includes("#!/usr/bin/env node"), false);
      assert.equal(text.includes('"dependencies"'), false);
    });
  }
  const serverFile = await fetch(`${BASE}/server/index.mjs`);
  check("los archivos del servidor no se sirven", () => assert.equal(serverFile.status, 404));

  // 9. Métodos peligrosos fuera.
  const trace = await rawRequest("TRACE", "/");
  check("TRACE se rechaza en la app", () => assert.equal(trace, 405));
  const put = await fetch(`${BASE}/api/state`, { method: "PUT" });
  check("PUT se rechaza en la API", () => assert.equal(put.status, 405));

  // 10. Fuerza bruta del PIN: 15 intentos y se corta.
  let lastStatus = 0;
  for (let i = 0; i < 16; i++) {
    const res = await post("/api/join", { tableId: "03", code: String(1000 + i) });
    lastStatus = res.status;
  }
  check("el PIN se bloquea tras 15 intentos", () => assert.equal(lastStatus, 429));

  // 11. Inyección en la referencia de mesa.
  const injection = await post("/api/join", { tableId: "' OR 1=1 --", code: "1234" });
  check("la referencia de mesa no permite inyección", () => assert.equal(injection.json.ok, false));

  // 12. Roles y altas de personal.
  const badRole = await post("/api/staff/login", { role: "admin", name: "intruso" });
  check("pedir un rol sin PIN no abre sesión de personal", () => assert.equal(badRole.status, 401));

  let lastLogin = 0;
  for (let i = 0; i < 11; i++) {
    const res = await post("/api/staff/login", { name: `spam-${i}`, pin: "0000" });
    lastLogin = res.status;
  }
  check("los intentos de login se limitan por IP", () => assert.equal(lastLogin, 429));

  // 13. Payload gigante rechazado.
  let hugeAccepted = false;
  try {
    const res = await fetch(`${BASE}/api/cmd`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-staff-token": staffToken },
      body: JSON.stringify({ type: "audit.note", payload: { blob: "x".repeat(9_000_000) } }),
    });
    hugeAccepted = res.status === 200;
  } catch {
    hugeAccepted = false; // el servidor corta la conexión: también es correcto
  }
  check("un payload de 9 MB se rechaza", () => assert.equal(hugeAccepted, false));

  // 14. La sesión de personal sigue viva tras los ataques.
  const stillOk = await post("/api/cmd", { type: "audit.note", payload: { action: "qa.prueba" } }, staffToken);
  check("el servidor sigue operativo después de los ataques", () => assert.equal(stillOk.json.ok, true));

  // 14b. La tasa del día es cosa de gerencia: caja y anónimos no la tocan.
  const anonRate = await post("/api/cmd", { type: "rate.set", payload: { bsPerUsd: 36.5 } });
  check("la tasa del día exige sesión de personal", () => assert.equal(anonRate.status, 401));

  const cashierRate = await post("/api/cmd", { type: "rate.set", payload: { bsPerUsd: 36.5 } }, cashierToken);
  check("caja no puede cambiar la tasa (solo gerencia)", () => {
    assert.equal(cashierRate.json.ok, false);
    assert.match(cashierRate.json.error, /gerencia/i);
  });

  const badRate = await post("/api/cmd", { type: "rate.set", payload: { bsPerUsd: "mucho" } }, staffToken);
  check("una tasa que no es número se rechaza", () => assert.equal(badRate.json.ok, false));

  const hugeRate = await post("/api/cmd", { type: "rate.set", payload: { bsPerUsd: 1e12 } }, staffToken);
  check("una tasa absurda se rechaza", () => assert.equal(hugeRate.json.ok, false));

  const okRate = await post("/api/cmd", { type: "rate.set", payload: { bsPerUsd: 36.5 } }, staffToken);
  check("gerencia sí puede cargar la tasa del día", () => {
    assert.equal(okRate.json.ok, true);
    assert.equal(okRate.json.state.rate.bsPerUsdMicro, 365000);
  });

  // 14c. Quién puede quedarse con una mesa: mesero y caja sí (son personal), visitante no.
  const anonAssign = await post("/api/cmd", { type: "table.assign", payload: { tableId: "m-03", waiter: "Intruso" } });
  check("asignar una mesa exige sesión de personal", () => assert.equal(anonAssign.status, 401));

  const waiterAssign = await post("/api/cmd", { type: "table.assign", payload: { tableId: "m-03", waiter: "Mesero QA" } }, waiterToken);
  check("el mesero puede tomar una mesa (queda en auditoría)", () => {
    assert.equal(waiterAssign.json.ok, true);
    assert.equal(waiterAssign.json.state.mesas.find((m) => m.id === "m-03").waiter, "Mesero QA");
    assert.ok(waiterAssign.json.state.audit.some((a) => a.action.includes("mesa.asignar")));
  });

  const cashierAssign = await post("/api/cmd", { type: "table.assign", payload: { tableId: "m-03", waiter: "" } }, cashierToken);
  check("caja puede liberar una mesa (relevo de turno)", () => {
    assert.equal(cashierAssign.json.ok, true);
    assert.equal(cashierAssign.json.state.mesas.find((m) => m.id === "m-03").waiter, undefined);
  });

  const ghostTable = await post("/api/cmd", { type: "table.assign", payload: { tableId: "m-99", waiter: "X" } }, staffToken);
  check("asignar una mesa inexistente se rechaza", () => assert.equal(ghostTable.json.ok, false));

  const longWaiter = await post("/api/cmd", { type: "table.assign", payload: { tableId: "m-03", waiter: "x".repeat(200) } }, staffToken);
  check("el nombre del mesero se recorta a 40 caracteres", () => {
    assert.equal(longWaiter.json.ok, true);
    assert.equal(longWaiter.json.state.mesas.find((m) => m.id === "m-03").waiter.length, 40);
  });

  // 15. El push en vivo no filtra nada a un visitante anónimo.
  const sse = await fetch(`${BASE}/api/events`);
  const reader = sse.body.getReader();
  const first = await reader.read();
  const text = new TextDecoder().decode(first.value ?? new Uint8Array());
  check("el primer evento SSE es la vista pública", () => {
    assert.equal(sse.status, 200);
    assert.equal(text.includes('"scope":"public"'), true);
    assert.equal(text.includes("clientToken"), false);
    assert.equal(text.includes("joinCode"), false);
  });
  reader.cancel().catch(() => {});

  // 16. Caducidad de la sesión de personal (instancia aparte con TTL de 2 s).
  const second = startServer({ port: PORT + 1, ttl: "2000", db: DB2 });
  secondChild = second.child;
  try {
    const base2 = `http://127.0.0.1:${PORT + 1}`;
    await waitHealthy(base2);
    const l = await fetch(`${base2}/api/staff/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Caja", pin: "2222" }),
    }).then((r) => r.json());
    const fresh = await fetch(`${base2}/api/state`, { headers: { "x-staff-token": l.token } });
    check("la sesión de personal es válida al abrirse", () => assert.equal(fresh.status, 200));
    await new Promise((r) => setTimeout(r, 2300));
    const expired = await fetch(`${base2}/api/state`, { headers: { "x-staff-token": l.token } });
    check("una sesión de personal caducada devuelve 401", () => assert.equal(expired.status, 401));
    const expiredCmd = await fetch(`${base2}/api/cmd`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-staff-token": l.token },
      body: JSON.stringify({ type: "pin.rotate", payload: { tableId: "m-03" } }),
    });
    check("una sesión caducada ya no ejecuta comandos", () => assert.equal(expiredCmd.status, 401));
  } finally {
    await killAndWait(second.child);
  }
} catch (err) {
  exitCode = 1;
  console.error("\n✘ FALLÓ:", err.message);
  const serverErr = getStderr();
  if (serverErr) console.error("servidor:", serverErr.slice(0, 800));
} finally {
  await killAndWait(child);
  await killAndWait(secondChild);
  await new Promise((r) => setTimeout(r, 400));
  cleanDb();
  cleanDb(DB2);
  if (exitCode === 0) {
    console.log(`\n✔ ${pass.length} comprobaciones de seguridad OK`);
    for (const name of pass) console.log(`  ✔ ${name}`);
  } else {
    console.log(`\n  ${pass.length} comprobaciones pasaron antes del fallo`);
  }
  process.exit(exitCode);
}
