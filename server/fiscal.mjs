// Drivers fiscales SENIAT.
//
// imprenta_digital (Prov. SNAT/2024/000102): el proveedor entrega un perfil
// JSON (endpoint + mapeo de campos) y un token. Ver docs/SENIAT.md.
//
// impresora_fiscal (Prov. 0071): se escribe un archivo de comandos en la
// carpeta que vigila el programa de la impresora (--fiscal-spool), y si se
// configuró BARRALAN_FISCAL_CMD se ejecuta con la ruta del archivo.

import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const getPath = (obj, path) => path.split(".").reduce((acc, k) => (acc == null ? undefined : acc[k]), obj);

function setPath(obj, path, value) {
  const keys = path.split(".");
  let cur = obj;
  for (const k of keys.slice(0, -1)) cur = cur[k] ??= {};
  cur[keys.at(-1)] = value;
}

export function validateProfile(profile) {
  if (!profile || typeof profile !== "object") throw new Error("perfil inválido");
  const out = {
    provider: String(profile.provider ?? "").slice(0, 60),
    endpoint: String(profile.endpoint ?? ""),
    authHeader: String(profile.authHeader ?? "Authorization").slice(0, 40),
    authScheme: String(profile.authScheme ?? "Bearer").slice(0, 20),
    fieldMap: profile.fieldMap && typeof profile.fieldMap === "object" ? profile.fieldMap : null,
    itemMap: profile.itemMap && typeof profile.itemMap === "object" ? profile.itemMap : null,
    itemsPath: String(profile.itemsPath ?? "items").slice(0, 60),
    static: profile.static && typeof profile.static === "object" ? profile.static : {},
    response: {
      controlNumber: String(profile.response?.controlNumber ?? "controlNumber").slice(0, 80),
      url: String(profile.response?.url ?? "").slice(0, 80),
    },
    amountsAs: profile.amountsAs === "minor" ? "minor" : "decimal",
  };
  const local = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(out.endpoint);
  if (!/^https:\/\//i.test(out.endpoint) && !local) throw new Error("el perfil debe tener un endpoint https://");
  if (!/^[A-Za-z0-9-]+$/.test(out.authHeader)) throw new Error("authHeader inválido");
  if (JSON.stringify(profile).length > 20_000) throw new Error("perfil demasiado grande");
  return out;
}

/** Documento en el formato del perfil. Sin mapeo se envía el documento estándar. */
export function mapDocument(doc, business, profile) {
  const money = (minor) => (profile.amountsAs === "minor" ? minor : Number((minor / 100).toFixed(2)));
  const source = {
    ...doc,
    business,
    grossAmount: money(doc.grossMinor),
    baseAmount: money(doc.baseMinor),
    ivaAmount: money(doc.ivaMinor),
    exentoAmount: money(doc.exentoMinor),
    igtfAmount: money(doc.igtfMinor),
    totalAmount: money(doc.totalMinor),
    items: doc.items.map((it) => ({ ...it, unitPrice: money(it.unitPriceMinor), total: money(it.totalMinor), ivaRate: it.ivaBps / 100 })),
    payments: doc.payments.map((p) => ({ ...p, amount: money(p.amountMinor), amountVes: p.originalMinor ? money(p.originalMinor) : null })),
  };
  if (!profile.fieldMap) return source;
  const body = structuredClone(profile.static);
  for (const [target, from] of Object.entries(profile.fieldMap)) setPath(body, target, getPath(source, from));
  if (profile.itemMap) {
    setPath(
      body,
      profile.itemsPath,
      source.items.map((it) => {
        const row = {};
        for (const [target, from] of Object.entries(profile.itemMap)) setPath(row, target, getPath(it, from));
        return row;
      }),
    );
  }
  return body;
}

async function issueImprentaDigital(doc, ctx) {
  const { profile, token, business } = ctx;
  if (!profile) throw new Error("falta el perfil de la imprenta digital");
  if (!token) throw new Error("falta el token de la imprenta digital");
  const res = await fetch(profile.endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [profile.authHeader]: profile.authScheme ? `${profile.authScheme} ${token}` : token,
    },
    body: JSON.stringify(mapDocument(doc, business, profile)),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`imprenta digital respondió ${res.status}: ${text.slice(0, 160)}`);
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("respuesta de la imprenta digital no es JSON");
  }
  const controlNumber = getPath(json, profile.response.controlNumber);
  if (!controlNumber) throw new Error(`la respuesta no trae ${profile.response.controlNumber}`);
  return {
    controlNumber: String(controlNumber).slice(0, 40),
    url: profile.response.url ? String(getPath(json, profile.response.url) ?? "").slice(0, 300) : null,
  };
}

// Formato de comandos estilo HKA (The Factory). Validar contra el manual del modelo.
const TAX_PREFIX = { 0: " ", 1600: "!", 800: '"', 3100: "#" };
const pad = (n, width) => String(Math.max(0, Math.round(n))).padStart(width, "0").slice(-width);
const ascii = (text, max) =>
  String(text)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\x20-\x7e]/g, "")
    .slice(0, max);
const FISCAL_PAY_CODE = {
  efectivo_bs: "01",
  efectivo_divisas: "20",
  zelle: "21",
  usdt: "22",
  pago_movil: "09",
  punto_venta: "10",
};

/** Montos en bolívares: la impresora fiscal factura en moneda nacional. */
export function fiscalPrinterCommands(doc, client = {}) {
  const rate = doc.rate?.bsPerUsdMicro;
  if (!rate) throw new Error("la factura en impresora fiscal necesita la tasa del día");
  const toVes = (usdMinor) => Math.round((usdMinor * rate) / 10_000);
  const lines = [];
  if (client.rif) lines.push(`iR*${ascii(client.rif, 20)}`);
  lines.push(`iS*${ascii(client.name || "CONSUMIDOR FINAL", 40)}`);
  for (const it of doc.items) {
    const prefix = TAX_PREFIX[it.exento ? 0 : it.ivaBps] ?? "!";
    lines.push(`${prefix}${pad(toVes(it.unitPriceMinor), 10)}${pad(it.qty * 1000, 8)}${ascii(it.name, 40)}`);
  }
  lines.push("3");
  for (const p of doc.payments) {
    const ves = p.currency === "VES" ? (p.originalMinor ?? toVes(p.amountMinor)) : toVes(p.amountMinor);
    lines.push(`2${FISCAL_PAY_CODE[p.method] ?? "01"}${pad(ves, 12)}`);
  }
  lines.push("199");
  return lines.join("\r\n") + "\r\n";
}

async function issueFiscalPrinter(doc, ctx) {
  if (!ctx.spoolDir) throw new Error("impresora fiscal sin conectar: arranca con --fiscal-spool CARPETA");
  mkdirSync(ctx.spoolDir, { recursive: true });
  const file = join(ctx.spoolDir, `${doc.series}-${doc.number}.txt`);
  writeFileSync(file, fiscalPrinterCommands(doc), "latin1");
  if (ctx.command) {
    await new Promise((done, fail) =>
      execFile(ctx.command, [file], { timeout: 30_000 }, (err, stdout) => (err ? fail(err) : done(stdout))),
    );
  }
  return { controlNumber: null, file };
}

export async function issueFiscal(doc, ctx) {
  if (doc.fiscalDriver === "imprenta_digital") return issueImprentaDigital(doc, ctx);
  if (doc.fiscalDriver === "impresora_fiscal") return issueFiscalPrinter(doc, ctx);
  throw new Error(`driver fiscal desconocido: ${doc.fiscalDriver}`);
}
