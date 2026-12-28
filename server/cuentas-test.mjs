// Subcuentas por persona, cobro parcial, cierre de mesa y respuesta al pedir la cuenta.
// Uso: node server/cuentas-test.mjs
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 8131;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = join(ROOT, "data", "cuentas-test");
rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });

const child = spawn(process.execPath, ["server/index.mjs", "--demo", "--port", String(PORT), "--db", join(TMP, "t.sqlite")], {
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

let waiter, cash;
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
try {
  for (let i = 0; i < 80 && !(await fetch(BASE + "/api/health").catch(() => null))?.ok; i++) await sleep(100);
  waiter = await login("Mesero", "3333");
  cash = await login("Caja", "2222");

  // ── Mesa compartida ──
  await ok(cmd("table.activate", { tableId: "m-02", mode: "grupal" }, waiter));
  const ana = await phone("m-02", "Ana");
  const luis = await phone("m-02", "Luis");

  await check("cada celular tiene su carrito: enviar lo mío no envía lo del otro", async () => {
    await ok(ana.send("draft.add", { productId: "p-mojito" }));
    await ok(luis.send("draft.add", { productId: "p-hamburguesa" }));
    await ok(ana.send("draft.confirm"));
    const v = await luis.view();
    assert.deepEqual(v.drafts["m-02"].map((d) => d.productId), ["p-hamburguesa"]);
    assert.equal(v.orders["m-02"].items.length, 1);
    assert.equal(v.orders["m-02"].items[0].guestId, ana.id);
    await ok(luis.send("draft.confirm"));
  });

  await check("en mesa compartida todos ven la cuenta completa", async () => {
    assert.equal((await ana.view()).orders["m-02"].items.length, 2);
  });

  await check("dos personas con el mismo nombre se distinguen y se limpia el HTML", async () => {
    await phone("m-02", "ana");
    await phone("m-02", "<img src=x>");
    const names = (await staff()).orders["m-02"].guests.map((g) => g.name);
    assert.ok(names.includes("ana 2"), names.join());
    assert.ok(names.every((x) => !/[<>]/.test(x)));
  });

  await check("nadie se hace pasar por otra persona de la mesa", async () => {
    const forged = `${ana.id}.${"cd".repeat(16)}`;
    await fails(cmd("guest.join", { tableId: "m-02", token: ana.token, guest: forged, name: "X" }), /identificar/);
    await ok(cmd("draft.add", { tableId: "m-02", token: ana.token, guest: forged, productId: "p-polar" }));
    assert.equal((await ana.view()).drafts["m-02"].length, 0);
  });

  await check("las claves de los celulares no salen del servidor", async () => {
    for (const s of [await staff(), await ana.view(), await call("GET", "/api/state")]) assert.equal("guestKeys" in s, false);
  });

  await check("pedir solo lo mío llega a caja con nombre y alcance", async () => {
    await ok(ana.send("call.create", { type: "bill_request", scope: "mine" }));
    await ok(ana.send("call.create", { type: "bill_request", scope: "mine" }));
    const mine = (await staff()).alerts.filter((a) => a.tableId === "m-02");
    assert.equal(mine.length, 1);
    assert.equal(mine[0].guestName, "Ana");
    assert.equal(mine[0].scope, "mine");
    assert.equal((await luis.view()).alerts.length, 0);
  });

  await check("el cliente se entera de la respuesta: pase por caja / voy a la mesa", async () => {
    const id = (await staff()).alerts.find((a) => a.tableId === "m-02").id;
    await ok(cmd("call.ack", { id, reply: "cashier" }, cash));
    let a = (await ana.view()).alerts[0];
    assert.deepEqual([a.status, a.reply, a.by], ["acknowledged", "cashier", "Caja"]);
    await ok(ana.send("call.create", { type: "bill_request", scope: "mine" }));
    assert.equal((await ana.view()).alerts[0].status, "pending");
    await ok(cmd("call.ack", { id }, waiter));
    a = (await ana.view()).alerts[0];
    assert.deepEqual([a.reply, a.by], ["table", "Mesero"]);
  });

  await check("cobro parcial: Ana paga lo suyo y lo de Luis queda pendiente", async () => {
    const before = (await staff()).orders["m-02"];
    await fails(cmd("order.pay", { tableId: "m-02", itemIds: [], payments: usd(700) }, cash), /elige/);
    await fails(cmd("order.pay", { tableId: "m-02", itemIds: ["no-existe"], payments: usd(700) }, cash), /cambió/);
    await fails(cmd("order.pay", { tableId: "m-02", itemIds: idsOf(before, ana.id), payments: usd(699) }, cash), /insuficiente/);
    await ok(cmd("order.pay", { tableId: "m-02", itemIds: idsOf(before, ana.id), payments: usd(700) }, cash));
    const s = await staff();
    const order = s.orders["m-02"];
    assert.equal(s.mesas.find((m) => m.id === "m-02").status, "open");
    assert.equal(due(order), 900);
    assert.ok(order.guests.find((g) => g.id === ana.id).paidAt);
    assert.equal(order.paid[0].totalMinor, 700);
    const sale = s.orders[order.paid[0].orderId];
    assert.equal(sale.document.tableLabel, "Mesa 02 · Ana");
    assert.equal(sale.document.totalMinor, 700);
    assert.equal(s.alerts.filter((a) => a.tableId === "m-02").length, 0);
  });

  await check("lo pagado que falta servir sigue en el tablero y se puede servir", async () => {
    let order = (await staff()).orders["m-02"];
    assert.deepEqual(order.paidItems.map((i) => [i.productId, i.status]), [["p-mojito", "pending"]]);
    await ok(cmd("item.serve", { tableId: "m-02", itemId: order.paidItems[0].id }, waiter));
    order = (await staff()).orders["m-02"];
    assert.equal(order.paidItems[0].status, "served");
    assert.equal(due(order), 900);
  });

  await check("lo ya pagado no se puede cobrar dos veces", async () => {
    const s = await staff();
    const paidId = s.orders[s.orders["m-02"].paid[0].orderId].items[0].id;
    await fails(cmd("order.pay", { tableId: "m-02", itemIds: [paidId], payments: usd(700) }, cash), /cambió/);
  });

  await check("quien pagó puede volver a pedir y su cuenta se reabre", async () => {
    await ana.order("p-polar");
    const order = (await staff()).orders["m-02"];
    assert.equal(order.guests.find((g) => g.id === ana.id).paidAt, undefined);
    assert.equal(due(order, ana.id), 250);
  });

  await check("el mesero anota para una persona y puede pasar ítems a otra", async () => {
    await ok(cmd("item.add", { tableId: "m-02", productId: "p-agua", guestId: luis.id }, waiter));
    let order = (await staff()).orders["m-02"];
    assert.equal(due(order, luis.id), 1050);
    const water = order.items.find((i) => i.productId === "p-agua");
    await ok(cmd("item.assign", { tableId: "m-02", itemId: water.id, guestId: ana.id }, waiter));
    order = (await staff()).orders["m-02"];
    assert.equal(due(order, luis.id), 900);
    await fails(cmd("item.assign", { tableId: "m-02", itemId: water.id, guestId: "g-otro" }, waiter), /no está/);
  });

  await check("cobrar el resto cierra la mesa y revoca los celulares", async () => {
    await ok(cmd("order.pay", { tableId: "m-02", payments: usd(due((await staff()).orders["m-02"])) }, cash));
    assert.equal((await staff()).mesas.find((m) => m.id === "m-02").status, "closed");
    assert.equal((await luis.view()).scope, "public");
  });

  await check("el corte de caja suma las partes sin duplicar", async () => {
    const { report } = await call("GET", "/api/shift/x", null, cash);
    const notes = Object.values((await staff()).orders).filter((o) => o.tableId === "m-02" && o.document);
    assert.equal(notes.length, 2);
    assert.equal(notes.reduce((a, o) => a + o.document.totalMinor, 0), 700 + 900 + 250 + 150);
    assert.ok(report.notas.count >= 2);
  });

  // ── Mesa individual ──
  await ok(cmd("table.activate", { tableId: "m-04", mode: "individual" }, waiter));
  const eva = await phone("m-04", "Eva");
  const raul = await phone("m-04", "Raúl");

  await check("en mesa individual cada quien ve solo lo suyo", async () => {
    await eva.order("p-mojito");
    await raul.order("p-arepa");
    const v = (await eva.view()).orders["m-04"];
    assert.deepEqual(v.items.map((i) => i.productId), ["p-mojito"]);
  });

  await check("en mesa individual hay que identificarse para pedir", async () => {
    const anon = await phone("m-04");
    await fails(anon.send("draft.add", { productId: "p-polar" }), /nombre/);
    assert.equal((await anon.view()).orders["m-04"].items.length, 0);
  });

  await check("en mesa individual pedir la cuenta es siempre lo propio", async () => {
    await ok(eva.send("call.create", { type: "bill_request", scope: "table" }));
    assert.equal((await staff()).alerts.find((a) => a.tableId === "m-04").scope, "mine");
  });

  await check("cuando paga la última persona la mesa se cierra sola", async () => {
    await ok(cmd("order.pay", { tableId: "m-04", itemIds: idsOf((await staff()).orders["m-04"], eva.id), payments: usd(700) }, cash));
    assert.equal((await raul.view()).orders["m-04"].paid.length, 0, "no ve el pago ajeno");
    assert.equal((await staff()).mesas.find((m) => m.id === "m-04").status, "open");
    await ok(cmd("order.pay", { tableId: "m-04", itemIds: idsOf((await staff()).orders["m-04"], raul.id), payments: usd(500) }, cash));
    assert.equal((await staff()).mesas.find((m) => m.id === "m-04").status, "closed");
  });

  // ── Cerrar mesa ──
  await check("una mesa abierta por error la cierra el mesero", async () => {
    await ok(cmd("table.activate", { tableId: "m-barra", mode: "grupal" }, waiter));
    const p = await phone("m-barra", "Iris");
    await ok(cmd("table.close", { tableId: "m-barra" }, waiter));
    const s = await staff();
    const mesa = s.mesas.find((m) => m.id === "m-barra");
    assert.deepEqual([mesa.status, mesa.joinCode, mesa.clientToken], ["closed", undefined, undefined]);
    assert.equal(s.orders["m-barra"], undefined);
    assert.equal((await p.view()).scope, "public");
    await fails(cmd("table.close", { tableId: "m-barra" }, waiter), /ya está cerrada/);
  });

  await check("con consumo sin cobrar solo cierra caja, con motivo y sin contar como venta", async () => {
    const before = (await call("GET", "/api/shift/x", null, cash)).report;
    await ok(cmd("table.activate", { tableId: "m-barra", mode: "grupal" }, waiter));
    await ok(cmd("item.add", { tableId: "m-barra", productId: "p-polar" }, waiter));
    await fails(cmd("table.close", { tableId: "m-barra", reason: "se fueron" }, waiter), /solo caja o gerencia/);
    await fails(cmd("table.close", { tableId: "m-barra" }, cash), /motivo/);
    await ok(cmd("table.close", { tableId: "m-barra", reason: "se fueron sin pagar" }, cash));
    const { report } = await call("GET", "/api/shift/x", null, cash);
    assert.deepEqual([report.tickets, report.grossMinor], [before.tickets, before.grossMinor]);
    assert.equal(report.voids.count, before.voids.count + 1);
    assert.ok((await staff()).audit[0].action.includes("cerrar_sin_cobro"));
  });

  await check("un cliente no puede cerrar mesas ni mover ítems", async () => {
    await fails(cmd("table.close", { tableId: "m-01" }), /sesión de personal/);
    await fails(cmd("item.assign", { tableId: "m-01" }), /sesión de personal/);
  });

  await check("un celular de la visita anterior no recibe la cuenta de la siguiente", async () => {
    await ok(cmd("table.activate", { tableId: "m-barra", mode: "grupal" }, waiter));
    const old = await phone("m-barra", "Vieja");
    const sse = await fetch(`${BASE}/api/events?${old.query}`);
    const reader = sse.body.getReader();
    let text = "";
    const pump = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        text += new TextDecoder().decode(value);
      }
    })().catch(() => {});
    await ok(cmd("table.close", { tableId: "m-barra" }, waiter));
    await ok(cmd("table.activate", { tableId: "m-barra", mode: "grupal" }, waiter));
    await sleep(300);
    // Se entera de que ya no está en la mesa…
    assert.match(text.slice(text.lastIndexOf("event: state")), /"scope":"public"/);
    text = "";
    await ok(cmd("item.add", { tableId: "m-barra", productId: "p-corona" }, waiter));
    await sleep(400);
    // …y de lo que pida la visita siguiente no le llega nada.
    assert.doesNotMatch(text, /unitPriceMinor/);
    await reader.cancel();
    await pump;
  });

  console.log(pass.map((p) => `✔ ${p}`).join("\n"));
  console.log(`\n${pass.length} pruebas de cuentas OK`);
} catch (err) {
  console.error(pass.map((p) => `✔ ${p}`).join("\n"));
  console.error("\n✘", err);
  if (stderr) console.error(stderr.slice(-2000));
  code = 1;
} finally {
  child.kill();
  await sleep(300);
  rmSync(TMP, { recursive: true, force: true });
  process.exit(code);
}
