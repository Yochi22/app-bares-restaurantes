// Tickets ESC/POS para impresoras térmicas de 80 mm (48 columnas) por red, puerto 9100.

import { connect } from "node:net";

const ESC = 0x1b;
const GS = 0x1d;
const WIDTH = 48;

// Página de códigos PC850 (ESC t 2): cubre ñ y acentos.
const CP850 = {
  "á": 0xa0, "é": 0x82, "í": 0xa1, "ó": 0xa2, "ú": 0xa3, "ñ": 0xa4, "Ñ": 0xa5, "ü": 0x81, "Ü": 0x9a,
  "Á": 0xb5, "É": 0x90, "Í": 0xd6, "Ó": 0xe0, "Ú": 0xe9, "¿": 0xa8, "¡": 0xad, "°": 0xf8,
};

function encode(text) {
  const out = [];
  for (const ch of String(text)) {
    const code = ch.charCodeAt(0);
    if (code < 0x80) out.push(code);
    else out.push(CP850[ch] ?? 0x3f);
  }
  return out;
}

export class Ticket {
  constructor() {
    this.bytes = [ESC, 0x40, ESC, 0x74, 2];
  }
  raw(...b) {
    this.bytes.push(...b);
    return this;
  }
  align(where) {
    return this.raw(ESC, 0x61, { left: 0, center: 1, right: 2 }[where] ?? 0);
  }
  bold(on) {
    return this.raw(ESC, 0x45, on ? 1 : 0);
  }
  size(w, h) {
    return this.raw(GS, 0x21, ((w - 1) << 4) | (h - 1));
  }
  text(s = "") {
    this.bytes.push(...encode(s), 0x0a);
    return this;
  }
  line(ch = "-") {
    return this.text(ch.repeat(WIDTH));
  }
  cols(left, right, width = WIDTH) {
    const r = String(right);
    const l = String(left).slice(0, Math.max(1, width - r.length - 1));
    return this.text(l + " ".repeat(Math.max(1, width - l.length - r.length)) + r);
  }
  feed(n = 3) {
    return this.raw(ESC, 0x64, n);
  }
  cut() {
    return this.feed(4).raw(GS, 0x56, 0x42, 0);
  }
  buffer() {
    return Buffer.from(this.bytes);
  }
}

const usd = (minor) => `$${(minor / 100).toFixed(2)}`;
const ves = (minor) => `Bs.${(minor / 100).toLocaleString("es-VE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const when = (at) =>
  new Date(at).toLocaleString("es-VE", { timeZone: "America/Caracas", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

const METHOD = {
  pago_movil: "Pago Movil",
  punto_venta: "Punto de venta",
  efectivo_bs: "Efectivo Bs.",
  efectivo_divisas: "Efectivo USD",
  zelle: "Zelle",
  usdt: "USDT",
};

export function comandaTicket({ mesa, round, items, waiter, guest, at }) {
  const t = new Ticket().align("center").bold(true).size(2, 2).text(mesa).size(1, 1).text(`RONDA ${round}`).bold(false);
  t.text(when(at)).text(waiter ? `Mesero: ${waiter}` : "").text(guest ? `Para: ${guest}` : "").align("left").line("=");
  for (const it of items) {
    t.bold(true).size(1, 2).text(`${it.qty} x ${it.name}`).size(1, 1);
    if (it.note) t.text(`   >> ${it.note}`);
    t.bold(false);
  }
  return t.line("=").cut().buffer();
}

export function receiptTicket(doc, business) {
  const t = new Ticket().align("center").bold(true).size(1, 2).text(business.name).size(1, 1).bold(false);
  if (business.rif) t.text(`RIF ${business.rif}`);
  if (business.address) t.text(business.address);
  if (business.phone) t.text(business.phone);
  t.line();
  t.bold(true).text(doc.type === "factura" ? `FACTURA ${doc.series}-${doc.number}` : `NOTA DE CONSUMO N° ${doc.number}`).bold(false);
  if (doc.type === "nota_consumo") t.text("Documento no fiscal");
  if (doc.controlNumber) t.text(`N° de control ${doc.controlNumber}`);
  t.text(`${doc.tableLabel} · ${when(doc.issuedAt)}`).align("left").line();
  for (const it of doc.items) {
    t.text(`${it.qty} x ${it.name}${it.exento && doc.type === "factura" ? " (E)" : ""}`);
    t.cols(`   ${usd(it.unitPriceMinor)} c/u`, usd(it.totalMinor));
  }
  t.line();
  if (doc.type === "factura") {
    if (doc.exentoMinor) t.cols("Exento", usd(doc.exentoMinor));
    t.cols("Base imponible", usd(doc.baseMinor));
    t.cols("IVA", usd(doc.ivaMinor));
  }
  if (doc.igtfMinor) t.cols("IGTF", usd(doc.igtfMinor));
  t.bold(true).size(1, 2).cols("TOTAL", usd(doc.totalMinor)).size(1, 1).bold(false);
  if (doc.rate) t.cols(`Tasa BCV ${(doc.rate.bsPerUsdMicro / 10_000).toFixed(4)}`, ves(Math.round((doc.totalMinor * doc.rate.bsPerUsdMicro) / 10_000)));
  t.line();
  for (const p of doc.payments) {
    const amount = p.currency === "VES" ? ves(p.originalMinor ?? 0) : usd(p.amountMinor);
    t.cols(`${METHOD[p.method] ?? p.method}${p.reference && p.reference !== "—" ? ` ${p.reference}` : ""}`, amount);
  }
  if (doc.changeMinor) t.cols("Vuelto", usd(doc.changeMinor));
  t.line().align("center").text(business.footer || "").text(`Atendido por ${doc.cashier}`);
  return t.cut().buffer();
}

export function shiftTicket(z, business) {
  const t = new Ticket().align("center").bold(true).size(1, 2).text(business.name).size(1, 1);
  t.text(z.number ? `CORTE Z N° ${z.number}` : "CORTE X (parcial)").bold(false);
  t.text(`${when(z.fromAt || z.toAt)} -> ${when(z.toAt)}`).text(`Por ${z.by}`).align("left").line();
  t.cols("Tickets", String(z.tickets)).cols("Ventas", usd(z.grossMinor));
  if (z.igtfMinor) t.cols("IGTF", usd(z.igtfMinor));
  if (z.ivaMinor) t.cols("IVA", usd(z.ivaMinor)).cols("Base", usd(z.baseMinor)).cols("Exento", usd(z.exentoMinor));
  t.bold(true).cols("TOTAL", usd(z.totalMinor)).bold(false).cols("Ticket promedio", usd(z.averageMinor));
  if (z.notas) t.cols("Notas", `${z.notas.first}-${z.notas.last}`);
  if (z.facturas) t.cols("Facturas", `${z.facturas.first}-${z.facturas.last}`);
  t.line().bold(true).text("POR METODO").bold(false);
  for (const [m, row] of Object.entries(z.byMethod)) {
    if (!row.count) continue;
    t.cols(`${METHOD[m] ?? m} (${row.count})`, row.vesMinor ? ves(row.vesMinor) : usd(row.usdMinor));
    if (m !== "pago_movil") continue;
    for (const acc of Object.values(z.byAccount ?? {})) t.cols(`  ${acc.label} (${acc.count})`, ves(acc.vesMinor));
  }
  if (z.voids.count) t.line().cols(`Anulados (${z.voids.count})`, usd(z.voids.amountMinor));
  if (z.arqueo?.lines.length) {
    t.line().bold(true).text("ARQUEO").bold(false);
    for (const l of z.arqueo.lines) {
      const fmt = l.currency === "VES" ? ves : usd;
      t.text(METHOD[l.method] ?? l.method);
      t.cols("  esperado", fmt(l.expectedMinor));
      if (l.countedMinor !== null) t.cols("  contado", fmt(l.countedMinor)).cols("  diferencia", fmt(l.diffMinor));
    }
    t.bold(true).text(z.arqueo.squared ? "CAJA CUADRADA" : "CAJA CON DIFERENCIA").bold(false);
  }
  if (z.openTables) t.line().text(`Mesas abiertas al cierre: ${z.openTables}`);
  return t.cut().buffer();
}

export function testTicket(business, target) {
  return new Ticket().align("center").bold(true).text(business.name).bold(false).text("Prueba de impresora").text(target).text("ñ á é í ó ú ¿¡").cut().buffer();
}

/** Envía bytes crudos a la impresora. Rechaza si no conecta en 4 s. */
export function sendToPrinter(target, data, timeoutMs = 4000) {
  const [host, portRaw] = String(target).split(":");
  const port = Number(portRaw || 9100);
  return new Promise((done, fail) => {
    const socket = connect({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      fail(new Error(`la impresora ${target} no responde`));
    }, timeoutMs);
    socket.on("connect", () => socket.end(data));
    socket.on("close", (hadError) => {
      clearTimeout(timer);
      if (!hadError) done();
    });
    socket.on("error", (err) => {
      clearTimeout(timer);
      fail(new Error(`impresora ${target}: ${err.code ?? err.message}`));
    });
  });
}
