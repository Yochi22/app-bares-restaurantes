// Prueba de carga: un local lleno en hora pico, con semanas de ventas encima.
// Uso: node server/load-test.mjs [--orders 3000] [--seconds 30]
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? Number(argv[i + 1]) : fallback;
};
const HISTORY = opt("orders", 3000);
const SECONDS = opt("seconds", 30);
const TABLES = 30;
const WAITERS = 10;
const CASHIERS = 2;
const PHONES = 60;
const PORT = 8131;
const TMP = join(ROOT, "data", "load-test");
rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });

const agent = new http.Agent({ keepAlive: true, maxSockets: 256 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function request(method, path, body, { token, ip } = {}) {
  return new Promise((resolveReq, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        host: "127.0.0.1",
        port: PORT,
        method,
        path,
        agent,
        headers: {
          ...(data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {}),
          ...(token ? { "x-staff-token": token } : {}),
          "x-forwarded-for": ip ?? "10.0.0.1",
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const raw = Buffer.concat(chunks);
          let json = null;
          try {
            json = JSON.parse(raw.toString());
          } catch {}
          resolveReq({ status: res.statusCode, json, bytes: raw.length });
        });
      },
    );
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

const latencies = [];
const failures = new Map();
async function cmd(type, payload, who) {
  const t0 = performance.now();
  const query = who.table ? `?m=${who.table}&t=${who.tableToken}` : "";
  const res = await request("POST", `/api/cmd${query}`, { type, payload }, who).catch((err) => ({ status: 0, json: { error: err.message } }));
  latencies.push(performance.now() - t0);
  if (res.status !== 200 || !res.json?.ok) {
    const key = `${type}: ${res.status} ${res.json?.error ?? ""}`;
    failures.set(key, (failures.get(key) ?? 0) + 1);
  }
  return res;
}

function openStream(path, ip) {
  const stream = { events: 0, bytes: 0, lastVersion: 0, closed: false };
  const req = http.get({ host: "127.0.0.1", port: PORT, path, headers: { "x-forwarded-for": ip } }, (res) => {
    if (res.statusCode !== 200) {
      stream.closed = true;
      stream.status = res.statusCode;
      res.resume();
      return;
    }
    let buf = "";
    res.setEncoding("utf8");
    res.on("data", (chunk) => {
      stream.bytes += chunk.length;
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const line = block.split("\n").find((l) => l.startsWith("data: "));
        if (!line) continue;
        stream.events++;
        const m = line.match(/"version":(\d+)/);
        if (m) stream.lastVersion = Number(m[1]);
      }
    });
    res.on("close", () => (stream.closed = true));
  });
  req.on("error", () => (stream.closed = true));
  stream.close = () => req.destroy();
  return stream;
}

const pct = (arr, p) => {
  const s = [...arr].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] : 0;
};
const ms = (n) => `${n.toFixed(1)} ms`;
const kb = (n) => `${(n / 1024).toFixed(0)} KB`;

const server = spawn(
  process.execPath,
  ["server/index.mjs", "--demo", "--trust-proxy", "--port", String(PORT), "--db", join(TMP, "carga.sqlite"), "--backup-every", "0"],
  { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, BARRALAN_ALLOW_DEMO_PROD: "1" } },
);
let code = 0;
try {
  for (let i = 0; i < 100; i++) {
    if ((await request("GET", "/api/health").catch(() => null))?.status === 200) break;
    await sleep(100);
  }
  const login = async (name, pin, ip) => ({ token: (await request("POST", "/api/staff/login", { name, pin }, { ip })).json.token, ip });
  const admin = await login("Admin", "1111", "10.0.1.1");
  for (let i = 0; i < TABLES; i++) await cmd("table.create", { capacity: 4 }, admin);
  let state = (await request("GET", "/api/state", null, admin)).json;
  const products = state.products.filter((p) => p.active !== false).map((p) => p.id);
  const tables = state.mesas.map((m) => m.id);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

  // 1) Historial: semanas de ventas cobradas.
  const waiter0 = await login("Mesero", "3333", "10.0.2.1");
  const cashier0 = await login("Caja", "2222", "10.0.3.1");
  const t0 = performance.now();
  const sizes = [];
  for (let n = 1; n <= HISTORY; n++) {
    const table = tables[n % tables.length];
    const ipN = `10.9.${Math.floor(n / 250) % 250}.${(n % 250) + 1}`;
    const w0 = { token: waiter0.token, ip: ipN };
    const c0 = { token: cashier0.token, ip: ipN };
    const current = state.orders?.[table];
    if (!current || current.status !== "open") await cmd("table.activate", { tableId: table, mode: "grupal" }, w0);
    for (let k = 0; k < 4; k++) await cmd("item.add", { tableId: table, productId: pick(products) }, w0);
    const res = await cmd("order.pay", { tableId: table, payments: [{ method: "zelle", amountMinor: 1_000_000 }] }, c0);
    if (res.json?.state) state = res.json.state;
    if (n % 100 === 0 || n === HISTORY) {
      const full = await request("GET", "/api/state", null, admin);
      sizes.push({ orders: n, bytes: full.bytes, avg: pct(latencies.slice(-200), 50) });
      console.log(`  ${n} cuentas: ${kb(full.bytes)}, ${ms(pct(latencies.slice(-200), 50))}, ${((performance.now() - t0) / 1000).toFixed(0)} s`);
    }
  }
  const historySec = (performance.now() - t0) / 1000;
  console.log(`Historial: ${HISTORY} cuentas cobradas en ${historySec.toFixed(1)} s`);
  for (const s of sizes) console.log(`  con ${String(s.orders).padStart(5)} cuentas → estado de personal ${kb(s.bytes)}, comando típico ${ms(s.avg)}`);
  latencies.length = 0;
  failures.clear();

  // 2) Hora pico: todos a la vez.
  for (const table of tables) await cmd("table.activate", { tableId: table, mode: "grupal" }, { token: waiter0.token, ip: "10.0.6.1" });
  state = (await request("GET", "/api/state", null, admin)).json;
  const waiters = [];
  for (let i = 0; i < WAITERS; i++) waiters.push(await login("Mesero", "3333", `10.0.4.${i + 1}`));
  const cashiers = [];
  for (let i = 0; i < CASHIERS; i++) cashiers.push(await login("Caja", "2222", `10.0.5.${i + 1}`));
  const phones = [];
  for (let i = 0; i < PHONES; i++) {
    const mesa = state.mesas[i % state.mesas.length];
    const ip = `10.1.${Math.floor(i / 200)}.${(i % 200) + 1}`;
    const join = await request("POST", "/api/join", { tableId: mesa.id, code: mesa.joinCode }, { ip });
    phones.push({ ip, table: mesa.id, tableToken: join.json?.token });
  }
  const streams = [];
  for (const s of [...waiters, ...cashiers]) {
    const ticket = (await request("POST", "/api/events/ticket", {}, s)).json.ticket;
    streams.push({ kind: "personal", s: openStream(`/api/events?ticket=${ticket}&rev=`, s.ip) });
  }
  for (const p of phones) streams.push({ kind: "cliente", s: openStream(`/api/events?m=${p.table}&t=${p.tableToken}&rev=`, p.ip) });
  await sleep(500);

  const end = Date.now() + SECONDS * 1000;
  const loops = [];
  let sent = 0;
  for (const w of waiters) {
    loops.push(
      (async () => {
        while (Date.now() < end) {
          const table = pick(tables);
          const r = await cmd("item.add", { tableId: table, productId: pick(products) }, w);
          sent++;
          const items = r.json?.state?.orders?.[table]?.items ?? [];
          const pending = items.find((it) => it.status === "pending");
          if (pending && Math.random() < 0.5) await cmd("item.serve", { tableId: table, itemId: pending.id }, w);
          await sleep(400 + Math.random() * 400);
        }
      })(),
    );
  }
  for (const p of phones) {
    loops.push(
      (async () => {
        await sleep(Math.random() * 3000);
        while (Date.now() < end) {
          await cmd("draft.add", { tableId: p.table, productId: pick(products), token: p.tableToken }, p);
          if (Math.random() < 0.4) await cmd("draft.confirm", { tableId: p.table, token: p.tableToken }, p);
          sent++;
          await sleep(3000 + Math.random() * 4000);
        }
      })(),
    );
  }
  for (const c of cashiers) {
    loops.push(
      (async () => {
        while (Date.now() < end) {
          await sleep(4000 + Math.random() * 3000);
          const table = pick(tables);
          const r = await cmd("order.pay", { tableId: table, payments: [{ method: "zelle", amountMinor: 1_000_000 }] }, c);
          if (r.json?.ok) await cmd("table.activate", { tableId: table, mode: "grupal" }, c);
          sent++;
        }
      })(),
    );
  }
  await Promise.all(loops);
  await sleep(1500);
  const finalVersion = (await request("GET", "/api/state", null, admin)).json.version;

  const staffStreams = streams.filter((s) => s.kind === "personal").map((s) => s.s);
  const phoneStreams = streams.filter((s) => s.kind === "cliente").map((s) => s.s);
  const behind = staffStreams.filter((s) => s.lastVersion < finalVersion).length;
  const dropped = [...staffStreams, ...phoneStreams].filter((s) => s.closed).length;
  console.log("");
  console.log(`Hora pico (${SECONDS} s): ${WAITERS} meseros, ${CASHIERS} cajas, ${PHONES} teléfonos de clientes, ${TABLES + 5} mesas`);
  console.log(`  comandos: ${latencies.length}  (${(latencies.length / SECONDS).toFixed(1)} por segundo)`);
  console.log(`  respuesta: mediana ${ms(pct(latencies, 50))}, p95 ${ms(pct(latencies, 95))}, p99 ${ms(pct(latencies, 99))}, peor ${ms(Math.max(...latencies))}`);
  console.log(`  conexiones en vivo caídas: ${dropped} de ${streams.length}`);
  console.log(`  pantallas de personal atrasadas al final: ${behind} de ${staffStreams.length}`);
  const mb = (list) => list.reduce((acc, s) => acc + s.bytes, 0) / 1024 / 1024;
  const phoneMb = mb(phoneStreams);
  console.log(`  datos enviados en vivo: personal (Wi-Fi interno) ${mb(staffStreams).toFixed(1)} MB, clientes (internet) ${phoneMb.toFixed(1)} MB = ${((phoneMb * 8) / SECONDS).toFixed(1)} Mbps de subida`);
  // Un teléfono cuya mesa ya se cobró pierde la sesión: es lo correcto.
  const expected = (k) => /sesión de mesa inválida|no hay nada que confirmar|no está abierta|no tiene una cuenta abierta/.test(k);
  const real = [...failures].filter(([k]) => !expected(k));
  const ok = [...failures].filter(([k]) => expected(k)).reduce((a, [, v]) => a + v, 0);
  console.log(`  rechazos esperados (mesa ya cobrada): ${ok}`);
  if (real.length) {
    console.log("  errores:");
    for (const [k, v] of real) console.log(`    ${v}× ${k}`);
  } else console.log("  errores: 0");
  for (const s of [...staffStreams, ...phoneStreams]) s.close();
  const serious = real.map(([k]) => k);
  if (serious.length || dropped || behind) code = 1;
} catch (err) {
  console.error(err);
  code = 1;
} finally {
  server.kill("SIGINT");
  await sleep(300);
  agent.destroy();
  rmSync(TMP, { recursive: true, force: true });
  process.exit(code);
}
