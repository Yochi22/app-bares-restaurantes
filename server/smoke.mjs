// Prueba de humo del servidor real (sin mocks).
// Uso: node server/smoke.mjs
import { spawn } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const PORT = 8111;
const DB = join(ROOT, "data", "smoke.sqlite");
const BASE = `http://127.0.0.1:${PORT}`;

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function cleanDb() {
  for (const suffix of ["", "-wal", "-shm"]) {
    const file = DB + suffix;
    // Windows puede mantener el archivo bloqueado un instante: se reintenta.
    for (let attempt = 0; attempt < 20; attempt++) {
      if (!existsSync(file)) break;
      try {
        rmSync(file);
        break;
      } catch {
        sleepSync(150);
      }
    }
  }
}

// Se limpia al arrancar (los archivos de la corrida anterior ya están libres).
cleanDb();

function killAndWait(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  const done = new Promise((r) => child.once("exit", r));
  child.kill();
  return done;
}

async function waitForExitThenClean() {
  await new Promise((r) => setTimeout(r, 400));
  cleanDb();
}

function startServer() {
  const child = spawn(process.execPath, ["server/index.mjs", "--demo", "--port", String(PORT), "--db", DB], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (d) => {
    stderr += d.toString();
  });
  return { child, getStderr: () => stderr };
}

async function waitHealthy(timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`);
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
  return { status: res.status, json: await res.json() };
}

async function getState(staff) {
  const res = await fetch(`${BASE}/api/state`, { headers: staff ? { "x-staff-token": staff } : {} });
  return res.json();
}

const pass = [];
const check = (name, fn) => {
  fn();
  pass.push(name);
};

const { child, getStderr } = startServer();
let exitCode = 0;

try {
  const health = await waitHealthy();
  check("health responde y está en modo demo", () => {
    assert.equal(health.ok, true);
    assert.equal(health.demo, true);
  });

  // 1. El PIN y los tokens de sesión nunca se exponen a clientes; el personal sí.
  const publicState = await getState();
  check("la vista pública oculta el PIN de mesa", () => {
    assert.equal(publicState.mesas.every((m) => m.joinCode === undefined), true);
  });
  check("la vista pública no filtra tokens ni la cuenta de otras mesas", () => {
    const raw = JSON.stringify(publicState);
    assert.equal(raw.includes("clientToken"), false, "no debe viajar ningún clientToken");
    assert.equal(raw.includes("joinCode"), false, "no debe viajar ningún PIN");
    assert.equal(Object.keys(publicState.drafts ?? {}).length, 0, "sin token no se ve ningún borrador");
    assert.equal(Object.keys(publicState.orders ?? {}).length, 0, "sin token no se ve ningún pedido");
    assert.equal(publicState.alerts.length, 0, "sin token no se ven llamados de otras mesas");
    assert.equal(publicState.audit.length, 0, "la bitácora es solo para personal");
    assert.equal(publicState.scope, "public");
  });

  const staleStaff = await fetch(`${BASE}/api/state`, { headers: { "x-staff-token": "token-vencido" } });
  check("un token de personal vencido se rechaza (no degrada a vista pública)", () => {
    assert.equal(staleStaff.status, 401);
  });

  const login = await post("/api/staff/login", { name: "Mesero", pin: "3333" });
  assert.equal(login.json.ok, true, "login de personal");
  const staff = login.json.token;
  // Cada comando con el rol que le toca: mesero, caja y gerencia.
  const cash = (await post("/api/staff/login", { name: "Caja", pin: "2222" })).json.token;
  const mgr = (await post("/api/staff/login", { name: "Gerente", pin: "4444" })).json.token;

  const staffState = await getState(staff);
  check("la vista de personal incluye el PIN", () => {
    const m3 = staffState.mesas.find((m) => m.id === "m-03");
    assert.equal(m3.joinCode, "5678");
  });

  // 2. Los comandos de personal exigen sesión.
  const noStaff = await post("/api/cmd", { type: "pin.rotate", payload: { tableId: "m-03" } });
  check("sin sesión de personal el comando se rechaza (401)", () => {
    assert.equal(noStaff.status, 401);
    assert.equal(noStaff.json.ok, false);
  });

  // 3. PIN incorrecto y correcto.
  const badPin = await post("/api/join", { tableId: "03", code: "0000" });
  check("PIN incorrecto se rechaza", () => assert.equal(badPin.json.ok, false));

  const join = await post("/api/join", { tableId: "03", code: "5678" });
  check("PIN correcto devuelve token de mesa", () => {
    assert.equal(join.json.ok, true);
    assert.equal(typeof join.json.token, "string");
    assert.equal(join.json.tableId, "m-03");
  });
  const clientToken = join.json.token;
  const clientQS = `m=m-03&t=${encodeURIComponent(clientToken)}`;
  const scopedUrl = `${BASE}/api/state?${clientQS}`;
  const scoped = await fetch(scopedUrl).then((r) => r.json());
  check("con su token el cliente ve SOLO su mesa", () => {
    assert.equal(scoped.scope, "table");
    assert.equal(scoped.viewerTable, "m-03");
    assert.deepEqual(Object.keys(scoped.drafts), ["m-03"]);
    assert.equal(Object.keys(scoped.orders).every((k) => k === "m-03"), true);
    assert.equal(JSON.stringify(scoped).includes("clientToken"), false);
    assert.equal(JSON.stringify(scoped).includes("joinCode"), false);
  });

  // 4. Un token inválido no puede tocar el carrito.
  const badToken = await post("/api/cmd", {
    type: "draft.add",
    payload: { tableId: "m-03", productId: "p-corona", token: "token-falso" },
  });
  check("token falso no puede agregar al carrito", () => {
    assert.equal(badToken.json.ok, false);
    assert.match(badToken.json.error, /sesión de mesa/i);
  });

  // 5. SSE: el push en vivo llega a otro dispositivo (en este caso, el celular
  //    de la mesa 03, que solo debe recibir su propia cuenta).
  const sse = await fetch(`${BASE}/api/events?${clientQS}`);
  const reader = sse.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const nextEvent = async () => {
    for (;;) {
      const idx = buffer.indexOf("\n\n");
      if (idx >= 0) {
        const raw = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const data = raw.split("\n").find((l) => l.startsWith("data: "));
        if (data) return JSON.parse(data.slice(6));
        continue;
      }
      const { value, done } = await reader.read();
      if (done) throw new Error("SSE cerrado");
      buffer += decoder.decode(value, { stream: true });
    }
  };
  const initial = await nextEvent();
  check("SSE envía el estado al conectar", () => assert.equal(initial.version, health.version));
  check("SSE a una mesa viene acotado a esa mesa y sin tokens", () => {
    assert.equal(initial.scope, "table");
    assert.equal(initial.viewerTable, "m-03");
    const raw = JSON.stringify(initial);
    assert.equal(raw.includes("clientToken"), false);
    assert.equal(raw.includes("joinCode"), false);
  });

  const add = await post(`/api/cmd?${clientQS}`, {
    type: "draft.add",
    payload: { tableId: "m-03", productId: "p-corona", token: clientToken },
  });
  check("el cliente agrega al carrito con su token", () => assert.equal(add.json.ok, true));

  const pushed = await nextEvent();
  check("SSE difunde el cambio a los demás dispositivos", () => {
    assert.ok(pushed.version > initial.version);
    const draft = pushed.drafts["m-03"].find((l) => l.productId === "p-corona");
    assert.equal(draft.qty, 1);
  });

  // 6. Confirmar ronda: los precios los pone el servidor.
  const confirm = await post(`/api/cmd?${clientQS}`, {
    type: "draft.confirm",
    payload: { tableId: "m-03", token: clientToken },
  });
  check("confirmar ronda crea ítems con precio del servidor", () => {
    assert.equal(confirm.json.ok, true);
    const order = confirm.json.state.orders["m-03"];
    const item = order.items.find((it) => it.productId === "p-corona");
    assert.equal(item.unitPriceMinor, 450);
    assert.equal(item.round, 1);
    assert.equal(confirm.json.state.drafts["m-03"].length, 0);
  });

  // 6b. El mesero marca lo que ya llevó a la mesa (y puede deshacerlo).
  const corona = confirm.json.state.orders["m-03"].items.find((it) => it.productId === "p-corona");

  const serveNoStaff = await post("/api/cmd", {
    type: "item.serve",
    payload: { tableId: "m-03", itemId: corona.id },
  });
  check("servir exige sesión de personal", () => {
    assert.equal(serveNoStaff.json.ok, false);
    assert.equal(serveNoStaff.json.error, "requiere sesión de personal");
  });

  const serve = await post(
    "/api/cmd",
    { type: "item.serve", payload: { tableId: "m-03", itemId: corona.id, served: true } },
    staff,
  );
  check("el mesero marca un ítem como servido", () => {
    assert.equal(serve.json.ok, true);
    const item = serve.json.state.orders["m-03"].items.find((it) => it.id === corona.id);
    assert.equal(item.status, "served");
    assert.equal(typeof item.servedAt, "number");
    assert.ok(serve.json.state.audit.some((a) => a.action.startsWith("item.servir")));
  });

  const undoServe = await post(
    "/api/cmd",
    { type: "item.serve", payload: { tableId: "m-03", itemId: corona.id, served: false } },
    staff,
  );
  check("marcar servido se puede deshacer", () => {
    const item = undoServe.json.state.orders["m-03"].items.find((it) => it.id === corona.id);
    assert.equal(item.status, "pending");
    assert.equal(item.servedAt, undefined);
  });

  const serveAll = await post("/api/cmd", { type: "item.serve", payload: { tableId: "m-03", all: true } }, staff);
  check("“servir todo” marca los pendientes de la mesa", () => {
    assert.equal(serveAll.json.ok, true);
    const items = serveAll.json.state.orders["m-03"].items;
    assert.equal(items.every((it) => it.status === "served"), true);
  });

  // 7. Cobro: primero insuficiente, luego correcto.
  const items = confirm.json.state.orders["m-03"].items;
  const total = items.reduce((acc, it) => acc + it.unitPriceMinor * it.qty, 0);
  const short = await post(
    "/api/cmd",
    { type: "order.pay", payload: { tableId: "m-03", payments: [{ method: "efectivo_divisas", amountMinor: 100 }] } },
    cash,
  );
  check("cobro insuficiente se rechaza", () => {
    assert.equal(short.json.ok, false);
    assert.match(short.json.error, /insuficiente/i);
  });

  const pay = await post(
    "/api/cmd",
    {
      type: "order.pay",
      payload: { tableId: "m-03", payments: [{ method: "efectivo_divisas", amountMinor: total, reference: "—" }] },
    },
    cash,
  );
  check("cobro completo cierra la mesa y revoca el token", () => {
    assert.equal(pay.json.ok, true);
    const mesa = pay.json.state.mesas.find((m) => m.id === "m-03");
    assert.equal(mesa.status, "closed");
    assert.equal(mesa.clientToken, undefined);
    assert.equal(mesa.joinCode, undefined);
  });

  const afterPay = await post("/api/cmd", {
    type: "draft.add",
    payload: { tableId: "m-03", productId: "p-corona", token: clientToken },
  });
  check("el token viejo deja de servir tras cobrar", () => assert.equal(afterPay.json.ok, false));

  const joinAfter = await post("/api/join", { tableId: "03", code: "5678" });
  check("el PIN viejo ya no permite entrar", () => assert.equal(joinAfter.json.ok, false));

  // 8. El llamado del cliente exige token válido.
  const callNoToken = await post("/api/cmd", { type: "call.create", payload: { tableId: "m-01", type: "help" } });
  check("llamado sin token se rechaza", () => assert.equal(callNoToken.json.ok, false));

  const m1 = (await getState(staff)).mesas.find((m) => m.id === "m-01");
  const joinM1 = await post("/api/join", { tableId: "m-01", code: m1.joinCode });
  const callOk = await post(`/api/cmd?m=m-01&t=${encodeURIComponent(joinM1.json.token)}`, {
    type: "call.create",
    payload: { tableId: "m-01", type: "help", token: joinM1.json.token },
  });
  check("el cliente pide ayuda con su token", () => {
    assert.equal(callOk.json.ok, true);
    assert.ok(callOk.json.state.alerts.some((a) => a.tableId === "m-01" && a.type === "help"));
  });

  // 9. Rotar el PIN no expulsa a quien ya entró.
  const rotate = await post("/api/cmd", { type: "pin.rotate", payload: { tableId: "m-01" } }, staff);
  const rotated = rotate.json.state.mesas.find((m) => m.id === "m-01");
  check("rotar PIN no cambia el token ya entregado", () => {
    assert.notEqual(rotated.joinCode, "1234");
    assert.equal(rotated.clientToken, joinM1.json.token);
  });

  // 10. Catálogo y mesas creadas desde el panel.
  const created = await post(
    "/api/cmd",
    { type: "table.create", payload: { label: "Mesa Terraza", zone: "Terraza", capacity: 4 } },
    mgr,
  );
  check("crear mesa desde el panel asigna una estación nueva", () => {
    assert.equal(created.json.ok, true);
    const mesa = created.json.state.mesas.find((m) => m.label === "Mesa Terraza");
    assert.ok(mesa);
    assert.equal(mesa.stationId, "05");
  });

  const price = await post(
    "/api/cmd",
    { type: "product.update", payload: { id: "p-polar", patch: { priceMinor: 260, categoryId: "cat-cervezas" } } },
    mgr,
  );
  check("editar el precio del catálogo se refleja en el servidor", () => {
    assert.equal(price.json.ok, true);
    assert.equal(price.json.state.products.find((p) => p.id === "p-polar").priceMinor, 260);
  });

  // 10b. Tasa BCV del día: la carga gerencia y los cobros en Bs. la respetan.
  const waiterRate = await post("/api/cmd", { type: "rate.set", payload: { bsPerUsd: 36.5 } }, staff);
  check("un mesero no puede cambiar la tasa del día", () => {
    assert.equal(waiterRate.json.ok, false);
    assert.match(waiterRate.json.error, /gerencia/i);
  });


  const activateBs = await post("/api/cmd", { type: "table.activate", payload: { tableId: "m-02", mode: "grupal" } }, staff);
  check("se abre una mesa para cobrar en bolívares", () => assert.equal(activateBs.json.ok, true));
  const addBs = await post("/api/cmd", { type: "item.add", payload: { tableId: "m-02", productId: "p-mojito" } }, staff);
  assert.equal(addBs.json.ok, true, "añadir un mojito a la mesa de bolívares");

  const noRate = await post(
    "/api/cmd",
    {
      type: "order.pay",
      payload: {
        tableId: "m-02",
        payments: [{ method: "pago_movil", amountMinor: 700, currency: "VES", originalMinor: 25561, fxRateMicro: 365150 }],
      },
    },
    cash,
  );
  check("sin tasa cargada no se puede cobrar en bolívares", () => {
    assert.equal(noRate.json.ok, false);
    assert.match(noRate.json.error, /tasa/i);
  });

  const setRate = await post("/api/cmd", { type: "rate.set", payload: { bsPerUsd: 36.515 } }, mgr);
  check("gerencia carga la tasa del día", () => {
    assert.equal(setRate.json.ok, true);
    assert.equal(setRate.json.state.rate.bsPerUsdMicro, 365150);
    assert.match(setRate.json.state.rate.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(setRate.json.state.rate.updatedBy, "Gerente");
  });

  const publicRate = await getState();
  check("la tasa viaja en el estado que ven la caja y el cliente", () => {
    assert.equal(publicRate.rate.bsPerUsdMicro, 365150);
  });

  const staleRate = await post(
    "/api/cmd",
    {
      type: "order.pay",
      payload: {
        tableId: "m-02",
        payments: [{ method: "pago_movil", amountMinor: 700, currency: "VES", originalMinor: 25561, fxRateMicro: 350000 }],
      },
    },
    cash,
  );
  check("un cobro con una tasa vieja se rechaza", () => {
    assert.equal(staleRate.json.ok, false);
    assert.match(staleRate.json.error, /tasa cambió/i);
  });

  const mismatch = await post(
    "/api/cmd",
    {
      type: "order.pay",
      payload: {
        tableId: "m-02",
        payments: [{ method: "pago_movil", amountMinor: 700, currency: "VES", originalMinor: 100, fxRateMicro: 365150 }],
      },
    },
    cash,
  );
  check("un monto en Bs. que no cuadra con la tasa se rechaza", () => {
    assert.equal(mismatch.json.ok, false);
    assert.match(mismatch.json.error, /no cuadra/i);
  });

  // $7,00 a 36,5150 = Bs. 255,605 → 25561 céntimos de Bs. (redondeo del servidor).
  const payBs = await post(
    "/api/cmd",
    {
      type: "order.pay",
      payload: {
        tableId: "m-02",
        payments: [
          {
            method: "pago_movil",
            amountMinor: 700,
            currency: "VES",
            originalMinor: 25561,
            fxRateMicro: 365150,
            reference: "12345678",
          },
        ],
      },
    },
    cash,
  );
  check("el cobro en bolívares guarda la tasa con la que se cobró", () => {
    assert.equal(payBs.json.ok, true);
    const payment = payBs.json.state.orders["m-02"].payments[0];
    assert.equal(payment.currency, "VES");
    assert.equal(payment.fxRateMicro, 365150);
    assert.equal(payment.originalMinor, 25561);
    assert.match(payment.fxDate, /^\d{4}-\d{2}-\d{2}$/);
    const cobrada = payBs.json.state.mesas.find((m) => m.id === "m-02");
    assert.equal(cobrada.status, "closed");
    // Al cerrar la cuenta la mesa queda sin mesero: la próxima visita es otra persona.
    assert.equal(cobrada.waiter, undefined);
  });

  // 10c. La mesa sabe quién la atiende (mesero asignado).
  const opened = await post("/api/cmd", { type: "table.activate", payload: { tableId: "m-04", mode: "grupal" } }, staff);
  check("abrir una mesa la deja a nombre del mesero", () => {
    assert.equal(opened.json.ok, true);
    const mesa = opened.json.state.mesas.find((m) => m.id === "m-04");
    assert.equal(mesa.status, "open");
    assert.equal(mesa.waiter, "Mesero");
    assert.ok(mesa.waiterAt > 0);
  });

  const handoff = await post("/api/cmd", { type: "table.assign", payload: { tableId: "m-04", waiter: "Ana" } }, staff);
  check("una mesa se puede pasar a otro mesero (queda en auditoría)", () => {
    assert.equal(handoff.json.ok, true);
    assert.equal(handoff.json.state.mesas.find((m) => m.id === "m-04").waiter, "Ana");
    assert.ok(handoff.json.state.audit.some((a) => a.action.includes("mesa.asignar") && a.action.includes("Ana")));
  });

  const anonAssign = await post("/api/cmd", { type: "table.assign", payload: { tableId: "m-04", waiter: "Intruso" } });
  check("asignar mesa sin sesión de personal se rechaza", () => {
    assert.equal(anonAssign.status, 401);
    assert.equal(anonAssign.json.ok, false);
  });

  const released = await post("/api/cmd", { type: "table.assign", payload: { tableId: "m-04", waiter: "" } }, staff);
  check("liberar una mesa la deja sin mesero", () => {
    assert.equal(released.json.ok, true);
    assert.equal(released.json.state.mesas.find((m) => m.id === "m-04").waiter, undefined);
  });

  // 11. Reinicio del servidor: el estado sigue en SQLite.
  reader.cancel().catch(() => {});
  child.kill();
  await killAndWait(child);

  const again = startServer();
  try {
    await waitHealthy();
    const persisted = await getState(staff);
    check("el estado sobrevive al reinicio (SQLite)", () => {
      assert.equal(persisted.orders["m-03"].status, "closed");
      assert.ok(persisted.orders["m-03"].payments.length > 0);
      // La tasa del día también: después de reiniciar, la caja sigue cobrando igual.
      assert.equal(persisted.rate.bsPerUsdMicro, 365150);
    });
  } finally {
    again.child.kill();
    await killAndWait(again.child);
  }

  console.log(`\n✓ ${pass.length} comprobaciones OK\n`);
  for (const name of pass) console.log(`  ✓ ${name}`);
} catch (err) {
  exitCode = 1;
  console.error("\n✗ FALLÓ:", err.message);
  console.error(getStderr());
} finally {
  await killAndWait(child);
  await waitForExitThenClean();
  process.exit(exitCode);
}
