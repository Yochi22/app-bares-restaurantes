// Notas para cocina, división de ítems y de la cuenta, llamados sin atender y marca del local.
// Uso: node server/servicio-test.mjs
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import assert from "node:assert/strict";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8133;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = join(ROOT, "data", "servicio-test");
rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });

const child = spawn(process.execPath, ["server/index.mjs", "--demo", "--port", String(PORT), "--escalate-ms", "1200", "--db", join(TMP, "t.sqlite")], {
  cwd: ROOT,
  stdio: ["ignore", "ignore", "pipe"],
});
let stderr = "";
child.stderr.on("data", (d) => (stderr += d));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(method, path, body, token) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { "x-staff-token": token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return (await res.json());
}
const cmd = (type, payload, token) => call("POST", "/api/cmd", { type, payload }, token);
const ok = async (promise) => {
  const r = await promise;
  assert.equal(r.ok, true, r.error);
  return r;
};
const fails = async (promise, pattern) => {
  const r = await promise;
  assert.equal(r.ok, false, "debía rechazarse");
  assert.match(r.error, pattern);
};
const login = async (name, pin) => (await call("POST", "/api/staff/login", { name, pin })).token;
const usd = (amountMinor) => [{ method: "zelle", amountMinor, reference: "Z-1" }];

let waiter, cash, admin;
const staff = () => call("GET", "/api/state", null, cash);

/** Un celular: entra con el PIN, dice su nombre y opera con su clave. */
let n = 0;
async function phone(tableId, name) {
  const pin = (await staff()).mesas.find((m) => m.id === tableId).joinCode;
  const { token } = await ok(call("POST", "/api/join", { tableId, code: pin }));
  const id = `g-${String(++n).padStart(10, "0")}`;
  const guest = `${id}.${"ab".repeat(16)}`;
  const send = (type, payload = {}) => cmd(type, { tableId, token, guest, ...payload });
  if (name !== undefined) await ok(send("guest.join", { name }));
  const query = `m=${tableId}&t=${token}&g=${guest}`;
  return {
    id, token, query, send,
    view: () => call("GET", `/api/state?${query}`),
    order: async (productId) => {
      await ok(send("draft.add", { productId }));
      await ok(send("draft.confirm"));
    },
  };
}
const due = (order, guestId) =>
  order.items.filter((i) => i.status !== "voided" && (guestId === undefined || i.guestId === guestId)).reduce((a, i) => a + i.unitPriceMinor * i.qty, 0);
const idsOf = (order, guestId) => order.items.filter((i) => i.guestId === guestId && i.status !== "voided").map((i) => i.id);

const pass = [];
const check = async (name, fn) => {
  try {
    await fn();
  } catch (err) {
    err.message = `${name}: ${err.message}`;
    throw err;
  }
  pass.push(name);
};

let code = 0;
// Impresora de cocina de mentira: guarda lo que le mandan.
let printed = "";
const printer = createServer((sock) => sock.on("data", (d) => (printed += d.toString("latin1")))).listen(8134, "127.0.0.1");
try {
  for (let i = 0; i < 80 && !(await fetch(BASE + "/api/health").catch(() => null))?.ok; i++) await sleep(100);
  waiter = await login("Mesero", "3333");
  cash = await login("Caja", "2222");
  admin = await login("Admin", "1111");
  const T = "m-02";
  const order = async () => (await staff()).orders[T];
  const pay = async (guestId) => {
    const o = await order();
    return cmd("order.pay", { tableId: T, itemIds: idsOf(o, guestId), payments: usd(due(o, guestId)) }, cash);
  };

  await ok(cmd("table.activate", { tableId: T, mode: "grupal" }, waiter));
  const ana = await phone(T, "Ana");
  const luis = await phone(T, "Luis");
  const eva = await phone(T, "Eva");

  await check("la nota del cliente llega a la cuenta, limpia y recortada", async () => {
    await ok(ana.send("draft.add", { productId: "p-hamburguesa" }));
    await ok(ana.send("draft.confirm", { notes: { "p-hamburguesa": "sin cebolla\u001b@ <b>" + "x".repeat(200), constructor: "x" } }));
    const { note } = (await order()).items[0];
    assert.match(note, /^sin cebolla/);
    assert.ok(note.length <= 80);
    assert.doesNotMatch(note, /[<>\u001b]/);
  });

  await check("la nota del mesero viaja con el producto", async () => {
    await ok(cmd("item.add", { tableId: T, productId: "p-arepa", guestId: ana.id, note: "término medio" }, waiter));
    assert.equal((await order()).items.at(-1).note, "término medio");
  });

  await check("el cliente divide lo suyo y la suma da exacta", async () => {
    const item = (await order()).items[0]; // 9,00
    await ok(ana.send("share.split", { itemId: item.id, guestIds: [ana.id, luis.id], extra: 5 }));
    const parts = (await order()).items.filter((i) => i.share);
    assert.equal(parts.length, 7);
    assert.equal(parts.reduce((a, i) => a + i.unitPriceMinor, 0), 900);
    assert.ok(Math.max(...parts.map((i) => i.unitPriceMinor)) - Math.min(...parts.map((i) => i.unitPriceMinor)) <= 1);
    assert.ok(parts.every((i) => i.note?.startsWith("sin cebolla")));
    assert.equal((await order()).guests.filter((g) => g.extra).length, 5);
  });

  await check("quien no pidió el ítem no lo puede dividir, ni meter a otros sin incluirse", async () => {
    const arepa = (await order()).items.find((i) => i.productId === "p-arepa");
    await fails(luis.send("share.split", { itemId: arepa.id, guestIds: [luis.id, ana.id] }), /pediste tú/);
    await fails(ana.send("share.split", { itemId: arepa.id, guestIds: [luis.id, eva.id] }), /inclúyete/);
    await fails(ana.send("share.split", { itemId: arepa.id, guestIds: [ana.id] }), /al menos dos/);
    await fails(ana.send("share.split", { itemId: arepa.id, guestIds: [ana.id], extra: 500 }), /entre 2 y 20/);
    await fails(ana.send("order.split", { guestIds: [ana.id, luis.id] }), /sesión de personal/);
  });

  await check("a quien le cargaron una parte la puede devolver; un tercero no", async () => {
    const shareId = (await order()).items.find((i) => i.share).share.id;
    await fails(eva.send("share.merge", { shareId }), /mesero/);
    await ok(luis.send("share.merge", { shareId }));
    const o = await order();
    const burger = o.items.find((i) => i.productId === "p-hamburguesa");
    assert.deepEqual([burger.qty, burger.unitPriceMinor, burger.guestId, burger.share], [1, 900, ana.id, undefined]);
    assert.equal(o.guests.some((g) => g.extra), false, "sobran las Persona N");
  });

  await check("un ítem dividido se sirve de un solo toque", async () => {
    const burger = (await order()).items.find((i) => i.productId === "p-hamburguesa");
    await ok(cmd("item.split", { tableId: T, itemId: burger.id, guestIds: [ana.id, luis.id, eva.id] }, waiter));
    const part = (await order()).items.find((i) => i.share);
    await ok(cmd("item.serve", { tableId: T, itemId: part.id }, waiter));
    assert.deepEqual((await order()).items.filter((i) => i.share).map((i) => i.status), ["served", "served", "served"]);
    await fails(ana.send("share.merge", { shareId: part.share.id }), /mesero/);
  });

  await check("pedir la cuenta en partes iguales llega al personal sin tocar la cuenta", async () => {
    const before = JSON.stringify((await order()).items);
    await ok(ana.send("call.create", { type: "bill_request", scope: "table", split: { guestIds: [ana.id, luis.id, "g-inventado"], extra: 1 } }));
    const a = (await staff()).alerts.find((x) => x.tableId === T);
    assert.deepEqual(a.split, { guestIds: [ana.id, luis.id], extra: 1 });
    assert.equal(JSON.stringify((await order()).items), before);
  });

  await check("dividir toda la cuenta: nadie paga más de 1 centavo que otro y cuadra", async () => {
    await ok(cmd("item.add", { tableId: T, productId: "p-polar" }, waiter));
    await ok(cmd("item.add", { tableId: T, productId: "p-agua" }, waiter));
    const total = due(await order());
    await ok(cmd("order.split", { tableId: T, guestIds: [ana.id, luis.id, eva.id] }, waiter));
    const o = await order();
    const each = [ana, luis, eva].map((g) => due(o, g.id));
    assert.equal(each.reduce((a, b) => a + b, 0), total);
    assert.ok(Math.max(...each) - Math.min(...each) <= 1, each.join());
    assert.equal((await staff()).alerts.find((x) => x.tableId === T).split.done, true);
    await ok(cmd("order.unsplit", { tableId: T }, waiter));
    assert.equal(due(await order()), total);
    assert.equal((await order()).items.length, 4);
    await ok(cmd("order.split", { tableId: T, guestIds: [ana.id, luis.id, eva.id] }, waiter));
  });

  await check("cobradas las tres partes la mesa cierra y el corte cuadra", async () => {
    const x0 = (await call("GET", "/api/shift/x", null, cash)).report;
    const total = due(await order());
    await ok(pay(ana.id));
    const part = (await order()).items.find((i) => i.share);
    await fails(cmd("item.unsplit", { tableId: T, shareId: part.share.id }, waiter), /ya se pagó/);
    await fails(cmd("order.unsplit", { tableId: T }, waiter), /ya se pagó/);
    await ok(pay(luis.id));
    await ok(pay(eva.id));
    const s = await staff();
    assert.equal(s.mesas.find((m) => m.id === T).status, "closed");
    const x1 = (await call("GET", "/api/shift/x", null, cash)).report;
    assert.equal(x1.grossMinor - x0.grossMinor, total);
    const doc = Object.values(s.orders).find((o) => o.document?.tableLabel === "Mesa 02 · Ana").document;
    assert.ok(doc.items.some((i) => i.name === "Hamburguesa (1/3)"), doc.items.map((i) => i.name).join());
  });

  await check("anular un ítem dividido lo anula completo y cuenta como uno", async () => {
    const x0 = (await call("GET", "/api/shift/x", null, cash)).report;
    await ok(cmd("table.activate", { tableId: T, mode: "grupal" }, waiter));
    await ok(cmd("item.add", { tableId: T, productId: "p-mojito" }, waiter));
    await ok(cmd("item.split", { tableId: T, itemId: (await order()).items[0].id, extra: 3 }, waiter));
    await ok(cmd("item.void", { tableId: T, itemId: (await order()).items[1].id, reason: "se derramó" }, waiter));
    assert.equal(due(await order()), 0);
    await ok(cmd("table.close", { tableId: T }, waiter));
    const x1 = (await call("GET", "/api/shift/x", null, cash)).report;
    assert.equal(x1.voids.count, x0.voids.count + 1);
    assert.equal(x1.voids.amountMinor, x0.voids.amountMinor + 700);
  });

  await check("un llamado sin respuesta se marca solo; contestarlo o insistir lo reinicia", async () => {
    await ok(cmd("table.activate", { tableId: T, mode: "grupal" }, waiter));
    const p = await phone(T, "Rita");
    await ok(p.send("call.create", { type: "call_waiter" }));
    const mine = async () => (await staff()).alerts.find((a) => a.tableId === T);
    assert.equal((await mine()).escalatedAt, undefined);
    await sleep(2200);
    assert.ok((await mine()).escalatedAt);
    await ok(cmd("call.ack", { id: (await mine()).id }, waiter));
    await ok(p.send("call.create", { type: "call_waiter" }));
    assert.equal((await mine()).escalatedAt, undefined);
    await ok(cmd("call.ack", { id: (await mine()).id }, waiter));
    await sleep(2000);
    assert.equal((await mine()).escalatedAt, undefined, "lo contestado no insiste");
  });

  await check("logo y color: solo imagen subida y color válido, y el cliente los ve", async () => {
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const save = (business, token = admin) => cmd("settings.update", { settings: { business } }, token);
    await fails(save({ color: "red;}" }), /color/);
    await fails(save({ logoUrl: "https://malo.com/x.png" }), /imagen/);
    await fails(save({ logoUrl: "data:image/svg+xml;base64,PHN2Zz4=" }), /imagen/);
    await fails(save({ color: "#112233" }, waiter), /gerencia/);
    await ok(save({ color: "#B91C1C", logoUrl: png }));
    const { business } = (await call("GET", "/api/state")).settings;
    assert.equal(business.color, "#b91c1c");
    assert.match(business.logoUrl, /^\/img\/[0-9a-f]{64}$/);
    assert.deepEqual(Object.keys(business).sort(), ["color", "logoUrl", "name"]);
    assert.equal((await fetch(BASE + business.logoUrl)).headers.get("content-type"), "image/png");
    await ok(save({ name: "Bar X" }));
    assert.equal((await staff()).settings.business.color, "#b91c1c");
  });

  await check("solo el pedido del cliente deja la marca que hace sonar el salón", async () => {
    const p = await phone(T, "Sol");
    await ok(cmd("item.add", { tableId: T, productId: "p-polar" }, waiter));
    assert.equal((await order()).lastRound, undefined);
    await ok(p.send("draft.add", { productId: "p-agua" }));
    await ok(p.send("draft.add", { productId: "p-agua" }));
    await ok(p.send("draft.confirm"));
    const mark = (await order()).lastRound;
    assert.deepEqual([mark.guest, mark.units], ["Sol", 2]);
    await ok(cmd("order.split", { tableId: T, guestIds: [p.id], extra: 1 }, waiter));
    await ok(cmd("order.unsplit", { tableId: T }, waiter));
    await ok(cmd("item.add", { tableId: T, productId: "p-polar" }, waiter));
    assert.deepEqual((await order()).lastRound, mark);
  });

  await check("cuentas de pago móvil: se validan, se ordenan y solo gerencia las cambia", async () => {
    const save = (mobileAccounts, token = admin) => cmd("settings.update", { settings: { mobileAccounts } }, token);
    const good = { bank: "Banesco", phone: "+58 414 123 45 67", document: "v-12345678" };
    await fails(save([good], cash), /gerencia/);
    await fails(save([{ ...good, bank: " " }]), /banco/);
    await fails(save([{ ...good, phone: "0212-1234567" }]), /teléfono/);
    await fails(save([{ ...good, document: "abc" }]), /cédula o RIF/);
    await fails(save([good, good]), /repetida/);
    await ok(save([good, { bank: "Mercantil", phone: "04241112233", document: "J-12345678-9" }]));
    const list = (await staff()).settings.mobileAccounts;
    assert.deepEqual(list.map((a) => [a.bank, a.phone, a.document]), [["Banesco", "0414-1234567", "V-12345678"], ["Mercantil", "0424-1112233", "J-12345678-9"]]);
    assert.notEqual(list[0].id, list[1].id);
    await ok(cmd("settings.update", { settings: { business: { name: "Bar Y" } } }, admin));
    assert.equal((await staff()).settings.mobileAccounts.length, 2, "otro ajuste no las borra");
    assert.equal(JSON.stringify(await call("GET", "/api/state")).includes("1234567"), false, "el público no las ve");
  });

  await check("el pago móvil exige referencia y cuenta, y el corte lo separa por cuenta", async () => {
    await ok(cmd("rate.set", { bsPerUsd: 100 }, admin));
    const [banesco, mercantil] = (await staff()).settings.mobileAccounts;
    const pm = (usdMinor, extra) => ({ method: "pago_movil", amountMinor: usdMinor, currency: "VES", originalMinor: usdMinor * 100, fxRateMicro: 1_000_000, ...extra });
    const total = due(await order());
    const charge = (...payments) => cmd("order.pay", { tableId: T, payments }, cash);
    await fails(charge(pm(total, { accountId: banesco.id })), /referencia/);
    await fails(charge(pm(total, { accountId: banesco.id, reference: "—" })), /referencia/);
    await fails(charge(pm(total, { accountId: banesco.id, reference: "12a4" })), /referencia/);
    await fails(charge(pm(total, { reference: "004512" })), /cuenta/);
    await fails(charge(pm(total, { reference: "004512", accountId: "pm-otra" })), /cuenta/);
    await fails(charge({ method: "pago_movil", amountMinor: total }), /referencia/);
    await ok(charge(pm(100, { reference: "0045 12", accountId: banesco.id }), pm(total - 100, { reference: "778899", accountId: mercantil.id })));
    // Borrar la cuenta no cambia lo cobrado.
    await ok(cmd("settings.update", { settings: { mobileAccounts: [mercantil] } }, admin));
    const { payments } = (await staff()).orders[T];
    assert.deepEqual(payments[0].account, { id: banesco.id, label: "Banesco 0414-1234567" });
    assert.equal(payments[0].reference, "004512");
    const log = (await staff()).audit.map((a) => a.action);
    for (const re of [/pago_movil\.recibir .*004512 · Banesco 0414-1234567/, /pago_movil\.recibir .*778899 · Mercantil/, /pago_movil\.quitar \(Banesco 0414-1234567 V-12345678\)/, /pago_movil\.agregar \(Mercantil/]) {
      assert.ok(log.some((x) => re.test(x)), String(re));
    }
    const { byAccount, byMethod } = (await call("GET", "/api/shift/x", null, cash)).report;
    assert.equal(byAccount[banesco.id].vesMinor, 10_000);
    assert.equal(byAccount[mercantil.id].vesMinor, (total - 100) * 100);
    const sum = Object.values(byAccount).reduce((a, x) => a + x.vesMinor, 0);
    assert.equal(sum, byMethod.pago_movil.vesMinor);
    await ok(cmd("table.activate", { tableId: T, mode: "grupal" }, waiter));
  });

  await check("la comanda impresa lleva la nota", async () => {
    await ok(cmd("settings.update", { settings: { printers: { kitchen: "127.0.0.1:8134" } } }, admin));
    await ok(cmd("item.add", { tableId: T, productId: "p-arepa", note: "sin queso" }, waiter));
    await sleep(500);
    assert.match(printed, />> sin queso/);
  });

  console.log(pass.map((p) => `✔ ${p}`).join("\n"));
  console.log(`\n${pass.length} pruebas de servicio OK`);
} catch (err) {
  console.error(pass.map((p) => `✔ ${p}`).join("\n"));
  console.error("\n✘", err);
  if (stderr) console.error(stderr.slice(-2000));
  code = 1;
} finally {
  child.kill();
  printer.close();
  await sleep(300);
  rmSync(TMP, { recursive: true, force: true });
  process.exit(code);
}
