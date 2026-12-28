// Documentos de venta, impuestos y cortes de caja.
// Montos en centavos de USD. Los precios del catálogo incluyen IVA.

import { randomUUID } from "node:crypto";
import { itemLabel } from "./shares.mjs";

export const FOREIGN_CURRENCY_METHODS = new Set(["efectivo_divisas", "zelle", "usdt"]);
export const VES_METHODS = new Set(["pago_movil", "punto_venta", "efectivo_bs"]);
export const PAY_METHODS = [...VES_METHODS, ...FOREIGN_CURRENCY_METHODS];

export const DEFAULT_SETTINGS = {
  business: { name: "Mi Local", rif: "", address: "", phone: "", footer: "Gracias por su visita", logoUrl: "", color: "" },
  fiscal: {
    enabled: false,
    driver: "imprenta_digital",
    ivaBps: 1600,
    igtfBps: 300,
    igtfEnabled: false,
    endpoint: "",
    series: "A",
  },
  printers: { kitchen: "", receipt: "", receiptCopies: 1 },
  /** Cuentas del local que reciben Pago Móvil: { id, bank, phone, document }. */
  mobileAccounts: [],
};

const clampInt = (v, min, max, fallback) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};
const str = (v, max) => String(v ?? "").trim().slice(0, max);
const COLOR_RE = /^#[0-9a-f]{6}$/;
const LOGO_RE = /^\/img\/[0-9a-f]{64}$/;
const PRINTER_RE = /^[a-z0-9.-]{1,64}(:\d{1,5})?$/i;

function printerTarget(v) {
  const value = str(v, 70);
  if (!value) return "";
  if (!PRINTER_RE.test(value)) throw new Error(`impresora inválida: ${value} (usa IP:puerto, ej. 192.168.1.50:9100)`);
  return value;
}

/** "+58 414 123 45 67" → "0414-1234567". */
function mobilePhone(v) {
  const digits = str(v, 30).replace(/\D/g, "").replace(/^(?:00)?58/, "").replace(/^0/, "");
  if (!/^4\d{9}$/.test(digits)) throw new Error(`teléfono de pago móvil inválido: ${str(v, 30) || "vacío"} (ej. 0414-1234567)`);
  return `0${digits.slice(0, 3)}-${digits.slice(3)}`;
}

function mobileAccounts(list) {
  if (!Array.isArray(list)) throw new Error("cuentas de pago móvil inválidas");
  if (list.length > 20) throw new Error("máximo 20 cuentas de pago móvil");
  const ids = new Set();
  const seen = new Set();
  return list.map((raw) => {
    const bank = str(raw?.bank, 40).replace(/[\p{C}<>]/gu, "");
    if (!bank) throw new Error("falta el banco de una cuenta de pago móvil");
    const phone = mobilePhone(raw.phone);
    const document = str(raw.document, 15).toUpperCase().replace(/[\s.]/g, "");
    if (document && !/^[VEJPG]-?\d{5,9}-?\d?$/.test(document)) throw new Error(`cédula o RIF inválido: ${document} (ej. V-12345678)`);
    const key = `${bank.toLowerCase()}|${phone}`;
    if (seen.has(key)) throw new Error(`cuenta repetida: ${bank} ${phone}`);
    seen.add(key);
    let id = String(raw.id ?? "");
    if (!/^pm-[\w-]{1,40}$/.test(id) || ids.has(id)) id = `pm-${randomUUID().slice(0, 8)}`;
    ids.add(id);
    return { id, bank, phone, document };
  });
}

/**
 * Un Pago Móvil sin referencia ni cuenta no se puede buscar en el banco. Se
 * guarda copia del nombre de la cuenta: editarla después no cambia lo cobrado.
 */
export function checkMobilePayment(payment, accountId, accounts = []) {
  if (payment.method !== "pago_movil") return payment;
  const reference = payment.reference.replace(/[\s-]/g, "");
  if (!/^\d{4,20}$/.test(reference)) throw new Error("escribe la referencia del pago móvil (mínimo 4 números)");
  if (accounts.length === 0) return { ...payment, reference };
  const account = accounts.find((a) => a.id === accountId);
  if (!account) throw new Error("elige a qué cuenta llegó el pago móvil");
  return { ...payment, reference, account: { id: account.id, label: `${account.bank} ${account.phone}` } };
}

export function normalizeSettings(input = {}, current = DEFAULT_SETTINGS) {
  const base = structuredClone(current ?? DEFAULT_SETTINGS);
  const b = input.business ?? {};
  const f = input.fiscal ?? {};
  const p = input.printers ?? {};
  const out = {
    business: {
      name: b.name !== undefined ? str(b.name, 60) || base.business.name : base.business.name,
      rif: b.rif !== undefined ? str(b.rif, 20).toUpperCase() : base.business.rif,
      address: b.address !== undefined ? str(b.address, 120) : base.business.address,
      phone: b.phone !== undefined ? str(b.phone, 30) : base.business.phone,
      footer: b.footer !== undefined ? str(b.footer, 80) : base.business.footer,
      logoUrl: b.logoUrl !== undefined ? str(b.logoUrl, 80) : (base.business.logoUrl ?? ""),
      color: b.color !== undefined ? str(b.color, 7).toLowerCase() : (base.business.color ?? ""),
    },
    fiscal: {
      enabled: f.enabled !== undefined ? Boolean(f.enabled) : base.fiscal.enabled,
      driver: ["imprenta_digital", "impresora_fiscal"].includes(f.driver) ? f.driver : base.fiscal.driver,
      ivaBps: f.ivaBps !== undefined ? clampInt(f.ivaBps, 0, 10_000, 1600) : base.fiscal.ivaBps,
      igtfBps: f.igtfBps !== undefined ? clampInt(f.igtfBps, 0, 10_000, 300) : base.fiscal.igtfBps,
      igtfEnabled: f.igtfEnabled !== undefined ? Boolean(f.igtfEnabled) : base.fiscal.igtfEnabled,
      endpoint: f.endpoint !== undefined ? str(f.endpoint, 200) : base.fiscal.endpoint,
      series: f.series !== undefined ? str(f.series, 4).toUpperCase() || "A" : base.fiscal.series,
    },
    printers: {
      kitchen: p.kitchen !== undefined ? printerTarget(p.kitchen) : base.printers.kitchen,
      receipt: p.receipt !== undefined ? printerTarget(p.receipt) : base.printers.receipt,
      receiptCopies: p.receiptCopies !== undefined ? clampInt(p.receiptCopies, 0, 3, 1) : base.printers.receiptCopies,
    },
    mobileAccounts: input.mobileAccounts !== undefined ? mobileAccounts(input.mobileAccounts) : (base.mobileAccounts ?? []),
  };
  if (out.business.color && !COLOR_RE.test(out.business.color)) throw new Error("color inválido (ej. #10b981)");
  if (out.business.logoUrl && !LOGO_RE.test(out.business.logoUrl)) throw new Error("logo inválido: súbelo como imagen");
  if (out.fiscal.endpoint && !/^https:\/\//i.test(out.fiscal.endpoint)) {
    throw new Error("el endpoint de la imprenta digital debe ser https://");
  }
  if (out.business.rif && !/^[VEJPG]-?\d{6,9}-?\d?$/.test(out.business.rif)) {
    throw new Error("RIF inválido (ej. J-12345678-9)");
  }
  return out;
}

export const liveItems = (order) => order.items.filter((it) => it.status !== "voided");
export const grossOf = (order) => liveItems(order).reduce((acc, it) => acc + it.unitPriceMinor * it.qty, 0);

/** IGTF sobre la parte de la cuenta pagada en divisas (proporcional, nunca sobre el vuelto). */
export function igtfFor(grossMinor, payments, fiscal) {
  if (!fiscal?.enabled || !fiscal.igtfEnabled || !fiscal.igtfBps) return 0;
  const foreign = payments.filter((p) => p.currency !== "VES").reduce((acc, p) => acc + p.amountMinor, 0);
  return Math.round((Math.min(foreign, grossMinor) * fiscal.igtfBps) / 10_000);
}

/** Desglose de IVA con precios que ya lo incluyen. */
export function taxBreakdown(items, fiscal) {
  let exento = 0;
  let base = 0;
  let iva = 0;
  const byRate = {};
  for (const it of items) {
    const gross = it.unitPriceMinor * it.qty;
    const rate = it.exento ? 0 : (it.ivaBps ?? fiscal.ivaBps);
    if (rate === 0) {
      exento += gross;
      continue;
    }
    const net = Math.round((gross * 10_000) / (10_000 + rate));
    base += net;
    iva += gross - net;
    byRate[rate] = (byRate[rate] ?? 0) + (gross - net);
  }
  return { exentoMinor: exento, baseMinor: base, ivaMinor: iva, ivaByRate: byRate };
}

export const docNumber = (n) => String(n).padStart(8, "0");

export function buildDocument({ order, mesa, payments, settings, counters, rate, cashier, at }) {
  const fiscal = settings.fiscal;
  const isFiscal = Boolean(fiscal.enabled);
  const type = isFiscal ? "factura" : "nota_consumo";
  const key = isFiscal ? "factura" : "nota";
  counters[key] = (counters[key] ?? 0) + 1;
  const items = liveItems(order).map((it) => ({
    name: itemLabel(it),
    qty: it.qty,
    unitPriceMinor: it.unitPriceMinor,
    totalMinor: it.unitPriceMinor * it.qty,
    exento: Boolean(it.exento),
    ivaBps: it.exento ? 0 : (it.ivaBps ?? fiscal.ivaBps),
  }));
  const grossMinor = items.reduce((acc, it) => acc + it.totalMinor, 0);
  const taxes = isFiscal ? taxBreakdown(items, fiscal) : { exentoMinor: 0, baseMinor: 0, ivaMinor: 0, ivaByRate: {} };
  const igtfMinor = igtfFor(grossMinor, payments, fiscal);
  const paidMinor = payments.reduce((acc, p) => acc + p.amountMinor, 0);
  const totalMinor = grossMinor + igtfMinor;
  return {
    type,
    series: isFiscal ? fiscal.series : "NC",
    number: docNumber(counters[key]),
    issuedAt: at,
    tableLabel: mesa.label,
    cashier,
    items,
    grossMinor,
    ...taxes,
    igtfMinor,
    totalMinor,
    paidMinor,
    changeMinor: Math.max(0, paidMinor - totalMinor),
    payments,
    rate: rate ? { bsPerUsdMicro: rate.bsPerUsdMicro, date: rate.date } : null,
    fiscalStatus: isFiscal ? "pending" : "n/a",
    fiscalDriver: isFiscal ? fiscal.driver : null,
    controlNumber: null,
  };
}

/** Corte X (parcial) o Z (cierre): todo lo cobrado entre `fromAt` y `toAt`. */
export function shiftReport(state, fromAt, toAt) {
  const orders = Object.values(state.orders).filter(
    (o) => o.status === "closed" && o.closedAt > fromAt && o.closedAt <= toAt,
  );
  orders.sort((a, b) => a.closedAt - b.closedAt);
  const byMethod = {};
  for (const m of PAY_METHODS) byMethod[m] = { count: 0, usdMinor: 0, vesMinor: 0 };
  /** Pago Móvil por cuenta: para cotejarlo con cada banco. */
  const byAccount = {};
  const totals = { grossMinor: 0, igtfMinor: 0, ivaMinor: 0, baseMinor: 0, exentoMinor: 0, changeMinor: 0 };
  const voids = { count: 0, amountMinor: 0 };
  const rates = new Set();
  const numbers = { nota_consumo: [], factura: [] };
  const fiscalPending = [];

  // Una mesa cerrada sin cobrar no es una venta: solo suma a las anulaciones.
  const tickets = orders.filter((o) => !o.cancelled).length;

  for (const o of orders) {
    const doc = o.document;
    const gross = o.cancelled ? 0 : (doc?.grossMinor ?? grossOf(o));
    totals.grossMinor += gross;
    totals.igtfMinor += doc?.igtfMinor ?? 0;
    totals.ivaMinor += doc?.ivaMinor ?? 0;
    totals.baseMinor += doc?.baseMinor ?? 0;
    totals.exentoMinor += doc?.exentoMinor ?? 0;
    totals.changeMinor += doc?.changeMinor ?? 0;
    if (doc) numbers[doc.type]?.push(doc.number);
    if (doc?.fiscalStatus === "pending" || doc?.fiscalStatus === "error") fiscalPending.push(doc.number);
    for (const p of o.payments ?? []) {
      const row = byMethod[p.method] ?? (byMethod[p.method] = { count: 0, usdMinor: 0, vesMinor: 0 });
      row.count += 1;
      row.usdMinor += p.amountMinor;
      if (p.method === "pago_movil") {
        const acc = (byAccount[p.account?.id ?? "none"] ??= { label: p.account?.label ?? "Sin cuenta indicada", count: 0, vesMinor: 0 });
        acc.count += 1;
        acc.vesMinor += p.originalMinor ?? 0;
      }
      if (p.currency === "VES") {
        row.vesMinor += p.originalMinor ?? 0;
        if (p.fxRateMicro) rates.add(p.fxRateMicro);
      }
    }
    const seen = new Set(); // un ítem dividido en partes cuenta como una sola anulación
    for (const it of o.items) {
      if (it.status === "voided") {
        if (!it.share || !seen.has(it.share.id)) voids.count += 1;
        if (it.share) seen.add(it.share.id);
        voids.amountMinor += it.unitPriceMinor * it.qty;
      }
    }
  }
  const range = (list) => (list.length ? { first: list[0], last: list[list.length - 1], count: list.length } : null);
  const paidUsd = Object.values(byMethod).reduce((acc, r) => acc + r.usdMinor, 0);
  return {
    fromAt,
    toAt,
    tickets,
    ...totals,
    totalMinor: totals.grossMinor + totals.igtfMinor,
    paidMinor: paidUsd,
    averageMinor: tickets ? Math.round(totals.grossMinor / tickets) : 0,
    byMethod,
    byAccount,
    voids,
    rates: [...rates].sort((a, b) => a - b),
    notas: range(numbers.nota_consumo),
    facturas: range(numbers.factura),
    fiscalPending,
    openTables: state.mesas.filter((m) => m.status === "open").length,
  };
}

/** Diferencia entre lo contado en caja y lo esperado, por método y en su moneda. */
export function arqueo(report, counted = {}) {
  const lines = [];
  for (const [method, row] of Object.entries(report.byMethod)) {
    const isVes = VES_METHODS.has(method);
    const expected = isVes ? row.vesMinor : row.usdMinor;
    const raw = counted[method];
    const hasCount = raw !== undefined && raw !== null && raw !== "";
    const countedMinor = hasCount ? Math.round(Number(raw)) : null;
    if (hasCount && (!Number.isFinite(countedMinor) || countedMinor < 0)) throw new Error(`monto contado inválido: ${method}`);
    if (!hasCount && expected === 0) continue;
    // El vuelto sale del efectivo en divisas.
    const adjusted = method === "efectivo_divisas" ? expected - report.changeMinor : expected;
    lines.push({
      method,
      currency: isVes ? "VES" : "USD",
      expectedMinor: adjusted,
      countedMinor,
      diffMinor: countedMinor === null ? null : countedMinor - adjusted,
    });
  }
  const squared = lines.every((l) => l.diffMinor === null || l.diffMinor === 0);
  return { lines, squared };
}
