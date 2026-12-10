// Facturación, cortes, impresión ESC/POS y envío fiscal contra servicios falsos.
// Uso: node server/billing-test.mjs
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8113;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = join(ROOT, "data", "billing-test");
const DB = join(TMP, "test.sqlite");
const SPOOL = join(TMP, "spool");

rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });

const printed = [];
const printer = createTcpServer((sock) => {
  const chunks = [];
  sock.on("data", (d) => chunks.push(d));
  sock.on("end", () => {
    printed.push(Buffer.concat(chunks));
    sock.end();
  });
});
await new Promise((r) => printer.listen(0, "127.0.0.1", r));
const printerPort = printer.address().port;

const provider = { requests: [], fail: false };
const imprenta = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    provider.requests.push({ auth: req.headers["x-api-key"], body: JSON.parse(body) });
    if (provider.fail) {
      res.writeHead(503).end("caído");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: { numeroControl: `00-${String(provider.requests.length).padStart(6, "0")}`, pdf: "https://x/1.pdf" } }));
  });
});
await new Promise((r) => imprenta.listen(0, "127.0.0.1", r));
const imprentaPort = imprenta.address().port;

const child = spawn(
  process.execPath,
  ["server/index.mjs", "--demo", "--port", String(PORT), "--db", DB, "--fiscal-spool", SPOOL],
  { cwd: ROOT, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, BARRALAN_ALLOW_DEMO_PROD: "1" } },
);
let stderr = "";
child.stderr.on("data", (d) => (stderr += d));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(100);
  }
  throw new Error("tiempo agotado esperando condición");
}

async function call(method, path, body, token) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { "x-staff-token": token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json() };
}
const post = (path, body, token) => call("POST", path, body, token);
const cmd = (type, payload, token, extra = {}) => post("/api/cmd", { type, payload, ...extra }, token);
const state = async (token) => (await call("GET", "/api/state", null, token)).json;
const login = async (name, pin) => (await post("/api/staff/login", { name, pin })).json.token;

const pass = [];
const check = async (name, fn) => {
  await fn();
  pass.push(name);
};

async function sale(tableId, productId, payments, token, waiter) {
  assert.equal((await cmd("table.activate", { tableId, mode: "grupal" }, waiter)).json.ok, true);
  assert.equal((await cmd("item.add", { tableId, productId }, waiter)).json.ok, true);
  const s = await state(token);
  const order = s.orders[tableId];
  const gross = order.items.filter((i) => i.status !== "voided").reduce((a, i) => a + i.unitPriceMinor * i.qty, 0);
  return { gross, res: await cmd("order.pay", { tableId, payments: payments(gross) }, token) };
}

let code = 0;
try {
  await until(async () => (await fetch(BASE + "/api/health").catch(() => null))?.ok);
  const waiter = await login("Mesero", "3333");
  const cash = await login("Caja", "2222");
  const mgr = await login("Gerente", "4444");
  const admin = await login("Admin", "1111");

  await check("gerencia configura local e impresoras", async () => {
    const r = await cmd(
      "settings.update",
      {
        settings: {
          business: { name: "Tasca La Prueba", rif: "J-12345678-9", address: "Av. Principal" },
          printers: { kitchen: `127.0.0.1:${printerPort}`, receipt: `127.0.0.1:${printerPort}` },
        },
      },
      mgr,
    );
    assert.equal(r.json.ok, true, r.json.error);
    assert.equal(r.json.state.settings.business.rif, "J-12345678-9");
  });

  await check("RIF y destino de impresora se validan", async () => {
    const bad = await cmd("settings.update", { settings: { business: { rif: "123" } } }, mgr);
    assert.equal(bad.json.ok, false);
    const badPrinter = await cmd("settings.update", { settings: { printers: { kitchen: "http://x;rm -rf" } } }, mgr);
    assert.equal(badPrinter.json.ok, false);
  });

  await check("un mesero no toca los ajustes", async () => {
    const r = await cmd("settings.update", { settings: { business: { name: "X" } } }, waiter);
    assert.equal(r.json.ok, false);
  });

  await check("gerencia no activa el módulo fiscal (solo admin)", async () => {
    const r = await cmd("settings.update", { settings: { fiscal: { enabled: true } } }, mgr);
    assert.equal(r.json.ok, false);
  });

  await check("la vista pública no expone ajustes ni correlativos", async () => {
    const pub = await state();
    assert.equal(pub.settings.business.rif, undefined);
    assert.equal(pub.counters, undefined);
    assert.equal(pub.zReports, undefined);
  });

  await check("un Z inicial cierra el historial de la demo", async () => {
    const r = await cmd("shift.close", { force: true }, cash);
    assert.equal(r.json.ok, true, r.json.error);
    assert.equal(r.json.state.zReports[0].number, "000001");
  });

  await sleep(20);
  printed.length = 0;
  const first = await sale("m-02", "p-mojito", (g) => [{ method: "efectivo_divisas", amountMinor: g + 300 }], cash, waiter);
  await check("cobrar emite Nota de Consumo con correlativo y vuelto", async () => {
    assert.equal(first.res.json.ok, true, first.res.json.error);
    const order = Object.values(first.res.json.state.orders).find((o) => o.document?.number === "00000001");
    assert.ok(order, "nota 00000001");
    assert.equal(order.document.type, "nota_consumo");
    assert.equal(order.document.series, "NC");
    assert.equal(order.document.changeMinor, 300);
    assert.equal(order.document.fiscalStatus, "n/a");
  });

  await check("la comanda y el ticket llegan a la impresora ESC/POS", async () => {
    await until(() => printed.length >= 2);
    const all = Buffer.concat(printed).toString("latin1");
    assert.ok(all.includes("\x1b@"), "inicializa la impresora");
    assert.ok(all.includes("RONDA"), "comanda de cocina");
    assert.ok(all.includes("NOTA DE CONSUMO"), "ticket de cobro");
    assert.ok(all.includes("00000001"));
    assert.ok(all.includes("J-12345678-9"));
    assert.ok(all.includes("\x1dV"), "corta el papel");
  });

  const second = await sale("m-04", "p-mojito", (g) => [{ method: "zelle", amountMinor: g, reference: "ZL-1" }], cash, waiter);
  await check("el correlativo es estrictamente secuencial", async () => {
    assert.equal(second.res.json.ok, true);
    const numbers = Object.values(second.res.json.state.orders)
      .map((o) => o.document?.number)
      .filter(Boolean)
      .sort();
    assert.deepEqual(numbers, ["00000001", "00000002"]);
  });

  await check("Corte X no cierra nada", async () => {
    const x = await call("GET", "/api/shift/x", null, cash);
    assert.equal(x.json.ok, true);
    assert.equal(x.json.report.tickets, 2);
    assert.equal(x.json.nextZ, "000002");
    assert.equal(x.json.report.notas.first, "00000001");
    assert.equal(x.json.report.notas.last, "00000002");
    const again = await call("GET", "/api/shift/x", null, cash);
    assert.equal(again.json.report.tickets, 2);
  });

  await check("un mesero no puede ver el Corte X", async () => {
    const x = await call("GET", "/api/shift/x", null, waiter);
    assert.equal(x.status, 403);
  });

  let z;
  await check("Corte Z con arqueo cuadrado al centavo", async () => {
    const x = (await call("GET", "/api/shift/x", null, cash)).json.report;
    const counted = {
      efectivo_divisas: x.byMethod.efectivo_divisas.usdMinor - x.changeMinor,
      zelle: x.byMethod.zelle.usdMinor,
    };
    const r = await cmd("shift.close", { counted }, cash);
    assert.equal(r.json.ok, true, r.json.error);
    z = r.json.state.zReports[0];
    assert.equal(z.number, "000002");
    assert.equal(z.tickets, 2);
    assert.equal(z.arqueo.squared, true);
  });

  await check("después del Z no hay ventas en el turno y un segundo Z se rechaza", async () => {
    const x = await call("GET", "/api/shift/x", null, cash);
    assert.equal(x.json.report.tickets, 0);
    const r = await cmd("shift.close", {}, cash);
    assert.equal(r.json.ok, false);
  });

  await check("arqueo con faltante queda marcado", async () => {
    await sale("m-02", "p-mojito", (g) => [{ method: "efectivo_divisas", amountMinor: g }], cash, waiter);
    const r = await cmd("shift.close", { counted: { efectivo_divisas: 100 } }, cash);
    assert.equal(r.json.ok, true);
    const z2 = r.json.state.zReports[0];
    assert.equal(z2.number, "000003");
    assert.equal(z2.arqueo.squared, false);
    assert.ok(z2.arqueo.lines.find((l) => l.method === "efectivo_divisas").diffMinor < 0);
  });

  await check("el mismo eventId no cobra ni pide dos veces", async () => {
    assert.equal((await cmd("table.activate", { tableId: "m-barra", mode: "grupal" }, waiter)).json.ok, true);
    const id = "evt-" + Date.now();
    const a = await cmd("item.add", { tableId: "m-barra", productId: "p-mojito" }, waiter, { eventId: id });
    const b = await cmd("item.add", { tableId: "m-barra", productId: "p-mojito" }, waiter, { eventId: id });
    assert.equal(a.json.ok, true);
    assert.equal(b.json.ok, true);
    const s = await state(waiter);
    assert.equal(s.orders["m-barra"].items.filter((i) => i.productId === "p-mojito").length, 1);
  });

  await check("no se activa la facturación sin perfil y token", async () => {
    const r = await cmd("settings.update", { settings: { fiscal: { enabled: true, driver: "imprenta_digital" } } }, admin);
    assert.equal(r.json.ok, false);
    assert.match(r.json.error, /perfil/);
  });

  await check("el perfil y el token fiscal solo los carga admin", async () => {
    const r = await post("/api/fiscal/token", { token: "secreto-de-prueba" }, mgr);
    assert.equal(r.status, 403);
  });

  await check("perfil con endpoint http externo se rechaza", async () => {
    const r = await post("/api/fiscal/profile", { profile: { endpoint: "http://evil.example/api" } }, admin);
    assert.equal(r.status, 400);
  });

  const TOKEN = "tok_" + "a".repeat(40);
  await check("admin carga perfil + token y el token no vuelve a salir", async () => {
    const profile = {
      provider: "Imprenta Prueba",
      endpoint: `http://127.0.0.1:${imprentaPort}/facturas`,
      authHeader: "X-Api-Key",
      authScheme: "",
      fieldMap: { "emisor.rif": "business.rif", "documento.numero": "number", "totales.total": "totalAmount", "totales.iva": "ivaAmount" },
      itemsPath: "detalle",
      itemMap: { descripcion: "name", cantidad: "qty", precio: "unitPrice" },
      response: { controlNumber: "data.numeroControl", url: "data.pdf" },
    };
    const p = await post("/api/fiscal/profile", { profile }, admin);
    assert.equal(p.json.ok, true, p.json.error);
    const t = await post("/api/fiscal/token", { token: TOKEN }, admin);
    assert.equal(t.json.ok, true);
    assert.equal(t.json.fiscal.hasToken, true);
    const raw = JSON.stringify(await state(admin));
    assert.equal(raw.includes(TOKEN), false, "el token no viaja al navegador");
    const dbRaw = readFileSync(DB).toString("latin1") + (existsSync(DB + "-wal") ? readFileSync(DB + "-wal").toString("latin1") : "");
    assert.equal(dbRaw.includes(TOKEN), false, "el token está cifrado en disco");
  });

  await check("admin activa facturación con IGTF", async () => {
    const r = await cmd("settings.update", { settings: { fiscal: { enabled: true, driver: "imprenta_digital", igtfEnabled: true, series: "A" } } }, admin);
    assert.equal(r.json.ok, true, r.json.error);
  });

  const fact = await sale("m-02", "p-mojito", (g) => [{ method: "zelle", amountMinor: g + Math.round(g * 0.03), reference: "ZL-9" }], cash, waiter);
  await check("factura con IVA desglosado e IGTF 3 % sobre divisas", async () => {
    assert.equal(fact.res.json.ok, true, fact.res.json.error);
    const doc = fact.res.json.state.orders["m-02"].document;
    assert.equal(doc.type, "factura");
    assert.equal(doc.series, "A");
    assert.equal(doc.number, "00000001");
    assert.equal(doc.igtfMinor, Math.round(fact.gross * 0.03));
    assert.equal(doc.baseMinor + doc.ivaMinor + doc.exentoMinor, fact.gross);
    assert.equal(doc.totalMinor, fact.gross + doc.igtfMinor);
  });

  await check("cobro sin cubrir el IGTF se rechaza", async () => {
    const r = await sale("m-04", "p-mojito", (g) => [{ method: "zelle", amountMinor: g }], cash, waiter);
    assert.equal(r.res.json.ok, false);
    assert.match(r.res.json.error, /insuficiente/);
    await cmd("order.pay", { tableId: "m-04", payments: [{ method: "zelle", amountMinor: r.gross * 2 }] }, cash);
  });

  await check("la factura se envía a la imprenta digital con el token y vuelve el N° de control", async () => {
    const doc = await until(async () => {
      const d = (await state(cash)).orders["m-02"].document;
      return d.fiscalStatus === "issued" ? d : null;
    });
    assert.match(doc.controlNumber, /^00-\d{6}$/);
    assert.equal(doc.fiscalUrl, "https://x/1.pdf");
    const req = provider.requests[0];
    assert.equal(req.auth, TOKEN);
    assert.equal(req.body.emisor.rif, "J-12345678-9");
    assert.equal(req.body.documento.numero, "00000001");
    assert.equal(req.body.detalle[0].descripcion, "Mojito");
  });

  await check("si la imprenta falla la factura queda pendiente y se reintenta", async () => {
    provider.fail = true;
    const before = provider.requests.length;
    const r = await sale("m-02", "p-mojito", (g) => [{ method: "zelle", amountMinor: g * 2, reference: "ZL-10" }], cash, waiter);
    assert.equal(r.res.json.ok, true, r.res.json.error);
    await until(() => provider.requests.length > before);
    await sleep(300);
    const pending = Object.values((await state(cash)).orders).filter((o) => o.document?.fiscalStatus === "pending");
    assert.ok(pending.length >= 1);
    assert.ok(pending[0].document.fiscalError);
    provider.fail = false;
  });

  await check("impresora fiscal: archivo de comandos en la carpeta de spool", async () => {
    await cmd("rate.set", { bsPerUsd: 40 }, mgr);
    const sw = await cmd("settings.update", { settings: { fiscal: { driver: "impresora_fiscal", series: "B" } } }, admin);
    assert.equal(sw.json.ok, true, sw.json.error);
    const r = await sale("m-04", "p-mojito", (g) => [{ method: "efectivo_divisas", amountMinor: g + Math.round(g * 0.03) }], cash, waiter);
    assert.equal(r.res.json.ok, true, r.res.json.error);
    const file = await until(() => (existsSync(SPOOL) ? readdirSync(SPOOL).find((f) => f.startsWith("B-")) : null), 30_000);
    const content = readFileSync(join(SPOOL, file), "latin1");
    assert.match(content, /^iS\*/m);
    assert.match(content, /Mojito/);
    assert.match(content, /^199\r$/m);
  });

  await check("las cuentas viejas salen del estado en vivo pero el corte las cuenta", async () => {
    const off = await cmd("settings.update", { settings: { fiscal: { enabled: false } } }, admin);
    assert.equal(off.json.ok, true, off.json.error);
    const before = (await call("GET", "/api/shift/x", null, cash)).json.report.tickets;
    for (let i = 0; i < 18; i++) {
      const r = await sale("m-barra", "p-polar", (g) => [{ method: "zelle", amountMinor: g, reference: `ZL-A${i}` }], cash, waiter);
      assert.equal(r.res.json.ok, true, r.res.json.error);
    }
    const live = Object.values((await state(cash)).orders).filter((o) => o.status === "closed" && o.document?.fiscalStatus === "n/a");
    assert.ok(live.length <= 15, `en vivo: ${live.length}`);
    const x = await call("GET", "/api/shift/x", null, cash);
    assert.equal(x.json.report.tickets, before + 18);
    const sales = await call("GET", "/api/sales?days=1", null, admin);
    assert.ok(sales.json.orders.filter((o) => o.tableId === "m-barra").length >= 18);
    assert.equal((await call("GET", "/api/sales?days=1", null, cash)).status, 403);
  });

  await check("la bitácora sigue íntegra tras todo lo anterior", async () => {
    const h = await call("GET", "/api/audit/verify", null, admin);
    assert.equal(h.json.ok, true);
  });

  console.log(pass.map((p) => `✔ ${p}`).join("\n"));
  console.log(`\n${pass.length} pruebas de facturación OK`);
} catch (err) {
  console.error(pass.map((p) => `✔ ${p}`).join("\n"));
  console.error("\n✘", err);
  if (stderr) console.error(stderr.slice(-2000));
  code = 1;
} finally {
  child.kill();
  printer.close();
  imprenta.close();
  await sleep(300);
  rmSync(TMP, { recursive: true, force: true });
  process.exit(code);
}
