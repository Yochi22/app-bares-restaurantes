// Lo que no puede tumbar ni ahogar a la caja: peticiones raras, datos dañados,
// envíos pesados y muchos clientes en el mismo Wi-Fi.
// Uso: node server/resistencia-test.mjs
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import http from "node:http";
import assert from "node:assert/strict";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8135;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = join(ROOT, "data", "resistencia-test");
const DB = join(TMP, "caja.sqlite");
const DIR = join(TMP, "respaldos");
rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let child;
let log = "";
async function start() {
  child = spawn(process.execPath, ["server/index.mjs", "--prod", "--demo", "--port", String(PORT), "--db", DB, "--backup-dir", DIR, "--backup-every", "0"], {
    cwd: ROOT,
    stdio: ["ignore", "ignore", "pipe"],
    env: { ...process.env, BARRALAN_ALLOW_DEMO_PROD: "1", BARRALAN_BACKUP_KEY: "" },
  });
  child.stderr.on("data", (d) => (log += d));
  for (let i = 0; i < 100; i++) {
    if (await fetch(BASE + "/api/health").then(() => true, () => false)) return;
    await sleep(100);
  }
  throw new Error("no arrancó: " + log);
}
const stop = async () => {
  if (child.exitCode !== null || child.signalCode) return;
  const gone = new Promise((r) => child.once("exit", r));
  child.kill("SIGKILL");
  await gone;
};
const api = async (path, body, token, headers = {}) => {
  const res = await fetch(BASE + path, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", ...(token ? { "x-staff-token": token } : {}), ...headers },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, ...(await res.json()) };
};
const cmd = (type, payload, token, extra = {}) => api("/api/cmd", { type, payload, ...extra }, token);
const login = async (name, pin) => (await api("/api/staff/login", { name, pin })).token;
const raw = (text) =>
  new Promise((done) => {
    let out = "";
    const s = net.connect(PORT, "127.0.0.1", () => s.write(text));
    s.on("data", (d) => (out += d));
    s.on("error", () => {});
    s.on("close", () => done(out));
    setTimeout(() => s.destroy(), 250);
  });
/** Conexión en vivo que guarda cada estado recibido. */
async function live(query = "", headers = {}) {
  const ctrl = new AbortController();
  const res = await fetch(`${BASE}/api/events${query}`, { signal: ctrl.signal, headers });
  const events = [];
  const conn = { status: res.status, events, bytes: 0, close: () => ctrl.abort() };
  if (!res.ok) return conn;
  void (async () => {
    let buf = "";
    const dec = new TextDecoder();
    for await (const chunk of res.body) {
      conn.bytes += chunk.length;
      buf += dec.decode(chunk, { stream: true });
      for (let i; (i = buf.indexOf("\n\n")) >= 0; buf = buf.slice(i + 2)) {
        const m = /^event: state\ndata: (.*)$/s.exec(buf.slice(0, i));
        if (m) events.push(JSON.parse(m[1]));
      }
    }
  })().catch(() => {});
  return conn;
}

const pass = [];
const check = async (name, fn) => {
  await fn();
  pass.push(name);
};
let code = 0;
try {
  await start();
  let admin = await login("Admin", "1111");
  let waiter = await login("Mesero", "3333");

  await check("ninguna petición mal formada tumba el servidor", async () => {
    for (const line of ["GET // HTTP/1.1", "GET //[ HTTP/1.1", "GET /%zz HTTP/1.1", "GET /%00 HTTP/1.1", "GET /img/%ff HTTP/1.1", "POST /api/cmd HTTP/1.1", "GET http://[ HTTP/1.1", "GET * HTTP/1.1"]) {
      for (const host of ["x", "a b[", ""]) await raw(`${line}\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
      assert.equal(child.exitCode, null, `cayó con ${line}`);
    }
    assert.equal((await api("/api/health")).ok, true);
  });

  await check("los archivos de la app viajan comprimidos", async () => {
    if (!existsSync(join(ROOT, "web/dist/index.html"))) return;
    const js = readdirSync(join(ROOT, "web/dist/assets")).find((f) => /^index-.*\.js$/.test(f));
    const got = await new Promise((done) =>
      http.get(`${BASE}/assets/${js}`, { headers: { "accept-encoding": "gzip" } }, (res) => {
        const parts = [];
        res.on("data", (c) => parts.push(c)).on("end", () => done({ enc: res.headers["content-encoding"], body: Buffer.concat(parts) }));
      }),
    );
    const file = readFileSync(join(ROOT, "web/dist/assets", js));
    assert.equal(got.enc, "gzip");
    assert.ok(got.body.length < file.length / 2);
    assert.ok(gunzipSync(got.body).equals(file));
  });

  await cmd("table.activate", { tableId: "m-02", mode: "grupal" }, waiter);
  const code2 = (await api("/api/state", null, waiter)).mesas.find((m) => m.id === "m-02").joinCode;
  const { token } = await api("/api/join", { tableId: "m-02", code: code2 });

  await check("la carta se manda una vez y solo se repite si cambia", async () => {
    const phone = await live(`?m=m-02&t=${token}&rev=`);
    const old = await live(`?m=m-02&t=${token}`); // app de antes: no sabe de `rev`
    await sleep(300);
    assert.ok(phone.events[0].products.length > 5);
    await cmd("item.add", { tableId: "m-02", productId: "p-polar" }, waiter);
    await sleep(400);
    const next = phone.events.at(-1);
    assert.equal(phone.events.length, 2);
    assert.equal(next.products, undefined);
    assert.equal(next.catalogRev, phone.events[0].catalogRev);
    assert.equal(next.orders["m-02"].items.length, 1);
    assert.ok(old.events.at(-1).products.length > 5, "una app vieja sigue recibiendo todo");
    // Reconectar con la misma huella tampoco la repite.
    const again = await live(`?m=m-02&t=${token}&rev=${next.catalogRev}`);
    await sleep(200);
    assert.equal(again.events[0].products, undefined);
    await cmd("product.update", { id: "p-polar", patch: { priceMinor: 275 } }, admin);
    await sleep(400);
    assert.equal(phone.events.at(-1).products.find((p) => p.id === "p-polar").priceMinor, 275);
    const res = await cmd("item.add", { tableId: "m-02", productId: "p-polar" }, waiter, { rev: "vieja" });
    assert.ok(res.state.products, "con otra huella se manda completa");
    const slim = await cmd("item.add", { tableId: "m-02", productId: "p-polar" }, waiter, { rev: res.state.catalogRev });
    assert.equal(slim.state.products, undefined);
    for (const c of [phone, old, again]) c.close();
  });

  await check("lo que pasa en otra mesa no gasta datos en este teléfono", async () => {
    await cmd("table.activate", { tableId: "m-04", mode: "grupal" }, waiter);
    const phone = await live(`?m=m-02&t=${token}&rev=`);
    await sleep(300);
    const before = phone.events.length;
    for (let i = 0; i < 5; i++) {
      await cmd("item.add", { tableId: "m-04", productId: "p-agua" }, waiter);
      await sleep(180);
    }
    assert.equal(phone.events.length, before);
    await cmd("item.add", { tableId: "m-02", productId: "p-agua" }, waiter);
    await sleep(300);
    assert.equal(phone.events.length, before + 1);
    phone.close();
  });

  await check("un Wi-Fi lleno (una sola IP) no deja a nadie fuera", async () => {
    const ip = { "cf-connecting-ip": "200.1.1.1" };
    const phones = await Promise.all(Array.from({ length: 100 }, () => live("?rev=", ip)));
    assert.equal(phones.filter((p) => p.status === 200).length, 100);
    // Un curioso gasta su cupo por IP…
    let blocked = 0;
    for (let i = 0; i < 260; i++) if ((await api("/api/cmd", { type: "draft.add", payload: { tableId: "m-02" } }, null, ip)).status === 429) blocked++;
    assert.ok(blocked > 0);
    // …y ni la mesa sentada ni el mesero de ese mismo Wi-Fi lo notan.
    const seated = await api("/api/cmd", { type: "call.create", payload: { tableId: "m-02", token, type: "help" } }, null, ip);
    assert.equal(seated.ok, true, seated.error);
    assert.equal((await api("/api/cmd", { type: "item.add", payload: { tableId: "m-02", productId: "p-agua" } }, waiter, ip)).ok, true);
    phones.forEach((p) => p.close());
  });

  await check("solo los últimos cortes Z viajan; todos quedan guardados", async () => {
    await stop();
    let db = new DatabaseSync(DB);
    const s = JSON.parse(db.prepare("SELECT json FROM app_state").get().json);
    s.zReports = Array.from({ length: 200 }, (_, i) => ({ number: String(200 - i).padStart(6, "0"), toAt: 1000 - i, by: "x", note: "", arqueo: { lines: [], squared: true }, totalMinor: 1 }));
    s.counters.z = 200;
    db.prepare("UPDATE app_state SET json = ?").run(JSON.stringify(s));
    db.close();
    await start();
    admin = await login("Admin", "1111");
    const z = await cmd("shift.close", { force: true }, admin);
    assert.equal(z.ok, true, z.error);
    assert.equal(z.state.zReports.length, 30);
    assert.equal(z.state.zReports[0].number, "000201");
    db = new DatabaseSync(DB, { readOnly: true });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM z_reports").get().n, 201);
    db.close();
  });

  // ── Datos dañados ──
  assert.equal((await api("/api/backup", {}, admin)).ok, true);
  const products = (await api("/api/state")).products.length;
  for (const [name, damage] of [
    ["estado cortado", () => {
      const db = new DatabaseSync(DB);
      db.exec("UPDATE app_state SET json = substr(json, 1, length(json) - 5)");
      db.close();
    }],
    ["archivo ilegible", () => {
      const buf = readFileSync(DB);
      buf.fill(7, 0, 200);
      writeFileSync(DB, buf);
      for (const s of ["-wal", "-shm"]) rmSync(DB + s, { force: true });
    }],
  ]) {
    await check(`${name}: no se escribe encima y se restaura con un botón desde la caja`, async () => {
      await stop();
      damage();
      const before = readFileSync(DB);
      await start();
      assert.equal((await api("/api/health")).status, 503);
      assert.ok(readFileSync(DB).equals(before), "la base dañada no se tocó");
      const page = await (await fetch(BASE)).text();
      const file = /data-file="([^"]+)"/.exec(page)[1];
      // Desde otro equipo o sin la cabecera propia no se puede.
      assert.equal((await fetch(BASE, { headers: { "cf-connecting-ip": "9.9.9.9" } })).status, 503);
      assert.equal((await api("/api/rescue", { file }, null, { "x-rescue": "1", "x-forwarded-for": "9.9.9.9" })).status, 403);
      assert.equal((await api("/api/rescue", { file })).status, 403);
      assert.equal((await api("/api/rescue", { file: "../../etc/passwd" }, null, { "x-rescue": "1" })).ok, false);
      assert.equal((await api("/api/rescue", { file }, null, { "x-rescue": "1" })).ok, true);
      for (let i = 0; i < 50 && !(await fetch(BASE + "/api/health").then((r) => r.ok, () => false)); i++) await sleep(100);
      assert.equal((await api("/api/state")).products.length, products);
      assert.ok(await login("Admin", "1111"));
    });
  }
  await check("lo dañado queda guardado aparte", async () => {
    assert.equal(readdirSync(TMP).filter((f) => f.startsWith("datos-dañados-")).length, 2);
  });

  console.log(pass.map((p) => `✔ ${p}`).join("\n"));
  console.log(`\n${pass.length} pruebas de resistencia OK`);
} catch (err) {
  console.error(pass.map((p) => `✔ ${p}`).join("\n"));
  console.error("\n✘", err, "\n", log.slice(-1500));
  code = 1;
} finally {
  await stop();
  rmSync(TMP, { recursive: true, force: true });
  process.exit(code);
}
